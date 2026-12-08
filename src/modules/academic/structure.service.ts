import type { Prisma, User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { ownDepartment } from "../users/users.service";
import { assertWritable, currentSemester, dbError, semesterView } from "./academic.common";
import type {
  CreateCourse,
  CreateDepartment,
  CreateFaculty,
  UpdateFaculty,
  CreateProgram,
  CreateSemester,
  ListCourses,
  UpdateCourse,
  UpdateDepartment,
  UpdateProgram,
  UpdateSemester,
} from "./academic.schema";

const person = ({ id, name, email }: Pick<User, "id" | "name" | "email">) => ({ id, name, email });

// ---- Faculties (Super Admin only) ----------------------------------------------

const facultyErrors = dbError({
  duplicate: "A faculty with that name or code already exists",
  inUse: "It still has departments: move them to another faculty first",
  notFound: "Faculty not found",
});

const facultyView = (f: { id: string; name: string; code: string; _count: { departments: number } }) => ({
  id: f.id,
  name: f.name,
  code: f.code,
  departmentCount: f._count.departments,
});
const facultyInclude = { _count: { select: { departments: true } } } as const;

export async function listFaculties() {
  const rows = await prisma.faculty.findMany({ include: facultyInclude, orderBy: { name: "asc" } });
  return { faculties: rows.map(facultyView) };
}

export async function createFaculty(data: CreateFaculty) {
  const row = await prisma.faculty.create({ data, include: facultyInclude }).catch(facultyErrors);
  return { faculty: facultyView(row) };
}

export async function updateFaculty(id: string, data: UpdateFaculty) {
  const row = await prisma.faculty.update({ where: { id }, data, include: facultyInclude }).catch(facultyErrors);
  return { faculty: facultyView(row) };
}

export async function deleteFaculty(id: string) {
  await prisma.faculty.delete({ where: { id } }).catch(facultyErrors);
}

async function assertFaculty(facultyId: string | null | undefined) {
  if (facultyId && !(await prisma.faculty.count({ where: { id: facultyId } }))) {
    throw new HttpError(400, "That faculty doesn't exist");
  }
}

// ---- Departments (Super Admin only) ---------------------------------------
// A department's Head and Department Admins are its members with those roles: they are
// given a department on the Users page, not here.

const departmentInclude = {
  members: { where: { role: { in: ["ADMIN", "DEPT_HEAD"] }, status: "ACTIVE" }, orderBy: { name: "asc" } },
  faculty: { select: { id: true, name: true, code: true } },
  _count: { select: { programs: true, members: true } },
} satisfies Prisma.DepartmentInclude;
type DepartmentRow = Prisma.DepartmentGetPayload<{ include: typeof departmentInclude }>;

const departmentView = (d: DepartmentRow) => {
  const head = d.members.find((u) => u.role === "DEPT_HEAD");
  return {
    id: d.id,
    name: d.name,
    code: d.code,
    faculty: d.faculty,
    head: head ? person(head) : null,
    admins: d.members.filter((u) => u.role === "ADMIN").map(person),
    programCount: d._count.programs,
    memberCount: d._count.members,
  };
};

const departmentErrors = dbError({
  duplicate: "A department with that name or code already exists",
  inUse: "It still has programs or users: move them first",
  notFound: "Department not found",
});

export async function listDepartments() {
  const rows = await prisma.department.findMany({ include: departmentInclude, orderBy: { code: "asc" } });
  return { departments: rows.map(departmentView) };
}

export async function createDepartment(data: CreateDepartment) {
  await assertFaculty(data.facultyId);
  const row = await prisma.department.create({ data, include: departmentInclude }).catch(departmentErrors);
  return { department: departmentView(row) };
}

export async function updateDepartment(id: string, data: UpdateDepartment) {
  await assertFaculty(data.facultyId);
  const row = await prisma.department.update({ where: { id }, data, include: departmentInclude }).catch(departmentErrors);
  return { department: departmentView(row) };
}

export async function deleteDepartment(id: string) {
  await prisma.department.delete({ where: { id } }).catch(departmentErrors);
}

/** A Department Admin changes only their own department's programs and courses. */
function assertOwnDepartment(actor: User, departmentId: string) {
  if (actor.role !== "SUPER_ADMIN" && departmentId !== ownDepartment(actor)) {
    throw new HttpError(403, "You can only change your own department's programs and courses");
  }
}

// ---- Programs ----------------------------------------------------------------

const programInclude = { department: true, _count: { select: { courses: true } } } as const;
type ProgramRow = Prisma.ProgramGetPayload<{ include: typeof programInclude }>;

const programView = (p: ProgramRow) => ({
  id: p.id,
  name: p.name,
  department: { id: p.department.id, code: p.department.code, name: p.department.name },
  courseCount: p._count.courses,
});

const programErrors = dbError({
  duplicate: "A program with that name already exists",
  inUse: "Delete or move its courses first",
  notFound: "Program not found",
});

async function assertExists(model: "department", id: string | undefined) {
  if (id && !(await prisma.department.findUnique({ where: { id } }))) throw new HttpError(400, "That department doesn't exist");
}

export async function listPrograms(departmentId?: string) {
  const rows = await prisma.program.findMany({
    where: { departmentId },
    include: programInclude,
    orderBy: [{ department: { code: "asc" } }, { name: "asc" }],
  });
  return { programs: rows.map(programView) };
}

async function findProgram(id: string) {
  const program = await prisma.program.findUnique({ where: { id } });
  if (!program) throw new HttpError(404, "Program not found");
  return program;
}

export async function createProgram(actor: User, data: CreateProgram) {
  assertOwnDepartment(actor, data.departmentId);
  await assertExists("department", data.departmentId);
  const row = await prisma.program.create({ data, include: programInclude }).catch(programErrors);
  return { program: programView(row) };
}

export async function updateProgram(actor: User, id: string, data: UpdateProgram) {
  assertOwnDepartment(actor, (await findProgram(id)).departmentId);
  if (data.departmentId) assertOwnDepartment(actor, data.departmentId);
  await assertExists("department", data.departmentId);
  const row = await prisma.program.update({ where: { id }, data, include: programInclude }).catch(programErrors);
  return { program: programView(row) };
}

export async function deleteProgram(actor: User, id: string) {
  assertOwnDepartment(actor, (await findProgram(id)).departmentId);
  await prisma.program.delete({ where: { id } }).catch(programErrors);
}

// ---- Semesters ---------------------------------------------------------------

const semesterErrors = dbError({
  duplicate: "A semester with that name already exists",
  inUse: "It has sections: delete them first",
  notFound: "Semester not found",
});

async function findSemester(id: string) {
  const semester = await prisma.semester.findUnique({ where: { id } });
  if (!semester) throw new HttpError(404, "Semester not found");
  return semester;
}

export async function listSemesters() {
  const [rows, current] = await Promise.all([
    prisma.semester.findMany({ orderBy: { startDate: "desc" } }),
    currentSemester(),
  ]);
  return { semesters: rows.map((s) => semesterView(s, current)) };
}

export async function createSemester(data: CreateSemester) {
  const row = await prisma.semester.create({ data }).catch(semesterErrors);
  return { semester: semesterView(row, await currentSemester()) };
}

export async function updateSemester(id: string, data: UpdateSemester) {
  const semester = await findSemester(id);
  await assertWritable(semester);
  const startDate = data.startDate ?? semester.startDate;
  const endDate = data.endDate ?? semester.endDate;
  if (startDate >= endDate) throw new HttpError(400, "The semester must end after it starts");

  const row = await prisma.semester.update({ where: { id }, data }).catch(semesterErrors);
  return { semester: semesterView(row, await currentSemester()) };
}

/**
 * Exactly one semester is current (ACAD-04). Every semester that started before it
 * becomes read-only. Allowed on any semester, so a wrong choice can be undone.
 */
export async function makeCurrent(id: string) {
  await findSemester(id);
  const row = await prisma
    .$transaction(async (tx) => {
      await tx.semester.updateMany({ where: { current: true, id: { not: id } }, data: { current: null } });
      return tx.semester.update({ where: { id }, data: { current: true } });
    })
    .catch(dbError({ duplicate: "Another semester was made current at the same moment. Reload and try again" }));
  return { semester: semesterView(row, row) };
}

export async function deleteSemester(id: string) {
  await assertWritable(await findSemester(id));
  await prisma.semester.delete({ where: { id } }).catch(semesterErrors);
}

// ---- Courses -----------------------------------------------------------------

const courseInclude = { program: { include: { department: true } }, _count: { select: { sections: true } } } as const;
type CourseRow = Prisma.CourseGetPayload<{ include: typeof courseInclude }>;

const courseView = (c: CourseRow) => ({
  id: c.id,
  code: c.code,
  title: c.title,
  credits: c.credits.toNumber(),
  program: { id: c.program.id, name: c.program.name },
  department: { id: c.program.department.id, code: c.program.department.code },
  sectionCount: c._count.sections,
});

const courseErrors = dbError({
  duplicate: "A course with that code already exists",
  inUse: "It has sections: delete them first",
  notFound: "Course not found",
});

export async function listCourses({ departmentId, programId, search }: ListCourses) {
  const contains = search ? { contains: search, mode: "insensitive" as const } : undefined;
  const rows = await prisma.course.findMany({
    where: {
      programId,
      ...(departmentId && { program: { departmentId } }),
      ...(contains && { OR: [{ code: contains }, { title: contains }] }),
    },
    include: courseInclude,
    orderBy: { code: "asc" },
  });
  return { courses: rows.map(courseView) };
}

/** The department a course, or a program a course is moving to, belongs to. */
async function departmentOf(where: { courseId: string } | { programId: string }) {
  const program =
    "courseId" in where
      ? (await prisma.course.findUnique({ where: { id: where.courseId }, include: { program: true } }))?.program
      : await prisma.program.findUnique({ where: { id: where.programId } });
  if (!program) throw new HttpError("courseId" in where ? 404 : 400, "courseId" in where ? "Course not found" : "That program doesn't exist");
  return program.departmentId;
}

export async function createCourse(actor: User, data: CreateCourse) {
  assertOwnDepartment(actor, await departmentOf({ programId: data.programId }));
  const row = await prisma.course.create({ data, include: courseInclude }).catch(courseErrors);
  return { course: courseView(row) };
}

export async function updateCourse(actor: User, id: string, data: UpdateCourse) {
  assertOwnDepartment(actor, await departmentOf({ courseId: id }));
  if (data.programId) assertOwnDepartment(actor, await departmentOf({ programId: data.programId }));
  const row = await prisma.course.update({ where: { id }, data, include: courseInclude }).catch(courseErrors);
  return { course: courseView(row) };
}

export async function deleteCourse(actor: User, id: string) {
  assertOwnDepartment(actor, await departmentOf({ courseId: id }));
  await prisma.course.delete({ where: { id } }).catch(courseErrors);
}

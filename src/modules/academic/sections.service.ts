import type { Prisma, User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { publicUser } from "../auth/auth.service";
import type { CreateStudent } from "../users/users.schema";
import { createEnrolledStudent, ImportError, ownDepartment, type RowError } from "../users/users.service";
import {
  assertWritable,
  currentSemester,
  dbError,
  generateEnrollmentCode,
  isPast,
  semesterView,
} from "./academic.common";
import type { CreateSection, ListSections } from "./academic.schema";

const sectionInclude = {
  course: { include: { program: { include: { department: true } } } },
  semester: true,
  teachers: { include: { teacher: true }, orderBy: { teacher: { name: "asc" } } },
  _count: { select: { enrollments: true } },
} as const;
type SectionRow = Prisma.SectionGetPayload<{ include: typeof sectionInclude }>;

const notFound = () => new HttpError(404, "Section not found");
const sectionErrors = dbError({
  duplicate: "That section already exists for this course and semester",
  inUse: "Remove its students first",
  notFound: "Section not found",
});

// ---- Who may see and change what (section 2.1) ------------------------------
// Super Admin: every section. Department Admin and Head: their department's sections.
// Teacher: sections they teach (in any department). Student: sections they are enrolled in.

const NOTHING: Prisma.SectionWhereInput = { id: { in: [] } };
const isDepartmentManager = (actor: User) => actor.role === "ADMIN" || actor.role === "DEPT_HEAD";

export function scope(actor: User): Prisma.SectionWhereInput {
  switch (actor.role) {
    case "SUPER_ADMIN":
      return {};
    case "ADMIN":
    case "DEPT_HEAD":
      // Never filter on a null department: that would match every section.
      return actor.departmentId ? { course: { program: { departmentId: actor.departmentId } } } : NOTHING;
    case "TEACHER":
      return { teachers: { some: { teacherId: actor.id } } };
    case "STUDENT":
      return { enrollments: { some: { studentId: actor.id } } };
  }
}

/** May assign teachers and remove students (ACAD-02, ACAD-03). */
export const canManage = (actor: User, s: SectionRow) =>
  actor.role === "SUPER_ADMIN" ||
  (isDepartmentManager(actor) && !!actor.departmentId && s.course.program.departmentId === actor.departmentId);

export const teaches = (actor: User, s: SectionRow) => s.teachers.some((t) => t.teacherId === actor.id);

/** Loads a section the actor can see. Others get 404, so section IDs can't be probed. */
export async function visibleSection(actor: User, id: string) {
  const section = await prisma.section.findFirst({ where: { id, ...scope(actor) }, include: sectionInclude });
  if (!section) throw notFound();
  return section;
}

export async function manageableSection(actor: User, id: string) {
  const section = await visibleSection(actor, id);
  if (!canManage(actor, section)) throw new HttpError(403, "Not allowed");
  await assertWritable(section.semester);
  return section;
}

/** Like manageableSection, but the section's own teachers may too: enrolling students, the weekly routine. */
export async function staffSection(actor: User, id: string) {
  const section = await visibleSection(actor, id);
  if (!canManage(actor, section) && !teaches(actor, section)) throw new HttpError(403, "Not allowed");
  await assertWritable(section.semester);
  return section;
}

function sectionView(s: SectionRow, actor: User, current: Awaited<ReturnType<typeof currentSemester>>) {
  const { course } = s;
  const department = course.program.department;
  const showCode = canManage(actor, s) || teaches(actor, s);
  return {
    id: s.id,
    name: s.name,
    course: { id: course.id, code: course.code, title: course.title, credits: course.credits.toNumber() },
    department: { id: department.id, code: department.code, name: department.name },
    semester: semesterView(s.semester, current),
    teachers: s.teachers.map(({ teacher: { id, name, email } }) => ({ id, name, email })),
    studentCount: s._count.enrollments,
    // Students join with it, so only staff responsible for the section see it.
    enrollmentCode: showCode ? s.enrollmentCode : null,
    readOnly: isPast(s.semester, current),
    canManage: canManage(actor, s),
  };
}

// ---- Sections ----------------------------------------------------------------

export async function listSections(actor: User, { semesterId, departmentId, courseId }: ListSections) {
  const [rows, current] = await Promise.all([
    prisma.section.findMany({
      where: {
        AND: [scope(actor), { semesterId, courseId, ...(departmentId && { course: { program: { departmentId } } }) }],
      },
      include: sectionInclude,
      orderBy: [{ semester: { startDate: "desc" } }, { course: { code: "asc" } }, { name: "asc" }],
      take: 1000,
    }),
    currentSemester(),
  ]);
  return { sections: rows.map((s) => sectionView(s, actor, current)) };
}

export async function getSection(actor: User, id: string) {
  return { section: sectionView(await visibleSection(actor, id), actor, await currentSemester()) };
}

export async function createSection(actor: User, data: CreateSection) {
  const [course, semester] = await Promise.all([
    prisma.course.findUnique({ where: { id: data.courseId } }),
    prisma.semester.findUnique({ where: { id: data.semesterId } }),
  ]);
  if (!course) throw new HttpError(400, "That course doesn't exist");
  if (actor.role !== "SUPER_ADMIN") {
    const program = await prisma.program.findUniqueOrThrow({ where: { id: course.programId } });
    if (program.departmentId !== ownDepartment(actor)) {
      throw new HttpError(403, "You can only add sections for your own department's courses");
    }
  }
  if (!semester) throw new HttpError(400, "That semester doesn't exist");
  await assertWritable(semester);

  const row = await prisma.section
    .create({ data: { ...data, enrollmentCode: generateEnrollmentCode() }, include: sectionInclude })
    .catch(sectionErrors);
  return { section: sectionView(row, actor, await currentSemester()) };
}

export async function renameSection(actor: User, id: string, name: string) {
  await manageableSection(actor, id);
  const row = await prisma.section.update({ where: { id }, data: { name }, include: sectionInclude }).catch(sectionErrors);
  return { section: sectionView(row, actor, await currentSemester()) };
}

export async function deleteSection(actor: User, id: string) {
  await manageableSection(actor, id);
  await prisma.section.delete({ where: { id } }).catch(sectionErrors);
}

/** The old code stops working at once, e.g. after it was shared too widely. */
export async function newEnrollmentCode(actor: User, id: string) {
  await manageableSection(actor, id);
  const row = await prisma.section.update({
    where: { id },
    data: { enrollmentCode: generateEnrollmentCode() },
    include: sectionInclude,
  });
  return { section: sectionView(row, actor, await currentSemester()) };
}

// ---- Teachers (ACAD-02) ------------------------------------------------------

/** Replaces the section's teachers with this list. */
export async function setTeachers(actor: User, id: string, teacherIds: string[]) {
  await manageableSection(actor, id);
  const ids = [...new Set(teacherIds)];
  const valid = await prisma.user.count({ where: { id: { in: ids }, role: "TEACHER", status: "ACTIVE" } });
  if (valid !== ids.length) throw new HttpError(400, "Every teacher must be an active user with the Teacher role");

  await prisma.$transaction([
    prisma.sectionTeacher.deleteMany({ where: { sectionId: id, teacherId: { notIn: ids } } }),
    prisma.sectionTeacher.createMany({ data: ids.map((teacherId) => ({ sectionId: id, teacherId })), skipDuplicates: true }),
  ]);
  return getSection(actor, id);
}

/** For the teacher picker: active teachers matching a name, email or ID, from any department. */
export async function findTeachers(search: string | undefined) {
  const contains = search ? { contains: search, mode: "insensitive" as const } : undefined;
  const rows = await prisma.user.findMany({
    where: {
      role: "TEACHER",
      status: "ACTIVE",
      ...(contains && { OR: [{ name: contains }, { email: contains }, { universityId: contains }] }),
    },
    include: { department: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 20,
  });
  return {
    teachers: rows.map(({ id, name, email, universityId, department }) => ({
      id,
      name,
      email,
      universityId,
      department: department?.code ?? null,
    })),
  };
}

// ---- Students (ACAD-03) ------------------------------------------------------

/** Roster: staff responsible for the section only, never other students. */
export async function listStudents(actor: User, id: string) {
  const section = await visibleSection(actor, id);
  if (!canManage(actor, section) && !teaches(actor, section)) throw new HttpError(403, "Not allowed");

  const rows = await prisma.enrollment.findMany({
    where: { sectionId: id },
    include: { student: true },
    orderBy: [{ student: { universityId: "asc" } }, { student: { name: "asc" } }],
  });
  return {
    students: rows.map(({ student, enrolledAt }) => ({
      ...publicUser(student),
      status: student.status,
      enrolledAt,
    })),
  };
}

/**
 * Enrolls students by university ID or email (one per entry, as pasted from a class list).
 * All or nothing: any unknown entry rejects the whole list. Already enrolled students are skipped.
 */
export async function enroll(actor: User, id: string, entries: string[]) {
  await staffSection(actor, id);

  const emails = entries.filter((e) => e.includes("@")).map((e) => e.toLowerCase());
  const universityIds = entries.filter((e) => !e.includes("@"));
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { in: emails } }, { universityId: { in: universityIds } }] },
  });
  const byKey = new Map<string, User>();
  for (const u of users) {
    byKey.set(u.email, u);
    if (u.universityId) byKey.set(u.universityId, u);
  }

  const errors: RowError[] = [];
  const studentIds = new Set<string>();
  entries.forEach((entry, i) => {
    const user = byKey.get(entry.includes("@") ? entry.toLowerCase() : entry);
    const error = (message: string) => errors.push({ row: i + 1, field: entry, message });
    if (!user) error("No user with this university ID or email");
    else if (user.role !== "STUDENT") error("Not a student");
    else if (user.status !== "ACTIVE") error("Account is deactivated");
    else studentIds.add(user.id);
  });
  if (errors.length) throw new ImportError(errors, "Nobody was enrolled. Fix these entries and try again");

  const { count } = await prisma.enrollment.createMany({
    data: [...studentIds].map((studentId) => ({ sectionId: id, studentId })),
    skipDuplicates: true,
  });
  return { enrolled: count, alreadyEnrolled: studentIds.size - count };
}

/** A teacher creates an account for a student who has none, in the section's department, and enrolls them. */
export async function addNewStudent(actor: User, id: string, data: CreateStudent) {
  const section = await staffSection(actor, id);
  return createEnrolledStudent(data, { id, departmentId: section.course.program.departmentId });
}

export async function unenroll(actor: User, id: string, studentId: string) {
  await manageableSection(actor, id);
  const { count } = await prisma.enrollment.deleteMany({ where: { sectionId: id, studentId } });
  if (count === 0) throw new HttpError(404, "That student isn't enrolled in this section");
}

/** A student joins with the code their teacher shared (ACAD-03). */
export async function join(student: User, code: string) {
  const section = await prisma.section.findUnique({ where: { enrollmentCode: code }, include: sectionInclude });
  if (!section) throw new HttpError(404, "No section has that code. Check it with your teacher");
  await assertWritable(section.semester);

  await prisma.enrollment.create({ data: { sectionId: section.id, studentId: student.id } }).catch(
    dbError({ duplicate: `You are already enrolled in ${section.course.code} section ${section.name}` }),
  );
  return getSection(student, section.id);
}

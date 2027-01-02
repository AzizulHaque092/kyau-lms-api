import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { resetDatabase } from "./reset";

const PASSWORD = "correct-horse-1";
let app: express.Express;
let passwordHash: string;

type Extra = { universityId?: string; status?: "INACTIVE"; departmentId?: string };
const seed = (role: Role, n = "", extra: Extra = {}) =>
  prisma.user.create({
    data: { name: `${role}${n}`, email: `${role.toLowerCase()}${n}@kyau.test`, role, passwordHash, ...extra },
  });

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(async () => {
  app = createApp();
  await resetDatabase();
  await seed("SUPER_ADMIN");
});
afterAll(() => prisma.$disconnect());

async function signIn(identifier = "super_admin@kyau.test") {
  const agent = request.agent(app);
  const token = (await agent.get("/api/v1/auth/csrf-token")).body.csrfToken as string;
  await agent.post("/api/v1/auth/login").set("x-csrf-token", token).send({ identifier, password: PASSWORD }).expect(200);
  const url = (path: string) => `/api/v1${path}`;
  return {
    get: (path: string) => agent.get(url(path)),
    post: (path: string, data: object = {}) => agent.post(url(path)).set("x-csrf-token", token).send(data),
    patch: (path: string, data: object) => agent.patch(url(path)).set("x-csrf-token", token).send(data),
    put: (path: string, data: object) => agent.put(url(path)).set("x-csrf-token", token).send(data),
    delete: (path: string) => agent.delete(url(path)).set("x-csrf-token", token),
  };
}
type Client = Awaited<ReturnType<typeof signIn>>;

/** Department CSE → B.Sc. in CSE → CSE-311, a current semester, and section A. */
async function setUp(admin: Client) {
  const department = (await admin.post("/departments", { name: "Computer Science", code: "cse" }).expect(201)).body
    .department;
  const program = (await admin.post("/programs", { departmentId: department.id, name: "B.Sc. in CSE" }).expect(201))
    .body.program;
  const course = (
    await admin.post("/courses", { programId: program.id, code: "cse-311", title: "Databases", credits: 3 }).expect(201)
  ).body.course;
  const semester = (
    await admin.post("/semesters", { name: "Spring 2027", startDate: "2027-01-10", endDate: "2027-05-30" }).expect(201)
  ).body.semester;
  await admin.post(`/semesters/${semester.id}/make-current`).expect(200);
  const section = (await admin.post("/sections", { courseId: course.id, semesterId: semester.id, name: "a" }).expect(201))
    .body.section;
  return { department, program, course, semester, section };
}

describe("catalogue", () => {
  it("lets admins build Department → Program → Course", async () => {
    const admin = await signIn();
    const { department, course } = await setUp(admin);
    expect(department).toMatchObject({ code: "CSE", head: null, programCount: 0 });
    expect(course).toMatchObject({ code: "CSE-311", credits: 3, department: { code: "CSE" } });

    const list = (await admin.get(`/courses?departmentId=${department.id}&search=data`).expect(200)).body.courses;
    expect(list).toHaveLength(1);
    await admin.post("/courses", { programId: course.program.id, code: "CSE-311", title: "Again", credits: 3 }).expect(409);
    await admin.post("/courses", { programId: course.program.id, code: "CSE-312", title: "Odd", credits: 2.25 }).expect(400);
  });

  it("refuses to delete what is still in use", async () => {
    const admin = await signIn();
    const { department, program, course, semester, section } = await setUp(admin);
    await admin.delete(`/departments/${department.id}`).expect(409);
    await admin.delete(`/programs/${program.id}`).expect(409);
    await admin.delete(`/courses/${course.id}`).expect(409);
    await admin.delete(`/semesters/${semester.id}`).expect(409);
    await admin.delete(`/sections/${section.id}`).expect(204);
    await admin.delete(`/courses/${course.id}`).expect(204);
    await admin.delete(`/courses/${course.id}`).expect(404);
  });

  it("shows each department's Head and Department Admins, from its members", async () => {
    const admin = await signIn();
    const { department, section, course, program } = await setUp(admin);
    const head = await seed("DEPT_HEAD", "", { departmentId: department.id });
    const deptAdmin = await seed("ADMIN", "", { departmentId: department.id });
    await seed("TEACHER", "", { departmentId: department.id });
    const [cse] = (await admin.get("/departments").expect(200)).body.departments;
    expect(cse).toMatchObject({ head: { id: head.id }, admins: [{ id: deptAdmin.id }], memberCount: 3 });
    await admin.delete(`/sections/${section.id}`).expect(204);
    await admin.delete(`/courses/${course.id}`).expect(204);
    await admin.delete(`/programs/${program.id}`).expect(204);
    await admin.delete(`/departments/${department.id}`).expect(409); // still has users
  });

  it("lets everyone read it but only admins change it", async () => {
    const admin = await signIn();
    await setUp(admin);
    await seed("TEACHER");
    const teacher = await signIn("teacher@kyau.test");
    expect((await teacher.get("/courses").expect(200)).body.courses).toHaveLength(1);
    const [cse] = (await teacher.get("/departments").expect(200)).body.departments;
    await teacher.post("/programs", { departmentId: cse.id, name: "X" }).expect(403);
    await teacher.post("/departments", { name: "X", code: "X" }).expect(403);
    await request(app).get("/api/v1/courses").expect(401);
  });
});

describe("semesters (ACAD-04)", () => {
  it("keeps exactly one current semester and makes earlier ones read-only", async () => {
    const admin = await signIn();
    const { course, semester: spring } = await setUp(admin);
    const fall = (
      await admin.post("/semesters", { name: "Fall 2027", startDate: "2027-07-01", endDate: "2027-12-15" }).expect(201)
    ).body.semester;
    await admin.post("/semesters", { name: "Bad", startDate: "2027-07-01", endDate: "2027-07-01" }).expect(400);

    await admin.post(`/semesters/${fall.id}/make-current`).expect(200);
    const list = (await admin.get("/semesters").expect(200)).body.semesters;
    expect(list.map((s: { name: string; isCurrent: boolean; isPast: boolean }) => [s.name, s.isCurrent, s.isPast])).toEqual([
      ["Fall 2027", true, false],
      ["Spring 2027", false, true],
    ]);

    await admin.patch(`/semesters/${spring.id}`, { name: "Renamed" }).expect(409);
    await admin.post("/sections", { courseId: course.id, semesterId: spring.id, name: "B" }).expect(409);
    const [old] = (await admin.get(`/sections?semesterId=${spring.id}`).expect(200)).body.sections;
    expect(old.readOnly).toBe(true);
    await admin.put(`/sections/${old.id}/teachers`, { teacherIds: [] }).expect(409);

    // A wrong choice can be undone.
    await admin.post(`/semesters/${spring.id}/make-current`).expect(200);
    await admin.put(`/sections/${old.id}/teachers`, { teacherIds: [] }).expect(200);
  });
});

describe("sections, teachers and enrollment", () => {
  it("assigns teachers (ACAD-02) and scopes what each role sees", async () => {
    const admin = await signIn();
    const { section, department } = await setUp(admin);
    const eee = (await admin.post("/departments", { name: "Electrical", code: "EEE" }).expect(201)).body.department;
    const head = await seed("DEPT_HEAD", "", { departmentId: department.id });
    await seed("DEPT_HEAD", "2", { departmentId: eee.id });
    // Teachers from any department can teach the section.
    const t1 = await seed("TEACHER", "", { departmentId: department.id });
    const t2 = await seed("TEACHER", "2", { departmentId: eee.id });
    expect(section).toMatchObject({ name: "A", enrollmentCode: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/) });

    const asHead = await signIn("dept_head@kyau.test");
    const res = await asHead.put(`/sections/${section.id}/teachers`, { teacherIds: [t1.id, t2.id, t1.id] }).expect(200);
    expect(res.body.section.teachers).toHaveLength(2);
    await asHead.put(`/sections/${section.id}/teachers`, { teacherIds: [head.id] }).expect(400);
    expect((await asHead.get("/teachers?search=teacher2").expect(200)).body.teachers).toHaveLength(1);

    const asOtherHead = await signIn("dept_head2@kyau.test");
    expect((await asOtherHead.get("/sections").expect(200)).body.sections).toHaveLength(0);
    await asOtherHead.put(`/sections/${section.id}/teachers`, { teacherIds: [] }).expect(404);

    const teacher = await signIn("teacher@kyau.test");
    const [mine] = (await teacher.get("/sections").expect(200)).body.sections;
    expect(mine).toMatchObject({ id: section.id, canManage: false, enrollmentCode: section.enrollmentCode });
    await teacher.put(`/sections/${section.id}/teachers`, { teacherIds: [] }).expect(403);
    await teacher.get(`/sections/${section.id}/students`).expect(200);
    await teacher.get("/teachers").expect(403);

    await asHead.put(`/sections/${section.id}/teachers`, { teacherIds: [t2.id] }).expect(200);
    expect((await teacher.get("/sections").expect(200)).body.sections).toHaveLength(0);
    await teacher.get(`/sections/${section.id}`).expect(404);
  });

  it("enrolls in bulk, all or nothing (ACAD-03)", async () => {
    const admin = await signIn();
    const { section } = await setUp(admin);
    await seed("STUDENT", "1", { universityId: "0001" });
    await seed("STUDENT", "2", { universityId: "0002" });
    await seed("STUDENT", "3", { universityId: "0003", status: "INACTIVE" });
    await seed("TEACHER", "", { universityId: "T-1" });
    const path = `/sections/${section.id}/enroll`;

    const bad = await admin.post(path, { students: ["0001", "T-1", "0003", "nobody", ""] }).expect(400);
    expect(bad.body.rows.map((r: { row: number; message: string }) => [r.row, r.message])).toEqual([
      [2, "Not a student"],
      [3, "Account is deactivated"],
      [4, "No user with this university ID or email"],
    ]);
    expect(await prisma.enrollment.count()).toBe(0);

    expect((await admin.post(path, { students: ["0001", "STUDENT2@kyau.test", "0002"] }).expect(200)).body).toEqual({
      enrolled: 2,
      alreadyEnrolled: 0,
    });
    expect((await admin.post(path, { students: ["0001"] }).expect(200)).body).toEqual({ enrolled: 0, alreadyEnrolled: 1 });

    const roster = (await admin.get(`/sections/${section.id}/students`).expect(200)).body.students;
    expect(roster.map((s: { universityId: string }) => s.universityId)).toEqual(["0001", "0002"]);
    await admin.delete(`/sections/${section.id}`).expect(409);
    await admin.delete(`/sections/${section.id}/students/${roster[0].id}`).expect(204);
    await admin.delete(`/sections/${section.id}/students/${roster[0].id}`).expect(404);
  });

  it("lets a teacher enroll students in the sections they teach only", async () => {
    const admin = await signIn();
    const { section } = await setUp(admin);
    const student = await seed("STUDENT", "1", { universityId: "0001" });
    const t1 = await seed("TEACHER", "1");
    await seed("TEACHER", "2");
    await admin.put(`/sections/${section.id}/teachers`, { teacherIds: [t1.id] }).expect(200);
    const [teacher, other] = [await signIn("teacher1@kyau.test"), await signIn("teacher2@kyau.test")];
    const path = `/sections/${section.id}/enroll`;

    await other.post(path, { students: ["0001"] }).expect(404);
    expect(await prisma.enrollment.count()).toBe(0);
    expect((await teacher.post(path, { students: ["0001"] }).expect(200)).body).toEqual({ enrolled: 1, alreadyEnrolled: 0 });
    // Removing a student stays with the department.
    await teacher.delete(`/sections/${section.id}/students/${student.id}`).expect(403);
  });

  it("lets a teacher create a new student in the sections they teach only", async () => {
    const admin = await signIn();
    const { section, department } = await setUp(admin);
    const t1 = await seed("TEACHER", "1");
    await seed("TEACHER", "2");
    await seed("STUDENT");
    await admin.put(`/sections/${section.id}/teachers`, { teacherIds: [t1.id] }).expect(200);
    const [teacher, other, student] = [
      await signIn("teacher1@kyau.test"),
      await signIn("teacher2@kyau.test"),
      await signIn("student@kyau.test"),
    ];
    const path = `/sections/${section.id}/students`;
    const data = { name: "Rahim", email: "Rahim@kyau.test", universityId: "CSE-0042" };

    await other.post(path, data).expect(404);
    await student.post(path, data).expect(403);
    // The role and department can't be chosen.
    await teacher.post(path, { ...data, role: "ADMIN" }).expect(400);
    await teacher.post(path, { ...data, departmentId: department.id }).expect(400);
    await teacher.post(path, { ...data, email: "nope" }).expect(400);
    expect(await prisma.user.count({ where: { universityId: "CSE-0042" } })).toBe(0);

    const res = await teacher.post(path, data).expect(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.user).toMatchObject({ role: "STUDENT", email: "rahim@kyau.test", departmentId: department.id });
    const roster = (await teacher.get(path).expect(200)).body.students;
    expect(roster).toMatchObject([{ universityId: "CSE-0042" }]);

    // The temporary password works, and must be replaced.
    const agent = request.agent(app);
    const token = (await agent.get("/api/v1/auth/csrf-token")).body.csrfToken as string;
    await agent
      .post("/api/v1/auth/login")
      .set("x-csrf-token", token)
      .send({ identifier: "CSE-0042", password: res.body.temporaryPassword })
      .expect(200);
    await agent.get("/api/v1/sections").expect(403);

    await teacher.post(path, { ...data, email: "other@kyau.test" }).expect(409); // the ID is taken
    // Everything else about accounts stays with admins.
    await teacher.get("/users").expect(403);
    await teacher.post("/users", { ...data, role: "STUDENT" }).expect(403);
    await teacher.post(`/users/${res.body.user.id}/temporary-password`).expect(403);

    // A past semester is read-only.
    const next = (
      await admin.post("/semesters", { name: "Later", startDate: "2031-01-01", endDate: "2031-06-30" }).expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);
    await teacher.post(path, { name: "Karim", email: "karim@kyau.test" }).expect(409);
  });

  it("lets students join with a code but not see the code or the roster", async () => {
    const admin = await signIn();
    const { section } = await setUp(admin);
    await seed("STUDENT");
    const student = await signIn("student@kyau.test");

    expect((await student.get("/sections").expect(200)).body.sections).toHaveLength(0);
    await student.post("/sections/join", { code: "AAAA-AAAA" }).expect(404);
    const typed = section.enrollmentCode.replace("-", " ").toLowerCase();
    const joined = (await student.post("/sections/join", { code: typed }).expect(201)).body.section;
    expect(joined).toMatchObject({ id: section.id, enrollmentCode: null, canManage: false });
    await student.post("/sections/join", { code: section.enrollmentCode }).expect(409);

    expect((await student.get("/sections").expect(200)).body.sections).toHaveLength(1);
    await student.get(`/sections/${section.id}/students`).expect(403);
    await student.post(`/sections/${section.id}/enroll`, { students: ["x"] }).expect(403);

    // A new code replaces the old one.
    const fresh = (await admin.post(`/sections/${section.id}/enrollment-code`).expect(200)).body.section;
    expect(fresh.enrollmentCode).not.toBe(section.enrollmentCode);
    await admin.post("/sections/join", { code: fresh.enrollmentCode }).expect(403);
  });
});

describe("department admins", () => {
  it("manage programs, courses and sections of their own department only", async () => {
    const admin = await signIn();
    const { department: cse, program, course, semester, section } = await setUp(admin);
    const eee = (await admin.post("/departments", { name: "Electrical", code: "EEE" }).expect(201)).body.department;
    const eeeProgram = (await admin.post("/programs", { departmentId: eee.id, name: "B.Sc. in EEE" }).expect(201)).body
      .program;
    const eeeCourse = (
      await admin.post("/courses", { programId: eeeProgram.id, code: "EEE-101", title: "Circuits", credits: 3 }).expect(201)
    ).body.course;
    const eeeSection = (
      await admin.post("/sections", { courseId: eeeCourse.id, semesterId: semester.id, name: "A" }).expect(201)
    ).body.section;
    await seed("ADMIN", "", { departmentId: cse.id });
    const deptAdmin = await signIn("admin@kyau.test");

    // University-wide things stay with the Super Admin.
    await deptAdmin.post("/departments", { name: "Civil", code: "CE" }).expect(403);
    await deptAdmin.post("/semesters", { name: "Fall", startDate: "2027-07-01", endDate: "2027-12-01" }).expect(403);
    await deptAdmin.post(`/semesters/${semester.id}/make-current`).expect(403);

    await deptAdmin.post("/programs", { departmentId: cse.id, name: "M.Sc. in CSE" }).expect(201);
    await deptAdmin.post("/programs", { departmentId: eee.id, name: "M.Sc. in EEE" }).expect(403);
    await deptAdmin.patch(`/programs/${eeeProgram.id}`, { name: "Renamed" }).expect(403);
    await deptAdmin.patch(`/programs/${program.id}`, { departmentId: eee.id }).expect(403);

    await deptAdmin.post("/courses", { programId: program.id, code: "CSE-312", title: "Networks", credits: 3 }).expect(201);
    await deptAdmin.post("/courses", { programId: eeeProgram.id, code: "EEE-102", title: "X", credits: 3 }).expect(403);
    await deptAdmin.patch(`/courses/${eeeCourse.id}`, { title: "Renamed" }).expect(403);
    await deptAdmin.patch(`/courses/${course.id}`, { programId: eeeProgram.id }).expect(403);
    await deptAdmin.delete(`/courses/${eeeCourse.id}`).expect(403);

    await deptAdmin.post("/sections", { courseId: course.id, semesterId: semester.id, name: "B" }).expect(201);
    await deptAdmin.post("/sections", { courseId: eeeCourse.id, semesterId: semester.id, name: "B" }).expect(403);
    const visible = (await deptAdmin.get("/sections").expect(200)).body.sections;
    expect(visible.map((s: { course: { code: string } }) => s.course.code)).toEqual(["CSE-311", "CSE-311"]);
    await deptAdmin.get(`/sections/${eeeSection.id}`).expect(404);
    await deptAdmin.patch(`/sections/${section.id}`, { name: "C" }).expect(200);
    await deptAdmin.delete(`/sections/${eeeSection.id}`).expect(404);
  });

  it("see nothing when their account has no department", async () => {
    const admin = await signIn();
    await setUp(admin);
    await seed("ADMIN");
    const lost = await signIn("admin@kyau.test");
    expect((await lost.get("/sections").expect(200)).body.sections).toHaveLength(0);
    await lost.get("/users").expect(403);
  });
});

import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { addDays, dhakaDay } from "../src/lib/dhaka";
import { resetDatabase } from "./reset";

const PASSWORD = "correct-horse-1";
let app: express.Express;
let passwordHash: string;

const seed = (role: Role, n = "", departmentId?: string) =>
  prisma.user.create({
    data: {
      name: `${role}${n}`,
      email: `${role.toLowerCase()}${n}@kyau.test`,
      universityId: `${role}-${n || "0"}`,
      role,
      passwordHash,
      departmentId,
    },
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

async function signIn(identifier: string) {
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
    upload: (path: string, data: Buffer, name: string, fields: Record<string, string> = {}) => {
      let req = agent.post(url(path)).set("x-csrf-token", token);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      return req.attach("file", data, name);
    },
    /** A submission: any number of files in the "files" field, plus text fields. */
    submit: (path: string, files: [Buffer, string][], fields: Record<string, string> = {}) => {
      let req = agent.put(url(path)).set("x-csrf-token", token);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      for (const [data, name] of files) req = req.attach("files", data, name);
      return req;
    },
  };
}
type Client = Awaited<ReturnType<typeof signIn>>;

/** CSE-311 section A in the current semester, taught by teacher1, with student1 enrolled. */
async function setUp() {
  const admin = await signIn("super_admin@kyau.test");
  const department = (await admin.post("/departments", { name: "Computer Science", code: "cse" }).expect(201)).body
    .department;
  const program = (await admin.post("/programs", { departmentId: department.id, name: "B.Sc. in CSE" }).expect(201))
    .body.program;
  const course = (
    await admin.post("/courses", { programId: program.id, code: "cse-311", title: "Databases", credits: 3 }).expect(201)
  ).body.course;
  const semester = (
    await admin
      .post("/semesters", { name: "Now", startDate: addDays(TODAY, -30), endDate: addDays(TODAY, 60) })
      .expect(201)
  ).body.semester;
  await admin.post(`/semesters/${semester.id}/make-current`).expect(200);
  const section = (await admin.post("/sections", { courseId: course.id, semesterId: semester.id, name: "a" }).expect(201))
    .body.section;

  const teacher = await seed("TEACHER", "1", department.id);
  await seed("TEACHER", "2", department.id);
  await seed("STUDENT", "1", department.id);
  await seed("STUDENT", "2", department.id);
  await admin.post(`/sections/${section.id}/enroll`, { students: ["student1@kyau.test"] }).expect(200);
  await prisma.sectionTeacher.create({ data: { sectionId: section.id, teacherId: teacher.id } });

  return {
    admin,
    semester,
    course,
    section,
    teacher: await signIn("teacher1@kyau.test"),
    otherTeacher: await signIn("teacher2@kyau.test"),
    student: await signIn("student1@kyau.test"),
    outsider: await signIn("student2@kyau.test"),
  };
}

const TODAY = dhakaDay(new Date());
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const pdf = Buffer.from("%PDF-1.4\nlecture notes\n");

const txt = (s: string) => Buffer.from(s);

async function withAssignment(fields: object = {}) {
  const ctx = await setUp();
  const base = `/sections/${ctx.section.id}/assignments`;
  const assignment = (
    await ctx.teacher
      .post(base, { title: "ER diagram", instructions: "Draw it", totalMarks: 20, dueAt: inHours(48), ...fields })
      .expect(201)
  ).body.assignment;
  return { ...ctx, base, assignment, a: `${base}/${assignment.id}` };
}

/** Moves the deadline into the past without going through the API (which would accept it anyway). */
const passDeadline = (id: string) =>
  prisma.assignment.update({ where: { id }, data: { dueAt: new Date(Date.now() - 3600_000) } });

describe("assignments", () => {
  it("lets the section's teacher create, edit and attach files (ASGN-01)", async () => {
    const { teacher, otherTeacher, student, admin, a, base } = await withAssignment();

    await teacher.post(base, { title: "No marks", totalMarks: 0, dueAt: inHours(1) }).expect(400);
    await teacher.post(base, { title: "Odd marks", totalMarks: 10.125, dueAt: inHours(1) }).expect(400);
    await otherTeacher.post(base, { title: "Not mine", totalMarks: 10, dueAt: inHours(1) }).expect(404);
    await student.post(base, { title: "Nope", totalMarks: 10, dueAt: inHours(1) }).expect(403);
    await admin.post(base, { title: "Nope", totalMarks: 10, dueAt: inHours(1) }).expect(403);

    const withFile = (await teacher.upload(`${a}/attachments`, pdf, "brief.pdf").expect(201)).body.assignment;
    expect(withFile.attachments).toEqual([{ id: expect.any(String), name: "brief.pdf", size: pdf.length }]);
    await teacher.upload(`${a}/attachments`, txt("x"), "run.exe").expect(400);

    const download = await student.get(`${a}/attachments/${withFile.attachments[0].id}`).expect(200);
    expect(download.headers["content-type"]).toBe("application/octet-stream");
    expect(Buffer.from(download.body).equals(pdf)).toBe(true);

    const edited = (await teacher.patch(a, { title: "ER diagram v2", allowLate: true }).expect(200)).body.assignment;
    expect(edited).toMatchObject({ title: "ER diagram v2", allowLate: true, totalMarks: 20, instructions: "Draw it" });

    const list = (await student.get(base).expect(200)).body.assignments;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "ER diagram v2", mySubmission: null, isOpen: true });
    expect((await teacher.get(base).expect(200)).body.assignments[0].stats).toEqual({ students: 1, submitted: 0, graded: 0 });

    await teacher.delete(`${a}/attachments/${withFile.attachments[0].id}`).expect(204);
    await teacher.delete(a).expect(204);
    await student.get(a).expect(404);
  });

  it("hides a section's assignments from students who aren't enrolled", async () => {
    const { outsider, a, base } = await withAssignment();
    await outsider.get(base).expect(404);
    await outsider.get(a).expect(404);
    await outsider.submit(`${a}/submission`, [], { text: "hi" }).expect(404);
  });

  it("lets a student submit files and text, and resubmit until the deadline (ASGN-02)", async () => {
    const { student, teacher, outsider, a, assignment } = await withAssignment();

    await student.submit(`${a}/submission`, []).expect(400); // nothing to submit
    await student.submit(`${a}/submission`, [[txt("x"), "virus.exe"]]).expect(400);
    const six = Array.from({ length: 6 }, (_, i): [Buffer, string] => [pdf, `p${i}.pdf`]);
    await student.submit(`${a}/submission`, six).expect(400);

    const first = (
      await student.submit(`${a}/submission`, [[pdf, "answer.pdf"], [txt("notes"), "notes.txt"]], { text: "See attached" }).expect(200)
    ).body.submission;
    expect(first).toMatchObject({ text: "See attached", isLate: false, isGraded: false, marks: null });
    expect(first.files.map((f: { name: string }) => f.name)).toEqual(["answer.pdf", "notes.txt"]);

    // The student can download their own file; another student can't.
    await student.get(`${a}/submissions/files/${first.files[0].id}`).expect(200);
    await outsider.get(`${a}/submissions/files/${first.files[0].id}`).expect(404);
    // Students can't list everyone's work.
    await student.get(`${a}/submissions`).expect(403);

    // Resubmitting replaces the text and the files.
    const second = (await student.submit(`${a}/submission`, [], { text: "Final answer" }).expect(200)).body.submission;
    expect(second).toMatchObject({ id: first.id, text: "Final answer", files: [] });
    await student.get(`${a}/submissions/files/${first.files[0].id}`).expect(404);
    expect(await prisma.storedFile.count({ where: { key: { startsWith: "submissions/" } } })).toBe(0);

    // Teachers don't submit.
    await teacher.submit(`${a}/submission`, [], { text: "x" }).expect(403);

    await passDeadline(assignment.id);
    await student.submit(`${a}/submission`, [], { text: "Too late" }).expect(409);
    expect((await student.get(a).expect(200)).body.assignment).toMatchObject({
      isOpen: false,
      mySubmission: { text: "Final answer" },
    });
  });

  it("takes late work only when allowed, and flags it (ASGN-03)", async () => {
    const { student, teacher, a, assignment } = await withAssignment({ allowLate: true });
    await passDeadline(assignment.id);
    const late = (await student.submit(`${a}/submission`, [], { text: "Sorry" }).expect(200)).body.submission;
    expect(late.isLate).toBe(true);

    const roster = (await teacher.get(`${a}/submissions`).expect(200)).body;
    expect(roster.students[0].submission.isLate).toBe(true);

    await teacher.patch(a, { allowLate: false }).expect(200);
    await student.submit(`${a}/submission`, [], { text: "Again" }).expect(409);
  });

  it("lets the teacher grade with feedback and release grades to students (ASGN-04, ASGN-05)", async () => {
    const { student, teacher, otherTeacher, admin, a, base } = await withAssignment();
    const submission = (await student.submit(`${a}/submission`, [[pdf, "a.pdf"]]).expect(200)).body.submission;

    const roster = (await teacher.get(`${a}/submissions`).expect(200)).body;
    expect(roster).toMatchObject({ totalMarks: 20, gradesReleased: false });
    expect(roster.students).toHaveLength(1);
    expect(roster.students[0]).toMatchObject({ student: { name: "STUDENT1" }, submission: { id: submission.id } });
    // The department's admin can review, but not grade.
    await admin.get(`${a}/submissions`).expect(200);
    await teacher.get(`${a}/submissions/files/${submission.files[0].id}`).expect(200);

    const gradeUrl = `${a}/submissions/${submission.id}/grade`;
    await teacher.patch(gradeUrl, { marks: 21 }).expect(400);
    await teacher.patch(gradeUrl, { marks: -1 }).expect(400);
    await admin.patch(gradeUrl, { marks: 10 }).expect(403);
    await otherTeacher.patch(gradeUrl, { marks: 10 }).expect(404);
    const graded = (await teacher.patch(gradeUrl, { marks: 17.5, feedback: "Good normalisation" }).expect(200)).body
      .submission;
    expect(graded).toMatchObject({ marks: 17.5, feedback: "Good normalisation", isGraded: true, gradedBy: { name: "TEACHER1" } });

    // Not released yet: the student knows it's graded, but not the marks.
    const before = (await student.get(a).expect(200)).body.assignment.mySubmission;
    expect(before).toMatchObject({ isGraded: true, marks: null, feedback: null });
    // A graded submission can't be replaced.
    await student.submit(`${a}/submission`, [], { text: "Changed" }).expect(409);
    // Total marks can't go below a given grade.
    await teacher.patch(a, { totalMarks: 15 }).expect(409);
    // Nor can the assignment be deleted once students have submitted.
    await teacher.delete(a).expect(409);

    expect((await teacher.get(base).expect(200)).body.assignments[0].stats).toEqual({ students: 1, submitted: 1, graded: 1 });

    const released = (await teacher.post(`${a}/release`).expect(200)).body.assignment;
    expect(released.gradesReleased).toBe(true);
    const after = (await student.get(base).expect(200)).body.assignments[0].mySubmission;
    expect(after).toMatchObject({ marks: 17.5, feedback: "Good normalisation" });
  });

  it("lists the caller's upcoming assignments across sections", async () => {
    const { student, teacher, a, section } = await withAssignment();
    await student.submit(`${a}/submission`, [], { text: "Done" }).expect(200);

    const mine = (await student.get("/me/assignments").expect(200)).body.assignments;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      title: "ER diagram",
      section: { id: section.id, courseCode: "CSE-311" },
      mySubmission: { text: "Done" },
    });
    const teaching = (await teacher.get("/me/assignments").expect(200)).body.assignments;
    expect(teaching[0]).toMatchObject({ title: "ER diagram", toGrade: 1 });
  });

  it("makes a past semester's assignments read-only", async () => {
    const { admin, teacher, student, a, base } = await withAssignment();
    const next = (
      await admin
        .post("/semesters", { name: "Next", startDate: addDays(TODAY, 61), endDate: addDays(TODAY, 150) })
        .expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);

    await teacher.post(base, { title: "Late addition", totalMarks: 10, dueAt: inHours(5) }).expect(409);
    await student.submit(`${a}/submission`, [], { text: "x" }).expect(409);
    await student.get(a).expect(200);
  });
});

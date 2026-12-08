import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { addDays, dhakaDay } from "../src/lib/dhaka";
import { CLASS_SOON_MS, sendReminders } from "../src/jobs/reminders";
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


type Note = { id: string; type: string; title: string; body: string | null; link: string | null; readAt: string | null };
const inbox = async (c: Client, query = "") => (await c.get(`/notifications${query}`).expect(200)).body as {
  notifications: Note[];
  unreadCount: number;
  nextBefore: string | null;
};
async function withTwoStudents() {
  const ctx = await setUp();
  await ctx.admin.post(`/sections/${ctx.section.id}/enroll`, { students: ["student2@kyau.test"] }).expect(200);
  const base = `/sections/${ctx.section.id}/assignments`;
  return { ...ctx, base, student2: ctx.outsider };
}

describe("notifications", () => {
  it("tells enrolled students about a new assignment (COMM-02)", async () => {
    const { teacher, student, student2, otherTeacher, base, section } = await withTwoStudents();
    const a = (
      await teacher.post(base, { title: "ER diagram", totalMarks: 20, dueAt: inHours(48) }).expect(201)
    ).body.assignment;

    const mine = await inbox(student);
    expect(mine.unreadCount).toBe(1);
    expect(mine.notifications[0]).toMatchObject({
      type: "ASSIGNMENT_POSTED",
      title: "New assignment in CSE-311 A: ER diagram",
      link: `/sections/${section.id}/assignments/${a.id}`,
      readAt: null,
    });
    expect((await inbox(student2)).unreadCount).toBe(1);
    expect((await inbox(teacher)).unreadCount).toBe(0);
    expect((await inbox(otherTeacher)).notifications).toHaveLength(0);
  });

  it("marks one or all as read, and only the owner can", async () => {
    const { teacher, student, student2, base } = await withTwoStudents();
    await teacher.post(base, { title: "One", totalMarks: 10, dueAt: inHours(48) }).expect(201);
    await teacher.post(base, { title: "Two", totalMarks: 10, dueAt: inHours(48) }).expect(201);

    const [latest] = (await inbox(student)).notifications;
    expect(latest.title).toMatch(/Two$/);
    await student2.patch(`/notifications/${latest.id}/read`, {}).expect(404);
    expect((await student.patch(`/notifications/${latest.id}/read`, {}).expect(200)).body).toEqual({ unreadCount: 1 });
    expect((await student.get("/notifications/unread-count").expect(200)).body).toEqual({ unreadCount: 1 });
    expect((await inbox(student, "?unread=true")).notifications.map((n) => n.title)).toEqual(["New assignment in CSE-311 A: One"]);

    await student.post("/notifications/read-all").expect(200);
    expect((await inbox(student)).unreadCount).toBe(0);
    expect((await inbox(student2)).unreadCount).toBe(2);
  });

  it("pages through older notifications", async () => {
    const { teacher, student, base } = await withTwoStudents();
    for (const t of ["A", "B", "C"]) await teacher.post(base, { title: t, totalMarks: 10, dueAt: inHours(48) }).expect(201);
    const first = await inbox(student, "?limit=2");
    expect(first.notifications.map((n) => n.title.slice(-1))).toEqual(["C", "B"]);
    const second = await inbox(student, `?limit=2&before=${first.nextBefore}`);
    expect(second.notifications.map((n) => n.title.slice(-1))).toEqual(["A"]);
    expect(second.nextBefore).toBeNull();
  });

  it("tells each graded student their marks when grades are released, and about later changes", async () => {
    const { teacher, student, student2, base } = await withTwoStudents();
    const a = (await teacher.post(base, { title: "ER", totalMarks: 20, dueAt: inHours(48) }).expect(201)).body.assignment;
    const url = `${base}/${a.id}`;
    await student.post("/notifications/read-all").expect(200);
    await student2.post("/notifications/read-all").expect(200);
    const s1 = (await student.submit(`${url}/submission`, [], { text: "Mine" }).expect(200)).body.submission;
    await student2.submit(`${url}/submission`, [], { text: "Also mine" }).expect(200);

    await teacher.patch(`${url}/submissions/${s1.id}/grade`, { marks: 15 }).expect(200);
    expect((await inbox(student)).unreadCount).toBe(0); // not released yet

    await teacher.post(`${url}/release`).expect(200);
    await teacher.post(`${url}/release`).expect(200); // a second click changes nothing
    const [released] = (await inbox(student, "?unread=true")).notifications;
    expect(released).toMatchObject({ type: "GRADE_RELEASED", title: "Grade released: ER", body: "CSE-311 A: you got 15 / 20." });
    expect((await inbox(student)).unreadCount).toBe(1);
    expect((await inbox(student2)).unreadCount).toBe(0); // not graded yet

    await teacher.patch(`${url}/submissions/${s1.id}/grade`, { marks: 17 }).expect(200);
    const [updated] = (await inbox(student)).notifications;
    expect(updated).toMatchObject({ title: "Your grade for ER was updated", body: "CSE-311 A: 17 / 20." });
  });

  it("tells students when a class moves or is cancelled", async () => {
    const { teacher, student, section } = await withTwoStudents();
    const base = `/sections/${section.id}/classes`;
    const c = (
      await teacher.post(base, { startsAt: inHours(30), durationMinutes: 60, mode: "IN_PERSON", room: "301" }).expect(201)
    ).body.class;

    await teacher.patch(`${base}/${c.id}`, { topic: "Joins" }).expect(200);
    expect((await inbox(student)).notifications).toHaveLength(0); // a topic alone isn't news

    await teacher.patch(`${base}/${c.id}`, { startsAt: inHours(54) }).expect(200);
    const [moved] = (await inbox(student)).notifications;
    expect(moved).toMatchObject({ type: "CLASS_CHANGED", title: "Class moved: CSE-311 A", link: `/sections/${section.id}` });
    expect(moved.body).toMatch(/^Moved from .+\. Now .+, 60 minutes, in 301\.$/);

    await teacher.post(`${base}/${c.id}/cancel`).expect(200);
    const [cancelled] = (await inbox(student)).notifications;
    expect(cancelled).toMatchObject({ type: "CLASS_CANCELLED", title: "Class cancelled: CSE-311 A" });
  });
});

describe("reminders", () => {
  it("reminds students who haven't submitted, once, a day before the deadline", async () => {
    const { teacher, student, student2, base } = await withTwoStudents();
    const far = (await teacher.post(base, { title: "Later", totalMarks: 10, dueAt: inHours(72) }).expect(201)).body.assignment;
    const soon = (await teacher.post(base, { title: "Soon", totalMarks: 10, dueAt: inHours(5) }).expect(201)).body
      .assignment;
    await student.submit(`${base}/${soon.id}/submission`, [], { text: "Done" }).expect(200);

    await sendReminders();
    await sendReminders(); // runs every minute: still once
    const due = (await inbox(student2)).notifications.filter((n) => n.type === "ASSIGNMENT_DUE");
    expect(due).toHaveLength(1);
    expect(due[0].title).toBe("Due soon: Soon");
    expect((await inbox(student)).notifications.filter((n) => n.type === "ASSIGNMENT_DUE")).toHaveLength(0);

    // Two days on, the other one is due within a day.
    await sendReminders(new Date(Date.now() + 50 * 3600_000));
    const later = (await inbox(student2)).notifications.filter((n) => n.type === "ASSIGNMENT_DUE");
    expect(later.map((n) => n.title)).toEqual([`Due soon: ${far.title}`, "Due soon: Soon"]);
  });

  it("reminds students 15 minutes before a class (LIVE-07), and again if it moves", async () => {
    const { teacher, student, section } = await withTwoStudents();
    const base = `/sections/${section.id}/classes`;
    const startsAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const c = (await teacher.post(base, { startsAt, durationMinutes: 60, mode: "IN_PERSON", room: "301" }).expect(201)).body
      .class;
    await teacher.post(base, { startsAt: inHours(3), durationMinutes: 60, mode: "IN_PERSON" }).expect(201);

    await sendReminders();
    await sendReminders();
    const starting = () => inbox(student).then((i) => i.notifications.filter((n) => n.type === "CLASS_STARTING"));
    expect(await starting()).toHaveLength(1);
    expect((await starting())[0]).toMatchObject({ title: "CSE-311 A starts in 10 minutes" });
    expect((await starting())[0].body).toMatch(/in 301\.$/);

    // Moved to 12 minutes from now: a new reminder for the new time.
    await teacher.patch(`${base}/${c.id}`, { startsAt: new Date(Date.now() + 12 * 60_000).toISOString() }).expect(200);
    await sendReminders();
    expect(await starting()).toHaveLength(2);
    expect(CLASS_SOON_MS).toBe(15 * 60_000);
  });
});

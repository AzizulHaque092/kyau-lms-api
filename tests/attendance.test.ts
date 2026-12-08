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


/** Two enrolled students: STUDENT1 and STUDENT2. */
async function withClass() {
  const ctx = await setUp();
  await ctx.admin.post(`/sections/${ctx.section.id}/enroll`, { students: ["student2@kyau.test"] }).expect(200);
  const users = await prisma.user.findMany({ where: { role: "STUDENT" }, orderBy: { name: "asc" } });
  const [s1, s2] = users.map((u) => u.id);
  const base = `/sections/${ctx.section.id}/attendance`;
  return { ...ctx, base, s1, s2, student2: ctx.outsider };
}

/** A class that started `hoursAgo` hours ago (the API only adds future classes). */
const pastClass = (sectionId: string, hoursAgo: number) =>
  prisma.classSession.create({
    data: { sectionId, startsAt: new Date(Date.now() - hoursAgo * 3600_000), durationMinutes: 60, topic: `T-${hoursAgo}` },
  });

const all = (s1: string, s2: string, a: string, b: string) => ({
  records: [
    { studentId: s1, status: a },
    { studentId: s2, status: b },
  ],
});

describe("taking attendance (ATT-01)", () => {
  it("lets the section's teacher mark every student for a class that has started", async () => {
    const { section, teacher, otherTeacher, student, admin, base, s1, s2 } = await withClass();
    const c = await pastClass(section.id, 2);
    const url = `${base}/classes/${c.id}`;

    const empty = (await teacher.get(url).expect(200)).body;
    expect(empty).toMatchObject({ taken: false, markedBy: null });
    expect(empty.students.map((x: { status: string | null }) => x.status)).toEqual([null, null]);

    await teacher.put(url, { records: [{ studentId: s1, status: "PRESENT" }] }).expect(400); // someone missing
    await teacher.put(url, all(s1, s1, "PRESENT", "ABSENT")).expect(400);
    await teacher.put(url, all(s1, s2, "PRESENT", "HERE")).expect(400);
    await otherTeacher.put(url, all(s1, s2, "PRESENT", "ABSENT")).expect(404);
    await student.put(url, all(s1, s2, "PRESENT", "PRESENT")).expect(403);
    await admin.put(url, all(s1, s2, "PRESENT", "PRESENT")).expect(403);
    await student.get(url).expect(403);

    const taken = (await teacher.put(url, all(s1, s2, "PRESENT", "ABSENT")).expect(200)).body;
    expect(taken).toMatchObject({ taken: true, markedBy: { name: "TEACHER1" } });
    expect(taken.students.map((x: { status: string }) => x.status)).toEqual(["PRESENT", "ABSENT"]);
    // Taking it again replaces the marks.
    const again = (await teacher.put(url, all(s1, s2, "PRESENT", "LATE")).expect(200)).body;
    expect(again.students.map((x: { status: string }) => x.status)).toEqual(["PRESENT", "LATE"]);
    await admin.get(url).expect(200);

    const classes = (await teacher.get(`/sections/${section.id}/classes`).expect(200)).body.classes;
    expect(classes.find((x: { id: string }) => x.id === c.id).attendanceTaken).toBe(true);
  });

  it("refuses classes that haven't started or were cancelled", async () => {
    const { section, teacher, base, s1, s2 } = await withClass();
    const later = (
      await teacher
        .post(`/sections/${section.id}/classes`, { startsAt: inHours(5), durationMinutes: 60, mode: "IN_PERSON" })
        .expect(201)
    ).body.class;
    await teacher.put(`${base}/classes/${later.id}`, all(s1, s2, "PRESENT", "PRESENT")).expect(409);
    const cancelled = await pastClass(section.id, 1);
    await prisma.classSession.update({ where: { id: cancelled.id }, data: { status: "CANCELLED" } });
    await teacher.put(`${base}/classes/${cancelled.id}`, all(s1, s2, "PRESENT", "PRESENT")).expect(409);
  });
});

describe("attendance percentages (ATT-03)", () => {
  it("counts late as attended and shows each student only their own", async () => {
    const { section, teacher, student, base, s1, s2 } = await withClass();
    const marks: [string, string][] = [
      ["PRESENT", "ABSENT"],
      ["LATE", "PRESENT"],
      ["PRESENT", "PRESENT"],
      ["ABSENT", "PRESENT"],
    ];
    for (const [i, [a, b]] of marks.entries()) {
      const c = await pastClass(section.id, 10 - i);
      await teacher.put(`${base}/classes/${c.id}`, all(s1, s2, a, b)).expect(200);
    }
    await pastClass(section.id, 1); // not taken: doesn't count

    const staff = (await teacher.get(base).expect(200)).body;
    expect(staff).toMatchObject({ classesTaken: 4, threshold: 75 });
    expect(staff.students[0]).toMatchObject({ present: 2, late: 1, absent: 1, taken: 4, percentage: 75, low: false });
    expect(staff.students[1]).toMatchObject({ present: 3, late: 0, absent: 1, percentage: 75 });
    expect(staff.classes[0]).toMatchObject({ present: 1, late: 0, absent: 1 }); // newest first

    const mine = (await student.get(base).expect(200)).body;
    expect(mine.students).toBeUndefined();
    expect(mine.mine).toMatchObject({ present: 2, late: 1, absent: 1, percentage: 75 });
    expect(mine.classes.map((c: { status: string }) => c.status)).toEqual(["ABSENT", "PRESENT", "LATE", "PRESENT"]);

    const me = (await student.get("/me/attendance").expect(200)).body;
    expect(me.sections[0]).toMatchObject({ section: { courseCode: "CSE-311" }, percentage: 75 });
    expect((await teacher.get("/me/attendance").expect(200)).body.sections).toEqual([]);
  });

  it("hides a section's attendance from students who aren't enrolled", async () => {
    const { section, base } = await setUp().then(async (ctx) => ({ ...ctx, base: `/sections/${ctx.section.id}/attendance` }));
    const stranger = await seed("STUDENT", "9");
    const client = await signIn(stranger.email);
    await client.get(base).expect(404);
    expect(section.id).toBeDefined();
  });
});

describe("low attendance warnings (ATT-04)", () => {
  it("warns the student and the teacher once, when the student falls below 75% after at least 3 classes", async () => {
    const { section, teacher, student, student2, base, s1, s2 } = await withClass();
    const take = async (hoursAgo: number, a: string, b: string) => {
      const c = await pastClass(section.id, hoursAgo);
      await teacher.put(`${base}/classes/${c.id}`, all(s1, s2, a, b)).expect(200);
      return c;
    };
    const warnings = async (client: Client) =>
      (await client.get("/notifications").expect(200)).body.notifications.filter(
        (n: { type: string }) => n.type === "LOW_ATTENDANCE",
      );

    await take(30, "PRESENT", "ABSENT");
    await take(20, "PRESENT", "ABSENT"); // 0% but only 2 classes
    expect(await warnings(student2)).toHaveLength(0);

    const third = await take(10, "PRESENT", "PRESENT"); // 33%
    const [own] = await warnings(student2);
    expect(own).toMatchObject({
      title: "Your attendance in CSE-311 A is 33.3%",
      body: "You attended 1 of 3 classes. At least 75% is required.",
      link: `/sections/${section.id}`,
    });
    const [forTeacher] = await warnings(teacher);
    expect(forTeacher.title).toBe("Low attendance in CSE-311 A: 1 student");
    expect(forTeacher.body).toMatch(/^STUDENT2 \(33.3%\) fell below 75%/);
    expect(await warnings(student)).toHaveLength(0);

    // Still low: no new warning, even when a class is re-marked.
    await teacher.put(`${base}/classes/${third.id}`, all(s1, s2, "PRESENT", "LATE")).expect(200);
    await take(5, "PRESENT", "ABSENT");
    expect(await warnings(student2)).toHaveLength(1);
    expect(await warnings(teacher)).toHaveLength(1);
  });
});

describe("past semesters", () => {
  it("can't be changed", async () => {
    const { admin, section, teacher, base, s1, s2 } = await withClass();
    const c = await pastClass(section.id, 2);
    const next = (
      await admin.post("/semesters", { name: "Next", startDate: addDays(TODAY, 61), endDate: addDays(TODAY, 150) }).expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);
    await teacher.put(`${base}/classes/${c.id}`, all(s1, s2, "PRESENT", "PRESENT")).expect(409);
    await teacher.get(base).expect(200);
  });
});

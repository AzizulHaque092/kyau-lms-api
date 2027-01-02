import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { addDays, dhakaDay, weekday } from "../src/lib/dhaka";
import { resetZoomToken } from "../src/lib/zoom";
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
const TOMORROW = addDays(TODAY, 1);
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const pdf = Buffer.from("%PDF-1.4\nlecture notes\n");

describe("materials", () => {
  it("lets the section's teacher share files and links with enrolled students", async () => {
    const { section, teacher, student } = await setUp();
    const base = `/sections/${section.id}/materials`;

    const link = (
      await teacher.post(base, { title: "Week 1 slides", url: "https://example.com/w1", description: "" }).expect(201)
    ).body.material;
    expect(link).toMatchObject({ kind: "LINK", url: "https://example.com/w1", description: null, file: null });

    const file = (
      await teacher.upload(`${base}/upload`, pdf, "নোট ১.pdf", { title: "Lecture 1", description: "Read before class" }).expect(201)
    ).body.material;
    expect(file).toMatchObject({ kind: "FILE", file: { name: "নোট ১.pdf", size: pdf.length }, author: { name: "TEACHER1" } });

    const list = (await student.get(base).expect(200)).body.materials;
    expect(list.map((m: { title: string }) => m.title)).toEqual(["Lecture 1", "Week 1 slides"]);

    const download = await student.get(`${base}/${file.id}/file`).expect(200);
    expect(download.headers["content-type"]).toBe("application/octet-stream");
    expect(download.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(Buffer.from(download.body).equals(pdf)).toBe(true);

    await teacher.patch(`${base}/${link.id}`, { title: "Week 1 slides (updated)" }).expect(200);
    await teacher.patch(`${base}/${file.id}`, { url: "https://example.com" }).expect(400);
    await teacher.delete(`${base}/${file.id}`).expect(204);
    await student.get(`${base}/${file.id}/file`).expect(404);
  });

  it("hides a material from students until its release time", async () => {
    const { section, teacher, student, admin } = await setUp();
    const base = `/sections/${section.id}/materials`;
    const later = (
      await teacher.upload(`${base}/upload`, pdf, "quiz-answers.pdf", { title: "Answers", releaseAt: inHours(24) }).expect(201)
    ).body.material;

    expect((await student.get(base).expect(200)).body.materials).toHaveLength(0);
    await student.get(`${base}/${later.id}/file`).expect(404);
    expect((await teacher.get(base).expect(200)).body.materials).toHaveLength(1);
    expect((await admin.get(base).expect(200)).body.materials).toHaveLength(1);

    await teacher.patch(`${base}/${later.id}`, { releaseAt: null }).expect(200);
    expect((await student.get(base).expect(200)).body.materials).toHaveLength(1);
  });

  it("lets only the section's own teachers change materials", async () => {
    const { section, admin, otherTeacher, student, outsider } = await setUp();
    const base = `/sections/${section.id}/materials`;
    const link = { title: "x", url: "https://example.com" };

    await student.post(base, link).expect(403);
    await admin.post(base, link).expect(403);
    await otherTeacher.post(base, link).expect(404); // can't see the section at all
    await outsider.get(base).expect(404);
  });

  it("refuses unsafe, empty and oversized files and non-https links", async () => {
    const { section, teacher } = await setUp();
    const base = `/sections/${section.id}/materials`;

    await teacher.upload(`${base}/upload`, Buffer.from("<script>alert(1)</script>"), "notes.html", { title: "x" }).expect(400);
    await teacher.upload(`${base}/upload`, Buffer.alloc(0), "notes.pdf", { title: "x" }).expect(400);
    const big = await teacher.upload(`${base}/upload`, Buffer.alloc(26 * 1024 * 1024), "big.pdf", { title: "x" }).expect(413);
    expect(big.body.error).toBe("File is too large (max 25 MB)");
    await teacher.upload(`${base}/upload`, pdf, "notes.pdf", {}).expect(400); // no title
    await teacher.post(base, { title: "x", url: "javascript:alert(1)" }).expect(400);
    await teacher.post(base, { title: "x", url: "http://example.com" }).expect(400);
  });

  it("makes a past semester's materials read-only", async () => {
    const { section, teacher, student, admin } = await setUp();
    const base = `/sections/${section.id}/materials`;
    await teacher.post(base, { title: "Syllabus", url: "https://example.com" }).expect(201);

    const next = (
      await admin.post("/semesters", { name: "Later", startDate: "2031-01-01", endDate: "2031-06-30" }).expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);

    await teacher.post(base, { title: "More", url: "https://example.com" }).expect(409);
    expect((await student.get(base).expect(200)).body.materials).toHaveLength(1);
  });
});

type ClassView = { id: string; startsAt: string; room: string | null; mode: string; topic: string | null };

describe("routine", () => {
  const slot = { dayOfWeek: weekday(TOMORROW), startTime: "10:00", durationMinutes: 90, mode: "IN_PERSON", room: "Room 301" };

  it("lets the department set a weekly routine that becomes the semester's classes", async () => {
    const { admin, section, teacher, student, outsider } = await setUp();
    const base = `/sections/${section.id}/routine`;

    await student.post(base, slot).expect(403);
    await admin.post(base, { ...slot, startTime: "25:00" }).expect(400);
    await admin.post(base, { ...slot, joinUrl: "https://zoom.us/j/1" }).expect(400);

    const { body } = await admin.post(base, slot).expect(201);
    expect(body.slot).toMatchObject({ startTime: "10:00", endTime: "11:30", room: "Room 301", teachers: [{ name: "TEACHER1" }] });
    // Weekly until the semester ends, 60 days from today.
    expect(body.classesCreated).toBeGreaterThanOrEqual(8);
    expect(body.classesCreated).toBeLessThanOrEqual(9);

    const day = (await student.get(`/me/schedule?from=${TOMORROW}&days=1`).expect(200)).body;
    expect(day.classes).toHaveLength(1);
    expect(day.classes[0]).toMatchObject({ room: "Room 301", mode: "IN_PERSON", extra: false, section: { courseCode: "CSE-311" } });
    expect(day.classes[0].startsAt).toBe(new Date(`${TOMORROW}T10:00:00+06:00`).toISOString());
    expect((await teacher.get(`/me/schedule?days=8`).expect(200)).body.classes).toHaveLength(1);
    expect((await outsider.get(`/me/schedule?days=8`).expect(200)).body.classes).toHaveLength(0);

    const mine = (await student.get("/me/routine").expect(200)).body;
    expect(mine).toMatchObject({ semester: { name: "Now" }, slots: [{ startTime: "10:00", section: { name: "A" } }] });
    expect((await student.get(base).expect(200)).body.slots).toHaveLength(1);
  });

  it("refuses a slot that puts a teacher or a room in two places at once", async () => {
    const { admin, section, course, semester } = await setUp();
    await admin.post(`/sections/${section.id}/routine`, slot).expect(201);
    await admin.post(`/sections/${section.id}/routine`, { ...slot, startTime: "11:00" }).expect(409);

    const b = (await admin.post("/sections", { courseId: course.id, semesterId: semester.id, name: "B" }).expect(201)).body
      .section;
    const teacher1 = await prisma.user.findUniqueOrThrow({ where: { email: "teacher1@kyau.test" } });
    await admin.put(`/sections/${b.id}/teachers`, { teacherIds: [teacher1.id] }).expect(200);
    const clash = await admin.post(`/sections/${b.id}/routine`, { ...slot, room: "Room 402", startTime: "11:00" }).expect(409);
    expect(clash.body.error).toMatch(/TEACHER1 already teaches CSE-311 A/);

    const teacher2 = await prisma.user.findUniqueOrThrow({ where: { email: "teacher2@kyau.test" } });
    await admin.put(`/sections/${b.id}/teachers`, { teacherIds: [teacher2.id] }).expect(200);
    const room = await admin.post(`/sections/${b.id}/routine`, { ...slot, room: "room 301 ", startTime: "11:00" }).expect(409);
    expect(room.body.error).toMatch(/Room 301 is taken/);
    await admin.post(`/sections/${b.id}/routine`, { ...slot, room: "Room 402", startTime: "11:30" }).expect(201);
    await admin.post(`/sections/${b.id}/routine`, { ...slot, mode: "ONLINE", room: null, startTime: "13:00" }).expect(201);
  });

  it("lets the section's own teachers set and change the routine", async () => {
    const { admin, section, teacher, otherTeacher, student } = await setUp();
    const base = `/sections/${section.id}/routine`;
    const { slot: s } = (await teacher.post(base, slot).expect(201)).body;

    await otherTeacher.post(base, slot).expect(404); // can't see the section at all
    await otherTeacher.patch(`${base}/${s.id}`, { startTime: "12:00" }).expect(404);
    await student.patch(`${base}/${s.id}`, { startTime: "12:00" }).expect(403);

    const changed = (await teacher.patch(`${base}/${s.id}`, { startTime: "12:00", room: "Room 105" }).expect(200)).body.slot;
    expect(changed).toMatchObject({ startTime: "12:00", endTime: "13:30", room: "Room 105" });
    const day = (await student.get(`/me/schedule?from=${TOMORROW}&days=1`).expect(200)).body.classes;
    expect(day).toMatchObject([{ room: "Room 105", startsAt: new Date(`${TOMORROW}T12:00:00+06:00`).toISOString() }]);
    await teacher.post(base, { ...slot, startTime: "13:00" }).expect(409); // clashes are still refused

    await teacher.delete(`${base}/${s.id}`).expect(204);
    expect((await student.get(base).expect(200)).body.slots).toHaveLength(0);

    // A past semester is read-only.
    const { slot: kept } = (await teacher.post(base, slot).expect(201)).body;
    const next = (
      await admin.post("/semesters", { name: "Later", startDate: "2031-01-01", endDate: "2031-06-30" }).expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);
    await teacher.patch(`${base}/${kept.id}`, { startTime: "12:00" }).expect(409);
  });

  it("moves unchanged classes with the routine but keeps the ones teachers changed", async () => {
    const { admin, section, teacher } = await setUp();
    const base = `/sections/${section.id}`;
    const { slot: s, classesCreated } = (await admin.post(`${base}/routine`, slot).expect(201)).body;

    const before: ClassView[] = (await teacher.get(`${base}/classes`).expect(200)).body.classes;
    const [first, second] = before;
    await teacher.patch(`${base}/classes/${first.id}`, { topic: "Normalization" }).expect(200);
    await teacher.upload(`${base}/materials/upload`, pdf, "notes.pdf", { title: "Notes", classId: second.id }).expect(201);

    await admin.patch(`${base}/routine/${s.id}`, { startTime: "14:00", room: "Room 105" }).expect(200);
    const after: ClassView[] = (await teacher.get(`${base}/classes`).expect(200)).body.classes;
    expect(after).toHaveLength(classesCreated);
    expect(after.find((c) => c.id === first.id)).toMatchObject({ topic: "Normalization", room: "Room 301" });
    expect(after.find((c) => c.id === second.id)).toMatchObject({ room: "Room 301" });
    expect(after.filter((c) => c.room === "Room 105")).toHaveLength(classesCreated - 2);

    await admin.delete(`${base}/routine/${s.id}`).expect(204);
    const left: ClassView[] = (await teacher.get(`${base}/classes`).expect(200)).body.classes;
    expect(left.map((c) => c.id).sort()).toEqual([first.id, second.id].sort());
  });
});

describe("classes", () => {
  async function routineClass() {
    const ctx = await setUp();
    await ctx.admin
      .post(`/sections/${ctx.section.id}/routine`, {
        dayOfWeek: weekday(TOMORROW),
        startTime: "10:00",
        durationMinutes: 60,
        mode: "IN_PERSON",
        room: "Room 301",
      })
      .expect(201);
    const first = (await ctx.teacher.get(`/sections/${ctx.section.id}/classes`).expect(200)).body.classes[0];
    return { ...ctx, base: `/sections/${ctx.section.id}/classes`, first };
  }

  it("lets the teacher set the topic, postpone, and switch a class online and back", async () => {
    const { base, first, teacher, student, admin } = await routineClass();

    await student.patch(`${base}/${first.id}`, { topic: "x" }).expect(403);
    await admin.patch(`${base}/${first.id}`, { topic: "x" }).expect(403);

    const later = new Date(`${addDays(TOMORROW, 1)}T15:00:00+06:00`).toISOString();
    const moved = (await teacher.patch(`${base}/${first.id}`, { topic: "ER diagrams", startsAt: later }).expect(200)).body
      .class;
    expect(moved).toMatchObject({ topic: "ER diagrams", startsAt: later, originalStartsAt: first.startsAt });
    // Moving again keeps the first original time.
    const again = new Date(`${addDays(TOMORROW, 2)}T15:00:00+06:00`).toISOString();
    expect((await teacher.patch(`${base}/${first.id}`, { startsAt: again }).expect(200)).body.class.originalStartsAt).toBe(
      first.startsAt,
    );

    // Online without Zoom connected needs a link.
    await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE" }).expect(400);
    await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE", room: "Room 1", joinUrl: "https://zoom.us/j/9" }).expect(400);
    const online = (await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE", joinUrl: "https://zoom.us/j/9" }).expect(200))
      .body.class;
    expect(online).toMatchObject({ mode: "ONLINE", room: null, joinUrl: "https://zoom.us/j/9" });
    const back = (await teacher.patch(`${base}/${first.id}`, { mode: "IN_PERSON", room: "Room 105" }).expect(200)).body.class;
    expect(back).toMatchObject({ mode: "IN_PERSON", room: "Room 105", joinUrl: null });

    await teacher.patch(`${base}/${first.id}`, { startsAt: inHours(-2) }).expect(400);
    const cancelled = (await teacher.post(`${base}/${first.id}/cancel`).expect(200)).body.class;
    expect(cancelled.status).toBe("CANCELLED");
    await teacher.patch(`${base}/${first.id}`, { topic: "Again" }).expect(409);
    // Students still see it, as cancelled.
    const seen = (await student.get(`/me/schedule?from=${addDays(TOMORROW, 2)}&days=1`).expect(200)).body.classes;
    expect(seen).toMatchObject([{ id: first.id, status: "CANCELLED" }]);
  });

  it("lets the teacher add a link to an online class, and reschedule a cancelled one", async () => {
    const { base, first, teacher, student } = await routineClass();
    const online = (await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE", joinUrl: "https://zoom.us/j/1" }).expect(200)).body.class;
    // Replace the link.
    expect((await teacher.patch(`${base}/${online.id}`, { joinUrl: "https://zoom.us/j/2" }).expect(200)).body.class.joinUrl).toBe(
      "https://zoom.us/j/2",
    );

    await teacher.post(`${base}/${first.id}/cancel`).expect(200);
    expect((await student.get(base).expect(200)).body.classes[0].joinUrl).toBeNull();
    // A cancelled class can only be brought back with a new time.
    await teacher.patch(`${base}/${first.id}`, { topic: "x" }).expect(409);
    const at = new Date(`${addDays(TOMORROW, 3)}T16:00:00+06:00`).toISOString();
    const back = (await teacher.patch(`${base}/${first.id}`, { startsAt: at }).expect(200)).body.class;
    expect(back).toMatchObject({ status: "SCHEDULED", startsAt: at, joinUrl: "https://zoom.us/j/2", originalStartsAt: first.startsAt });
  });

  it("lets the teacher add an extra class, in person or online", async () => {
    const { section, teacher, student } = await setUp();
    const base = `/sections/${section.id}/classes`;
    const at = { startsAt: inHours(30), durationMinutes: 60 };

    await student.post(base, { mode: "IN_PERSON", ...at }).expect(403);
    await teacher.post(base, { mode: "ONLINE", ...at }).expect(400); // no link, Zoom off
    await teacher.post(base, { mode: "IN_PERSON", joinUrl: "https://zoom.us/j/1", ...at }).expect(400);
    await teacher.post(base, { mode: "IN_PERSON", startsAt: inHours(-1), durationMinutes: 60 }).expect(400);
    await teacher.post(base, { mode: "IN_PERSON", startsAt: "2030-01-01T10:00:00", durationMinutes: 60 }).expect(400);

    const makeUp = (await teacher.post(base, { mode: "IN_PERSON", topic: "Make-up: joins", room: "Lab 2", ...at }).expect(201))
      .body.class;
    expect(makeUp).toMatchObject({ extra: true, room: "Lab 2", topic: "Make-up: joins", teachers: [{ name: "TEACHER1" }] });
    const online = (await teacher.post(base, { mode: "ONLINE", joinUrl: "https://meet.google.com/abc", ...at, startsAt: inHours(50) }).expect(201)).body.class;
    expect(online).toMatchObject({ extra: true, mode: "ONLINE", startUrl: null });
    expect((await student.get("/me/schedule?days=4").expect(200)).body.classes).toHaveLength(2);
  });

  it("shows each class's materials, released ones only to students", async () => {
    const { base, first, teacher, student, section } = await routineClass();
    const mats = `/sections/${section.id}/materials`;
    await teacher.post(mats, { title: "Slides", url: "https://example.com/s", classId: first.id }).expect(201);
    await teacher.post(mats, { title: "Answers", url: "https://example.com/a", classId: first.id, releaseAt: inHours(72) }).expect(201);
    await teacher.post(mats, { title: "x", url: "https://example.com", classId: "00000000-0000-4000-8000-000000000000" }).expect(400);

    const forTeacher = (await teacher.get(base).expect(200)).body.classes.find((c: ClassView) => c.id === first.id);
    expect(forTeacher.materials.map((m: { title: string }) => m.title)).toEqual(["Slides", "Answers"]);
    const forStudent = (await student.get(`/me/schedule?from=${TOMORROW}&days=1`).expect(200)).body.classes[0];
    expect(forStudent.materials.map((m: { title: string }) => m.title)).toEqual(["Slides"]);
    const listed = (await student.get(mats).expect(200)).body.materials[0];
    expect(listed.class).toMatchObject({ id: first.id });
  });

  it("works out LIVE and ENDED from the time", async () => {
    const { section, teacher } = await setUp();
    const base = `/sections/${section.id}/classes`;
    const c = (await teacher.post(base, { mode: "IN_PERSON", startsAt: inHours(1), durationMinutes: 60 }).expect(201)).body.class;

    await prisma.classSession.update({ where: { id: c.id }, data: { startsAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await teacher.get(base).expect(200)).body.classes[0].status).toBe("LIVE");
    await prisma.classSession.update({ where: { id: c.id }, data: { startsAt: new Date(Date.now() - 2 * 3600_000) } });
    expect((await teacher.get(base).expect(200)).body.classes[0].status).toBe("ENDED");
    await teacher.post(`${base}/${c.id}/cancel`).expect(409);
  });

  describe("with Zoom connected", () => {
    let fetchMock: jest.SpyInstance;
    let meetings = 0;
    beforeEach(() => {
      Object.assign(env, { ZOOM_ACCOUNT_ID: "acc", ZOOM_CLIENT_ID: "id", ZOOM_CLIENT_SECRET: "secret" });
      resetZoomToken();
      fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.startsWith("https://zoom.us/oauth/token")) return Response.json({ access_token: "tok", expires_in: 3600 });
        if (init?.method === "POST") {
          const id = 900 + ++meetings;
          return Response.json(
            { id, join_url: `https://zoom.us/j/${id}?pwd=x`, start_url: `https://zoom.us/s/${id}?zak=host` },
            { status: 201 },
          );
        }
        return new Response(null, { status: 204 });
      });
    });
    afterEach(() => {
      fetchMock.mockRestore();
      Object.assign(env, { ZOOM_ACCOUNT_ID: undefined, ZOOM_CLIENT_ID: undefined, ZOOM_CLIENT_SECRET: undefined });
    });
    const calls = (method: string, path: string) =>
      fetchMock.mock.calls.filter(([u, i]) => String(u).includes(path) && i?.method === method);

    it("creates the meeting when a class goes online, and deletes it when it doesn't", async () => {
      const { base, first, teacher, student } = await routineClass();
      expect((await teacher.get(base).expect(200)).body.zoomEnabled).toBe(true);

      const online = (await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE", topic: "Joins" }).expect(200)).body.class;
      expect(online).toMatchObject({ onZoom: true, room: null, startUrl: expect.stringContaining("zak=") });
      expect(JSON.parse(String(calls("POST", "/users/me/meetings")[0][1]!.body))).toMatchObject({
        topic: "CSE-311 A: Joins",
        duration: 60,
        timezone: "Asia/Dhaka",
      });
      const seen = (await student.get(base).expect(200)).body.classes.find((c: ClassView) => c.id === first.id);
      expect(seen).toMatchObject({ joinUrl: online.joinUrl, startUrl: null });

      await teacher.patch(`${base}/${first.id}`, { joinUrl: "https://example.com" }).expect(400);
      await teacher.patch(`${base}/${first.id}`, { createZoom: true }).expect(400);
      await teacher.patch(`${base}/${first.id}`, { durationMinutes: 90 }).expect(200);
      expect(calls("PATCH", "/meetings/")).toHaveLength(1);

      await teacher.patch(`${base}/${first.id}`, { mode: "IN_PERSON", room: "Room 9" }).expect(200);
      expect(calls("DELETE", "/meetings/")).toHaveLength(1);
      expect(calls("POST", "oauth/token")).toHaveLength(1); // token reused
    });

    it("makes a new Zoom meeting when a cancelled Zoom class is rescheduled", async () => {
      const { base, first, teacher } = await routineClass();
      await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE" }).expect(200);
      await teacher.post(`${base}/${first.id}/cancel`).expect(200);
      expect(calls("DELETE", "/meetings/")).toHaveLength(1);

      const at = new Date(`${addDays(TOMORROW, 3)}T16:00:00+06:00`).toISOString();
      const back = (await teacher.patch(`${base}/${first.id}`, { startsAt: at }).expect(200)).body.class;
      expect(back).toMatchObject({ status: "SCHEDULED", onZoom: true, joinUrl: expect.stringContaining("zoom.us/j/") });
      expect(calls("POST", "/users/me/meetings")).toHaveLength(2);
    });

    it("reports a Zoom failure without changing the class", async () => {
      const { base, first, teacher } = await routineClass();
      fetchMock.mockImplementation(async () => new Response("nope", { status: 500 }));
      await teacher.patch(`${base}/${first.id}`, { mode: "ONLINE" }).expect(502);
      const still = (await teacher.get(base).expect(200)).body.classes.find((c: ClassView) => c.id === first.id);
      expect(still).toMatchObject({ mode: "IN_PERSON", room: "Room 301" });
    });
  });
});

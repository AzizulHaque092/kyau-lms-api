import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { addDays, dhakaDay } from "../src/lib/dhaka";
import { finalizeExpired } from "../src/modules/quizzes/quizzes.service";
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


const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

const MCQ = { type: "MCQ", text: "Which normal form removes partial dependencies?", options: ["1NF", "2NF", "3NF", "BCNF"], correctIndex: 1, marks: 2 };
const TF = { type: "TRUE_FALSE", text: "A primary key can be NULL.", correctIndex: 1, marks: 1 };
const SHORT = { type: "SHORT_ANSWER", text: "Define a foreign key.", modelAnswer: "A column that refers to another table's key", marks: 3 };

type Question = { id: string; type: string; options: { index: number; text: string }[]; correctIndex?: number | null };

/** A published quiz, open now, with one question of each kind. */
async function withQuiz(settings: object = {}) {
  const ctx = await setUp();
  const base = `/sections/${ctx.section.id}/quizzes`;
  const created = (
    await ctx.teacher
      .post(base, { title: "Quiz 1", startsAt: minutesFromNow(-5), endsAt: minutesFromNow(60), timeLimitMinutes: 20, ...settings })
      .expect(201)
  ).body.quiz;
  const q = `${base}/${created.id}`;
  for (const question of [MCQ, TF, SHORT]) await ctx.teacher.post(`${q}/questions`, question).expect(201);
  const quiz = (await ctx.teacher.post(`${q}/publish`).expect(200)).body.quiz;
  return { ...ctx, base, q, quiz };
}

const byType = (questions: Question[], type: string) => questions.find((x) => x.type === type)!;

describe("building a quiz (QUIZ-01, QUIZ-02)", () => {
  it("lets the section's teacher write questions and publish, and keeps drafts from students", async () => {
    const { section, teacher, otherTeacher, student } = await setUp();
    const base = `/sections/${section.id}/quizzes`;
    const fields = { title: "Quiz 1", startsAt: minutesFromNow(60), endsAt: minutesFromNow(120), timeLimitMinutes: 20 };

    await teacher.post(base, { ...fields, endsAt: minutesFromNow(30) }).expect(400); // closes before it opens
    await student.post(base, fields).expect(403);
    await otherTeacher.post(base, fields).expect(404);
    const quiz = (await teacher.post(base, fields).expect(201)).body.quiz;
    expect(quiz).toMatchObject({ published: false, phase: "DRAFT", attemptsAllowed: 1, shuffleQuestions: true, questionCount: 0 });
    const q = `${base}/${quiz.id}`;

    await teacher.post(`${q}/publish`).expect(400); // no questions yet
    await teacher.post(`${q}/questions`, { ...MCQ, correctIndex: 4 }).expect(400);
    await teacher.post(`${q}/questions`, { ...MCQ, options: ["Yes", "yes"], correctIndex: 0 }).expect(400);
    await teacher.post(`${q}/questions`, { ...TF, correctIndex: 2 }).expect(400);
    await teacher.post(`${q}/questions`, MCQ).expect(201);
    await teacher.post(`${q}/questions`, TF).expect(201);
    const built = (await teacher.post(`${q}/questions`, SHORT).expect(201)).body.quiz;
    expect(built.totalMarks).toBe(6);
    expect(built.questions.map((x: { type: string }) => x.type)).toEqual(["MCQ", "TRUE_FALSE", "SHORT_ANSWER"]);
    expect(built.questions[1]).toMatchObject({ options: ["True", "False"], correctIndex: 1 });

    const [m, t, s] = built.questions;
    const reordered = (await teacher.put(`${q}/questions/order`, { questionIds: [s.id, m.id, t.id] }).expect(200)).body.quiz;
    expect(reordered.questions.map((x: { id: string }) => x.id)).toEqual([s.id, m.id, t.id]);
    await teacher.put(`${q}/questions/order`, { questionIds: [s.id, m.id] }).expect(400);
    await teacher.put(`${q}/questions/${t.id}`, { ...TF, correctIndex: 0, marks: 2 }).expect(200);
    await teacher.delete(`${q}/questions/${t.id}`).expect(200);

    expect((await student.get(base).expect(200)).body.quizzes).toHaveLength(0);
    await student.get(q).expect(404);

    const published = (await teacher.post(`${q}/publish`).expect(200)).body.quiz;
    expect(published).toMatchObject({ published: true, phase: "UPCOMING" });
    const listed = (await student.get(base).expect(200)).body.quizzes;
    expect(listed[0]).toMatchObject({ title: "Quiz 1", my: { attemptsUsed: 0, attemptsLeft: 1, bestScore: null } });
    expect(listed[0].questions).toBeUndefined(); // no answer key for students
    const note = (await student.get("/notifications").expect(200)).body.notifications[0];
    expect(note).toMatchObject({ type: "QUIZ_PUBLISHED", title: "New quiz in CSE-311 A: Quiz 1" });

    await student.post(`${q}/attempts`).expect(409); // not open yet
    await teacher.post(`${q}/unpublish`).expect(200);
    await teacher.delete(q).expect(204);
  });
});

describe("taking a quiz", () => {
  it("marks MCQ and True/False at once, hides the key until the quiz closes, and lets the teacher grade short answers (QUIZ-04)", async () => {
    const { teacher, student, outsider, admin, q, quiz } = await withQuiz();
    await outsider.post(`${q}/attempts`).expect(404);
    await teacher.post(`${q}/attempts`).expect(403);

    const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    expect(attempt).toMatchObject({ number: 1, submittedAt: null, answersRevealed: false, quiz: { totalMarks: 6 } });
    const questions: Question[] = attempt.questions;
    expect(questions).toHaveLength(3);
    expect(questions.every((x) => x.correctIndex === undefined)).toBe(true);
    const mcq = byType(questions, "MCQ");
    expect(mcq.options.map((o) => o.index).sort()).toEqual([0, 1, 2, 3]);
    expect(mcq.options.find((o) => o.index === 1)!.text).toBe("2NF");
    // Deadline: the time limit from now.
    const left = new Date(attempt.deadline).getTime() - Date.now();
    expect(left).toBeGreaterThan(19 * 60_000);
    expect(left).toBeLessThanOrEqual(20 * 60_000);

    const a = `${q}/attempts/${attempt.id}`;
    const tf = byType(questions, "TRUE_FALSE");
    const short = byType(questions, "SHORT_ANSWER");
    await student.put(`${a}/answers/${mcq.id}`, { choice: 7 }).expect(400);
    await student.put(`${a}/answers/${mcq.id}`, { text: "2NF" }).expect(400);
    await student.put(`${a}/answers/${mcq.id}`, { choice: 0 }).expect(200);
    await student.put(`${a}/answers/${mcq.id}`, { choice: 1 }).expect(200); // changed their mind
    await student.put(`${a}/answers/${tf.id}`, { choice: 0 }).expect(200); // wrong
    await student.put(`${a}/answers/${short.id}`, { text: "It points at a key in another table" }).expect(200);
    await outsider.put(`${a}/answers/${mcq.id}`, { choice: 1 }).expect(404);

    // Starting again resumes the same attempt with the saved answers.
    const resumed = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    expect(resumed.id).toBe(attempt.id);
    expect(byType(resumed.questions, "MCQ")).toMatchObject({ answer: { choice: 1, text: null } });

    const done = (await student.post(`${a}/submit`).expect(200)).body.attempt;
    expect(done).toMatchObject({ score: 2, pendingCount: 1, autoSubmitted: false, answersRevealed: false });
    await student.put(`${a}/answers/${mcq.id}`, { choice: 0 }).expect(409);
    await student.post(`${q}/attempts`).expect(409); // one attempt only

    // Teacher: results and grading.
    const results = (await teacher.get(`${q}/results`).expect(200)).body;
    expect(results.totalMarks).toBe(6);
    expect(results.students[0]).toMatchObject({ bestScore: 2, awaitingGrading: true });
    await admin.get(`${q}/results`).expect(200);
    await student.get(`${q}/results`).expect(403);
    const review = (await teacher.get(a).expect(200)).body.attempt;
    expect(review).toMatchObject({ answersRevealed: true, student: { name: "STUDENT1" } });
    expect(byType(review.questions, "SHORT_ANSWER")).toMatchObject({ modelAnswer: SHORT.modelAnswer, awarded: null });

    await teacher.patch(`${a}/answers/${short.id}/grade`, { marks: 4 }).expect(400);
    await admin.patch(`${a}/answers/${short.id}/grade`, { marks: 2 }).expect(403);
    const graded = (await teacher.patch(`${a}/answers/${short.id}/grade`, { marks: 2.5, feedback: "Mention the reference" }).expect(200))
      .body.attempt;
    expect(graded).toMatchObject({ score: 4.5, pendingCount: 0 });
    expect((await teacher.get("/sections/" + quiz.sectionId + "/quizzes").expect(200)).body.quizzes[0].stats).toEqual({
      studentsAttempted: 1,
      submitted: 1,
      toGrade: 0,
    });

    // The key and per-question marks reach the student once the quiz has closed.
    await prisma.quiz.update({ where: { id: quiz.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    const after = (await student.get(a).expect(200)).body.attempt;
    expect(after.answersRevealed).toBe(true);
    expect(byType(after.questions, "TRUE_FALSE")).toMatchObject({ correctIndex: 1, awarded: 0 });
    expect(byType(after.questions, "SHORT_ANSWER")).toMatchObject({ awarded: 2.5, feedback: "Mention the reference" });
    expect(byType(after.questions, "SHORT_ANSWER").modelAnswer).toBeUndefined();
    expect((await student.get(q).expect(200)).body.quiz.my).toMatchObject({ bestScore: 4.5, attemptsLeft: 0 });
  });

  it("allows several attempts and keeps the best score", async () => {
    const { student, q } = await withQuiz({ attemptsAllowed: 2 });
    const first = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    const mcq1 = byType(first.questions, "MCQ");
    await student.put(`${q}/attempts/${first.id}/answers/${mcq1.id}`, { choice: 1 }).expect(200);
    await student.post(`${q}/attempts/${first.id}/submit`).expect(200);

    const second = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    expect(second).toMatchObject({ number: 2 });
    await student.post(`${q}/attempts/${second.id}/submit`).expect(200);
    await student.post(`${q}/attempts`).expect(409);

    const my = (await student.get(q).expect(200)).body.quiz.my;
    expect(my).toMatchObject({ attemptsUsed: 2, attemptsLeft: 0, bestScore: 2 });
  });

  it("submits by itself when time runs out (QUIZ-05)", async () => {
    const { student, q } = await withQuiz();
    const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    const mcq = byType(attempt.questions, "MCQ");
    await student.put(`${q}/attempts/${attempt.id}/answers/${mcq.id}`, { choice: 1 }).expect(200);

    // The student closed the tab; the timer ran out a minute ago.
    const deadline = new Date(Date.now() - 60_000);
    await prisma.quizAttempt.update({ where: { id: attempt.id }, data: { deadline } });
    await student.put(`${q}/attempts/${attempt.id}/answers/${mcq.id}`, { choice: 0 }).expect(409);
    const after = (await student.get(`${q}/attempts/${attempt.id}`).expect(200)).body.attempt;
    expect(after).toMatchObject({ autoSubmitted: true, score: 2 });
    expect(new Date(after.submittedAt).getTime()).toBe(deadline.getTime());
  });

  it("counts a submit sent as the timer reaches zero as the timer's", async () => {
    const { student, q } = await withQuiz();
    const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    const deadline = new Date(Date.now() - 2000); // inside the grace period
    await prisma.quizAttempt.update({ where: { id: attempt.id }, data: { deadline } });
    const done = (await student.post(`${q}/attempts/${attempt.id}/submit`).expect(200)).body.attempt;
    expect(done.autoSubmitted).toBe(true);
    expect(new Date(done.submittedAt).getTime()).toBe(deadline.getTime());
  });

  it("lets the background job submit expired attempts", async () => {
    const { student, q } = await withQuiz();
    const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    await prisma.quizAttempt.update({ where: { id: attempt.id }, data: { deadline: new Date(Date.now() - 60_000) } });
    expect(await finalizeExpired()).toBe(1);
    expect(await finalizeExpired()).toBe(0);
    const row = await prisma.quizAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(row).toMatchObject({ autoSubmitted: true, pendingCount: 0 });
    expect(Number(row.score)).toBe(0);
  });

  it("ends an attempt when the quiz closes, even inside the time limit", async () => {
    const { student, teacher, q } = await withQuiz({ endsAt: minutesFromNow(5) });
    const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
    const left = new Date(attempt.deadline).getTime() - Date.now();
    expect(left).toBeLessThanOrEqual(5 * 60_000);
    // Extending the quiz doesn't move a running attempt's deadline.
    await teacher.patch(q, { endsAt: minutesFromNow(90) }).expect(200);
    const again = (await student.get(`${q}/attempts/${attempt.id}`).expect(200)).body.attempt;
    expect(again.deadline).toBe(attempt.deadline);
  });

  it("shuffles each attempt's questions and options only when asked (QUIZ-03)", async () => {
    const plain = await withQuiz({ shuffleQuestions: false, shuffleOptions: false });
    const attempt = (await plain.student.post(`${plain.q}/attempts`).expect(200)).body.attempt;
    expect(attempt.questions.map((x: Question) => x.type)).toEqual(["MCQ", "TRUE_FALSE", "SHORT_ANSWER"]);
    expect(byType(attempt.questions, "MCQ").options.map((o) => o.index)).toEqual([0, 1, 2, 3]);

  });

  it("gives each attempt its own order when shuffling is on (QUIZ-03)", async () => {
    const { student, q } = await withQuiz({ attemptsAllowed: 6 });
    const orders = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const attempt = (await student.post(`${q}/attempts`).expect(200)).body.attempt;
      const options = byType(attempt.questions, "MCQ").options.map((o) => o.index);
      expect([...options].sort()).toEqual([0, 1, 2, 3]);
      // True/False always reads True, False.
      expect(byType(attempt.questions, "TRUE_FALSE").options.map((o) => o.text)).toEqual(["True", "False"]);
      orders.add(options.join());
      await student.post(`${q}/attempts/${attempt.id}/submit`).expect(200);
    }
    // 6 attempts all in the same of 24 orders: a chance of about 1 in 8 million.
    expect(orders.size).toBeGreaterThan(1);
  });

  it("locks the questions once a student starts", async () => {
    const { teacher, student, q, quiz } = await withQuiz();
    await student.post(`${q}/attempts`).expect(200);
    const staff = (await teacher.get(q).expect(200)).body.quiz;
    expect(staff.locked).toBe(true);
    await teacher.post(`${q}/questions`, TF).expect(409);
    await teacher.delete(`${q}/questions/${staff.questions[0].id}`).expect(409);
    await teacher.post(`${q}/unpublish`).expect(409);
    await teacher.delete(q).expect(409);
    await teacher.patch(q, { attemptsAllowed: 3, title: "Quiz 1 (extended)" }).expect(200);
    expect(quiz.id).toBeDefined();
  });

  it("makes a past semester's quizzes read-only", async () => {
    const { admin, student, q } = await withQuiz();
    const next = (
      await admin.post("/semesters", { name: "Next", startDate: addDays(TODAY, 61), endDate: addDays(TODAY, 150) }).expect(201)
    ).body.semester;
    await admin.post(`/semesters/${next.id}/make-current`).expect(200);
    await student.post(`${q}/attempts`).expect(409);
  });
});

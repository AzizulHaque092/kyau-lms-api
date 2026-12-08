import { randomInt } from "node:crypto";
import { Prisma, type QuizQuestion, type User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { assertWritable } from "../academic/academic.common";
import { canManage, teaches, visibleSection } from "../academic/sections.service";
import { teachingSection } from "../content/materials.service";
import { enrolledStudents, formatDhaka, notify, sectionLabel } from "../notifications/notify";
import type { AnswerInput, CreateQuiz, GradeAnswer, QuestionInput, UpdateQuiz } from "./quizzes.schema";

// ---- Who may do what -------------------------------------------------------------------
// Build, publish and grade: the section's own teachers, not in a past semester.
// See results: those teachers and the department's admins and Head.
// Take: enrolled students, inside the quiz's window, once it is published.
// A student never receives the answer key until the quiz has closed.

/** Answers saved this long after the deadline still count: the request was on its way. */
export const GRACE_MS = 15_000;

const notFound = () => new HttpError(404, "Quiz not found");
export const quizLink = (q: { id: string; sectionId: string }) => `/sections/${q.sectionId}/quizzes/${q.id}`;

async function findQuiz(sectionId: string, id: string) {
  const quiz = await prisma.quiz.findFirst({ where: { id, sectionId } });
  if (!quiz) throw notFound();
  return quiz;
}

async function reviewableSection(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  if (!teaches(actor, section) && !canManage(actor, section)) {
    throw new HttpError(403, "Only this section's teachers can see results");
  }
  return section;
}

const hasAttempts = async (quizId: string) => (await prisma.quizAttempt.count({ where: { quizId } })) > 0;

async function assertNoAttempts(quizId: string, what: string) {
  if (await hasAttempts(quizId)) throw new HttpError(409, `Students have already started this quiz, so ${what}`);
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));
const total = (questions: Pick<QuizQuestion, "marks">[]) =>
  Math.round(questions.reduce((sum, q) => sum + Number(q.marks), 0) * 100) / 100;

type Phase = "DRAFT" | "UPCOMING" | "OPEN" | "CLOSED";
const phase = (q: { publishedAt: Date | null; startsAt: Date; endsAt: Date }, now = new Date()): Phase =>
  !q.publishedAt ? "DRAFT" : now < q.startsAt ? "UPCOMING" : now < q.endsAt ? "OPEN" : "CLOSED";

// ---- Views ---------------------------------------------------------------------------

type QuizRow = Prisma.QuizGetPayload<{ include: { questions: true } }>;

function quizView(q: QuizRow, now = new Date()) {
  return {
    id: q.id,
    sectionId: q.sectionId,
    title: q.title,
    instructions: q.instructions,
    startsAt: q.startsAt,
    endsAt: q.endsAt,
    timeLimitMinutes: q.timeLimitMinutes,
    attemptsAllowed: q.attemptsAllowed,
    shuffleQuestions: q.shuffleQuestions,
    shuffleOptions: q.shuffleOptions,
    published: q.publishedAt !== null,
    phase: phase(q, now),
    questionCount: q.questions.length,
    totalMarks: total(q.questions),
  };
}

/** For the teacher: with the answer key. */
const questionView = (q: QuizQuestion) => ({
  id: q.id,
  type: q.type,
  text: q.text,
  options: q.options,
  correctIndex: q.correctIndex,
  modelAnswer: q.modelAnswer,
  marks: Number(q.marks),
  position: q.position,
});

const quizInclude = {
  questions: { orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }] },
} satisfies Prisma.QuizInclude;

// ---- Quizzes (QUIZ-02) ------------------------------------------------------------------

export async function listQuizzes(actor: User, sectionId: string) {
  await visibleSection(actor, sectionId);
  const isStudent = actor.role === "STUDENT";
  const rows = await prisma.quiz.findMany({
    where: { sectionId, ...(isStudent && { publishedAt: { not: null } }) },
    include: quizInclude,
    orderBy: [{ startsAt: "desc" }, { id: "asc" }],
  });
  const now = new Date();
  await finalizeExpired({ quizId: { in: rows.map((q) => q.id) } });

  if (isStudent) {
    const mine = await prisma.quizAttempt.findMany({ where: { studentId: actor.id, quizId: { in: rows.map((q) => q.id) } } });
    return {
      quizzes: rows.map((q) => {
        const attempts = mine.filter((a) => a.quizId === q.id);
        return { ...quizView(q, now), my: myStanding(attempts, q.attemptsAllowed) };
      }),
    };
  }

  const stats = await prisma.quizAttempt.groupBy({
    by: ["quizId"],
    where: { quizId: { in: rows.map((q) => q.id) }, submittedAt: { not: null } },
    _count: { _all: true },
    _sum: { pendingCount: true },
  });
  const students = await prisma.quizAttempt.groupBy({
    by: ["quizId", "studentId"],
    where: { quizId: { in: rows.map((q) => q.id) } },
  });
  return {
    quizzes: rows.map((q) => {
      const s = stats.find((x) => x.quizId === q.id);
      return {
        ...quizView(q, now),
        stats: {
          studentsAttempted: students.filter((x) => x.quizId === q.id).length,
          submitted: s?._count._all ?? 0,
          toGrade: s?._sum.pendingCount ?? 0,
        },
      };
    }),
  };
}

/** A student's attempts on one quiz: how many, the best score, and any attempt still running. */
function myStanding(
  attempts: { id: string; submittedAt: Date | null; score: Prisma.Decimal | null; pendingCount: number }[],
  attemptsAllowed: number,
) {
  const done = attempts.filter((a) => a.submittedAt);
  const best = done.reduce<number | null>((b, a) => (b === null || Number(a.score) > b ? Number(a.score) : b), null);
  return {
    attemptsUsed: attempts.length,
    attemptsLeft: Math.max(0, attemptsAllowed - attempts.length),
    bestScore: best,
    awaitingGrading: done.some((a) => a.pendingCount > 0),
    inProgressAttemptId: attempts.find((a) => !a.submittedAt)?.id ?? null,
  };
}

export async function getQuiz(actor: User, sectionId: string, id: string) {
  const section = await visibleSection(actor, sectionId);
  const q = await prisma.quiz.findFirst({ where: { id, sectionId }, include: quizInclude });
  if (!q || (actor.role === "STUDENT" && !q.publishedAt)) throw notFound();
  await finalizeExpired({ quizId: id });

  if (actor.role === "STUDENT") {
    const attempts = await prisma.quizAttempt.findMany({
      where: { quizId: id, studentId: actor.id },
      orderBy: { number: "asc" },
    });
    return {
      quiz: {
        ...quizView(q),
        my: myStanding(attempts, q.attemptsAllowed),
        attempts: attempts.map((a) => ({
          id: a.id,
          number: a.number,
          startedAt: a.startedAt,
          submittedAt: a.submittedAt,
          autoSubmitted: a.autoSubmitted,
          score: num(a.score),
          pendingCount: a.pendingCount,
        })),
      },
    };
  }
  // Staff: everything, answer key included. Questions lock once a student starts.
  return {
    quiz: {
      ...quizView(q),
      questions: q.questions.map(questionView),
      locked: await hasAttempts(id),
      canEdit: teaches(actor, section),
    },
  };
}

export async function createQuiz(actor: User, sectionId: string, data: CreateQuiz) {
  await teachingSection(actor, sectionId);
  const row = await prisma.quiz.create({ data: { ...data, sectionId, authorId: actor.id } });
  return getQuiz(actor, sectionId, row.id);
}

/** Settings can change at any time (e.g. to extend the window); attempts already running keep their deadline. */
export async function updateQuiz(actor: User, sectionId: string, id: string, data: UpdateQuiz) {
  await teachingSection(actor, sectionId);
  const quiz = await findQuiz(sectionId, id);
  if ((data.endsAt ?? quiz.endsAt) <= (data.startsAt ?? quiz.startsAt)) {
    throw new HttpError(400, "The quiz must close after it opens");
  }
  if (data.attemptsAllowed !== undefined) {
    const most = await prisma.quizAttempt.aggregate({ where: { quizId: id }, _max: { number: true } });
    if ((most._max.number ?? 0) > data.attemptsAllowed) {
      throw new HttpError(409, `A student has already made ${most._max.number} attempts`);
    }
  }
  await prisma.quiz.update({ where: { id }, data });
  return getQuiz(actor, sectionId, id);
}

export async function deleteQuiz(actor: User, sectionId: string, id: string) {
  await teachingSection(actor, sectionId);
  await findQuiz(sectionId, id);
  await assertNoAttempts(id, "it can't be deleted");
  await prisma.quiz.delete({ where: { id } });
}

export async function publishQuiz(actor: User, sectionId: string, id: string) {
  const section = await teachingSection(actor, sectionId);
  const quiz = await findQuiz(sectionId, id);
  if (quiz.publishedAt) return getQuiz(actor, sectionId, id);
  if (!(await prisma.quizQuestion.count({ where: { quizId: id } }))) throw new HttpError(400, "Add a question first");
  if (quiz.endsAt <= new Date()) throw new HttpError(400, "The quiz has already closed. Change when it closes first");
  await prisma.quiz.update({ where: { id }, data: { publishedAt: new Date() } });
  await notify(await enrolledStudents(sectionId), {
    type: "QUIZ_PUBLISHED",
    title: `New quiz in ${sectionLabel(section)}: ${quiz.title}`,
    body: `Open from ${formatDhaka(quiz.startsAt)} to ${formatDhaka(quiz.endsAt)} (Dhaka time). ${quiz.timeLimitMinutes} minutes.`,
    link: quizLink(quiz),
    dedupeKey: `quiz-published:${id}`,
  });
  return getQuiz(actor, sectionId, id);
}

/** Back to a draft, while nobody has started it. */
export async function unpublishQuiz(actor: User, sectionId: string, id: string) {
  await teachingSection(actor, sectionId);
  await findQuiz(sectionId, id);
  await assertNoAttempts(id, "it can't be hidden again");
  await prisma.quiz.update({ where: { id }, data: { publishedAt: null } });
  return getQuiz(actor, sectionId, id);
}

// ---- Questions (QUIZ-01) -------------------------------------------------------------------

/** Questions change only while no student has started: otherwise scores would no longer match. */
async function editableQuestions(actor: User, sectionId: string, quizId: string) {
  await teachingSection(actor, sectionId);
  await findQuiz(sectionId, quizId);
  await assertNoAttempts(quizId, "its questions can't change");
}

const questionData = (q: QuestionInput) => ({
  type: q.type,
  text: q.text,
  marks: q.marks,
  options: q.type === "MCQ" ? q.options : q.type === "TRUE_FALSE" ? ["True", "False"] : [],
  correctIndex: q.type === "SHORT_ANSWER" ? null : q.correctIndex,
  modelAnswer: q.type === "SHORT_ANSWER" ? q.modelAnswer : null,
});

export async function addQuestion(actor: User, sectionId: string, quizId: string, data: QuestionInput) {
  await editableQuestions(actor, sectionId, quizId);
  const last = await prisma.quizQuestion.aggregate({ where: { quizId }, _max: { position: true } });
  if ((await prisma.quizQuestion.count({ where: { quizId } })) >= 200) throw new HttpError(400, "At most 200 questions");
  await prisma.quizQuestion.create({ data: { ...questionData(data), quizId, position: (last._max.position ?? 0) + 1 } });
  return getQuiz(actor, sectionId, quizId);
}

export async function updateQuestion(actor: User, sectionId: string, quizId: string, questionId: string, data: QuestionInput) {
  await editableQuestions(actor, sectionId, quizId);
  const { count } = await prisma.quizQuestion.updateMany({ where: { id: questionId, quizId }, data: questionData(data) });
  if (!count) throw new HttpError(404, "Question not found");
  return getQuiz(actor, sectionId, quizId);
}

export async function deleteQuestion(actor: User, sectionId: string, quizId: string, questionId: string) {
  await editableQuestions(actor, sectionId, quizId);
  const { count } = await prisma.quizQuestion.deleteMany({ where: { id: questionId, quizId } });
  if (!count) throw new HttpError(404, "Question not found");
  return getQuiz(actor, sectionId, quizId);
}

/** questionIds: every question of the quiz, in the new order. */
export async function reorderQuestions(actor: User, sectionId: string, quizId: string, questionIds: string[]) {
  await editableQuestions(actor, sectionId, quizId);
  const existing = await prisma.quizQuestion.findMany({ where: { quizId }, select: { id: true } });
  const same = existing.length === questionIds.length && new Set(questionIds).size === questionIds.length;
  if (!same || !existing.every((q) => questionIds.includes(q.id))) {
    throw new HttpError(400, "Send every question of the quiz exactly once");
  }
  await prisma.$transaction(
    questionIds.map((id, i) => prisma.quizQuestion.update({ where: { id }, data: { position: i + 1 } })),
  );
  return getQuiz(actor, sectionId, quizId);
}

// ---- Taking a quiz (QUIZ-02, QUIZ-03, QUIZ-05) ------------------------------------------------

function shuffled<T>(items: T[]) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Starts an attempt, or returns the one still running. */
export async function startAttempt(actor: User, sectionId: string, quizId: string) {
  if (actor.role !== "STUDENT") throw new HttpError(403, "Only students take quizzes");
  const section = await visibleSection(actor, sectionId);
  await assertWritable(section.semester);
  const quiz = await prisma.quiz.findFirst({ where: { id: quizId, sectionId, publishedAt: { not: null } }, include: quizInclude });
  if (!quiz) throw notFound();
  await finalizeExpired({ quizId, studentId: actor.id });

  const running = await prisma.quizAttempt.findFirst({ where: { quizId, studentId: actor.id, submittedAt: null } });
  if (running) return getAttempt(actor, sectionId, quizId, running.id);

  const now = new Date();
  if (now < quiz.startsAt) throw new HttpError(409, `The quiz opens ${formatDhaka(quiz.startsAt)}`);
  if (now >= quiz.endsAt) throw new HttpError(409, "The quiz has closed");
  const used = await prisma.quizAttempt.count({ where: { quizId, studentId: actor.id } });
  if (used >= quiz.attemptsAllowed) throw new HttpError(409, "You have used all your attempts");

  const questions = quiz.questions;
  const order = quiz.shuffleQuestions ? shuffled(questions) : questions;
  const optionOrder = Object.fromEntries(
    questions.map((q) => {
      const indexes = q.options.map((_, i) => i);
      // True/False keeps its natural order.
      return [q.id, quiz.shuffleOptions && q.type === "MCQ" ? shuffled(indexes) : indexes];
    }),
  );
  const deadline = new Date(Math.min(now.getTime() + quiz.timeLimitMinutes * 60_000, quiz.endsAt.getTime()));
  try {
    const attempt = await prisma.quizAttempt.create({
      data: {
        quizId,
        studentId: actor.id,
        number: used + 1,
        startedAt: now,
        deadline,
        questionOrder: order.map((q) => q.id),
        optionOrder,
      },
    });
    return getAttempt(actor, sectionId, quizId, attempt.id);
  } catch (err) {
    // Two clicks at once: the other request created it.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const other = await prisma.quizAttempt.findFirst({ where: { quizId, studentId: actor.id, submittedAt: null } });
      if (other) return getAttempt(actor, sectionId, quizId, other.id);
      throw new HttpError(409, "You have used all your attempts");
    }
    throw err;
  }
}

/** A student's own attempt, or any attempt for the section's staff. */
async function loadAttempt(actor: User, sectionId: string, quizId: string, attemptId: string) {
  const section = await visibleSection(actor, sectionId);
  const attempt = await prisma.quizAttempt.findFirst({
    where: { id: attemptId, quizId, quiz: { sectionId } },
    include: {
      quiz: { include: quizInclude },
      answers: true,
      student: { select: { id: true, name: true, universityId: true, email: true } },
    },
  });
  const isStaff = teaches(actor, section) || canManage(actor, section);
  if (!attempt || (attempt.studentId !== actor.id && !isStaff)) throw new HttpError(404, "Attempt not found");
  return { section, attempt, isStaff };
}

/**
 * The attempt as its student sees it: questions in this attempt's order, options as
 * { index, text } in shuffled order. The answer key and per-question marks only once the quiz has closed.
 * Staff see the same, always with the key.
 */
export async function getAttempt(actor: User, sectionId: string, quizId: string, attemptId: string) {
  let { attempt, isStaff } = await loadAttempt(actor, sectionId, quizId, attemptId);
  if (!attempt.submittedAt && attempt.deadline.getTime() + GRACE_MS < Date.now()) {
    await finalize(attempt.id, true);
    ({ attempt, isStaff } = await loadAttempt(actor, sectionId, quizId, attemptId));
  }
  const now = new Date();
  const quiz = attempt.quiz;
  const reveal = isStaff || (attempt.submittedAt !== null && now >= quiz.endsAt);
  const byId = new Map(quiz.questions.map((q) => [q.id, q]));
  const answers = new Map(attempt.answers.map((a) => [a.questionId, a]));
  const optionOrder = attempt.optionOrder as Record<string, number[]>;

  return {
    attempt: {
      id: attempt.id,
      quiz: { id: quiz.id, title: quiz.title, instructions: quiz.instructions, endsAt: quiz.endsAt, totalMarks: total(quiz.questions) },
      ...(isStaff && { student: attempt.student }),
      number: attempt.number,
      startedAt: attempt.startedAt,
      deadline: attempt.deadline,
      // For the timer: the browser's clock may be wrong.
      serverNow: now,
      submittedAt: attempt.submittedAt,
      autoSubmitted: attempt.autoSubmitted,
      score: num(attempt.score),
      pendingCount: attempt.pendingCount,
      answersRevealed: reveal,
      questions: attempt.questionOrder.flatMap((id) => {
        const q = byId.get(id);
        if (!q) return [];
        const a = answers.get(id);
        return [
          {
            id: q.id,
            type: q.type,
            text: q.text,
            marks: Number(q.marks),
            options: (optionOrder[id] ?? q.options.map((_, i) => i)).map((index) => ({ index, text: q.options[index] })),
            answer: { choice: a?.choice ?? null, text: a?.text ?? null },
            ...(reveal && {
              correctIndex: q.correctIndex,
              awarded: attempt.submittedAt ? num(a?.marks ?? null) : null,
              feedback: a?.feedback ?? null,
              ...(isStaff && { modelAnswer: q.modelAnswer }),
            }),
          },
        ];
      }),
    },
  };
}

/** Autosave of one answer (UC-04). */
export async function saveAnswer(
  actor: User,
  sectionId: string,
  quizId: string,
  attemptId: string,
  questionId: string,
  data: AnswerInput,
) {
  const { attempt } = await loadAttempt(actor, sectionId, quizId, attemptId);
  if (attempt.studentId !== actor.id) throw new HttpError(403, "Only the student taking it can answer");
  if (attempt.submittedAt) throw new HttpError(409, "This attempt has been submitted");
  if (Date.now() > attempt.deadline.getTime() + GRACE_MS) {
    await finalize(attempt.id, true);
    throw new HttpError(409, "Time is up. Your answers so far were submitted");
  }
  const question = attempt.quiz.questions.find((q) => q.id === questionId);
  if (!question) throw new HttpError(404, "Question not found");

  let value: { choice: number | null; text: string | null };
  if (question.type === "SHORT_ANSWER") {
    if (!("text" in data)) throw new HttpError(400, "Write your answer");
    value = { choice: null, text: data.text.trim() || null };
  } else {
    if (!("choice" in data)) throw new HttpError(400, "Choose an option");
    if (data.choice !== null && data.choice >= question.options.length) throw new HttpError(400, "That option doesn't exist");
    value = { choice: data.choice, text: null };
  }
  await prisma.quizAnswer.upsert({
    where: { attemptId_questionId: { attemptId, questionId } },
    create: { attemptId, questionId, ...value },
    update: value,
  });
  return { saved: true };
}

export async function submitAttempt(actor: User, sectionId: string, quizId: string, attemptId: string) {
  const { attempt } = await loadAttempt(actor, sectionId, quizId, attemptId);
  if (attempt.studentId !== actor.id) throw new HttpError(403, "Only the student taking it can submit");
  // At or past the deadline it is the timer that ended it (QUIZ-05), even if the browser sent it.
  if (!attempt.submittedAt) await finalize(attempt.id, Date.now() >= attempt.deadline.getTime());
  return getAttempt(actor, sectionId, quizId, attemptId);
}

// ---- Marking (QUIZ-04) ------------------------------------------------------------------

/**
 * Submits an attempt: marks MCQ and True/False at once, and counts the short answers waiting
 * for the teacher. `auto`: the timer ran out (QUIZ-05); it counts as submitted at the deadline.
 * Safe to call twice: only the first call changes anything.
 */
export async function finalize(attemptId: string, auto: boolean) {
  await prisma.$transaction(async (tx) => {
    const attempt = await tx.quizAttempt.findUnique({
      where: { id: attemptId },
      include: { answers: true, quiz: { include: { questions: true } } },
    });
    if (!attempt || attempt.submittedAt) return;
    const answers = new Map(attempt.answers.map((a) => [a.questionId, a]));
    for (const q of attempt.quiz.questions) {
      const a = answers.get(q.id);
      if (q.type === "SHORT_ANSWER" || !a) continue;
      await tx.quizAnswer.update({
        where: { attemptId_questionId: { attemptId, questionId: q.id } },
        data: { marks: a.choice !== null && a.choice === q.correctIndex ? q.marks : 0 },
      });
    }
    const claimed = await tx.quizAttempt.updateMany({
      where: { id: attemptId, submittedAt: null },
      data: { submittedAt: auto ? attempt.deadline : new Date(), autoSubmitted: auto },
    });
    if (claimed.count) await rescore(tx, attemptId);
  });
}

/** Recomputes an attempt's score and how many short answers still wait for a grade. */
async function rescore(tx: Prisma.TransactionClient, attemptId: string) {
  const answers = await tx.quizAnswer.findMany({ where: { attemptId }, include: { question: { select: { type: true } } } });
  const score = answers.reduce((sum, a) => sum + Number(a.marks ?? 0), 0);
  const pendingCount = answers.filter((a) => a.question.type === "SHORT_ANSWER" && a.text && a.marks === null).length;
  await tx.quizAttempt.update({ where: { id: attemptId }, data: { score: Math.round(score * 100) / 100, pendingCount } });
}

/** Submits every attempt whose time ran out, as the timer would have (QUIZ-05). */
export async function finalizeExpired(where: Prisma.QuizAttemptWhereInput = {}) {
  const expired = await prisma.quizAttempt.findMany({
    where: { ...where, submittedAt: null, deadline: { lt: new Date(Date.now() - GRACE_MS) } },
    select: { id: true },
    take: 500,
  });
  for (const a of expired) await finalize(a.id, true);
  return expired.length;
}

/** Every enrolled student with their attempts. */
export async function results(actor: User, sectionId: string, quizId: string) {
  await reviewableSection(actor, sectionId);
  const quiz = await prisma.quiz.findFirst({ where: { id: quizId, sectionId }, include: quizInclude });
  if (!quiz) throw notFound();
  await finalizeExpired({ quizId });
  const [enrolled, attempts] = await Promise.all([
    prisma.enrollment.findMany({
      where: { sectionId },
      include: { student: { select: { id: true, name: true, universityId: true, email: true } } },
      orderBy: [{ student: { universityId: "asc" } }, { student: { name: "asc" } }],
    }),
    prisma.quizAttempt.findMany({ where: { quizId }, orderBy: { number: "asc" } }),
  ]);
  return {
    totalMarks: total(quiz.questions),
    students: enrolled.map((e) => {
      const mine = attempts.filter((a) => a.studentId === e.studentId);
      const standing = myStanding(mine, quiz.attemptsAllowed);
      return {
        student: e.student,
        bestScore: standing.bestScore,
        awaitingGrading: standing.awaitingGrading,
        attempts: mine.map((a) => ({
          id: a.id,
          number: a.number,
          startedAt: a.startedAt,
          submittedAt: a.submittedAt,
          autoSubmitted: a.autoSubmitted,
          score: num(a.score),
          pendingCount: a.pendingCount,
        })),
      };
    }),
  };
}

/** The teacher marks a short answer (or changes the marks of any answer). */
export async function gradeAnswer(
  actor: User,
  sectionId: string,
  quizId: string,
  attemptId: string,
  questionId: string,
  data: GradeAnswer,
) {
  await teachingSection(actor, sectionId);
  const { attempt } = await loadAttempt(actor, sectionId, quizId, attemptId);
  if (!attempt.submittedAt) throw new HttpError(409, "The student is still taking this quiz");
  const question = attempt.quiz.questions.find((q) => q.id === questionId);
  if (!question) throw new HttpError(404, "Question not found");
  if (data.marks > Number(question.marks)) throw new HttpError(400, `Marks can be at most ${Number(question.marks)}`);

  await prisma.$transaction(async (tx) => {
    const value = { marks: data.marks, feedback: data.feedback, gradedById: actor.id };
    await tx.quizAnswer.upsert({
      where: { attemptId_questionId: { attemptId, questionId } },
      create: { attemptId, questionId, ...value },
      update: value,
    });
    await rescore(tx, attemptId);
  });
  return getAttempt(actor, sectionId, quizId, attemptId);
}

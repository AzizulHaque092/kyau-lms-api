import { z } from "zod";

const blankToNull = (v: unknown) => (v === "" ? null : v);
const optionalText = (max: number) =>
  z.preprocess(blankToNull, z.string().trim().max(max).nullable().optional()).transform((v) => v || null);
// The frontend sends Dhaka time with its offset, e.g. 2027-01-15T10:00:00+06:00.
const instant = z.iso
  .datetime({ offset: true, message: "Use a date and time such as 2027-01-15T10:00:00+06:00" })
  .transform((v) => new Date(v));
/** Up to two decimal places, e.g. 0.5. */
const marks = (label: string, min = 0) =>
  z
    .number({ message: `${label} must be a number` })
    .min(min, `${label} can't be less than ${min}`)
    .max(1000, `${label} can be at most 1000`)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, `${label} can have at most two decimal places`);

// ---- Quizzes (QUIZ-02, QUIZ-03) --------------------------------------------------

const quiz = {
  title: z.string().trim().min(1, "Title is required").max(200),
  instructions: optionalText(5000),
  startsAt: instant,
  endsAt: instant,
  timeLimitMinutes: z.number().int("Use whole minutes").min(1, "At least 1 minute").max(300, "At most 5 hours"),
  attemptsAllowed: z.number().int().min(1, "At least 1 attempt").max(10, "At most 10 attempts").default(1),
  shuffleQuestions: z.boolean().default(true),
  shuffleOptions: z.boolean().default(true),
};

export const createQuizSchema = z
  .strictObject(quiz)
  .refine((q) => q.endsAt > q.startsAt, { message: "The quiz must close after it opens", path: ["endsAt"] });
export const updateQuizSchema = z
  .strictObject({
    ...quiz,
    attemptsAllowed: quiz.attemptsAllowed.unwrap(),
    shuffleQuestions: z.boolean(),
    shuffleOptions: z.boolean(),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, "Nothing to update");

// ---- Questions (QUIZ-01) -------------------------------------------------------------

const questionText = z.string().trim().min(1, "Write the question").max(5000);
const questionMarks = marks("Marks").refine((v) => v > 0, "Marks must be more than 0");

export const questionSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("MCQ"),
      text: questionText,
      options: z
        .array(z.string().trim().min(1, "An option can't be empty").max(500))
        .min(2, "Give at least 2 options")
        .max(8, "At most 8 options"),
      correctIndex: z.number().int().min(0),
      marks: questionMarks,
    })
    .refine((q) => q.correctIndex < q.options.length, { message: "Choose the right option", path: ["correctIndex"] })
    .refine((q) => new Set(q.options.map((o) => o.toLowerCase())).size === q.options.length, {
      message: "Two options are the same",
      path: ["options"],
    }),
  z.strictObject({
    type: z.literal("TRUE_FALSE"),
    text: questionText,
    // 0 = True, 1 = False
    correctIndex: z.union([z.literal(0), z.literal(1)], { message: "Choose True or False" }),
    marks: questionMarks,
  }),
  z.strictObject({
    type: z.literal("SHORT_ANSWER"),
    text: questionText,
    modelAnswer: optionalText(5000),
    marks: questionMarks,
  }),
]);

export const reorderSchema = z.strictObject({ questionIds: z.array(z.uuid()).min(1) });

// ---- Taking and grading ---------------------------------------------------------------

/** MCQ / TRUE_FALSE: the chosen option's index (as sent with the question), or null to clear. Short answer: text. */
export const answerSchema = z.union([
  z.strictObject({ choice: z.number().int().min(0).nullable() }),
  z.strictObject({ text: z.string().max(5000, "The answer is too long") }),
]);

export const gradeAnswerSchema = z.strictObject({
  marks: marks("Marks"),
  feedback: optionalText(2000),
});

export type CreateQuiz = z.infer<typeof createQuizSchema>;
export type UpdateQuiz = z.infer<typeof updateQuizSchema>;
export type QuestionInput = z.infer<typeof questionSchema>;
export type AnswerInput = z.infer<typeof answerSchema>;
export type GradeAnswer = z.infer<typeof gradeAnswerSchema>;

import { z } from "zod";

const blankToNull = (v: unknown) => (v === "" ? null : v);
// The frontend sends Dhaka time with its offset, e.g. 2027-01-15T23:59:00+06:00.
const instant = z.iso
  .datetime({ offset: true, message: "Use a date and time such as 2027-01-15T23:59:00+06:00" })
  .transform((v) => new Date(v));
/** Marks may have up to two decimal places, e.g. 7.5. */
const marks = (label: string) =>
  z
    .number({ message: `${label} must be a number` })
    .min(0, `${label} can't be negative`)
    .max(1000, `${label} can be at most 1000`)
    .refine((v) => Number.isInteger(Math.round(v * 100)) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, {
      message: `${label} can have at most two decimal places`,
    });

const assignment = {
  title: z.string().trim().min(1, "Title is required").max(200),
  instructions: z
    .preprocess(blankToNull, z.string().trim().max(10_000).nullable().optional())
    .transform((v) => v || null),
  totalMarks: marks("Total marks").refine((v) => v > 0, "Total marks must be more than 0"),
  dueAt: instant,
  allowLate: z.boolean().default(false),
};

export const createAssignmentSchema = z.strictObject(assignment);
export const updateAssignmentSchema = z
  .strictObject({ ...assignment, allowLate: z.boolean() })
  .partial()
  .refine((data) => Object.keys(data).length > 0, "Nothing to update");

/** The text sent with a submission's files (multipart). */
export const submitFieldsSchema = z.strictObject({
  text: z
    .preprocess(blankToNull, z.string().trim().max(50_000, "The text is too long").nullable().optional())
    .transform((v) => v || null),
});

export const gradeSchema = z.strictObject({
  marks: marks("Marks"),
  feedback: z
    .preprocess(blankToNull, z.string().trim().max(5000).nullable().optional())
    .transform((v) => v || null),
});

export type CreateAssignment = z.infer<typeof createAssignmentSchema>;
export type UpdateAssignment = z.infer<typeof updateAssignmentSchema>;
export type SubmitFields = z.infer<typeof submitFieldsSchema>;
export type Grade = z.infer<typeof gradeSchema>;

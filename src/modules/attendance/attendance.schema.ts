import { z } from "zod";

export const takeAttendanceSchema = z.strictObject({
  // Every enrolled student, once each.
  records: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        status: z.enum(["PRESENT", "ABSENT", "LATE"], { message: "Choose present, absent or late" }),
      }),
    )
    .min(1, "The section has no students")
    .max(1000),
});

export type TakeAttendance = z.infer<typeof takeAttendanceSchema>;

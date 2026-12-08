import { randomInt } from "node:crypto";
import { Prisma, type Semester } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";

type Messages = { duplicate?: string; inUse?: string; notFound?: string };

/** Turns the database's refusals into answers the admin can act on. */
export const dbError =
  ({ duplicate, inUse, notFound }: Messages) =>
  (err: unknown): never => {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002" && duplicate) throw new HttpError(409, duplicate);
      if (err.code === "P2003" && inUse) throw new HttpError(409, inUse);
      if (err.code === "P2025" && notFound) throw new HttpError(404, notFound);
    }
    throw err;
  };

// ---- Semesters: current and past (ACAD-04) -----------------------------------

/** A semester that started before the current one is over: its sections are read-only. */
export const isPast = (semester: Pick<Semester, "startDate">, current: Pick<Semester, "startDate"> | null) =>
  current !== null && semester.startDate < current.startDate;

export const currentSemester = () => prisma.semester.findUnique({ where: { current: true } });

const day = (date: Date) => date.toISOString().slice(0, 10);

export const semesterView = (semester: Semester, current: Semester | null) => ({
  id: semester.id,
  name: semester.name,
  startDate: day(semester.startDate),
  endDate: day(semester.endDate),
  isCurrent: semester.current === true,
  isPast: isPast(semester, current),
});

/**
 * Call before any change to a section or its teachers, students and (later) content,
 * marks or attendance.
 */
export async function assertWritable(semester: Semester) {
  if (isPast(semester, await currentSemester())) {
    throw new HttpError(409, `${semester.name} has ended and is read-only`);
  }
}

// ---- Enrollment codes --------------------------------------------------------

// No 0/O, 1/I/L: students type it from a slide or a whiteboard.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** e.g. "K7QM-X9TA": 8 characters, about 40 bits; joining is also rate-limited. */
export function generateEnrollmentCode() {
  const pick = () => ALPHABET[randomInt(ALPHABET.length)];
  return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
}

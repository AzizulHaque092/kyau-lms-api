import type { AttendanceStatus, User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { currentSemester } from "../academic/academic.common";
import { canManage, teaches, visibleSection } from "../academic/sections.service";
import { teachingSection } from "../content/materials.service";
import { formatDhaka, notify, sectionLabel } from "../notifications/notify";
import type { TakeAttendance } from "./attendance.schema";

// ATT-04: below this a student and their teachers are warned...
export const LOW_ATTENDANCE_PERCENT = 75;
// ...but not before this many classes have been taken: one absence in the first class isn't news.
export const MIN_CLASSES_FOR_WARNING = 3;
/** Attendance can be taken from this long before a class starts. */
const EARLY_MS = 15 * 60_000;

// ---- Who may do what ------------------------------------------------------------
// Take: the section's own teachers, for a class that has started and wasn't cancelled; not in a past semester.
// See everyone's: those teachers and the department's admins and Head. A student sees only their own.

/** Late counts as attended (ATT-03). */
export type Tally = { present: number; late: number; absent: number; taken: number; percentage: number | null };

const empty = (): Tally => ({ present: 0, late: 0, absent: 0, taken: 0, percentage: null });

function add(t: Tally, status: AttendanceStatus, n = 1) {
  if (status === "PRESENT") t.present += n;
  else if (status === "LATE") t.late += n;
  else t.absent += n;
  t.taken += n;
  t.percentage = Math.round(((t.present + t.late) / t.taken) * 1000) / 10;
}

const isLow = (t: Tally) => t.taken >= MIN_CLASSES_FOR_WARNING && (t.percentage ?? 100) < LOW_ATTENDANCE_PERCENT;

/** Each student's tally in one section. */
async function tallies(sectionId: string, studentIds?: string[]) {
  const rows = await prisma.attendance.groupBy({
    by: ["studentId", "status"],
    where: { class: { sectionId }, ...(studentIds && { studentId: { in: studentIds } }) },
    _count: { _all: true },
  });
  const map = new Map<string, Tally>();
  for (const r of rows) {
    const t = map.get(r.studentId) ?? empty();
    add(t, r.status, r._count._all);
    map.set(r.studentId, t);
  }
  return map;
}

async function staffSection(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  if (!teaches(actor, section) && !canManage(actor, section)) {
    throw new HttpError(403, "Only this section's teachers can see everyone's attendance");
  }
  return section;
}

async function findClass(sectionId: string, classId: string) {
  const c = await prisma.classSession.findFirst({ where: { id: classId, sectionId } });
  if (!c) throw new HttpError(404, "Class not found");
  return c;
}

const studentSelect = { id: true, name: true, universityId: true, email: true } as const;

// ---- One class (ATT-01) ---------------------------------------------------------------

/** The roster for one class, with each student's mark if attendance was taken. */
export async function classAttendance(actor: User, sectionId: string, classId: string) {
  await staffSection(actor, sectionId);
  const c = await findClass(sectionId, classId);
  const [enrolled, marks] = await Promise.all([
    prisma.enrollment.findMany({
      where: { sectionId },
      include: { student: { select: studentSelect } },
      orderBy: [{ student: { universityId: "asc" } }, { student: { name: "asc" } }],
    }),
    prisma.attendance.findMany({ where: { classId }, include: { markedBy: { select: { id: true, name: true } } } }),
  ]);
  const byStudent = new Map(marks.map((m) => [m.studentId, m]));
  const latest = marks.reduce<(typeof marks)[number] | null>((l, m) => (!l || m.markedAt > l.markedAt ? m : l), null);
  return {
    class: { id: c.id, startsAt: c.startsAt, topic: c.topic, status: c.status },
    taken: marks.length > 0,
    markedAt: latest?.markedAt ?? null,
    markedBy: latest?.markedBy ?? null,
    students: enrolled.map((e) => ({ student: e.student, status: byStudent.get(e.studentId)?.status ?? null })),
  };
}

/** Saves the marks for one class, replacing earlier ones, and warns about attendance that fell too low (ATT-04). */
export async function takeAttendance(actor: User, sectionId: string, classId: string, { records }: TakeAttendance) {
  const section = await teachingSection(actor, sectionId);
  const c = await findClass(sectionId, classId);
  if (c.status === "CANCELLED") throw new HttpError(409, "This class was cancelled");
  if (c.startsAt.getTime() - EARLY_MS > Date.now()) throw new HttpError(409, "This class hasn't started yet");

  const enrolled = (await prisma.enrollment.findMany({ where: { sectionId }, select: { studentId: true } })).map(
    (e) => e.studentId,
  );
  const given = new Set(records.map((r) => r.studentId));
  if (given.size !== records.length) throw new HttpError(400, "A student is listed twice");
  if (given.size !== enrolled.length || !enrolled.every((id) => given.has(id))) {
    throw new HttpError(400, "Mark every enrolled student, and only them. Reload the list and try again");
  }

  const before = await tallies(sectionId, enrolled);
  await prisma.$transaction([
    prisma.attendance.deleteMany({ where: { classId } }),
    prisma.attendance.createMany({
      data: records.map((r) => ({ classId, studentId: r.studentId, status: r.status, markedById: actor.id })),
    }),
  ]);
  const after = await tallies(sectionId, enrolled);

  // Warn once, as a student crosses below the line; again only if they recover and fall again.
  const fell = enrolled.filter((id) => isLow(after.get(id) ?? empty()) && !isLow(before.get(id) ?? empty()));
  if (fell.length) {
    const label = sectionLabel(section);
    const link = `/sections/${sectionId}`;
    for (const id of fell) {
      const t = after.get(id)!;
      await notify([id], {
        type: "LOW_ATTENDANCE",
        title: `Your attendance in ${label} is ${t.percentage}%`,
        body: `You attended ${t.present + t.late} of ${t.taken} classes. At least ${LOW_ATTENDANCE_PERCENT}% is required.`,
        link,
      });
    }
    const names = await prisma.user.findMany({ where: { id: { in: fell } }, select: { id: true, name: true } });
    await notify(
      section.teachers.map((t) => t.teacherId),
      {
        type: "LOW_ATTENDANCE",
        title: `Low attendance in ${label}: ${fell.length} student${fell.length === 1 ? "" : "s"}`,
        body:
          names.map((n) => `${n.name} (${after.get(n.id)!.percentage}%)`).join(", ") +
          ` fell below ${LOW_ATTENDANCE_PERCENT}% after the class on ${formatDhaka(c.startsAt)}.`,
        link,
      },
    );
  }
  return classAttendance(actor, sectionId, classId);
}

// ---- A section (ATT-03) ------------------------------------------------------------------

/**
 * Staff: every student's tally and each taken class's counts.
 * A student: their own tally and their mark in each taken class.
 */
export async function sectionAttendance(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  const isStudent = actor.role === "STUDENT";
  if (!isStudent && !teaches(actor, section) && !canManage(actor, section)) {
    throw new HttpError(403, "Not allowed");
  }
  const taken = await prisma.classSession.findMany({
    where: { sectionId, attendance: { some: {} } },
    include: isStudent ? { attendance: { where: { studentId: actor.id } } } : { attendance: { select: { status: true } } },
    orderBy: { startsAt: "desc" },
  });
  const settings = { threshold: LOW_ATTENDANCE_PERCENT, minClasses: MIN_CLASSES_FOR_WARNING };

  if (isStudent) {
    const mine = (await tallies(sectionId, [actor.id])).get(actor.id) ?? empty();
    return {
      ...settings,
      classesTaken: taken.length,
      mine: { ...mine, low: isLow(mine) },
      classes: taken.map((c) => ({
        id: c.id,
        startsAt: c.startsAt,
        topic: c.topic,
        status: c.attendance[0]?.status ?? null, // null: enrolled after this class
      })),
    };
  }

  const [enrolled, all] = await Promise.all([
    prisma.enrollment.findMany({
      where: { sectionId },
      include: { student: { select: studentSelect } },
      orderBy: [{ student: { universityId: "asc" } }, { student: { name: "asc" } }],
    }),
    tallies(sectionId),
  ]);
  return {
    ...settings,
    classesTaken: taken.length,
    students: enrolled.map((e) => {
      const t = all.get(e.studentId) ?? empty();
      return { student: e.student, ...t, low: isLow(t) };
    }),
    classes: taken.map((c) => {
      const t = empty();
      for (const a of c.attendance) add(t, a.status);
      return { id: c.id, startsAt: c.startsAt, topic: c.topic, present: t.present, late: t.late, absent: t.absent };
    }),
  };
}

/** A student's attendance in each current-semester section (for the dashboard). */
export async function myAttendance(actor: User) {
  if (actor.role !== "STUDENT") return { sections: [] };
  const current = await currentSemester();
  if (!current) return { sections: [] };
  const sections = await prisma.section.findMany({
    where: { semesterId: current.id, enrollments: { some: { studentId: actor.id } } },
    select: { id: true, name: true, course: { select: { code: true, title: true } } },
    orderBy: { course: { code: "asc" } },
  });
  const result = [];
  for (const s of sections) {
    const t = (await tallies(s.id, [actor.id])).get(actor.id) ?? empty();
    result.push({
      section: { id: s.id, name: s.name, courseCode: s.course.code, courseTitle: s.course.title },
      ...t,
      low: isLow(t),
    });
  }
  return { threshold: LOW_ATTENDANCE_PERCENT, sections: result };
}

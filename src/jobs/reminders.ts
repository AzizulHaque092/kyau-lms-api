import { logger } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { assignmentLink } from "../modules/assignments/assignments.service";
import { formatDhaka, notify, sectionLabel } from "../modules/notifications/notify";
import { finalizeExpired } from "../modules/quizzes/quizzes.service";

const MINUTE = 60_000;
/** Students who haven't submitted hear about a deadline this long before it. */
export const DUE_SOON_MS = 24 * 60 * MINUTE;
/** LIVE-07: a class reminder this long before the start. */
export const CLASS_SOON_MS = 15 * MINUTE;

const sectionSelect = { name: true, course: { select: { code: true } } } as const;

/**
 * Sends the reminders that are due at `now`. Safe to run as often as you like, and on several
 * servers at once: each reminder has a dedupeKey, so it goes out once per student. The key
 * includes the time, so moving a deadline or a class brings a fresh reminder.
 */
export async function sendReminders(now = new Date()) {
  const assignments = await prisma.assignment.findMany({
    where: { dueAt: { gt: now, lte: new Date(now.getTime() + DUE_SOON_MS) } },
    include: { section: { select: sectionSelect } },
  });
  for (const a of assignments) {
    const waiting = await prisma.enrollment.findMany({
      where: { sectionId: a.sectionId, student: { submissions: { none: { assignmentId: a.id } } } },
      select: { studentId: true },
    });
    await notify(
      waiting.map((e) => e.studentId),
      {
        type: "ASSIGNMENT_DUE",
        title: `Due soon: ${a.title}`,
        body: `${sectionLabel(a.section)}: due ${formatDhaka(a.dueAt)} (Dhaka time). You haven't submitted yet.`,
        link: assignmentLink(a),
        dedupeKey: `due:${a.id}:${a.dueAt.toISOString()}`,
      },
    );
  }

  const classes = await prisma.classSession.findMany({
    where: { status: { not: "CANCELLED" }, startsAt: { gt: now, lte: new Date(now.getTime() + CLASS_SOON_MS) } },
    include: { section: { select: { ...sectionSelect, enrollments: { select: { studentId: true } } } } },
  });
  for (const c of classes) {
    const minutes = Math.max(1, Math.round((c.startsAt.getTime() - now.getTime()) / MINUTE));
    await notify(
      c.section.enrollments.map((e) => e.studentId),
      {
        type: "CLASS_STARTING",
        title: `${sectionLabel(c.section)} starts in ${minutes} minute${minutes === 1 ? "" : "s"}`,
        body:
          `${formatDhaka(c.startsAt)}, ` +
          (c.mode === "ONLINE" ? "online: join from the LMS." : c.room ? `in ${c.room}.` : "in person.") +
          (c.topic ? ` Topic: ${c.topic}.` : ""),
        link: `/sections/${c.sectionId}`,
        dedupeKey: `class-starting:${c.id}:${c.startsAt.toISOString()}`,
      },
    );
  }
}

/** Runs sendReminders every minute in this process. Returns a function that stops it. */
export function startReminders(everyMs = MINUTE) {
  let running = false;
  const tick = async () => {
    if (running) return; // a slow run isn't overlapped by the next
    running = true;
    try {
      await sendReminders();
      // QUIZ-05: attempts whose timer ran out while the student was away are submitted.
      await finalizeExpired();
    } catch (err) {
      logger.error(err, "reminders failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

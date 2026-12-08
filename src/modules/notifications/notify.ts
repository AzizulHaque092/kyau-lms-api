import type { NotificationType } from "../../generated/prisma/client";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";

export type NewNotification = {
  type: NotificationType;
  title: string;
  body?: string | null;
  /** A path in the web app, e.g. /sections/<id>/assignments/<id>. */
  link?: string | null;
  /** Sent at most once per user with this key. */
  dedupeKey?: string;
};

/** Notifies these users in the app. Never throws: a failed notification must not undo the change that caused it. */
export async function notify(userIds: string[], n: NewNotification) {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return;
  try {
    await prisma.notification.createMany({
      data: ids.map((userId) => ({
        userId,
        type: n.type,
        title: n.title,
        body: n.body ?? null,
        link: n.link ?? null,
        dedupeKey: n.dedupeKey ?? null,
      })),
      // A repeated dedupeKey for a user is skipped.
      skipDuplicates: true,
    });
  } catch (err) {
    logger.error(err, "could not create notifications");
  }
}

// ---- Wording ---------------------------------------------------------------------

const dhakaTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dhaka",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/** "Fri, 15 Jan, 10:00 am" in Dhaka time (NFR-12). */
export const formatDhaka = (at: Date) => dhakaTime.format(at);

/** "CSE-311 A" */
export const sectionLabel = (s: { name: string; course: { code: string } }) => `${s.course.code} ${s.name}`;

/** Students enrolled in a section. */
export const enrolledStudents = async (sectionId: string) =>
  (await prisma.enrollment.findMany({ where: { sectionId }, select: { studentId: true } })).map((e) => e.studentId);

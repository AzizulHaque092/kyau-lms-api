import type { ClassSession, Prisma, User } from "../../generated/prisma/client";
import { addDays, dhakaDay, dhakaInstant } from "../../lib/dhaka";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { enrolledStudents, formatDhaka, notify, sectionLabel } from "../notifications/notify";
import { prisma } from "../../lib/prisma";
import * as zoom from "../../lib/zoom";
import { scope, visibleSection } from "../academic/sections.service";
import type { CreateClass, UpdateClass } from "./content.schema";
import { teachingSection } from "./materials.service";

const MINUTE = 60_000;

export const classInclude = {
  section: {
    select: {
      id: true,
      name: true,
      course: { select: { code: true, title: true } },
      teachers: { select: { teacher: { select: { id: true, name: true } } }, orderBy: { teacher: { name: "asc" } } },
    },
  },
  materials: {
    select: { id: true, title: true, kind: true, releaseAt: true, url: true, fileName: true },
    orderBy: { createdAt: "asc" },
  },
  _count: { select: { attendance: true } },
} as const satisfies Prisma.ClassSessionInclude;
type Row = Prisma.ClassSessionGetPayload<{ include: typeof classInclude }>;

export const endsAt = (c: Pick<ClassSession, "startsAt" | "durationMinutes">) =>
  new Date(c.startsAt.getTime() + c.durationMinutes * MINUTE);

/** SCHEDULED, LIVE (between start and end), ENDED or CANCELLED: worked out from the time. */
function status(c: ClassSession, now: Date) {
  if (c.status === "CANCELLED") return "CANCELLED" as const;
  if (now >= endsAt(c)) return "ENDED" as const;
  if (now >= c.startsAt) return "LIVE" as const;
  return "SCHEDULED" as const;
}

export function classView(c: Row, actor: User, now = new Date()) {
  const teachers = c.section.teachers.map((t) => t.teacher);
  const isTeacher = teachers.some((t) => t.id === actor.id);
  const cancelled = c.status === "CANCELLED";
  return {
    id: c.id,
    topic: c.topic,
    startsAt: c.startsAt,
    endsAt: endsAt(c),
    durationMinutes: c.durationMinutes,
    // Set when a teacher moved the class: where it was before.
    originalStartsAt: c.originalStartsAt,
    mode: c.mode,
    room: c.room,
    status: status(c, now),
    joinUrl: cancelled ? null : c.joinUrl,
    // Opens the Zoom meeting as host: only for the section's teachers.
    startUrl: isTeacher && !cancelled ? c.startUrl : null,
    onZoom: !!c.zoomMeetingId,
    /** Added by a teacher, not from the weekly routine. */
    extra: !c.routineSlotId && !c.slotDate,
    section: { id: c.section.id, name: c.section.name, courseCode: c.section.course.code, courseTitle: c.section.course.title },
    teachers,
    // ATT-01: whether the teacher has taken attendance for this class.
    attendanceTaken: c._count.attendance > 0,
    // Students see only released materials (CONT-04).
    materials: c.materials
      .filter((m) => actor.role !== "STUDENT" || !m.releaseAt || m.releaseAt <= now)
      .map(({ id, title, kind, url, fileName }) => ({ id, title, kind, url, fileName })),
  };
}

// ---- Reading -----------------------------------------------------------------

/** Every class of a section, in time order. */
export async function listClasses(actor: User, sectionId: string) {
  await visibleSection(actor, sectionId);
  const rows = await prisma.classSession.findMany({
    where: { sectionId },
    include: classInclude,
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    take: 1000,
  });
  const now = new Date();
  return { classes: rows.map((c) => classView(c, actor, now)), zoomEnabled: zoom.isZoomConfigured() };
}

/**
 * The caller's classes, cancelled ones included, on `days` Dhaka days from `from` (default today):
 * a teacher's are those of the sections they teach, a student's those they are enrolled in.
 */
export async function schedule(actor: User, { from, days }: { from?: string; days: number }) {
  const now = new Date();
  const first = from ?? dhakaDay(now);
  const rows = await prisma.classSession.findMany({
    where: {
      startsAt: { gte: dhakaInstant(first), lt: dhakaInstant(addDays(first, days)) },
      section: scope(actor),
    },
    include: classInclude,
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    take: 2000,
  });
  return { from: first, days, today: dhakaDay(now), classes: rows.map((c) => classView(c, actor, now)) };
}

// ---- Writing (the section's teachers only) -----------------------------------

const notFound = () => new HttpError(404, "Class not found");

function assertFuture(startsAt: Date) {
  // A little slack for a form filled in just before the hour.
  if (startsAt.getTime() < Date.now() - 5 * MINUTE) throw new HttpError(400, "Choose a time that hasn't passed");
}

type SectionLabel = { name: string; course: { code: string } };
const meetingTopic = (section: SectionLabel, topic: string | null | undefined) =>
  `${section.course.code} ${section.name}: ${topic || "Class"}`;

const needLink = () =>
  new HttpError(400, "Paste the meeting link for an online class (Zoom isn't connected to the LMS yet)");

/** An extra class, e.g. a make-up class at a time that suits the teacher. */
export async function addClass(actor: User, sectionId: string, data: CreateClass) {
  const section = await teachingSection(actor, sectionId);
  assertFuture(data.startsAt);

  let place: { room?: string | null; joinUrl?: string; zoomMeetingId?: string; startUrl?: string };
  if (data.mode === "IN_PERSON") {
    if (data.joinUrl) throw new HttpError(400, "An in-person class has no meeting link");
    place = { room: data.room };
  } else if (data.room) {
    throw new HttpError(400, "Only an in-person class has a room");
  } else if (data.joinUrl) {
    place = { joinUrl: data.joinUrl };
  } else if (zoom.isZoomConfigured()) {
    place = await zoom.createMeeting({
      topic: meetingTopic(section, data.topic),
      startsAt: data.startsAt,
      durationMinutes: data.durationMinutes,
    });
  } else {
    throw needLink();
  }

  try {
    const row = await prisma.classSession.create({
      data: {
        sectionId,
        createdById: actor.id,
        topic: data.topic,
        mode: data.mode,
        startsAt: data.startsAt,
        durationMinutes: data.durationMinutes,
        customized: true,
        ...place,
      },
      include: classInclude,
    });
    return { class: classView(row, actor) };
  } catch (err) {
    // Don't leave a meeting on Zoom that the LMS doesn't know about.
    if (place.zoomMeetingId) await zoom.deleteMeeting(place.zoomMeetingId).catch((e) => logger.error(e));
    throw err;
  }
}

/** `reschedule`: a new time is being set, which may also bring back a cancelled class. */
async function editableClass(actor: User, sectionId: string, id: string, reschedule = false) {
  const section = await teachingSection(actor, sectionId);
  const row = await prisma.classSession.findFirst({ where: { id, sectionId } });
  if (!row) throw notFound();
  if (row.status === "CANCELLED") {
    if (!reschedule) throw new HttpError(409, "This class was cancelled. Pick a new date and time to hold it again");
  } else if (endsAt(row) <= new Date()) {
    throw new HttpError(409, "This class is over");
  }
  return { section, row };
}

/**
 * Postpone or move a class, switch it between online and in person, set its topic, or
 * create its Zoom meeting. Changes to a Zoom meeting are sent to Zoom.
 */
export async function updateClass(actor: User, sectionId: string, id: string, data: UpdateClass) {
  const { section, row } = await editableClass(actor, sectionId, id, !!data.startsAt);
  const { createZoom, ...fields } = data;
  if (fields.startsAt) assertFuture(fields.startsAt);
  // Rescheduling a cancelled class holds it again at the new time.
  const restoring = row.status === "CANCELLED";

  const mode = fields.mode ?? row.mode;
  const switching = mode !== row.mode;
  const next = { ...row, ...fields };
  const change: Prisma.ClassSessionUpdateInput = { ...fields, customized: true, ...(restoring && { status: "SCHEDULED" }) };
  if (fields.startsAt && fields.startsAt.getTime() !== row.startsAt.getTime() && !row.originalStartsAt) {
    change.originalStartsAt = row.startsAt;
  }
  const meeting = { topic: meetingTopic(section, next.topic), startsAt: next.startsAt, durationMinutes: next.durationMinutes };
  let created: string | null = null;

  if (mode === "IN_PERSON") {
    if (fields.joinUrl || createZoom) throw new HttpError(400, "An in-person class has no meeting link");
    if (switching) {
      if (row.zoomMeetingId) await zoom.deleteMeeting(row.zoomMeetingId);
      Object.assign(change, { joinUrl: null, startUrl: null, zoomMeetingId: null });
    }
  } else {
    if (fields.room) throw new HttpError(400, "Only an in-person class has a room");
    if (switching) change.room = null;
    if (fields.joinUrl && row.zoomMeetingId) {
      throw new HttpError(400, "The LMS created this Zoom meeting; its link can't be replaced");
    }
    const hasLink = !!(fields.joinUrl ?? (switching ? null : row.joinUrl));
    // A cancelled online class lost its Zoom meeting: make a new one if Zoom is connected,
    // otherwise the teacher adds a link later.
    if (!hasLink && (createZoom || switching || (restoring && zoom.isZoomConfigured()))) {
      if (!zoom.isZoomConfigured()) throw needLink();
      const z = await zoom.createMeeting(meeting);
      Object.assign(change, z);
      created = z.zoomMeetingId;
    } else if (createZoom) {
      throw new HttpError(400, "This class already has a meeting link");
    } else if (row.zoomMeetingId && (fields.topic !== undefined || fields.startsAt || fields.durationMinutes)) {
      await zoom.updateMeeting(row.zoomMeetingId, meeting);
    }
  }

  try {
    const updated = await prisma.classSession.update({ where: { id }, data: change, include: classInclude });
    await notifyClassChange(section, row, updated, restoring);
    return { class: classView(updated, actor) };
  } catch (err) {
    if (created) await zoom.deleteMeeting(created).catch((e) => logger.error(e));
    throw err;
  }
}

/** Kept, marked cancelled, so students see what happened. */
export async function cancelClass(actor: User, sectionId: string, id: string) {
  const { section, row } = await editableClass(actor, sectionId, id);
  if (row.zoomMeetingId) await zoom.deleteMeeting(row.zoomMeetingId);
  const updated = await prisma.classSession.update({
    where: { id },
    // A pasted link is kept for if the class is rescheduled; a deleted Zoom meeting's isn't.
    data: {
      status: "CANCELLED",
      customized: true,
      ...(row.zoomMeetingId && { joinUrl: null, startUrl: null, zoomMeetingId: null }),
    },
    include: classInclude,
  });
  await notify(await enrolledStudents(row.sectionId), {
    type: "CLASS_CANCELLED",
    title: `Class cancelled: ${sectionLabel(section)}`,
    body: `The class on ${formatDhaka(row.startsAt)}${row.topic ? ` (${row.topic})` : ""} won't take place.`,
    link: `/sections/${row.sectionId}`,
  });
  return { class: classView(updated, actor) };
}

type Place = Pick<ClassSession, "startsAt" | "durationMinutes" | "mode" | "room" | "joinUrl" | "topic" | "sectionId">;
const where = (c: Place) => (c.mode === "ONLINE" ? "online" : c.room ? `in ${c.room}` : "in person");

/** Tells the students when a class moves, comes back, or changes room or mode. A topic change alone doesn't. */
async function notifyClassChange(section: SectionLabel, before: Place, after: Place, restored: boolean) {
  const moved =
    before.startsAt.getTime() !== after.startsAt.getTime() || before.durationMinutes !== after.durationMinutes;
  const placeChanged = before.mode !== after.mode || before.room !== after.room || before.joinUrl !== after.joinUrl;
  if (!restored && !moved && !placeChanged) return;
  const label = sectionLabel(section);
  await notify(await enrolledStudents(after.sectionId), {
    type: "CLASS_CHANGED",
    title: restored ? `Class rescheduled: ${label}` : moved ? `Class moved: ${label}` : `Class changed: ${label}`,
    body:
      (moved && !restored ? `Moved from ${formatDhaka(before.startsAt)}. ` : "") +
      `Now ${formatDhaka(after.startsAt)}, ${after.durationMinutes} minutes, ${where(after)}.`,
    link: `/sections/${after.sectionId}`,
  });
}

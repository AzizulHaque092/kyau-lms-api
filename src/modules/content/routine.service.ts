import type { Prisma, RoutineSlot, Semester, User } from "../../generated/prisma/client";
import { addDays, addMinutes, DAY_NAMES, dateColumn, dhakaDay, dhakaInstant, toMinutes, weekday } from "../../lib/dhaka";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { currentSemester } from "../academic/academic.common";
import { manageableSection, scope, visibleSection } from "../academic/sections.service";
import type { CreateSlot, UpdateSlot } from "./content.schema";

// The weekly routine (class timetable) of a section. Set by the Super Admin, the department's
// admin or Head (canManage, like assigning teachers); read by everyone who sees the section.
// Each slot becomes one class per week, from today (or the semester's start) to its end.

const slotInclude = {
  section: {
    select: {
      id: true,
      name: true,
      semesterId: true,
      course: { select: { code: true, title: true } },
      teachers: { select: { teacher: { select: { id: true, name: true } } }, orderBy: { teacher: { name: "asc" } } },
    },
  },
} as const satisfies Prisma.RoutineSlotInclude;
type SlotRow = Prisma.RoutineSlotGetPayload<{ include: typeof slotInclude }>;

function slotView(s: SlotRow) {
  return {
    id: s.id,
    dayOfWeek: s.dayOfWeek,
    startTime: s.startTime,
    endTime: addMinutes(s.startTime, s.durationMinutes),
    durationMinutes: s.durationMinutes,
    mode: s.mode,
    room: s.room,
    joinUrl: s.joinUrl,
    section: { id: s.section.id, name: s.section.name, courseCode: s.section.course.code, courseTitle: s.section.course.title },
    teachers: s.section.teachers.map((t) => t.teacher),
  };
}

const byTime = (a: { dayOfWeek: number; startTime: string }, b: { dayOfWeek: number; startTime: string }) =>
  a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime);

// ---- Reading -----------------------------------------------------------------

export async function sectionRoutine(actor: User, sectionId: string) {
  await visibleSection(actor, sectionId);
  const rows = await prisma.routineSlot.findMany({ where: { sectionId }, include: slotInclude });
  return { slots: rows.map(slotView).sort(byTime) };
}

/** The current semester's routine across every section the caller can see. */
export async function myRoutine(actor: User) {
  const semester = await currentSemester();
  if (!semester) return { semester: null, slots: [] };
  const rows = await prisma.routineSlot.findMany({
    where: { section: { AND: [scope(actor), { semesterId: semester.id }] } },
    include: slotInclude,
    take: 2000,
  });
  return { semester: { id: semester.id, name: semester.name }, slots: rows.map(slotView).sort(byTime) };
}

// ---- Clashes -----------------------------------------------------------------

type SlotTime = Pick<RoutineSlot, "dayOfWeek" | "startTime" | "durationMinutes" | "mode" | "room">;
const overlaps = (a: SlotTime, b: SlotTime) => {
  if (a.dayOfWeek !== b.dayOfWeek) return false;
  const [a1, b1] = [toMinutes(a.startTime), toMinutes(b.startTime)];
  return a1 < b1 + b.durationMinutes && b1 < a1 + a.durationMinutes;
};
const sameRoom = (a: SlotTime, b: SlotTime) =>
  a.mode === "IN_PERSON" && b.mode === "IN_PERSON" && !!a.room && !!b.room &&
  a.room.trim().toLowerCase() === b.room.trim().toLowerCase();

/**
 * Refuses a slot that puts one of the section's teachers, or a room, in two places at once
 * in the same semester. (Students' clashes are left to the department.)
 */
async function assertNoClash(sectionId: string, semesterId: string, slot: SlotTime, ignoreId?: string) {
  const [teacherRows, others] = await Promise.all([
    prisma.sectionTeacher.findMany({ where: { sectionId }, select: { teacherId: true } }),
    prisma.routineSlot.findMany({
      where: { id: { not: ignoreId }, dayOfWeek: slot.dayOfWeek, section: { semesterId } },
      include: slotInclude,
    }),
  ]);
  const teacherIds = new Set(teacherRows.map((t) => t.teacherId));
  for (const other of others) {
    if (!overlaps(slot, other)) continue;
    const label = `${other.section.course.code} ${other.section.name} (${DAY_NAMES[other.dayOfWeek]} ${other.startTime}–${addMinutes(other.startTime, other.durationMinutes)})`;
    if (other.sectionId === sectionId) throw new HttpError(409, `Overlaps this section's class on ${label}`);
    const teacher = other.section.teachers.find((t) => teacherIds.has(t.teacher.id));
    if (teacher) throw new HttpError(409, `${teacher.teacher.name} already teaches ${label} at that time`);
    if (sameRoom(slot, other)) throw new HttpError(409, `${other.room} is taken by ${label}`);
  }
}

// ---- Classes from the routine --------------------------------------------------

/**
 * Brings the slot's future classes in line with it. Classes a teacher changed, or attached
 * materials to, are kept as they are; the rest are replaced.
 */
async function syncClasses(slot: RoutineSlot, semester: Semester) {
  const now = new Date();
  await prisma.classSession.deleteMany({
    where: { routineSlotId: slot.id, customized: false, startsAt: { gt: now }, materials: { none: {} } },
  });
  const kept = await prisma.classSession.findMany({ where: { routineSlotId: slot.id }, select: { slotDate: true } });
  const taken = new Set(kept.map((c) => dateColumn(c.slotDate!)));

  const today = dhakaDay(now);
  const start = dateColumn(semester.startDate);
  const end = dateColumn(semester.endDate);
  const data: Prisma.ClassSessionCreateManyInput[] = [];
  for (let day = start > today ? start : today; day <= end; day = addDays(day, 1)) {
    if (weekday(day) !== slot.dayOfWeek || taken.has(day)) continue;
    const startsAt = dhakaInstant(day, slot.startTime);
    if (startsAt <= now) continue;
    data.push({
      sectionId: slot.sectionId,
      routineSlotId: slot.id,
      slotDate: new Date(`${day}T00:00:00Z`),
      startsAt,
      durationMinutes: slot.durationMinutes,
      mode: slot.mode,
      room: slot.mode === "IN_PERSON" ? slot.room : null,
      joinUrl: slot.mode === "ONLINE" ? slot.joinUrl : null,
    });
  }
  await prisma.classSession.createMany({ data, skipDuplicates: true });
  return data.length;
}

// ---- Writing -----------------------------------------------------------------

function placeFields(slot: { mode: "ONLINE" | "IN_PERSON"; room?: string | null; joinUrl?: string | null }) {
  if (slot.mode === "IN_PERSON" && slot.joinUrl) throw new HttpError(400, "An in-person class has no meeting link");
  if (slot.mode === "ONLINE" && slot.room) throw new HttpError(400, "Only an in-person class has a room");
  return slot.mode === "IN_PERSON" ? { room: slot.room ?? null, joinUrl: null } : { room: null, joinUrl: slot.joinUrl ?? null };
}

export async function addSlot(actor: User, sectionId: string, data: CreateSlot) {
  const section = await manageableSection(actor, sectionId);
  const fields = { ...data, ...placeFields(data) };
  await assertNoClash(sectionId, section.semesterId, fields);
  const slot = await prisma.routineSlot.create({ data: { ...fields, sectionId } });
  const classesCreated = await syncClasses(slot, section.semester);
  const row = await prisma.routineSlot.findUniqueOrThrow({ where: { id: slot.id }, include: slotInclude });
  return { slot: slotView(row), classesCreated };
}

async function ownSlot(actor: User, sectionId: string, id: string) {
  const section = await manageableSection(actor, sectionId);
  const slot = await prisma.routineSlot.findFirst({ where: { id, sectionId } });
  if (!slot) throw new HttpError(404, "Routine slot not found");
  return { section, slot };
}

export async function updateSlot(actor: User, sectionId: string, id: string, data: UpdateSlot) {
  const { section, slot } = await ownSlot(actor, sectionId, id);
  const merged = { ...slot, ...data };
  const fields = { ...data, ...placeFields(merged) };
  await assertNoClash(sectionId, section.semesterId, { ...merged, ...fields }, id);
  const updated = await prisma.routineSlot.update({ where: { id }, data: fields });
  const classesCreated = await syncClasses(updated, section.semester);
  const row = await prisma.routineSlot.findUniqueOrThrow({ where: { id }, include: slotInclude });
  return { slot: slotView(row), classesCreated };
}

/** Removes the slot and its future classes, except those a teacher changed or attached materials to. */
export async function deleteSlot(actor: User, sectionId: string, id: string) {
  await ownSlot(actor, sectionId, id);
  await prisma.classSession.deleteMany({
    where: { routineSlotId: id, customized: false, startsAt: { gt: new Date() }, materials: { none: {} } },
  });
  // Past and kept classes stay; their slot link is cleared (SET NULL), their slotDate kept.
  await prisma.routineSlot.delete({ where: { id } });
}

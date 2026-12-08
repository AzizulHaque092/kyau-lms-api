import { randomUUID } from "node:crypto";
import type { Prisma, User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { deleteFile, readStoredFile, saveFile } from "../../lib/storage";
import { assertWritable, currentSemester } from "../academic/academic.common";
import { canManage, scope, teaches, visibleSection } from "../academic/sections.service";
import { acceptedFileName } from "../content/materials.service";
import { enrolledStudents, formatDhaka, notify, sectionLabel } from "../notifications/notify";
import type { CreateAssignment, Grade, SubmitFields, UpdateAssignment } from "./assignments.schema";

export const MAX_SUBMISSION_FILES = 5;

type UploadedFile = { buffer: Buffer; originalname: string };

// ---- Who may do what -----------------------------------------------------------
// Read the assignment: anyone who sees the section (students: enrolled ones only).
// Create, edit, grade, release: only the section's own teachers, and not in a past semester.
// Submit: enrolled students. See submissions: the section's teachers and its department's admins and Head;
// a student sees only their own, and their marks only once released (ASGN-05).

const notFound = () => new HttpError(404, "Assignment not found");

/** Where the web app shows an assignment. */
export const assignmentLink = (a: { id: string; sectionId: string }) => `/sections/${a.sectionId}/assignments/${a.id}`;

async function teachingSection(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  if (!teaches(actor, section)) throw new HttpError(403, "Only this section's teachers can do that");
  await assertWritable(section.semester);
  return section;
}

async function findAssignment(sectionId: string, id: string) {
  const assignment = await prisma.assignment.findFirst({ where: { id, sectionId } });
  if (!assignment) throw notFound();
  return assignment;
}

/** Staff who may read every submission of the section. */
async function reviewableSection(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  if (!teaches(actor, section) && !canManage(actor, section)) {
    throw new HttpError(403, "Only this section's teachers can see submissions");
  }
  return section;
}

// ---- Views ---------------------------------------------------------------------

const fileView = (f: { id: string; fileName: string; fileSize: number }) => ({ id: f.id, name: f.fileName, size: f.fileSize });

const assignmentInclude = {
  author: { select: { id: true, name: true } },
  attachments: { orderBy: { createdAt: "asc" } },
} as const satisfies Prisma.AssignmentInclude;
type AssignmentRow = Prisma.AssignmentGetPayload<{ include: typeof assignmentInclude }>;

function assignmentView(a: AssignmentRow, now = new Date()) {
  return {
    id: a.id,
    sectionId: a.sectionId,
    title: a.title,
    instructions: a.instructions,
    totalMarks: Number(a.totalMarks),
    dueAt: a.dueAt,
    allowLate: a.allowLate,
    // Students can still submit (late ones only when allowed).
    isOpen: now <= a.dueAt || a.allowLate,
    gradesReleased: a.releasedAt !== null,
    releasedAt: a.releasedAt,
    attachments: a.attachments.map(fileView),
    author: a.author,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

const submissionInclude = {
  files: { orderBy: { createdAt: "asc" } },
  gradedBy: { select: { id: true, name: true } },
} as const satisfies Prisma.SubmissionInclude;
type SubmissionRow = Prisma.SubmissionGetPayload<{ include: typeof submissionInclude }>;

/** showGrade: false hides marks and feedback from a student until the teacher releases them. */
function submissionView(s: SubmissionRow, showGrade: boolean) {
  return {
    id: s.id,
    text: s.text,
    files: s.files.map(fileView),
    submittedAt: s.submittedAt,
    isLate: s.isLate,
    isGraded: s.gradedAt !== null,
    marks: showGrade && s.marks !== null ? Number(s.marks) : null,
    feedback: showGrade ? s.feedback : null,
    gradedAt: showGrade ? s.gradedAt : null,
    gradedBy: showGrade ? s.gradedBy : null,
  };
}

// ---- Assignments (ASGN-01) -------------------------------------------------------

export async function listAssignments(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  const rows = await prisma.assignment.findMany({
    where: { sectionId },
    include: assignmentInclude,
    orderBy: [{ dueAt: "desc" }, { id: "asc" }],
  });
  const now = new Date();

  if (actor.role === "STUDENT") {
    const mine = await prisma.submission.findMany({
      where: { studentId: actor.id, assignmentId: { in: rows.map((a) => a.id) } },
      include: submissionInclude,
    });
    const byAssignment = new Map(mine.map((s) => [s.assignmentId, s]));
    return {
      assignments: rows.map((a) => {
        const s = byAssignment.get(a.id);
        return { ...assignmentView(a, now), mySubmission: s ? submissionView(s, a.releasedAt !== null) : null };
      }),
    };
  }

  const counts = await prisma.submission.groupBy({
    by: ["assignmentId"],
    where: { assignmentId: { in: rows.map((a) => a.id) } },
    _count: { _all: true, gradedAt: true },
  });
  const byAssignment = new Map(counts.map((c) => [c.assignmentId, c._count]));
  return {
    assignments: rows.map((a) => ({
      ...assignmentView(a, now),
      stats: {
        students: section._count.enrollments,
        submitted: byAssignment.get(a.id)?._all ?? 0,
        graded: byAssignment.get(a.id)?.gradedAt ?? 0,
      },
    })),
  };
}

export async function getAssignment(actor: User, sectionId: string, id: string) {
  await visibleSection(actor, sectionId);
  const row = await prisma.assignment.findFirst({ where: { id, sectionId }, include: assignmentInclude });
  if (!row) throw notFound();
  if (actor.role !== "STUDENT") return { assignment: assignmentView(row) };

  const mine = await prisma.submission.findUnique({
    where: { assignmentId_studentId: { assignmentId: id, studentId: actor.id } },
    include: submissionInclude,
  });
  return {
    assignment: { ...assignmentView(row), mySubmission: mine ? submissionView(mine, row.releasedAt !== null) : null },
  };
}

export async function createAssignment(actor: User, sectionId: string, data: CreateAssignment) {
  const section = await teachingSection(actor, sectionId);
  const row = await prisma.assignment.create({
    data: { ...data, sectionId, authorId: actor.id },
    include: assignmentInclude,
  });
  await notify(await enrolledStudents(sectionId), {
    type: "ASSIGNMENT_POSTED",
    title: `New assignment in ${sectionLabel(section)}: ${row.title}`,
    body: `Due ${formatDhaka(row.dueAt)} (Dhaka time). ${Number(row.totalMarks)} marks.`,
    link: assignmentLink(row),
    dedupeKey: `assignment-posted:${row.id}`,
  });
  return { assignment: assignmentView(row) };
}

export async function updateAssignment(actor: User, sectionId: string, id: string, data: UpdateAssignment) {
  await teachingSection(actor, sectionId);
  await findAssignment(sectionId, id);
  if (data.totalMarks !== undefined) {
    const above = await prisma.submission.count({ where: { assignmentId: id, marks: { gt: data.totalMarks } } });
    if (above) throw new HttpError(409, "Some submissions already have more marks than that. Change their marks first");
  }
  const row = await prisma.assignment.update({ where: { id }, data, include: assignmentInclude });
  return { assignment: assignmentView(row) };
}

/** Only while nobody has submitted: a submitted assignment holds students' work and marks. */
export async function deleteAssignment(actor: User, sectionId: string, id: string) {
  await teachingSection(actor, sectionId);
  await findAssignment(sectionId, id);
  const submitted = await prisma.submission.count({ where: { assignmentId: id } });
  if (submitted) throw new HttpError(409, "Students have already submitted. Edit the assignment instead");
  const files = await prisma.assignmentFile.findMany({ where: { assignmentId: id }, select: { fileKey: true } });
  await prisma.assignment.delete({ where: { id } });
  await Promise.all(files.map((f) => discard(f.fileKey)));
}

// ---- Attachments -------------------------------------------------------------------

export async function addAttachment(actor: User, sectionId: string, id: string, file: UploadedFile | undefined) {
  await teachingSection(actor, sectionId);
  await findAssignment(sectionId, id);
  if (!file) throw new HttpError(400, 'Attach the file in a field named "file"');
  const fileName = acceptedFileName(file);
  const fileKey = `assignments/${randomUUID()}`;
  await saveFile(fileKey, file.buffer);
  try {
    await prisma.assignmentFile.create({ data: { assignmentId: id, fileKey, fileName, fileSize: file.buffer.length } });
  } catch (err) {
    await discard(fileKey);
    throw err;
  }
  return getAssignment(actor, sectionId, id);
}

export async function deleteAttachment(actor: User, sectionId: string, id: string, fileId: string) {
  await teachingSection(actor, sectionId);
  await findAssignment(sectionId, id);
  const file = await prisma.assignmentFile.findFirst({ where: { id: fileId, assignmentId: id } });
  if (!file) throw new HttpError(404, "File not found");
  await prisma.assignmentFile.delete({ where: { id: fileId } });
  await discard(file.fileKey);
}

export async function downloadAttachment(actor: User, sectionId: string, id: string, fileId: string) {
  await visibleSection(actor, sectionId);
  const file = await prisma.assignmentFile.findFirst({ where: { id: fileId, assignment: { id, sectionId } } });
  if (!file) throw new HttpError(404, "File not found");
  return { data: await readFile(file.fileKey), fileName: file.fileName };
}

// ---- Submitting (ASGN-02, ASGN-03) ---------------------------------------------------

/** Submits, or replaces an earlier submission's text and files, while the assignment is open. */
export async function submit(actor: User, sectionId: string, id: string, fields: SubmitFields, files: UploadedFile[]) {
  if (actor.role !== "STUDENT") throw new HttpError(403, "Only students submit assignments");
  const section = await visibleSection(actor, sectionId); // students see only sections they're enrolled in
  await assertWritable(section.semester);
  const assignment = await findAssignment(sectionId, id);

  const now = new Date();
  const isLate = now > assignment.dueAt;
  if (isLate && !assignment.allowLate) throw new HttpError(409, "The deadline has passed");
  if (!fields.text && files.length === 0) throw new HttpError(400, "Add a file or write your answer");
  if (files.length > MAX_SUBMISSION_FILES) throw new HttpError(400, `Attach at most ${MAX_SUBMISSION_FILES} files`);
  const names = files.map(acceptedFileName);

  const key = { assignmentId_studentId: { assignmentId: id, studentId: actor.id } };
  const earlier = await prisma.submission.findUnique({ where: key, include: { files: true } });
  if (earlier?.gradedAt) throw new HttpError(409, "Your submission has been graded and can't be changed");

  const saved = files.map((f, i) => ({ fileKey: `submissions/${randomUUID()}`, fileName: names[i], fileSize: f.buffer.length }));
  try {
    for (const [i, f] of saved.entries()) await saveFile(f.fileKey, files[i].buffer);
    const row = await prisma.$transaction(async (tx) => {
      const s = await tx.submission.upsert({
        where: key,
        create: { assignmentId: id, studentId: actor.id, text: fields.text, submittedAt: now, isLate },
        update: { text: fields.text, submittedAt: now, isLate },
      });
      // A grade could have been given between the check above and now.
      if (s.gradedAt) throw new HttpError(409, "Your submission has been graded and can't be changed");
      await tx.submissionFile.deleteMany({ where: { submissionId: s.id } });
      await tx.submissionFile.createMany({ data: saved.map((f) => ({ ...f, submissionId: s.id })) });
      return tx.submission.findUniqueOrThrow({ where: { id: s.id }, include: submissionInclude });
    });
    await Promise.all((earlier?.files ?? []).map((f) => discard(f.fileKey)));
    return { submission: submissionView(row, false) };
  } catch (err) {
    await Promise.all(saved.map((f) => discard(f.fileKey)));
    throw err;
  }
}

// ---- Reviewing and grading (ASGN-04, ASGN-05) ---------------------------------------------

/** Every enrolled student with their submission, or null if they haven't submitted. */
export async function listSubmissions(actor: User, sectionId: string, id: string) {
  await reviewableSection(actor, sectionId);
  const assignment = await findAssignment(sectionId, id);
  const [enrolled, submissions] = await Promise.all([
    prisma.enrollment.findMany({
      where: { sectionId },
      include: { student: { select: { id: true, name: true, universityId: true, email: true } } },
      orderBy: [{ student: { universityId: "asc" } }, { student: { name: "asc" } }],
    }),
    prisma.submission.findMany({ where: { assignmentId: id }, include: submissionInclude }),
  ]);
  const byStudent = new Map(submissions.map((s) => [s.studentId, s]));
  const rows = enrolled.map((e) => {
    const s = byStudent.get(e.studentId);
    byStudent.delete(e.studentId);
    return { student: e.student, submission: s ? submissionView(s, true) : null };
  });
  // Work from students who have since left the section is kept, and still shown.
  const former = await prisma.user.findMany({
    where: { id: { in: [...byStudent.keys()] } },
    select: { id: true, name: true, universityId: true, email: true },
  });
  for (const student of former) {
    rows.push({ student, submission: submissionView(byStudent.get(student.id)!, true) });
  }
  return { totalMarks: Number(assignment.totalMarks), gradesReleased: assignment.releasedAt !== null, students: rows };
}

export async function downloadSubmissionFile(actor: User, sectionId: string, id: string, fileId: string) {
  const section = await visibleSection(actor, sectionId);
  const file = await prisma.submissionFile.findFirst({
    where: { id: fileId, submission: { assignment: { id, sectionId } } },
    include: { submission: { select: { studentId: true } } },
  });
  const allowed = file && (file.submission.studentId === actor.id || teaches(actor, section) || canManage(actor, section));
  if (!allowed) throw new HttpError(404, "File not found");
  return { data: await readFile(file.fileKey), fileName: file.fileName };
}

export async function grade(actor: User, sectionId: string, id: string, submissionId: string, data: Grade) {
  const section = await teachingSection(actor, sectionId);
  const assignment = await findAssignment(sectionId, id);
  if (data.marks > Number(assignment.totalMarks)) {
    throw new HttpError(400, `Marks can be at most ${Number(assignment.totalMarks)}`);
  }
  const found = await prisma.submission.count({ where: { id: submissionId, assignmentId: id } });
  if (!found) throw new HttpError(404, "Submission not found");
  const row = await prisma.submission.update({
    where: { id: submissionId },
    data: { marks: data.marks, feedback: data.feedback, gradedAt: new Date(), gradedById: actor.id },
    include: submissionInclude,
  });
  // Once grades are out, each new or changed grade reaches its student at once.
  if (assignment.releasedAt) {
    await notify([row.studentId], {
      type: "GRADE_RELEASED",
      title: `Your grade for ${assignment.title} was updated`,
      body: `${sectionLabel(section)}: ${data.marks} / ${Number(assignment.totalMarks)}.`,
      link: assignmentLink(assignment),
    });
  }
  return { submission: submissionView(row, true) };
}

/** Students see their marks and feedback from now on; later grades show as soon as they're given. */
export async function releaseGrades(actor: User, sectionId: string, id: string) {
  const section = await teachingSection(actor, sectionId);
  const assignment = await findAssignment(sectionId, id);
  // Only the first release changes anything, so two clicks can't notify twice.
  const { count } = await prisma.assignment.updateMany({ where: { id, releasedAt: null }, data: { releasedAt: new Date() } });
  if (count) {
    const graded = await prisma.submission.findMany({
      where: { assignmentId: id, gradedAt: { not: null } },
      select: { studentId: true, marks: true },
    });
    // Each student's own marks are in the message, so one notify call per student.
    for (const g of graded) {
      await notify([g.studentId], {
        type: "GRADE_RELEASED",
        title: `Grade released: ${assignment.title}`,
        body: `${sectionLabel(section)}: you got ${Number(g.marks)} / ${Number(assignment.totalMarks)}.`,
        link: assignmentLink(assignment),
        dedupeKey: `grade-released:${id}`,
      });
    }
  }
  return getAssignment(actor, sectionId, id);
}

// ---- The caller's assignments across sections ---------------------------------------------

/**
 * Current-semester assignments due from a week ago on, soonest first: for a student with their own
 * submission, for staff with how many submissions are waiting to be graded.
 */
export async function myAssignments(actor: User) {
  const current = await currentSemester();
  if (!current) return { assignments: [] };
  const since = new Date(Date.now() - 7 * 24 * 3600_000);
  const rows = await prisma.assignment.findMany({
    where: { dueAt: { gte: since }, section: { AND: [scope(actor), { semesterId: current.id }] } },
    include: {
      ...assignmentInclude,
      section: { select: { id: true, name: true, course: { select: { code: true, title: true } } } },
    },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: 100,
  });
  const ids = rows.map((a) => a.id);
  const sectionOf = (a: (typeof rows)[number]) => ({
    id: a.section.id,
    name: a.section.name,
    courseCode: a.section.course.code,
    courseTitle: a.section.course.title,
  });

  if (actor.role === "STUDENT") {
    const mine = await prisma.submission.findMany({
      where: { studentId: actor.id, assignmentId: { in: ids } },
      include: submissionInclude,
    });
    const byAssignment = new Map(mine.map((s) => [s.assignmentId, s]));
    return {
      assignments: rows.map((a) => {
        const s = byAssignment.get(a.id);
        return {
          ...assignmentView(a),
          section: sectionOf(a),
          mySubmission: s ? submissionView(s, a.releasedAt !== null) : null,
        };
      }),
    };
  }

  const waiting = await prisma.submission.groupBy({
    by: ["assignmentId"],
    where: { assignmentId: { in: ids }, gradedAt: null },
    _count: { _all: true },
  });
  const toGrade = new Map(waiting.map((w) => [w.assignmentId, w._count._all]));
  return {
    assignments: rows.map((a) => ({ ...assignmentView(a), section: sectionOf(a), toGrade: toGrade.get(a.id) ?? 0 })),
  };
}

// ---- Files ---------------------------------------------------------------------------

async function readFile(key: string) {
  const data = await readStoredFile(key).catch(() => null);
  if (!data) throw new HttpError(404, "The file is missing. Ask for it to be uploaded again");
  return data;
}

// A failed cleanup only leaves an unused file, so it must not fail the request.
const discard = (key: string) =>
  deleteFile(key).catch((err) => logger.error(err, "could not delete assignment file"));

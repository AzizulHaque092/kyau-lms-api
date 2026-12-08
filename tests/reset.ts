import { prisma } from "../src/lib/prisma";

/** Empties every table that tests write to, children first. */
export async function resetDatabase() {
  await prisma.notification.deleteMany();
  await prisma.attendance.deleteMany();
  await prisma.quizAttempt.deleteMany();
  await prisma.quiz.deleteMany();
  await prisma.submission.deleteMany();
  await prisma.assignment.deleteMany();
  await prisma.material.deleteMany();
  await prisma.classSession.deleteMany();
  await prisma.routineSlot.deleteMany();
  await prisma.enrollment.deleteMany();
  await prisma.section.deleteMany();
  await prisma.course.deleteMany();
  await prisma.program.deleteMany();
  await prisma.semester.deleteMany();
  await prisma.user.deleteMany();
  await prisma.department.deleteMany();
  await prisma.faculty.deleteMany();
}

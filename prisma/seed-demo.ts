// Demo data for trying the app: departments, an account for every role, courses, sections,
// enrollments, a weekly routine with its classes, some materials, and coursework: past classes
// with attendance, assignments (one graded, one open) and quizzes (one closed, one open now).
// Run after `npm run db:seed`. Safe to run again: it only adds what is missing.
//
//   npm run db:seed:demo
//
// Every demo account uses SEED_DEMO_PASSWORD (default below). Never run it on real data.
import type { Role, Semester, User } from "../src/generated/prisma/client";
import { isProduction } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/password";
import { generateEnrollmentCode } from "../src/modules/academic/academic.common";
import { createSlotSchema, uploadFieldsSchema } from "../src/modules/content/content.schema";
import { uploadFile } from "../src/modules/content/materials.service";
import { addSlot } from "../src/modules/content/routine.service";
import { addDays, dhakaDay, dhakaInstant, weekday } from "../src/lib/dhaka";
import { createAssignmentSchema } from "../src/modules/assignments/assignments.schema";
import { createAssignment, releaseGrades, submit } from "../src/modules/assignments/assignments.service";
import { takeAttendance } from "../src/modules/attendance/attendance.service";
import { createQuizSchema, gradeAnswerSchema, questionSchema } from "../src/modules/quizzes/quizzes.schema";
import { addQuestion, createQuiz, finalize, gradeAnswer, publishQuiz } from "../src/modules/quizzes/quizzes.service";

const PASSWORD = process.env.SEED_DEMO_PASSWORD || "Demo@12345";

type CourseSpec = { code: string; title: string; credits: number; sections: string[] };
type DeptSpec = { code: string; name: string; program: string; head: string; admin: string; teachers: string[]; courses: CourseSpec[] };

const DEPARTMENTS: DeptSpec[] = [
  {
    code: "CSE",
    name: "Computer Science and Engineering",
    program: "B.Sc. in Computer Science and Engineering",
    admin: "Farhana Akter",
    head: "Dr. Mahbubur Rahman",
    teachers: ["Tanvir Hasan", "Nusrat Jahan", "Rafiqul Islam"],
    courses: [
      { code: "CSE-101", title: "Structured Programming", credits: 3, sections: ["A", "B"] },
      { code: "CSE-201", title: "Data Structures", credits: 3, sections: ["A"] },
      { code: "CSE-311", title: "Database Systems", credits: 3, sections: ["A"] },
    ],
  },
  {
    code: "EEE",
    name: "Electrical and Electronic Engineering",
    program: "B.Sc. in Electrical and Electronic Engineering",
    admin: "Shamima Nasrin",
    head: "Dr. Abdul Karim",
    teachers: ["Sabbir Ahmed", "Mitu Chowdhury", "Kamrul Hasan"],
    courses: [
      { code: "EEE-101", title: "Electrical Circuits I", credits: 3, sections: ["A"] },
      { code: "EEE-201", title: "Electronics I", credits: 3, sections: ["A"] },
      { code: "EEE-305", title: "Power Systems", credits: 3, sections: ["A"] },
    ],
  },
  {
    code: "BBA",
    name: "Business Administration",
    program: "Bachelor of Business Administration",
    admin: "Rehana Parvin",
    head: "Dr. Selina Haque",
    teachers: ["Arif Mahmud", "Sadia Islam", "Imran Hossain"],
    courses: [
      { code: "BBA-101", title: "Principles of Management", credits: 3, sections: ["A"] },
      { code: "BBA-201", title: "Financial Accounting", credits: 3, sections: ["A"] },
      { code: "BBA-301", title: "Marketing Management", credits: 3, sections: ["A"] },
    ],
  },
];

const STUDENT_NAMES = [
  "Ayesha Siddiqua", "Rakib Hossain", "Sumaiya Akter", "Mehedi Hasan",
  "Tasnim Rahman", "Shakib Khan", "Jannatul Ferdous", "Nafis Ahmed",
];

const slug = (name: string) => name.toLowerCase().replace(/^dr\.\s*/, "").replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");

let passwordHash: string;
const created: { role: Role; email: string; universityId: string | null; note?: string }[] = [];

async function user(data: { name: string; email: string; role: Role; departmentId?: string; universityId?: string; status?: "ACTIVE" | "INACTIVE"; mustChangePassword?: boolean }) {
  const row = await prisma.user.upsert({
    where: { email: data.email },
    update: {},
    create: { ...data, passwordHash },
  });
  const note = data.status === "INACTIVE" ? "inactive: cannot sign in" : data.mustChangePassword ? "must change password at sign-in" : undefined;
  created.push({ role: row.role, email: row.email, universityId: row.universityId, note });
  return row;
}

async function currentSemester() {
  const existing = await prisma.semester.findUnique({ where: { current: true } });
  if (existing) return existing;
  return prisma.semester.upsert({
    where: { name: "Fall 2026" },
    update: { current: true },
    create: { name: "Fall 2026", startDate: new Date("2026-09-01"), endDate: new Date("2027-01-31"), current: true },
  });
}

async function main() {
  if (isProduction) throw new Error("Refusing to add demo accounts with NODE_ENV=production");
  passwordHash = await hashPassword(PASSWORD);

  const superAdmin = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", status: "ACTIVE" } });
  if (!superAdmin) throw new Error("Run `npm run db:seed` first to create the Super Admin");
  const semester = await currentSemester();

  // Past semester, to try the read-only rules.
  await prisma.semester.upsert({
    where: { name: "Spring 2026" },
    update: {},
    create: { name: "Spring 2026", startDate: new Date("2026-01-15"), endDate: new Date("2026-06-30") },
  });

  for (const [d, spec] of DEPARTMENTS.entries()) {
    const dept = await prisma.department.upsert({
      where: { code: spec.code },
      update: {},
      create: { code: spec.code, name: spec.name },
    });
    const program = await prisma.program.upsert({
      where: { name: spec.program },
      update: {},
      create: { name: spec.program, departmentId: dept.id },
    });
    const lower = spec.code.toLowerCase();

    await user({ name: spec.admin, email: `admin.${lower}@kyau.local`, role: "ADMIN", departmentId: dept.id });
    await user({ name: spec.head, email: `head.${lower}@kyau.local`, role: "DEPT_HEAD", departmentId: dept.id, universityId: `E-${spec.code}-001` });

    const teachers: User[] = [];
    for (const [i, name] of spec.teachers.entries()) {
      teachers.push(await user({
        name, email: `${slug(name)}@kyau.local`, role: "TEACHER", departmentId: dept.id,
        universityId: `E-${spec.code}-${String(i + 2).padStart(3, "0")}`,
      }));
    }

    const students: User[] = [];
    for (const [i, name] of STUDENT_NAMES.entries()) {
      const id = `${spec.code}-2401${String(i + 1).padStart(2, "0")}`; // e.g. CSE-240101
      students.push(await user({
        name, email: `${id.toLowerCase()}@student.kyau.local`, role: "STUDENT", departmentId: dept.id, universityId: id,
        mustChangePassword: d === 0 && i === 6,
      }));
    }
    // One deactivated account, to try the sign-in refusal.
    await user({
      name: "Inactive Student", email: `inactive.${lower}@student.kyau.local`, role: "STUDENT",
      departmentId: dept.id, universityId: `${spec.code}-239999`, status: "INACTIVE",
    });

    let n = 0; // the section's number within the department: picks its teacher and time
    for (const [c, courseSpec] of spec.courses.entries()) {
      const course = await prisma.course.upsert({
        where: { code: courseSpec.code },
        update: {},
        create: { code: courseSpec.code, title: courseSpec.title, credits: courseSpec.credits, programId: program.id },
      });

      for (const [s, sectionName] of courseSpec.sections.entries()) {
        const teacher = teachers[n % teachers.length];
        const section = await prisma.section.upsert({
          where: { courseId_semesterId_name: { courseId: course.id, semesterId: semester.id, name: sectionName } },
          update: {},
          create: { courseId: course.id, semesterId: semester.id, name: sectionName, enrollmentCode: generateEnrollmentCode() },
        });
        await prisma.sectionTeacher.upsert({
          where: { sectionId_teacherId: { sectionId: section.id, teacherId: teacher.id } },
          update: {},
          create: { sectionId: section.id, teacherId: teacher.id },
        });

        // Two sections split the students; one section takes them all. Student 8 stays
        // unenrolled everywhere, to try joining with an enrollment code.
        const pool = students.slice(0, 7);
        const members = courseSpec.sections.length > 1 ? pool.filter((_, i) => i % courseSpec.sections.length === s) : pool;
        await prisma.enrollment.createMany({
          data: members.map((st) => ({ sectionId: section.id, studentId: st.id })),
          skipDuplicates: true,
        });

        // Weekly routine: two classes a week. Departments use different rooms and course slots
        // different times, so nothing clashes.
        if (!(await prisma.routineSlot.count({ where: { sectionId: section.id } }))) {
          const startTime = ["09:00", "11:00", "14:00", "16:00"][n % 4];
          const days = [[0, 2], [1, 3], [0, 2], [1, 3]][n % 4];
          for (const [k, dayOfWeek] of days.entries()) {
            const online = c === 2 && k === 1; // one online class a week in the third course
            await addSlot(superAdmin, section.id, createSlotSchema.parse({
              dayOfWeek, startTime, durationMinutes: 90,
              mode: online ? "ONLINE" : "IN_PERSON",
              room: online ? undefined : `${spec.code} ${301 + n}`,
              joinUrl: online ? "https://zoom.us/j/1234567890" : undefined,
            }));
          }
        }

        // Materials: a released syllabus file (stored in the database), a link, and one held back.
        if (!(await prisma.material.count({ where: { sectionId: section.id } }))) {
          const syllabus = `${courseSpec.code}: ${courseSpec.title}\nSection ${sectionName}, ${semester.name}\nTeacher: ${teacher.name}\n\nWeeks 1-4: Foundations\nWeeks 5-8: Core topics\nWeeks 9-12: Projects\n`;
          await uploadFile(teacher, section.id, uploadFieldsSchema.parse({ title: "Course syllabus" }), {
            buffer: Buffer.from(syllabus), originalname: `${courseSpec.code}-syllabus.txt`,
          });
          await prisma.material.createMany({
            data: [
              { sectionId: section.id, authorId: teacher.id, kind: "LINK", title: "Reading list", url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(courseSpec.title.replace(/ I$/, "").replace(/ /g, "_")) },
              { sectionId: section.id, authorId: teacher.id, kind: "LINK", title: "Midterm practice set (released later)", url: "https://example.com/practice", releaseAt: new Date("2027-01-10T03:00:00Z") },
            ],
          });
        }
        await coursework({ sectionId: section.id, semester, teacher, students: members, dept: spec.code, n });
        n++;
      }
    }
  }

  const sections = await prisma.section.findMany({
    where: { semesterId: semester.id },
    include: { course: { select: { code: true } } },
    orderBy: [{ course: { code: "asc" } }, { name: "asc" }],
  });

  console.log(`\nDemo data ready in ${semester.name}. Every demo account's password: ${PASSWORD}\n`);
  console.log(`SUPER_ADMIN  ${superAdmin.email} (password from SEED_ADMIN_PASSWORD)`);
  for (const u of created) {
    console.log(`${u.role.padEnd(12)} ${u.email.padEnd(38)} ${(u.universityId ?? "").padEnd(12)} ${u.note ?? ""}`);
  }
  console.log("\nEnrollment codes:");
  for (const s of sections) console.log(`  ${s.course.code} ${s.name}  ${s.enrollmentCode}`);
}

// ---- Coursework --------------------------------------------------------------------

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const at = (msFromNow: number) => new Date(Date.now() + msFromNow);
const iso = (msFromNow: number) => at(msFromNow).toISOString();

type QuestionSpec = { type: "MCQ"; text: string; options: string[]; correctIndex: number; marks: number }
  | { type: "TRUE_FALSE"; text: string; correctIndex: 0 | 1; marks: number }
  | { type: "SHORT_ANSWER"; text: string; modelAnswer: string; marks: number };

const QUESTIONS: Record<string, QuestionSpec[]> = {
  CSE: [
    { type: "MCQ", text: "Which data structure works first in, first out?", options: ["Stack", "Queue", "Tree", "Graph"], correctIndex: 1, marks: 2 },
    { type: "MCQ", text: "What is the time complexity of binary search?", options: ["O(n)", "O(log n)", "O(n log n)", "O(1)"], correctIndex: 1, marks: 2 },
    { type: "TRUE_FALSE", text: "A primary key column can contain NULL values.", correctIndex: 1, marks: 1 },
    { type: "SHORT_ANSWER", text: "Explain the difference between a compiler and an interpreter.", modelAnswer: "A compiler translates the whole program before running it; an interpreter translates and runs it line by line.", marks: 5 },
  ],
  EEE: [
    { type: "MCQ", text: "What is the unit of electrical resistance?", options: ["Volt", "Ampere", "Ohm", "Watt"], correctIndex: 2, marks: 2 },
    { type: "MCQ", text: "Ohm's law states that V equals…", options: ["I / R", "I × R", "R / I", "I + R"], correctIndex: 1, marks: 2 },
    { type: "TRUE_FALSE", text: "Resistors in series share the same current.", correctIndex: 0, marks: 1 },
    { type: "SHORT_ANSWER", text: "State Kirchhoff's current law.", modelAnswer: "The currents entering a node add up to the currents leaving it.", marks: 5 },
  ],
  BBA: [
    { type: "MCQ", text: "Which is NOT one of the four functions of management?", options: ["Planning", "Organizing", "Selling", "Controlling"], correctIndex: 2, marks: 2 },
    { type: "MCQ", text: "Assets equal liabilities plus…", options: ["Revenue", "Equity", "Expenses", "Cash"], correctIndex: 1, marks: 2 },
    { type: "TRUE_FALSE", text: "The marketing mix is also called the 4 Ps.", correctIndex: 0, marks: 1 },
    { type: "SHORT_ANSWER", text: "What is a SWOT analysis used for?", modelAnswer: "To assess an organisation's strengths, weaknesses, opportunities and threats when planning.", marks: 5 },
  ],
};

/**
 * One section's coursework, written as the teacher and students would have produced it, through
 * the same services the API uses (so notifications and grades come out as in real use).
 * Skipped for a section that already has any.
 */
async function coursework({ sectionId, semester, teacher, students, dept, n }: {
  sectionId: string; semester: Semester; teacher: User; students: User[]; dept: string; n: number;
}) {
  if (await prisma.assignment.count({ where: { sectionId } })) return;

  // -- Past classes from the routine (the routine itself only adds future ones), and their attendance.
  const slots = await prisma.routineSlot.findMany({ where: { sectionId } });
  const today = dhakaDay(new Date());
  const past = [];
  for (let back = 21; back >= 1; back--) {
    const day = addDays(today, -back);
    for (const slot of slots) {
      const startsAt = dhakaInstant(day, slot.startTime);
      if (weekday(day) !== slot.dayOfWeek || startsAt < semester.startDate) continue;
      past.push({
        sectionId, routineSlotId: slot.id, slotDate: new Date(`${day}T00:00:00Z`), startsAt,
        durationMinutes: slot.durationMinutes, mode: slot.mode, room: slot.room, joinUrl: slot.joinUrl,
      });
    }
  }
  await prisma.classSession.createMany({ data: past, skipDuplicates: true });
  const held = await prisma.classSession.findMany({
    where: { sectionId, status: { not: "CANCELLED" }, startsAt: { lt: new Date() } },
    orderBy: { startsAt: "asc" },
  });
  for (const [k, c] of held.entries()) {
    await takeAttendance(teacher, sectionId, c.id, {
      records: students.map((st, i) => ({
        studentId: st.id,
        // Mostly present; one student often late, one often absent (below 75%: warned).
        status: i === students.length - 1 && k % 2 === 0 ? "ABSENT" : i === 2 && k % 3 === 1 ? "LATE" : (i + k + n) % 9 === 0 ? "ABSENT" : "PRESENT",
      })),
    });
  }

  // -- Assignment 1: due last week, submitted, graded and released.
  const first = await prisma.assignment.create({
    data: {
      sectionId, authorId: teacher.id, title: "Assignment 1: Problem set", totalMarks: 20, allowLate: true,
      instructions: "Solve all the problems from chapter 2. Show your working.", dueAt: at(-6 * DAY),
    },
  });
  for (const [i, st] of students.entries()) {
    if (i === students.length - 1) continue; // one student never submitted
    const late = i === 4;
    await prisma.submission.create({
      data: {
        assignmentId: first.id, studentId: st.id, isLate: late,
        submittedAt: at(late ? -5 * DAY : -7 * DAY - i * HOUR),
        text: `${st.name}'s answers to the chapter 2 problem set.`,
        marks: 12 + ((i * 3 + n) % 8), feedback: i % 2 ? "Good work. Check problem 4 again." : "Clear and well explained.",
        gradedAt: at(-3 * DAY), gradedById: teacher.id,
      },
    });
  }
  await releaseGrades(teacher, sectionId, first.id);

  // -- Assignment 2: open now, two students have already submitted.
  const second = (await createAssignment(teacher, sectionId, createAssignmentSchema.parse({
    title: "Assignment 2: Case study", totalMarks: 20, dueAt: iso(5 * DAY),
    instructions: "Write a two-page case study on a topic from weeks 3 and 4.",
  }))).assignment;
  for (const st of students.slice(0, 2)) {
    await submit(st, sectionId, second.id, { text: `${st.name}'s case study draft.` }, []);
  }

  // -- Class test 1: closed last week, everyone but one took it, short answers graded.
  const test = (await createQuiz(teacher, sectionId, createQuizSchema.parse({
    title: "Class test 1", startsAt: iso(-8 * DAY), endsAt: iso(-7 * DAY), timeLimitMinutes: 15,
    instructions: "Answer every question. You have 15 minutes.",
  }))).quiz;
  for (const q of QUESTIONS[dept]) await addQuestion(teacher, sectionId, test.id, questionSchema.parse(q));
  await prisma.quiz.update({ where: { id: test.id }, data: { publishedAt: at(-9 * DAY) } });
  const questions = await prisma.quizQuestion.findMany({ where: { quizId: test.id }, orderBy: { position: "asc" } });
  for (const [i, st] of students.entries()) {
    if (i === students.length - 1) continue;
    const started = at(-8 * DAY + i * HOUR);
    const attempt = await prisma.quizAttempt.create({
      data: {
        quizId: test.id, studentId: st.id, number: 1, startedAt: started, deadline: new Date(started.getTime() + 15 * 60_000),
        questionOrder: questions.map((q) => q.id), optionOrder: Object.fromEntries(questions.map((q) => [q.id, q.options.map((_, j) => j)])),
      },
    });
    await prisma.quizAnswer.createMany({
      data: questions.map((q, j) => q.type === "SHORT_ANSWER"
        ? { attemptId: attempt.id, questionId: q.id, text: `${st.name.split(" ")[0]}'s answer: ${q.modelAnswer}` }
        // Most answers right; each student misses a different one.
        : { attemptId: attempt.id, questionId: q.id, choice: (i + j) % 4 === 3 ? (q.correctIndex! + 1) % q.options.length : q.correctIndex }),
    });
    await finalize(attempt.id, false);
    await prisma.quizAttempt.update({ where: { id: attempt.id }, data: { submittedAt: new Date(started.getTime() + 12 * 60_000) } });
    const short = questions.find((q) => q.type === "SHORT_ANSWER")!;
    await gradeAnswer(teacher, sectionId, test.id, attempt.id, short.id, gradeAnswerSchema.parse({
      marks: 2 + ((i + n) % 4), feedback: "Good, but give an example.",
    }));
  }

  // -- Quiz 2: open for the next week, for a student to take during the demo.
  const open = (await createQuiz(teacher, sectionId, createQuizSchema.parse({
    title: "Quiz 2", startsAt: iso(-HOUR), endsAt: iso(7 * DAY), timeLimitMinutes: 10, attemptsAllowed: 2,
    instructions: "Two attempts allowed; the better one counts.",
  }))).quiz;
  for (const q of QUESTIONS[dept]) await addQuestion(teacher, sectionId, open.id, questionSchema.parse(q));
  await publishQuiz(teacher, sectionId, open.id);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

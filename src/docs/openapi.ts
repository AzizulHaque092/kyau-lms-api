import { extendZodWithOpenApi, OpenAPIRegistry, OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { z, type ZodObject } from "zod";
import * as schema from "../modules/auth/auth.schema";
import * as academic from "../modules/academic/academic.schema";
import * as attendance from "../modules/attendance/attendance.schema";
import * as assignments from "../modules/assignments/assignments.schema";
import * as content from "../modules/content/content.schema";
import * as notifications from "../modules/notifications/notifications.schema";
import * as quizzes from "../modules/quizzes/quizzes.schema";
import * as users from "../modules/users/users.schema";

extendZodWithOpenApi(z);

export function openApiDocument() {
  const registry = new OpenAPIRegistry();
  const add = (method: "get" | "post" | "patch", path: string, summary: string, status: number, body?: ZodObject) =>
    registry.registerPath({
      method,
      path: `/api/v1/auth${path}`,
      summary,
      tags: ["Auth"],
      request: body ? { body: { content: { "application/json": { schema: body } } } } : undefined,
      responses: { [status]: { description: "Success" } },
    });

  add("get", "/csrf-token", "Get a CSRF token (send it as x-csrf-token on POST and PATCH)", 200);
  add("post", "/login", "Log in with email or university ID", 200, schema.loginSchema);
  add("post", "/refresh", "Renew the access token", 204);
  add("post", "/logout", "Log out", 204);
  add("post", "/forgot-password", "Email a password reset link", 202, schema.forgotPasswordSchema);
  add("post", "/reset-password", "Set a new password with a reset token", 204, schema.resetPasswordSchema);
  add("get", "/me", "Current user", 200);
  add("patch", "/me", "Update own phone number", 200, schema.updateProfileSchema);
  add("post", "/change-password", "Change own password", 204, schema.changePasswordSchema);

  const photo = (method: "get" | "put" | "delete", path: string, summary: string, status: number) =>
    registry.registerPath({
      method,
      path: `/api/v1/auth${path}`,
      summary,
      tags: ["Auth"],
      request:
        method === "put"
          ? {
              body: {
                content: {
                  "multipart/form-data": { schema: z.object({ photo: z.string().openapi({ format: "binary" }) }) },
                },
              },
            }
          : method === "get"
            ? { params: z.object({ userId: z.string() }) }
            : undefined,
      responses: { [status]: { description: "Success" } },
    });
  photo("put", "/me/photo", "Upload own photo (JPEG, PNG or WebP, max 2 MB)", 200);
  photo("delete", "/me/photo", "Remove own photo", 204);
  photo("get", "/photos/{userId}", "A user's photo (signed-in users only)", 200);

  const id = z.object({ id: z.string() });
  const json = (body: z.ZodType) => ({ content: { "application/json": { schema: body } } });
  const userRoute = (
    method: "get" | "post" | "patch",
    path: string,
    summary: string,
    status: number,
    request?: Parameters<typeof registry.registerPath>[0]["request"],
  ) =>
    registry.registerPath({
      method,
      path: `/api/v1/users${path}`,
      summary,
      tags: ["Users (Super Admin: all; Department Admin: own department)"],
      request,
      responses: { [status]: { description: "Success" } },
    });

  userRoute("get", "", "List and search users", 200, { query: users.listUsersSchema });
  userRoute("post", "", "Create a user; returns { user, temporaryPassword } (shown once)", 201, {
    body: json(users.createUserSchema),
  });
  userRoute("post", "/{id}/temporary-password", "Issue a new temporary password; signs the user out", 200, {
    params: id,
  });
  userRoute("post", "/import", "Bulk-import users; returns each user's temporary password once", 201, {
    body: {
      content: {
        "multipart/form-data": { schema: z.object({ file: z.string().openapi({ format: "binary" }) }) },
      },
    },
  });
  userRoute("get", "/{id}", "One user", 200, { params: id });
  userRoute("patch", "/{id}", "Edit, deactivate or reactivate a user", 200, {
    params: id,
    body: json(users.updateUserSchema),
  });

  type Method = "get" | "post" | "patch" | "put" | "delete";
  const route = (tag: string, method: Method, path: string, summary: string, status: number, options: {
    body?: z.ZodType;
    query?: ZodObject;
  } = {}) =>
    registry.registerPath({
      method,
      path: `/api/v1${path}`,
      summary,
      tags: [tag],
      request: {
        params: path.includes("{")
          ? z.object(Object.fromEntries([...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, z.string()])))
          : undefined,
        query: options.query,
        body: options.body ? json(options.body) : undefined,
      },
      responses: { [status]: { description: "Success" } },
    });

  const catalogue = "Academic structure (read: everyone; faculties, departments and semesters: Super Admin; programs and courses: also Department Admin, own department)";
  for (const [path, name, create, update, query] of [
    ["/faculties", "faculty", academic.createFacultySchema, academic.updateFacultySchema, undefined],
    ["/departments", "department", academic.createDepartmentSchema, academic.updateDepartmentSchema, undefined],
    ["/programs", "program", academic.createProgramSchema, academic.updateProgramSchema, academic.listProgramsSchema],
    ["/semesters", "semester", academic.createSemesterSchema, academic.updateSemesterSchema, undefined],
    ["/courses", "course", academic.createCourseSchema, academic.updateCourseSchema, academic.listCoursesSchema],
  ] as const) {
    route(catalogue, "get", path, `List ${name}s`, 200, { query });
    route(catalogue, "post", path, `Create a ${name}`, 201, { body: create });
    route(catalogue, "patch", `${path}/{id}`, `Edit a ${name}`, 200, { body: update });
    route(catalogue, "delete", `${path}/{id}`, `Delete a ${name} that nothing uses`, 204);
  }
  route(catalogue, "get", "/setup/kyau", "KYAU's faculties, departments and programs, each marked if it exists (Super Admin)", 200);
  route(catalogue, "post", "/setup/kyau", "Create the chosen KYAU departments with their faculties and programs; optionally test accounts (Super Admin)", 201, {
    body: academic.generateKyauSchema,
  });
  route(catalogue, "post", "/semesters/{id}/make-current", "Make this the only current semester; earlier ones become read-only", 200);

  const sections = "Sections and enrollment";
  route(sections, "get", "/sections", "Sections the caller may see (Super Admin: all; Department Admin and Head: own dept.; teacher: own; student: enrolled)", 200, {
    query: academic.listSectionsSchema,
  });
  route(sections, "post", "/sections", "Create a section (Super Admin, Department Admin)", 201, { body: academic.createSectionSchema });
  route(sections, "post", "/sections/join", "Join a section with its enrollment code (student)", 201, { body: academic.joinSchema });
  route(sections, "get", "/sections/{id}", "One section", 200);
  route(sections, "patch", "/sections/{id}", "Rename a section (Super Admin, Department Admin)", 200, { body: academic.updateSectionSchema });
  route(sections, "delete", "/sections/{id}", "Delete a section with no students (Super Admin, Department Admin)", 204);
  route(sections, "post", "/sections/{id}/enrollment-code", "Replace the enrollment code (admins, Head)", 200);
  route(sections, "put", "/sections/{id}/teachers", "Set the section's teachers (admins, Head)", 200, { body: academic.setTeachersSchema });
  route(sections, "get", "/sections/{id}/students", "Roster (admins, Head, the section's teachers)", 200);
  route(sections, "post", "/sections/{id}/enroll", "Enroll by university ID or email, all or nothing (admins, Head, the section's teachers)", 200, {
    body: academic.enrollSchema,
  });
  route(sections, "post", "/sections/{id}/students", "Create a student account and enroll it; returns a temporary password once (the section's teachers)", 201, {
    body: users.createStudentSchema,
  });
  route(sections, "delete", "/sections/{id}/students/{studentId}", "Unenroll a student (admins, Head)", 204);
  route(sections, "get", "/teachers", "Find active teachers to assign (admins, Head)", 200, { query: academic.findTeachersSchema });

  const materials = "Course materials (read: anyone who sees the section, students only released ones; write: the section's teachers)";
  route(materials, "get", "/sections/{id}/materials", "Materials, newest first", 200);
  route(materials, "post", "/sections/{id}/materials", "Share a link", 201, { body: content.createLinkSchema });
  registry.registerPath({
    method: "post",
    path: "/api/v1/sections/{id}/materials/upload",
    summary: "Upload a file (max 25 MB; PDF, Office, text, images, archives)",
    tags: [materials],
    request: {
      params: z.object({ id: z.string() }),
      body: {
        content: {
          "multipart/form-data": {
            schema: z.object({
              file: z.string().openapi({ format: "binary" }),
              title: z.string(),
              description: z.string().optional(),
              releaseAt: z.string().optional().openapi({ example: "2027-01-15T10:00:00+06:00" }),
            }),
          },
        },
      },
    },
    responses: { 201: { description: "Success" } },
  });
  route(materials, "get", "/sections/{id}/materials/{itemId}/file", "Download a file", 200);
  route(materials, "patch", "/sections/{id}/materials/{itemId}", "Edit title, description, release time or link", 200, {
    body: content.updateMaterialSchema,
  });
  route(materials, "delete", "/sections/{id}/materials/{itemId}", "Delete", 204);

  const routine = "Routine (read: anyone who sees the section; write: Super Admin, the department's admin or Head, the section's teachers)";
  route(routine, "get", "/sections/{id}/routine", "The section's weekly slots", 200);
  route(routine, "post", "/sections/{id}/routine", "Add a weekly slot; creates its classes until the semester ends. 409 on a teacher or room clash", 201, {
    body: content.createSlotSchema,
  });
  route(routine, "patch", "/sections/{id}/routine/{itemId}", "Change a slot; future classes teachers haven't changed follow it", 200, {
    body: content.updateSlotSchema,
  });
  route(routine, "delete", "/sections/{id}/routine/{itemId}", "Remove a slot and its future unchanged classes", 204);
  route(routine, "get", "/me/routine", "The caller's weekly routine in the current semester", 200);

  const classes = "Classes (read: anyone who sees the section; write: the section's teachers)";
  route(classes, "get", "/sections/{id}/classes", "A section's classes and whether Zoom is connected", 200);
  route(classes, "post", "/sections/{id}/classes", "Add an extra class; online needs joinUrl unless Zoom is connected", 201, {
    body: content.createClassSchema,
  });
  route(classes, "patch", "/sections/{id}/classes/{itemId}", "Move/postpone, switch online or in person, set the topic, createZoom", 200, {
    body: content.updateClassSchema,
  });
  route(classes, "post", "/sections/{id}/classes/{itemId}/cancel", "Cancel (deletes the Zoom meeting)", 200);
  route(classes, "get", "/me/schedule", "The caller's classes day by day (Dhaka dates), cancelled included", 200, {
    query: content.scheduleSchema,
  });

  const asgn = "Assignments (read: anyone who sees the section; write and grade: the section's teachers; submit: enrolled students)";
  const a = "/sections/{id}/assignments/{assignmentId}";
  const multipart = (fields: z.ZodRawShape) => ({
    content: { "multipart/form-data": { schema: z.object(fields) } },
  });
  route(asgn, "get", "/sections/{id}/assignments", "Assignments, latest deadline first. Students: with their own submission; staff: with counts", 200);
  route(asgn, "post", "/sections/{id}/assignments", "Create an assignment", 201, { body: assignments.createAssignmentSchema });
  route(asgn, "get", a, "One assignment (students: with their own submission; marks only once released)", 200);
  route(asgn, "patch", a, "Edit; total marks can't go below a grade already given", 200, { body: assignments.updateAssignmentSchema });
  route(asgn, "delete", a, "Delete, only while nobody has submitted", 204);
  registry.registerPath({
    method: "post",
    path: `/api/v1${a}/attachments`,
    summary: "Attach a file to the assignment (max 25 MB, same types as materials)",
    tags: [asgn],
    request: {
      params: z.object({ id: z.string(), assignmentId: z.string() }),
      body: multipart({ file: z.string().openapi({ format: "binary" }) }),
    },
    responses: { 201: { description: "Success" } },
  });
  route(asgn, "get", `${a}/attachments/{fileId}`, "Download an attachment", 200);
  route(asgn, "delete", `${a}/attachments/{fileId}`, "Remove an attachment", 204);
  registry.registerPath({
    method: "put",
    path: `/api/v1${a}/submission`,
    summary: "Submit or resubmit (students). Replaces earlier text and files. 409 after the deadline unless late work is allowed, or once graded",
    tags: [asgn],
    request: {
      params: z.object({ id: z.string(), assignmentId: z.string() }),
      body: multipart({
        files: z.array(z.string().openapi({ format: "binary" })).max(5).optional(),
        text: z.string().optional(),
      }),
    },
    responses: { 200: { description: "Success" } },
  });
  route(asgn, "get", `${a}/submissions`, "Every enrolled student with their submission (the section's teachers, admins, Head)", 200);
  route(asgn, "get", `${a}/submissions/files/{fileId}`, "Download a submitted file (staff, or the student who submitted it)", 200);
  route(asgn, "patch", `${a}/submissions/{submissionId}/grade`, "Give marks and feedback", 200, { body: assignments.gradeSchema });
  route(asgn, "post", `${a}/release`, "Release grades: students see marks and feedback from now on", 200);
  route(asgn, "get", "/me/assignments", "Current-semester assignments due from a week ago on, soonest first", 200);

  const quiz = "Quizzes (build and grade: the section's teachers; take: enrolled students; results: teachers, admins, Head)";
  const qz = "/sections/{id}/quizzes/{quizId}";
  const at = `${qz}/attempts/{attemptId}`;
  route(quiz, "get", "/sections/{id}/quizzes", "Quizzes (students: published ones, with their attempts; staff: with counts)", 200);
  route(quiz, "post", "/sections/{id}/quizzes", "Create a draft quiz", 201, { body: quizzes.createQuizSchema });
  route(quiz, "get", qz, "One quiz (staff: with questions and answer key)", 200);
  route(quiz, "patch", qz, "Change settings; running attempts keep their deadline", 200, { body: quizzes.updateQuizSchema });
  route(quiz, "delete", qz, "Delete, only before anyone starts", 204);
  route(quiz, "post", `${qz}/publish`, "Publish: students see it and are notified", 200);
  route(quiz, "post", `${qz}/unpublish`, "Back to a draft, only before anyone starts", 200);
  route(quiz, "post", `${qz}/questions`, "Add a question (MCQ, TRUE_FALSE, SHORT_ANSWER); only before anyone starts", 201, {
    body: quizzes.questionSchema,
  });
  route(quiz, "put", `${qz}/questions/order`, "Reorder: every question id, in the new order", 200, { body: quizzes.reorderSchema });
  route(quiz, "put", `${qz}/questions/{questionId}`, "Replace a question", 200, { body: quizzes.questionSchema });
  route(quiz, "delete", `${qz}/questions/{questionId}`, "Delete a question", 200);
  route(quiz, "post", `${qz}/attempts`, "Start an attempt, or resume the running one (students)", 200);
  route(quiz, "get", at, "An attempt; the answer key only to staff, or to its student once the quiz has closed", 200);
  route(quiz, "put", `${at}/answers/{questionId}`, "Autosave one answer: { choice } or { text }. 409 once time is up", 200, {
    body: quizzes.answerSchema,
  });
  route(quiz, "post", `${at}/submit`, "Submit; MCQ and True/False are marked at once", 200);
  route(quiz, "get", `${qz}/results`, "Every enrolled student with their attempts and best score", 200);
  route(quiz, "patch", `${at}/answers/{questionId}/grade`, "Mark an answer (short answers)", 200, { body: quizzes.gradeAnswerSchema });

  const att = "Attendance (take: the section's teachers; everyone's: teachers, admins, Head; students: their own)";
  route(att, "get", "/sections/{id}/attendance", "Percentages (late counts as attended); students get only their own", 200);
  route(att, "get", "/sections/{id}/attendance/classes/{classId}", "One class's roster with marks", 200);
  route(att, "put", "/sections/{id}/attendance/classes/{classId}", "Mark every enrolled student; replaces earlier marks. Warns below 75%", 200, {
    body: attendance.takeAttendanceSchema,
  });
  route(att, "get", "/me/attendance", "A student's percentage in each current-semester section", 200);

  const notes =
    "Notifications (the caller's own). Students hear about new assignments, deadlines (a day before), released grades, and class changes, cancellations and starts (15 minutes before)";
  route(notes, "get", "/notifications", "Newest first; pass nextBefore as before for the next page", 200, {
    query: notifications.listNotificationsSchema,
  });
  route(notes, "get", "/notifications/unread-count", "How many are unread (cheap: poll this)", 200);
  route(notes, "patch", "/notifications/{notificationId}/read", "Mark one as read", 200);
  route(notes, "post", "/notifications/read-all", "Mark all as read", 200);

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: { title: "KYAU LMS API", version: "1.0.0" },
  });
}

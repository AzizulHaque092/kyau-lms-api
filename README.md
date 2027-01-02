# KYAU LMS — Backend

Express 5, TypeScript, PostgreSQL (Prisma).

## Run

    cp .env.example .env        # skip if .env exists; fill in the secrets
    docker compose up -d        # PostgreSQL on 5434, Mailpit on 1025/8025
    npm install
    npm run db:generate
    npx prisma migrate deploy
    npm run db:seed             # admin from SEED_ADMIN_* in .env
    npm run dev                 # http://localhost:4000

- API docs: http://localhost:4000/api/docs
- Emails sent in development: http://localhost:8025
- Tests: `npm test` (uses the `kyau_lms_test` database)

## Auth for frontend developers

1. `GET /api/v1/auth/csrf-token`, then send the value as `x-csrf-token` on every POST, PATCH, PUT and DELETE.
2. Send requests with `credentials: "include"`; tokens are in httpOnly cookies.
3. On 401, call `POST /api/v1/auth/refresh` once, then retry. Never run two refreshes at
   the same time: reusing a refresh token ends the session.

## Profile photos

- `PUT /api/v1/auth/me/photo` with the image in the `photo` field (JPEG, PNG or WebP, max 2 MB).
  It is cropped to 256x256 WebP and its metadata removed.
- `DELETE /api/v1/auth/me/photo` removes it.
- Show it with `<img src={API_URL + user.photoUrl}>`. Only signed-in users can load it.
- Uploaded files are kept in the database (`stored_files` table), so a database backup includes them.

## Roles and departments

| Role | Scope |
| --- | --- |
| `SUPER_ADMIN` | The whole university. Has no department. Only role that manages departments, semesters and admins. |
| `ADMIN` (Department Admin) | Their own department: its users (Head, teachers, students), programs, courses and sections. |
| `DEPT_HEAD` (Head of Department) | Their department's sections: assigns teachers, enrolls students. One active Head per department. |
| `TEACHER` | Sections they teach, in any department. |
| `STUDENT` | Sections they are enrolled in, in any department. |

Every user except a Super Admin has a `departmentId`. A Department Admin or Head whose account has
no department sees nothing until a Super Admin sets one. `npm run db:seed` creates the first Super Admin.

## Users (Super Admin, or Department Admin for their own department)

- `GET /api/v1/users?search=&role=&status=&departmentId=&page=&limit=`
- Create and edit with `departmentId` (required except for `SUPER_ADMIN`). A Department Admin's users always
  join their department, and they can give only `DEPT_HEAD`, `TEACHER` and `STUDENT`.
- `POST /api/v1/users` creates one account and returns `{ user, temporaryPassword }`.
  No email is sent; the admin hands the password to the user. It is shown only once.
- `POST /api/v1/users/:id/temporary-password` issues a new one (for a forgotten password),
  signs the user out everywhere and clears a lockout.
- `PATCH /api/v1/users/:id` edits; `{"status": "INACTIVE"}` deactivates. Users are never deleted.
- `POST /api/v1/users/import` takes a `.csv` or `.xlsx` file in the `file` field
  (max 2 MB, 1000 rows). Any bad row rejects the whole file. Returns
  `{ imported, credentials: [{ name, email, universityId, temporaryPassword }] }`.

## Temporary passwords

A user with a temporary password has `mustChangePassword: true`. Until they call
`POST /api/v1/auth/change-password`, every route except `GET /auth/me` and that one
answers 403 `"Change your temporary password first"`. "Forgot password" (email) still works too.

```csv
name,email,role,universityId,phone,department
Rahim Uddin,rahim@kyau.edu.bd,student,CSE-0001,01700000000,CSE
```

Roles: `super_admin`, `admin`, `dept_head`, `teacher`, `student`. `department` is the department code;
a Department Admin can leave the column out.

## Faculties and the KYAU generator

- Faculty → Department → Program → Course. `GET/POST/PATCH/DELETE /api/v1/faculties` (Super Admin);
  a department takes an optional `facultyId`.
- `GET /api/v1/setup/kyau` shows KYAU's faculties, departments and programs (`src/modules/academic/kyau-preset.ts`),
  each marked if it already exists. `POST /api/v1/setup/kyau` `{ departmentCodes, testAccounts }` creates
  the chosen ones; existing ones are kept, and an existing department without a faculty is placed in its
  preset faculty. Safe to run again.
- The preset comes from the Wikipedia article on KYAU: department names and codes are inferred from
  its program list. Check it against the official list.
- `testAccounts: true` adds, per department, a Department Admin, a Head (if it has none), 2 teachers
  and 5 students with random names under `@test.kyau.local`, all with one password returned once.
  Deactivate them on the Users page (search "test.kyau.local") when the real accounts are in.

## Academic structure

Department → Program → Course. A **section** is one course in one semester (e.g. CSE-311 A,
Spring 2027) and is the centre of everything built later: content, marks, attendance.

- Everyone signed in can read `GET /departments`, `/programs?departmentId=`, `/semesters`,
  `/courses?departmentId=&programId=&search=`. Departments and semesters are changed by the Super Admin;
  programs and courses also by Department Admins, for their own department. Create, edit (`PATCH /:id`),
  delete (`DELETE /:id`). Deleting something still in use answers 409.
- A department's `head` and `admins` in `GET /departments` are its users with those roles.
- `POST /semesters/:id/make-current` makes it the only current semester. Every semester that
  started earlier is **read-only**: its sections, teachers and students can't change (409).
  Call `assertWritable(semester)` from `academic.common.ts` before any write to section data.
- `GET /sections?semesterId=` lists only what the caller may see: Super Admin all, Department Admin
  and Head their department, teacher the sections they teach, student the sections they are enrolled in.
  Other sections answer 404.
- `PUT /sections/:id/teachers {"teacherIds": [...]}` sets the teachers (Super Admin, or the department's
  admin or Head). Teachers from any department may be assigned.
  `GET /teachers?search=` finds active teachers for the picker.
- Enrolling (Super Admin, the department's admin or Head, or the section's teachers): `POST /sections/:id/enroll {"students": ["CSE-0001", "a@kyau.edu.bd"]}`,
  all or nothing, already-enrolled students are skipped.
  The section's teachers can also create an account for a new student with
  `POST /sections/:id/students {"name", "email", "universityId"?, "phone"?}`: always a `STUDENT` in the section's
  department, enrolled at once. Returns `{ user, temporaryPassword }`, shown only once. `DELETE /sections/:id/students/:studentId` (not teachers).
- Students join with `POST /sections/join {"code": "K7QM-X9TA"}`. Only admins, the Head and the
  section's teachers see the code; `POST /sections/:id/enrollment-code` replaces it.

## Course materials (notes)

Only the section's own teachers add or change materials; admins, the Head and enrolled students read them.
A past semester's materials are read-only.

- `GET /sections/:id/materials`. Students see only those whose `releaseAt` has passed (or is null).
- `POST /sections/:id/materials {"title", "url", "description"?, "releaseAt"?}` shares an https link.
- `POST /sections/:id/materials/upload` (multipart: `file`, `title`, `description`?, `releaseAt`?) uploads
  a file, max 25 MB: PDF, Word, PowerPoint, Excel, OpenDocument, text, images, zip/rar/7z.
- `GET /sections/:id/materials/:materialId/file` downloads it (always as an attachment).
- `PATCH` / `DELETE /sections/:id/materials/:materialId`.
- Times are ISO 8601 with an offset, e.g. `2027-01-15T10:00:00+06:00`.

## Routine and classes

All times are Dhaka time; instants are ISO 8601 with an offset, e.g. `2027-01-15T10:00:00+06:00`.

**Weekly routine** (Super Admin, the department's admin or Head, or the section's teachers; read by everyone who sees the section):

- `GET /sections/:id/routine`; `POST /sections/:id/routine {"dayOfWeek": 0-6 (0 = Sunday), "startTime": "10:00",
  "durationMinutes", "mode": "IN_PERSON" | "ONLINE", "room"?, "joinUrl"?}`; `PATCH` / `DELETE /sections/:id/routine/:slotId`.
- Each slot becomes one class per week from today (or the semester's start) to the semester's end; the answer
  says how many (`classesCreated`). Changing or removing a slot replaces its future classes, except those a
  teacher changed or attached materials to.
- A slot that puts one of the section's teachers, or an in-person room, in two places at once in the same
  semester answers 409 naming the clash.
- Changing the semester's dates afterwards doesn't add or remove classes: save the slot again.

**Classes** (the section's teachers change them; everyone who sees the section reads them):

- `GET /sections/:id/classes` (all, in time order, with `zoomEnabled`).
- `PATCH /sections/:id/classes/:classId {"topic"?, "startsAt"?, "durationMinutes"?, "mode"?, "room"?, "joinUrl"?, "createZoom"?: true}`:
  set what will be taught, postpone or move it (`originalStartsAt` keeps the first time), switch it online or
  in person. Going online needs `joinUrl`, or Zoom connected (the meeting is created); going in person deletes
  a Zoom meeting the LMS made.
- `POST /sections/:id/classes {"mode", "startsAt", "durationMinutes", "topic"?, "room"?, "joinUrl"?}` adds an extra class.
- `POST /sections/:id/classes/:classId/cancel`. Cancelled classes stay listed as `CANCELLED`; a `PATCH` with a new
  `startsAt` holds one again (its pasted link is kept; a Zoom class gets a new meeting). Any other change to a
  cancelled class answers 409.
- Adding or replacing a link is `PATCH {"joinUrl"}`; `{"createZoom": true}` has the LMS make a Zoom meeting instead.
- `status` is `SCHEDULED`, `LIVE`, `ENDED` or `CANCELLED`, worked out from the time. `startUrl` (opens a Zoom
  meeting as host) only goes to the section's teachers. `materials` lists the class's notes (students: released only).
- Materials take an optional `classId` to say which class they are for.

**The signed-in user's timetable** (teacher: sections they teach; student: sections they are enrolled in):

- `GET /me/schedule?from=YYYY-MM-DD&days=7`: classes day by day, cancelled included (default from today).
- `GET /me/routine`: the current semester's weekly slots.

Zoom setup: create a **Server-to-Server OAuth** app in the Zoom App Marketplace with the scopes
`meeting:write:meeting:admin`, `meeting:update:meeting:admin` and `meeting:delete:meeting:admin`
(or the older `meeting:write:admin`), then set `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET`.
Meetings are hosted by `ZOOM_HOST_USER` (default: the account owner). One Zoom user can host only one
meeting at a time, and a free account ends meetings after 40 minutes. Attendance sync and recordings
(webhooks) are not built yet.

## Assignments (ASGN)

All under `/api/v1/sections/:id/assignments`. Write and grade: the section's teachers; submit: enrolled
students; review submissions: the section's teachers and its department's admins and Head.
Nothing changes in a past semester.

- `POST /` `{ title, instructions?, totalMarks, dueAt, allowLate? }` creates one; `PATCH /:assignmentId` edits.
  `DELETE /:assignmentId` works only while nobody has submitted.
- `POST /:assignmentId/attachments` (multipart, field `file`) attaches a brief; download with
  `GET /:assignmentId/attachments/:fileId`.
- `PUT /:assignmentId/submission` (multipart: `text` and up to 5 `files`, 25 MB each) submits or
  resubmits. A resubmission replaces the earlier text and files. After the deadline: 409, unless
  `allowLate` is on, when it is accepted and flagged `isLate`. A graded submission can't be replaced.
- `GET /:assignmentId/submissions` lists every enrolled student with their submission or `null`.
- `PATCH /:assignmentId/submissions/:submissionId/grade` `{ marks, feedback? }`.
- `POST /:assignmentId/release` releases grades. Until then a student sees `isGraded`, but `marks`
  and `feedback` are `null`.
- `GET /api/v1/me/assignments`: the caller's current-semester assignments due from a week ago on
  (students: with their submission; teachers: with `toGrade`).

## Quizzes (QUIZ)

All under `/api/v1/sections/:id/quizzes` (full list in the API docs).

- A quiz is a draft until `POST /:quizId/publish`; students then see it and get a notification.
- Questions: `MCQ` `{ text, options, correctIndex, marks }`, `TRUE_FALSE` `{ text, correctIndex: 0 (True) | 1 (False), marks }`,
  `SHORT_ANSWER` `{ text, modelAnswer?, marks }`. They can't change once a student has started.
- `POST /:quizId/attempts` starts an attempt inside the quiz's window, or returns the running one.
  Its `deadline` is the time limit, cut short by the quiz's end; use `serverNow` to correct the
  browser's clock. Options come as `{ index, text }` in this attempt's order: send `index` back.
- `PUT /:quizId/attempts/:attemptId/answers/:questionId` `{ choice }` or `{ text }` saves one answer.
  After the deadline (15 s grace) the attempt is submitted as it stands, and so is any attempt
  whose time ran out while the student was away (checked every minute and on every read).
- On submission MCQ and True/False are marked; `pendingCount` short answers wait for the teacher
  (`PATCH .../answers/:questionId/grade`). The best attempt counts.
- Students see the right answers and per-question marks only once the quiz has closed.

## Attendance (ATT)

- `PUT /api/v1/sections/:id/attendance/classes/:classId` `{ records: [{ studentId, status }] }`
  (`PRESENT`, `ABSENT`, `LATE`) with every enrolled student, once the class has started (15 minutes'
  slack) and unless it was cancelled. Taking it again replaces the marks.
- `GET /api/v1/sections/:id/attendance`: staff get every student's tally; a student gets their own.
  Late counts as attended. Classes without attendance taken don't count.
- After 3 or more classes, a student falling below 75% gets a `LOW_ATTENDANCE` notification, and so
  do the section's teachers (ATT-04). It is sent when they cross the line, not on every class.
- Not yet: importing attendance from Zoom (ATT-02).

## Notifications (COMM-02)

- `GET /api/v1/notifications?limit=20&unread=true&before=<id>` returns
  `{ notifications, unreadCount, nextBefore }`; pass `nextBefore` as `before` for older ones.
- `GET /api/v1/notifications/unread-count` for the bell; `PATCH /api/v1/notifications/:id/read`;
  `POST /api/v1/notifications/read-all`.
- Sent to students: new assignment, due within a day and not submitted, grades released (and each
  later grade change), class moved/changed/cancelled, class starting in 15 minutes. In the app only:
  nothing is emailed or sent anywhere else.
- Reminders are sent by a job that runs every minute inside the API process (`src/jobs/reminders.ts`).
  Each has a `dedupeKey`, so running several API servers doesn't send them twice.
- From code: `notify(userIds, { type, title, body, link, dedupeKey? })` in
  `src/modules/notifications/notify.ts`. It never throws.

## Protecting a route

    router.post("/departments", requireAuth, requireRole("SUPER_ADMIN"), handler);

A role check is not enough: a Department Admin or Head may only touch their own department
(`ownDepartment(actor)` in users.service), a teacher only their sections, a student only the
sections they are enrolled in.

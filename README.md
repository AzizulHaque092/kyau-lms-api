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
- Files are kept in `UPLOAD_DIR` (default `uploads/`). Back it up along with the database.

## Users (admin only)

- `GET /api/v1/users?search=&role=&status=&page=&limit=`
- `POST /api/v1/users` creates one account and emails a set-password link (valid 30 minutes).
- `PATCH /api/v1/users/:id` edits; `{"status": "INACTIVE"}` deactivates. Users are never deleted.
- `POST /api/v1/users/import` takes a `.csv` or `.xlsx` file in the `file` field
  (max 2 MB, 1000 rows). Any bad row rejects the whole file. No emails are sent:
  imported users set a password with "Forgot password".

```csv
name,email,role,universityId,phone
Rahim Uddin,rahim@kyau.edu.bd,student,CSE-0001,01700000000
```

Roles: `admin`, `dept_head`, `teacher`, `student`.

## Protecting a route

    router.post("/users", requireAuth, requireRole("ADMIN"), handler);

A role check is not enough for section data: also check that the teacher owns the
section or the student is enrolled in it.

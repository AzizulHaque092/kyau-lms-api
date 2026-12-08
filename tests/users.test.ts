import ExcelJS from "exceljs";
import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import type { Role } from "../src/generated/prisma/client";
import { sendPasswordResetEmail } from "../src/lib/mailer";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { resetDatabase } from "./reset";

jest.mock("../src/lib/mailer", () => ({ sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined) }));
const mail = jest.mocked(sendPasswordResetEmail);

const PASSWORD = "correct-horse-1";
let app: express.Express;

let cse: { id: string };
let eee: { id: string };

const seed = async (role: Role, departmentId: string | null = role === "SUPER_ADMIN" ? null : cse.id, n = "") =>
  prisma.user.create({
    data: {
      name: `${role}${n}`,
      email: `${role.toLowerCase()}${n}@kyau.test`,
      role,
      departmentId,
      passwordHash: await hashPassword(PASSWORD),
    },
  });

beforeEach(async () => {
  app = createApp();
  mail.mockClear();
  await resetDatabase();
  cse = await prisma.department.create({ data: { name: "Computer Science", code: "CSE" } });
  eee = await prisma.department.create({ data: { name: "Electrical", code: "EEE" } });
  await seed("SUPER_ADMIN");
});
afterAll(() => prisma.$disconnect());

async function signIn(identifier = "super_admin@kyau.test", password = PASSWORD) {
  const agent = request.agent(app);
  const { body } = await agent.get("/api/v1/auth/csrf-token");
  const token = body.csrfToken as string;
  await agent.post("/api/v1/auth/login").set("x-csrf-token", token).send({ identifier, password }).expect(200);
  return {
    get: (path = "") => agent.get(`/api/v1/users${path}`),
    me: () => agent.get("/api/v1/auth/me"),
    post: (path: string, data: object) => agent.post(`/api/v1/users${path}`).set("x-csrf-token", token).send(data),
    patch: (id: string, data: object) => agent.patch(`/api/v1/users/${id}`).set("x-csrf-token", token).send(data),
    upload: (file: Buffer | string, filename = "users.csv") =>
      agent.post("/api/v1/users/import").set("x-csrf-token", token).attach("file", Buffer.from(file), filename),
  };
}

const teacher = () => ({ name: "Karim", email: "Karim@KYAU.test", role: "TEACHER", universityId: "T-1", departmentId: cse.id });
const HEADER = "name,email,role,universityId,phone,department\n";

describe("access", () => {
  it.each<Role>(["DEPT_HEAD", "TEACHER", "STUDENT"])("refuses %s", async (role) => {
    await seed(role);
    const user = await signIn(`${role.toLowerCase()}@kyau.test`);
    await user.get().expect(403);
    await user.post("", teacher()).expect(403);
    await user.upload(HEADER).expect(403);
  });

  it("refuses visitors", async () => {
    await request(app).get("/api/v1/users").expect(401);
  });
});

describe("create, list, edit", () => {
  it("creates a user with a temporary password and sends no email", async () => {
    const admin = await signIn();
    const res = await admin.post("", teacher()).expect(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.user).toMatchObject({ email: "karim@kyau.test", status: "ACTIVE", mustChangePassword: true });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.temporaryPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(mail).not.toHaveBeenCalled();
    await admin.post("", teacher()).expect(409);
  });

  it("makes the user replace the temporary password before anything else", async () => {
    const admin = await signIn();
    const { temporaryPassword } = (await admin.post("", teacher()).expect(201)).body;

    const agent = request.agent(app);
    const token = (await agent.get("/api/v1/auth/csrf-token")).body.csrfToken as string;
    const post = (path: string, data: object) => agent.post(`/api/v1/auth${path}`).set("x-csrf-token", token).send(data);
    await post("/login", { identifier: "T-1", password: temporaryPassword }).expect(200);

    expect((await agent.get("/api/v1/auth/me").expect(200)).body.user.mustChangePassword).toBe(true);
    await agent.patch("/api/v1/auth/me").set("x-csrf-token", token).send({ phone: null }).expect(403);
    await post("/change-password", { currentPassword: temporaryPassword, newPassword: temporaryPassword }).expect(400);
    await post("/change-password", { currentPassword: temporaryPassword, newPassword: "my-own-pass-1" }).expect(204);

    expect((await agent.get("/api/v1/auth/me").expect(200)).body.user.mustChangePassword).toBe(false);
    await agent.patch("/api/v1/auth/me").set("x-csrf-token", token).send({ phone: null }).expect(200);
  });

  it("issues a new temporary password and signs the user out", async () => {
    const student = await seed("STUDENT");
    const admin = await signIn();
    const session = await signIn("student@kyau.test");
    const res = await admin.post(`/${student.id}/temporary-password`, {}).expect(200);
    await session.me().expect(401);
    await signIn("student@kyau.test", res.body.temporaryPassword);

    const { id } = (await admin.me()).body.user;
    await admin.post(`/${id}/temporary-password`, {}).expect(400);
    await admin.post("/00000000-0000-0000-0000-000000000000/temporary-password", {}).expect(404);
  });

  it("rejects bad input", async () => {
    const admin = await signIn();
    await admin.post("", { ...teacher(), role: "OWNER" }).expect(400);
    await admin.post("", { ...teacher(), universityId: "a@b" }).expect(400);
    await admin.post("", { ...teacher(), passwordHash: "x" }).expect(400);
    await admin.get("?limit=1000").expect(400);
  });

  it("searches, filters and paginates", async () => {
    const admin = await signIn();
    await admin.post("", teacher()).expect(201);
    expect((await admin.get("?search=kari&role=TEACHER").expect(200)).body.total).toBe(1);
    const page = (await admin.get("?limit=1&page=2").expect(200)).body;
    expect(page.total).toBe(2);
    expect(page.users).toHaveLength(1);
    await admin.get("/missing").expect(404);
  });

  it("deactivating signs the user out, also after reactivation", async () => {
    const student = await seed("STUDENT");
    const admin = await signIn();
    const session = await signIn("student@kyau.test");
    await admin.patch(student.id, { status: "INACTIVE" }).expect(200);
    await session.me().expect(401);
    await admin.patch(student.id, { status: "ACTIVE" }).expect(200);
    await session.me().expect(401);
  });

  it("stops admins locking themselves out", async () => {
    const admin = await signIn();
    const { id } = (await admin.me()).body.user;
    await admin.patch(id, { status: "INACTIVE" }).expect(400);
    await admin.patch(id, { role: "STUDENT" }).expect(400);
    await admin.patch(id, { name: "Registrar" }).expect(200);
  });
});

describe("import", () => {
  const count = () => prisma.user.count();

  it("imports CSV, keeping leading zeros", async () => {
    const admin = await signIn();
    const csv = `﻿${HEADER}Rahim,rahim@kyau.test,student,0012,01700000000,cse\n"Akter, Salma",salma@kyau.test,Dept Head,,,EEE\n,,,,,\n`;
    const res = await admin.upload(csv).expect(201);
    expect(res.body.imported).toBe(2);
    expect(res.body.credentials).toEqual([
      { name: "Rahim", email: "rahim@kyau.test", universityId: "0012", temporaryPassword: expect.any(String) },
      { name: "Akter, Salma", email: "salma@kyau.test", universityId: null, temporaryPassword: expect.any(String) },
    ]);
    await signIn("0012", res.body.credentials[0].temporaryPassword);
    expect(await prisma.user.findUnique({ where: { universityId: "0012" } })).toMatchObject({ phone: "01700000000" });
    expect(await prisma.user.findUnique({ where: { email: "salma@kyau.test" } })).toMatchObject({
      role: "DEPT_HEAD",
      departmentId: eee.id,
    });
    expect(mail).not.toHaveBeenCalled();
  });

  it("imports Excel", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Users");
    sheet.addRow(["Name", "Email", "Role", "University ID", "Department"]);
    sheet.addRow(["Nadia", "nadia@kyau.test", "teacher", "T-9", "CSE"]);
    const admin = await signIn();
    await admin.upload(Buffer.from(await workbook.xlsx.writeBuffer()), "users.xlsx").expect(201);
    expect(await count()).toBe(2);
  });

  it("imports nothing if any row is bad, and says which", async () => {
    const admin = await signIn();
    const res = await admin
      .upload(
        `${HEADER}Ok,ok@kyau.test,student,1,,CSE\nBad,not-an-email,student,2,,CSE\nDup,ok@kyau.test,student,3,,CSE\nOld,super_admin@kyau.test,student,4,,CSE\nNo dept,nodept@kyau.test,student,5,,\nWrong,wrong@kyau.test,student,6,,XYZ\n`,
      )
      .expect(400);
    expect(res.body.rows.map((r: { row: number }) => r.row)).toEqual([3, 4, 5, 6, 7]);
    expect(await count()).toBe(1);
  });

  it("rejects unusable files", async () => {
    const admin = await signIn();
    await admin.upload("a,b\n1,2\n").expect(400);
    await admin.upload(HEADER).expect(400);
    await admin.upload(HEADER, "users.pdf").expect(400);
    await admin.upload("not a zip", "users.xlsx").expect(400);
    await admin.upload(Buffer.alloc(3 * 1024 * 1024)).expect(413);
    const many = Array.from({ length: 1001 }, (_, i) => `U,u${i}@kyau.test,student,,`).join("\n");
    await admin.upload(HEADER + many).expect(400);
    expect(await count()).toBe(1);
  });
});

describe("department admins", () => {
  it("see and manage only their own department", async () => {
    await seed("ADMIN");
    const other = await seed("TEACHER", eee.id, "-eee");
    const colleague = await seed("ADMIN", cse.id, "2");
    const admin = await signIn("admin@kyau.test");

    // Created in their own department whatever they send.
    const created = await admin.post("", { ...teacher(), departmentId: undefined }).expect(201);
    expect(created.body.user.departmentId).toBe(cse.id);
    await admin.post("", { ...teacher(), email: "x@kyau.test", universityId: null, departmentId: eee.id }).expect(403);
    await admin.post("", { ...teacher(), email: "y@kyau.test", universityId: null, role: "ADMIN" }).expect(400);
    await admin.post("", { ...teacher(), email: "z@kyau.test", universityId: null, role: "SUPER_ADMIN" }).expect(400);

    const list = (await admin.get().expect(200)).body.users;
    expect(list.every((u: { departmentId: string }) => u.departmentId === cse.id)).toBe(true);
    await admin.get(`/${other.id}`).expect(404);
    await admin.patch(other.id, { name: "Nope" }).expect(404);
    await admin.patch(colleague.id, { name: "Nope" }).expect(403);
    await admin.post(`/${colleague.id}/temporary-password`, {}).expect(403);
    await admin.patch(created.body.user.id, { departmentId: eee.id }).expect(403);
  });

  it("import into their own department without a department column", async () => {
    await seed("ADMIN");
    const admin = await signIn("admin@kyau.test");
    await admin.upload("name,email,role\nRahim,rahim@kyau.test,student\n").expect(201);
    expect(await prisma.user.findUnique({ where: { email: "rahim@kyau.test" } })).toMatchObject({ departmentId: cse.id });
    const bad = await admin.upload("name,email,role,department\nA,a@kyau.test,admin,\nB,b@kyau.test,student,EEE\n").expect(400);
    expect(bad.body.rows.map((r: { field: string }) => r.field)).toEqual(["role", "department"]);
  });
});

describe("departments", () => {
  it("requires a department for every role but Super Admin", async () => {
    const admin = await signIn();
    const res = await admin.post("", { ...teacher(), departmentId: null }).expect(400);
    expect(res.body.details[0].field).toBe("departmentId");
    const sup = await admin.post("", { ...teacher(), role: "SUPER_ADMIN", departmentId: cse.id }).expect(201);
    expect(sup.body.user.departmentId).toBeNull();
  });

  it("allows one active Head per department", async () => {
    const head = await seed("DEPT_HEAD");
    const admin = await signIn();
    const data = { ...teacher(), role: "DEPT_HEAD" };
    await admin.post("", data).expect(409);
    await admin.post("", { ...data, departmentId: eee.id }).expect(201);
    await admin.patch(head.id, { status: "INACTIVE" }).expect(200);
    const second = (await admin.post("", { ...data, email: "new@kyau.test", universityId: null }).expect(201)).body.user;
    await admin.patch(head.id, { status: "ACTIVE" }).expect(409);
    expect(second.role).toBe("DEPT_HEAD");
  });
});

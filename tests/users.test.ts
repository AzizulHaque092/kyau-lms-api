import ExcelJS from "exceljs";
import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import type { Role } from "../src/generated/prisma/client";
import { sendPasswordResetEmail } from "../src/lib/mailer";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";

jest.mock("../src/lib/mailer", () => ({ sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined) }));
const mail = jest.mocked(sendPasswordResetEmail);

const PASSWORD = "correct-horse-1";
let app: express.Express;

const seed = async (role: Role) =>
  prisma.user.create({
    data: { name: role, email: `${role.toLowerCase()}@kyau.test`, role, passwordHash: await hashPassword(PASSWORD) },
  });

beforeEach(async () => {
  app = createApp();
  mail.mockClear();
  await prisma.user.deleteMany();
  await seed("ADMIN");
});
afterAll(() => prisma.$disconnect());

async function signIn(identifier = "admin@kyau.test", password = PASSWORD) {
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

const teacher = { name: "Karim", email: "Karim@KYAU.test", role: "TEACHER", universityId: "T-1" };
const HEADER = "name,email,role,universityId,phone\n";

describe("access", () => {
  it.each<Role>(["DEPT_HEAD", "TEACHER", "STUDENT"])("refuses %s", async (role) => {
    await seed(role);
    const user = await signIn(`${role.toLowerCase()}@kyau.test`);
    await user.get().expect(403);
    await user.post("", teacher).expect(403);
    await user.upload(HEADER).expect(403);
  });

  it("refuses visitors", async () => {
    await request(app).get("/api/v1/users").expect(401);
  });
});

describe("create, list, edit", () => {
  it("creates a user and emails a set-password link", async () => {
    const admin = await signIn();
    const res = await admin.post("", teacher).expect(201);
    expect(res.body.user).toMatchObject({ email: "karim@kyau.test", status: "ACTIVE" });
    expect(res.body.user.passwordHash).toBeUndefined();
    for (let i = 0; i < 100 && !mail.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(mail.mock.calls[0][0]).toBe("karim@kyau.test");
    await admin.post("", teacher).expect(409);
  });

  it("rejects bad input", async () => {
    const admin = await signIn();
    await admin.post("", { ...teacher, role: "OWNER" }).expect(400);
    await admin.post("", { ...teacher, universityId: "a@b" }).expect(400);
    await admin.post("", { ...teacher, passwordHash: "x" }).expect(400);
    await admin.get("?limit=1000").expect(400);
  });

  it("searches, filters and paginates", async () => {
    const admin = await signIn();
    await admin.post("", teacher).expect(201);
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
    const csv = `﻿${HEADER}Rahim,rahim@kyau.test,student,0012,01700000000\n"Akter, Salma",salma@kyau.test,Dept Head,,\n,,,,\n`;
    const res = await admin.upload(csv).expect(201);
    expect(res.body).toEqual({ imported: 2 });
    expect(await prisma.user.findUnique({ where: { universityId: "0012" } })).toMatchObject({ phone: "01700000000" });
    expect(await prisma.user.findUnique({ where: { email: "salma@kyau.test" } })).toMatchObject({ role: "DEPT_HEAD" });
    expect(mail).not.toHaveBeenCalled();
  });

  it("imports Excel", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Users");
    sheet.addRow(["Name", "Email", "Role", "University ID"]);
    sheet.addRow(["Nadia", "nadia@kyau.test", "teacher", "T-9"]);
    const admin = await signIn();
    await admin.upload(Buffer.from(await workbook.xlsx.writeBuffer()), "users.xlsx").expect(201);
    expect(await count()).toBe(2);
  });

  it("imports nothing if any row is bad, and says which", async () => {
    const admin = await signIn();
    const res = await admin
      .upload(`${HEADER}Ok,ok@kyau.test,student,1,\nBad,not-an-email,student,2,\nDup,ok@kyau.test,student,3,\nOld,admin@kyau.test,student,4,\n`)
      .expect(400);
    expect(res.body.rows.map((r: { row: number }) => r.row)).toEqual([3, 4, 5]);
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

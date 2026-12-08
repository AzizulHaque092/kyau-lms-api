import type express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { Role } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { addDays, dhakaDay } from "../src/lib/dhaka";
import { resetDatabase } from "./reset";

const PASSWORD = "correct-horse-1";
let app: express.Express;
let passwordHash: string;

const seed = (role: Role, n = "", departmentId?: string) =>
  prisma.user.create({
    data: {
      name: `${role}${n}`,
      email: `${role.toLowerCase()}${n}@kyau.test`,
      universityId: `${role}-${n || "0"}`,
      role,
      passwordHash,
      departmentId,
    },
  });

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});
beforeEach(async () => {
  app = createApp();
  await resetDatabase();
  await seed("SUPER_ADMIN");
});
afterAll(() => prisma.$disconnect());

async function signIn(identifier: string) {
  const agent = request.agent(app);
  const token = (await agent.get("/api/v1/auth/csrf-token")).body.csrfToken as string;
  await agent.post("/api/v1/auth/login").set("x-csrf-token", token).send({ identifier, password: PASSWORD }).expect(200);
  const url = (path: string) => `/api/v1${path}`;
  return {
    get: (path: string) => agent.get(url(path)),
    post: (path: string, data: object = {}) => agent.post(url(path)).set("x-csrf-token", token).send(data),
    patch: (path: string, data: object) => agent.patch(url(path)).set("x-csrf-token", token).send(data),
    put: (path: string, data: object) => agent.put(url(path)).set("x-csrf-token", token).send(data),
    delete: (path: string) => agent.delete(url(path)).set("x-csrf-token", token),
    upload: (path: string, data: Buffer, name: string, fields: Record<string, string> = {}) => {
      let req = agent.post(url(path)).set("x-csrf-token", token);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      return req.attach("file", data, name);
    },
    /** A submission: any number of files in the "files" field, plus text fields. */
    submit: (path: string, files: [Buffer, string][], fields: Record<string, string> = {}) => {
      let req = agent.put(url(path)).set("x-csrf-token", token);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      for (const [data, name] of files) req = req.attach("files", data, name);
      return req;
    },
  };
}
type Client = Awaited<ReturnType<typeof signIn>>;


describe("faculties", () => {
  it("lets the Super Admin manage faculties and place departments in them", async () => {
    const admin = await signIn("super_admin@kyau.test");
    const faculty = (await admin.post("/faculties", { name: "Faculty of Law", code: "fl" }).expect(201)).body.faculty;
    expect(faculty).toMatchObject({ code: "FL", departmentCount: 0 });
    await admin.post("/faculties", { name: "Faculty of Law", code: "FL2" }).expect(409);

    const dept = (await admin.post("/departments", { name: "Law", code: "law", facultyId: faculty.id }).expect(201)).body
      .department;
    expect(dept.faculty).toEqual({ id: faculty.id, name: "Faculty of Law", code: "FL" });
    await admin.post("/departments", { name: "X", code: "X", facultyId: "00000000-0000-4000-8000-000000000000" }).expect(400);

    await admin.delete(`/faculties/${faculty.id}`).expect(409); // still has a department
    const moved = (await admin.patch(`/departments/${dept.id}`, { facultyId: null }).expect(200)).body.department;
    expect(moved.faculty).toBeNull();
    await admin.patch(`/faculties/${faculty.id}`, { name: "School of Law" }).expect(200);
    expect((await admin.get("/faculties").expect(200)).body.faculties[0]).toMatchObject({ name: "School of Law" });
    await admin.delete(`/faculties/${faculty.id}`).expect(204);
  });

  it("is managed by the Super Admin only", async () => {
    const dept = await prisma.department.create({ data: { name: "Computer Science", code: "CSE" } });
    await seed("ADMIN", "1", dept.id);
    const deptAdmin = await signIn("admin1@kyau.test");
    await deptAdmin.get("/faculties").expect(200);
    await deptAdmin.post("/faculties", { name: "F", code: "F" }).expect(403);
    await deptAdmin.get("/setup/kyau").expect(403);
    await deptAdmin.post("/setup/kyau", { departmentCodes: ["CSE"] }).expect(403);
  });
});

describe("generating from the KYAU list", () => {
  it("creates the chosen faculties, departments and programs, keeping what exists", async () => {
    const admin = await signIn("super_admin@kyau.test");
    // Already there: CSE without a faculty, with its program named slightly differently.
    const cse = await prisma.department.create({ data: { name: "Computer Science and Engineering", code: "CSE" } });
    await prisma.program.create({ data: { name: "B.Sc. in Computer Science and Engineering", departmentId: cse.id } });

    const preview = (await admin.get("/setup/kyau").expect(200)).body;
    expect(preview.faculties.map((f: { code: string }) => f.code)).toEqual(["FSE", "FBS", "FBMS", "FHS", "FL"]);
    const fseCse = preview.faculties[0].departments.find((d: { code: string }) => d.code === "CSE");
    expect(fseCse).toMatchObject({ exists: true, currentFaculty: null, programs: [{ exists: true }] });

    await admin.post("/setup/kyau", { departmentCodes: ["NOPE"] }).expect(400);
    await admin.post("/setup/kyau", { departmentCodes: [] }).expect(400);

    const result = (await admin.post("/setup/kyau", { departmentCodes: ["CSE", "EEE", "LAW"] }).expect(201)).body;
    expect(result).toMatchObject({
      created: { faculties: 2, departments: 2, programs: 3, placedInFaculty: 1, accounts: 0 },
      password: null,
      credentials: [],
    });
    const departments = (await admin.get("/departments").expect(200)).body.departments;
    expect(departments.map((d: { code: string; faculty: { code: string } }) => `${d.code}:${d.faculty.code}`).sort()).toEqual([
      "CSE:FSE",
      "EEE:FSE",
      "LAW:FL",
    ]);
    // The existing CSE keeps its name and its one program.
    expect(departments.find((d: { code: string }) => d.code === "CSE")).toMatchObject({
      name: "Computer Science and Engineering",
      programCount: 1,
    });
    expect(await prisma.program.count({ where: { department: { code: "LAW" } } })).toBe(2);

    // Running it again changes nothing.
    const again = (await admin.post("/setup/kyau", { departmentCodes: ["CSE", "EEE", "LAW"] }).expect(201)).body;
    expect(again.created).toEqual({ faculties: 0, departments: 0, programs: 0, placedInFaculty: 0, accounts: 0 });
    const after = (await admin.get("/setup/kyau").expect(200)).body;
    expect(after.faculties[4]).toMatchObject({ exists: true, departments: [{ code: "LAW", exists: true, currentFaculty: "Faculty of Law" }] });
  });

  it("adds test accounts that can sign in with the shared password", async () => {
    const admin = await signIn("super_admin@kyau.test");
    const result = (await admin.post("/setup/kyau", { departmentCodes: ["PHARM"], testAccounts: true }).expect(201)).body;
    expect(result.created.accounts).toBe(9);
    expect(result.password).toMatch(/^\w{4}-\w{4}-\w{4}$/);
    const roles = result.credentials.map((c: { role: string }) => c.role);
    expect(roles).toEqual(["ADMIN", "DEPT_HEAD", "TEACHER", "TEACHER", "STUDENT", "STUDENT", "STUDENT", "STUDENT", "STUDENT"]);
    expect(result.credentials.every((c: { email: string }) => c.email.endsWith("@test.kyau.local"))).toBe(true);
    const student = result.credentials.find((c: { role: string }) => c.role === "STUDENT");
    expect(student.universityId).toMatch(/^PHARM-\d{6}$/);

    // A student signs in with their ID and goes straight in: no forced password change.
    const agent = request.agent(app);
    const token = (await agent.get("/api/v1/auth/csrf-token")).body.csrfToken;
    const login = await agent
      .post("/api/v1/auth/login")
      .set("x-csrf-token", token)
      .send({ identifier: student.universityId, password: result.password })
      .expect(200);
    expect(login.body.user).toMatchObject({ role: "STUDENT", mustChangePassword: false });

    // A second run adds more accounts, but no second Head.
    const more = (await admin.post("/setup/kyau", { departmentCodes: ["PHARM"], testAccounts: true }).expect(201)).body;
    expect(more.credentials.map((c: { role: string }) => c.role)).not.toContain("DEPT_HEAD");
    expect(await prisma.user.count({ where: { role: "DEPT_HEAD", department: { code: "PHARM" } } })).toBe(1);
  });
});

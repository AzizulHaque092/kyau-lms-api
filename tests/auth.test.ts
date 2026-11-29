import express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import type { Role } from "../src/generated/prisma/client";
import { sendPasswordResetEmail } from "../src/lib/mailer";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";
import { requireRole } from "../src/middleware/auth";
import { errorHandler } from "../src/middleware/error";

jest.mock("../src/lib/mailer", () => ({ sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined) }));
const mail = jest.mocked(sendPasswordResetEmail);

const PASSWORD = "correct-horse-1";
const EMAIL = "student@kyau.test";
let app: express.Express;

beforeEach(async () => {
  app = createApp(); // fresh rate limiters
  mail.mockClear();
  await prisma.user.deleteMany();
  await prisma.user.create({
    data: {
      name: "Test Student",
      email: EMAIL,
      universityId: "CSE-0001",
      role: "STUDENT",
      passwordHash: await hashPassword(PASSWORD),
    },
  });
});
afterAll(() => prisma.$disconnect());

async function client() {
  const agent = request.agent(app);
  const { body } = await agent.get("/api/v1/auth/csrf-token").expect(200);
  return {
    get: (path: string) => agent.get(`/api/v1/auth${path}`),
    post: (path: string, data?: object) => agent.post(`/api/v1/auth${path}`).set("x-csrf-token", body.csrfToken).send(data),
    patch: (path: string, data: object) => agent.patch(`/api/v1/auth${path}`).set("x-csrf-token", body.csrfToken).send(data),
  };
}
const login = (c: Awaited<ReturnType<typeof client>>, password = PASSWORD, identifier = EMAIL) =>
  c.post("/login", { identifier, password });

const cookie = (res: request.Response, name: string) =>
  ([res.headers["set-cookie"]].flat() as string[]).find((c) => c.startsWith(`${name}=`))!;

async function resetToken() {
  const c = await client();
  await c.post("/forgot-password", { email: EMAIL }).expect(202);
  for (let i = 0; i < 100 && !mail.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 20));
  return new URL(mail.mock.calls[0][1]).searchParams.get("token")!;
}

describe("login (AUTH-01)", () => {
  it.each([EMAIL, "STUDENT@kyau.test", "CSE-0001"])("accepts %s", async (identifier) => {
    const c = await client();
    const res = await login(c, PASSWORD, identifier).expect(200);
    expect(res.body.user.role).toBe("STUDENT");
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(cookie(res, "access_token")).toMatch(/HttpOnly/);
    expect(cookie(res, "refresh_token")).toMatch(/Path=\/api\/v1\/auth/);
    await c.get("/me").expect(200);
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const c = await client();
    const wrong = await login(c, "nope").expect(401);
    const unknown = await login(c, "nope", "ghost@kyau.test").expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it("rejects inactive users, including ones already signed in", async () => {
    const c = await client();
    await login(c).expect(200);
    await prisma.user.update({ where: { email: EMAIL }, data: { status: "INACTIVE" } });
    await c.get("/me").expect(401);
    await c.post("/refresh").expect(401);
    await login(c).expect(401);
  });

  it("requires a CSRF token", async () => {
    await request(app).post("/api/v1/auth/login").send({ identifier: EMAIL, password: PASSWORD }).expect(403);
  });
});

describe("lockout (AUTH-06)", () => {
  it("locks on the 5th failure and unlocks after the wait", async () => {
    const c = await client();
    for (let i = 0; i < 4; i++) await login(c, "nope").expect(401);
    await login(c, "nope").expect(423);
    await login(c).expect(423);

    await prisma.user.update({ where: { email: EMAIL }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    await login(c).expect(200);
  });

  it("resets the count after a successful login", async () => {
    const c = await client();
    for (let i = 0; i < 4; i++) await login(c, "nope").expect(401);
    await login(c).expect(200);
    await login(c, "nope").expect(401);
  });

  it("holds under parallel guesses", async () => {
    const c = await client();
    const results = await Promise.all(Array.from({ length: 15 }, () => login(c, "nope")));
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(4);
    await login(c).expect(423);
  });
});

describe("sessions", () => {
  it("rotates refresh tokens and ends the session if an old one is reused", async () => {
    const c = await client();
    const first = await login(c).expect(200);
    const oldCookie = cookie(first, "refresh_token").split(";")[0];
    await c.post("/refresh").expect(204);

    const thief = request.agent(app);
    const { body, headers } = await thief.get("/api/v1/auth/csrf-token");
    const csrfCookies = ([headers["set-cookie"]].flat() as string[]).map((x) => x.split(";")[0]);
    await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [...csrfCookies, oldCookie].join("; "))
      .set("x-csrf-token", body.csrfToken)
      .expect(401);

    await c.get("/me").expect(401); // the real user is signed out too
  });

  it("logout invalidates the access token at once", async () => {
    const c = await client();
    const res = await login(c).expect(200);
    const access = cookie(res, "access_token").split(";")[0];
    await c.post("/logout").expect(204);
    await request(app).get("/api/v1/auth/me").set("Cookie", access).expect(401);
  });
});

describe("password reset (AUTH-02)", () => {
  it("works once and signs out existing sessions", async () => {
    const c = await client();
    await login(c).expect(200);
    const token = await resetToken();
    const other = await client();
    await other.post("/reset-password", { token, password: "brand-new-pass" }).expect(204);
    await other.post("/reset-password", { token, password: "another-pass-2" }).expect(400);
    await c.get("/me").expect(401);
    await login(other).expect(401);
    await login(other, "brand-new-pass").expect(200);
  });

  it("rejects an expired link", async () => {
    const token = await resetToken();
    await prisma.passwordReset.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const c = await client();
    await c.post("/reset-password", { token, password: "brand-new-pass" }).expect(400);
  });

  it("does not reveal unknown emails", async () => {
    const c = await client();
    await c.post("/forgot-password", { email: "ghost@kyau.test" }).expect(202);
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("profile (AUTH-05)", () => {
  it("updates the phone but never the role", async () => {
    const c = await client();
    await login(c).expect(200);
    const res = await c.patch("/me", { phone: "+8801700000000" }).expect(200);
    expect(res.body.user.phone).toBe("+8801700000000");
    await c.patch("/me", { phone: null, role: "ADMIN" }).expect(400);
  });

  it("changes the password and signs out other devices only", async () => {
    const here = await client();
    const there = await client();
    await login(here).expect(200);
    await login(there).expect(200);
    await here.post("/change-password", { currentPassword: "nope", newPassword: "brand-new-pass" }).expect(400);
    await here.post("/change-password", { currentPassword: PASSWORD, newPassword: "short" }).expect(400);
    await here.post("/change-password", { currentPassword: PASSWORD, newPassword: "brand-new-pass" }).expect(204);
    await here.get("/me").expect(200);
    await there.get("/me").expect(401);
  });
});

describe("role check (AUTH-04)", () => {
  it.each<[Role, number]>([["ADMIN", 200], ["STUDENT", 403]])("%s gets %i on an admin route", async (role, status) => {
    const probe = express();
    probe.get(
      "/",
      (req, _res, next) => {
        req.auth = { user: { role } as never, sessionId: "x" };
        next();
      },
      requireRole("ADMIN"),
      (_req, res) => {
        res.json({});
      },
    );
    probe.use(errorHandler);
    await request(probe).get("/").expect(status);
  });
});

it("serves the API docs (NFR-11)", async () => {
  await request(app).get("/api/docs/").expect(200);
});

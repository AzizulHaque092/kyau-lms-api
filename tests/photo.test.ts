import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type express from "express";
import sharp from "sharp";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { hashPassword } from "../src/lib/password";
import { prisma } from "../src/lib/prisma";

const PASSWORD = "correct-horse-1";
let app: express.Express;

const stored = () => readdir(join(env.UPLOAD_DIR, "photos")).catch(() => []);
const image = (format: "jpeg" | "png" | "gif" = "jpeg") =>
  sharp({ create: { width: 800, height: 400, channels: 3, background: "teal" } })
    .withExif({ IFD0: { Copyright: "secret-location" } })
    .toFormat(format)
    .toBuffer();

beforeEach(async () => {
  app = createApp();
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  await prisma.user.deleteMany();
  await prisma.user.create({
    data: { name: "S", email: "s@kyau.test", role: "STUDENT", passwordHash: await hashPassword(PASSWORD) },
  });
});
afterAll(async () => {
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  await prisma.$disconnect();
});

async function signIn() {
  const agent = request.agent(app);
  const { body } = await agent.get("/api/v1/auth/csrf-token");
  const token = body.csrfToken as string;
  await agent.post("/api/v1/auth/login").set("x-csrf-token", token).send({ identifier: "s@kyau.test", password: PASSWORD }).expect(200);
  return {
    get: (url: string) => agent.get(url),
    upload: (data: Buffer, name = "me.jpg") =>
      agent.put("/api/v1/auth/me/photo").set("x-csrf-token", token).attach("photo", data, name),
    remove: () => agent.delete("/api/v1/auth/me/photo").set("x-csrf-token", token),
    noCsrf: () => agent.delete("/api/v1/auth/me/photo"),
  };
}

it("stores a cropped copy without metadata", async () => {
  const user = await signIn();
  const original = await image();
  expect(original.includes("secret-location")).toBe(true);

  const { body } = await user.upload(original).expect(200);
  const res = await user.get(body.user.photoUrl).expect(200);
  expect(res.headers["content-type"]).toBe("image/webp");
  expect(res.headers["cross-origin-resource-policy"]).toBe("same-site");
  expect(await sharp(res.body).metadata()).toMatchObject({ format: "webp", width: 256, height: 256 });
  expect(res.body.includes("secret-location")).toBe(false);
});

it("replaces and removes the old file", async () => {
  const user = await signIn();
  const first = (await user.upload(await image()).expect(200)).body.user.photoUrl;
  const second = (await user.upload(await image("png"), "me.png").expect(200)).body.user.photoUrl;
  expect(second).not.toBe(first);
  expect(await stored()).toHaveLength(1);

  await user.remove().expect(204);
  expect(await stored()).toHaveLength(0);
  await user.get(second).expect(404);
});

it("rejects other file types, damaged images and big files", async () => {
  const user = await signIn();
  await user.upload(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "me.jpg").expect(400);
  await user.upload(await image("gif"), "me.png").expect(400);
  await user.upload((await image()).subarray(0, 20)).expect(400);
  await user.upload(Buffer.alloc(3 * 1024 * 1024)).expect(413);
  expect(await stored()).toHaveLength(0);
});

it("needs a sign-in and a CSRF token", async () => {
  const user = await signIn();
  const url = (await user.upload(await image()).expect(200)).body.user.photoUrl;
  await user.noCsrf().expect(403);
  await request(app).get(url).expect(401);
});

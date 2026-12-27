import { randomUUID } from "node:crypto";
import { doubleCsrf } from "csrf-csrf";
import type { Request, Response } from "express";
import { env, isProduction } from "../config/env";

const cookie = {
  httpOnly: true,
  sameSite: (isProduction ? "none" : "strict") as "none" | "strict",
  secure: isProduction,
  path: "/",
};

const csrf = doubleCsrf({
  getSecret: () => env.CSRF_SECRET,
  getSessionIdentifier: (req) => req.cookies.csrf_sid ?? "",
  cookieName: "csrf_token",
  cookieOptions: cookie,
});

export const csrfProtection = csrf.doubleCsrfProtection;
export const invalidCsrfTokenError = csrf.invalidCsrfTokenError;

export function issueCsrfToken(req: Request, res: Response) {
  if (!req.cookies.csrf_sid) {
    req.cookies.csrf_sid = randomUUID();
    res.cookie("csrf_sid", req.cookies.csrf_sid, cookie);
  }
  res.json({ csrfToken: csrf.generateCsrfToken(req, res) });
}

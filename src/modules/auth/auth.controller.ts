import type { CookieOptions, Request, Response } from "express";
import { isProduction } from "../../config/env";
import { ACCESS_TTL_SECONDS } from "../../lib/tokens";
import * as auth from "./auth.service";

const base: CookieOptions = { httpOnly: true, sameSite: "strict", secure: isProduction };
const accessCookie: CookieOptions = { ...base, path: "/" };
const refreshCookie: CookieOptions = { ...base, path: "/api/v1/auth" };

function setAuthCookies(res: Response, accessToken: string, refreshToken: string, maxAge: number) {
  res.cookie("access_token", accessToken, { ...accessCookie, maxAge: ACCESS_TTL_SECONDS * 1000 });
  res.cookie("refresh_token", refreshToken, { ...refreshCookie, maxAge });
}

function clearAuthCookies(res: Response) {
  res.clearCookie("access_token", accessCookie);
  res.clearCookie("refresh_token", refreshCookie);
}

export async function login(req: Request, res: Response) {
  const { user, accessToken, refreshToken } = await auth.login(req.body.identifier, req.body.password);
  setAuthCookies(res, accessToken, refreshToken, auth.SESSION_MS);
  res.json({ user });
}

export async function refresh(req: Request, res: Response) {
  const tokens = await auth.refresh(req.cookies.refresh_token);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken, tokens.expiresAt.getTime() - Date.now());
  res.status(204).end();
}

export async function logout(req: Request, res: Response) {
  await auth.logout(req.cookies.refresh_token);
  clearAuthCookies(res);
  res.status(204).end();
}

export function forgotPassword(req: Request, res: Response) {
  auth.forgotPassword(req.body.email);
  res.status(202).json({ message: "If that account exists, a reset link has been emailed" });
}

export async function resetPassword(req: Request, res: Response) {
  await auth.resetPassword(req.body.token, req.body.password);
  clearAuthCookies(res);
  res.status(204).end();
}

export function me(req: Request, res: Response) {
  res.json({ user: auth.publicUser(req.auth!.user) });
}

export async function updateProfile(req: Request, res: Response) {
  res.json({ user: await auth.updateProfile(req.auth!.user.id, req.body) });
}

export async function changePassword(req: Request, res: Response) {
  const { user, sessionId } = req.auth!;
  await auth.changePassword(user, sessionId, req.body.currentPassword, req.body.newPassword);
  res.status(204).end();
}

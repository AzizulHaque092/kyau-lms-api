import type { CookieOptions, Request, Response } from "express";
import { isProduction } from "../../config/env";
import { HttpError } from "../../lib/errors";
import { ACCESS_TTL_SECONDS } from "../../lib/tokens";
import * as photos from "./auth.photo";
import * as auth from "./auth.service";

const cookieDomain = process.env.COOKIE_DOMAIN || undefined;

const base: CookieOptions = {
  httpOnly: true,
  // Browsers accept SameSite=None only over HTTPS, so development and tests use strict.
  sameSite: isProduction ? "none" : "strict",
  secure: isProduction,
  ...(cookieDomain ? { domain: cookieDomain } : {}),
};
const accessCookie: CookieOptions = { ...base, path: "/" };
const refreshCookie: CookieOptions = { ...base, path: "/api/v1/auth" };

function setAuthCookies(res: Response, accessToken: string, refreshToken: string, maxAge: number) {
  const safeRefreshMaxAge = Math.max(maxAge, 0);
  res.cookie("access_token", accessToken, { ...accessCookie, maxAge: ACCESS_TTL_SECONDS * 1000 });
  res.cookie("refresh_token", refreshToken, { ...refreshCookie, maxAge: safeRefreshMaxAge });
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

export async function uploadPhoto(req: Request, res: Response) {
  if (!req.file) throw new HttpError(400, 'Attach the image in a field named "photo"');
  res.json({ user: await photos.setPhoto(req.auth!.user.id, req.file.buffer) });
}

export async function deletePhoto(req: Request, res: Response) {
  await photos.removePhoto(req.auth!.user.id);
  res.status(204).end();
}

export async function showPhoto(req: Request<{ userId: string }>, res: Response) {
  const data = await photos.getPhoto(req.params.userId);
  res.set({
    "Cache-Control": "private, max-age=86400",
    // Helmet's default ("same-origin") would stop the frontend on another port showing the image.
    "Cross-Origin-Resource-Policy": "same-site",
  });
  res.type("image/webp").send(data);
}

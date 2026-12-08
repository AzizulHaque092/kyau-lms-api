import { env } from "../../config/env";
import type { User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { sendPasswordResetEmail } from "../../lib/mailer";
import { dummyHash, hashPassword, verifyPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";
import { hashToken, randomToken, signAccessToken } from "../../lib/tokens";

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_MS = 30 * 60 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;

const invalidCredentials = () => new HttpError(401, "Wrong email/ID or password");
const locked = () => new HttpError(423, "Account locked. Try again in 15 minutes");
const sessionEnded = () => new HttpError(401, "Session ended. Sign in again");

export const publicUser = ({
  id,
  name,
  email,
  universityId,
  role,
  departmentId,
  phone,
  photoKey,
  mustChangePassword,
}: User) => ({
  id,
  name,
  email,
  universityId,
  role,
  /** null only for a Super Admin. */
  departmentId,
  phone,
  mustChangePassword,
  // "v" changes with each upload, so browsers don't show a cached old photo.
  photoUrl: photoKey ? `/api/v1/auth/photos/${id}?v=${photoKey.slice(7, 15)}` : null,
});

async function issueTokens(userId: string, sessionId: string) {
  const refreshToken = randomToken();
  await prisma.refreshToken.create({ data: { sessionId, tokenHash: hashToken(refreshToken) } });
  return { accessToken: signAccessToken(userId, sessionId), refreshToken };
}

// Counts the attempt BEFORE checking the password, so parallel guesses can't
// all slip in under the limit (AUTH-06).
async function checkPassword(user: User, password: string) {
  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) throw locked();

  await prisma.user.updateMany({
    where: { id: user.id, lockedUntil: { lte: now } },
    data: { failedLoginCount: 0, lockedUntil: null },
  });
  const { failedLoginCount: attempt } = await prisma.user.update({
    where: { id: user.id },
    data: { failedLoginCount: { increment: 1 } },
  });
  const lock = () =>
    prisma.user.updateMany({
      where: { id: user.id, lockedUntil: null },
      data: { lockedUntil: new Date(Date.now() + LOCK_MS) },
    });

  if (attempt > MAX_FAILED_LOGINS) {
    await lock();
    throw locked();
  }
  if (await verifyPassword(password, user.passwordHash)) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    return true;
  }
  if (attempt === MAX_FAILED_LOGINS) {
    await lock();
    throw locked();
  }
  return false;
}

export async function login(identifier: string, password: string) {
  const user = identifier.includes("@")
    ? await prisma.user.findUnique({ where: { email: identifier.toLowerCase() } })
    : await prisma.user.findUnique({ where: { universityId: identifier } });

  if (!user || user.status !== "ACTIVE") {
    await verifyPassword(password, dummyHash);
    throw invalidCredentials();
  }
  if (!(await checkPassword(user, password))) throw invalidCredentials();

  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + SESSION_MS) },
  });
  return { user: publicUser(user), ...(await issueTokens(user.id, session.id)) };
}

const revokeSession = (id: string) =>
  prisma.session.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });

export async function refresh(token: string | undefined) {
  if (!token) throw sessionEnded();
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { session: { include: { user: true } } },
  });
  if (!stored) throw sessionEnded();
  const { session } = stored;
  if (session.revokedAt || session.expiresAt <= new Date() || session.user.status !== "ACTIVE") throw sessionEnded();

  // A token presented twice means it was copied: end the whole session.
  const { count } = await prisma.refreshToken.updateMany({
    where: { id: stored.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (count === 0) {
    await revokeSession(session.id);
    throw sessionEnded();
  }
  return { ...(await issueTokens(session.userId, session.id)), expiresAt: session.expiresAt };
}

export async function logout(token: string | undefined) {
  if (!token) return;
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (stored) await revokeSession(stored.sessionId);
}

async function createAndSendReset(email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.status !== "ACTIVE") return;

  const recent = await prisma.passwordReset.findFirst({
    where: { userId: user.id, createdAt: { gt: new Date(Date.now() - RESET_COOLDOWN_MS) } },
  });
  if (recent) return;

  const token = randomToken();
  await prisma.passwordReset.create({
    data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_MS) },
  });
  await sendPasswordResetEmail(user.email, `${env.APP_URL}/reset-password?token=${token}`);
}

// Not awaited: the response is identical and equally fast whether or not the account exists.
export function forgotPassword(email: string) {
  createAndSendReset(email).catch((err) => logger.error(err, "password reset email failed"));
}

export async function resetPassword(token: string, password: string) {
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const tokenHash = hashToken(token);
    // Claiming the token in one statement means it can only be used once.
    const { count } = await tx.passwordReset.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() }, user: { status: "ACTIVE" } },
      data: { usedAt: new Date() },
    });
    if (count === 0) throw new HttpError(400, "This reset link is invalid or has expired");

    const { userId } = await tx.passwordReset.findUniqueOrThrow({ where: { tokenHash } });
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
    });
    await tx.passwordReset.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}

export async function changePassword(user: User, sessionId: string, currentPassword: string, newPassword: string) {
  if (!(await checkPassword(user, currentPassword))) throw new HttpError(400, "Current password is wrong");
  if (newPassword === currentPassword) throw new HttpError(400, "Choose a password different from the current one");

  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } }),
    prisma.passwordReset.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
    // Other devices are signed out; this one stays signed in.
    prisma.session.updateMany({
      where: { userId: user.id, id: { not: sessionId }, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function updateProfile(userId: string, data: { phone: string | null }) {
  return publicUser(await prisma.user.update({ where: { id: userId }, data }));
}

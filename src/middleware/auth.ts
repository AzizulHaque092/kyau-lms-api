import type { RequestHandler } from "express";
import type { Role, User } from "../generated/prisma/client";
import { HttpError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { verifyAccessToken } from "../lib/tokens";

declare global {
  namespace Express {
    interface Request {
      auth?: { user: User; sessionId: string };
    }
  }
}

// Reads the user from the database on every request, so logout, deactivation
// and role changes apply immediately (AUTH-04).
const authenticate =
  (allowTemporaryPassword: boolean): RequestHandler =>
  async (req, _res, next) => {
    let claims;
    try {
      claims = verifyAccessToken(req.cookies.access_token);
    } catch {
      throw new HttpError(401, "Not signed in");
    }

    const session = await prisma.session.findUnique({ where: { id: claims.sessionId }, include: { user: true } });
    if (
      !session ||
      session.userId !== claims.userId ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.user.status !== "ACTIVE"
    ) {
      throw new HttpError(401, "Not signed in");
    }
    if (session.user.mustChangePassword && !allowTemporaryPassword) {
      throw new HttpError(403, "Change your temporary password first");
    }

    req.auth = { user: session.user, sessionId: session.id };
    next();
  };

export const requireAuth = authenticate(false);

// Only for the routes a user with a temporary password needs: seeing who they are
// and replacing the password.
export const requireAuthAllowingTemporaryPassword = authenticate(true);

// Use after requireAuth: router.post("/users", requireAuth, requireRole("SUPER_ADMIN"), handler)
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth || !roles.includes(req.auth.user.role)) throw new HttpError(403, "Not allowed");
    next();
  };

import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { requireAuth, requireAuthAllowingTemporaryPassword } from "../../middleware/auth";
import { issueCsrfToken } from "../../middleware/csrf";
import { validateBody } from "../../middleware/validate";
import * as controller from "./auth.controller";
import { MAX_PHOTO_BYTES } from "./auth.photo";
import * as schema from "./auth.schema";

// Per IP. Kept generous because a whole campus may share one public address;
// the per-account lockout is the main defence against password guessing.
const limiter = (limit: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Try again later" },
  });

const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 0 },
});

export function authRouter() {
  const router = Router();
  const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Try again later" },
  });
  const resetLimit = limiter(30);
  const photoLimit = limiter(30);

  router.get("/csrf-token", issueCsrfToken);
  router.post("/login", loginLimit, validateBody(schema.loginSchema), controller.login);
  router.post("/refresh", controller.refresh);
  router.post("/logout", controller.logout);
  router.post("/forgot-password", resetLimit, validateBody(schema.forgotPasswordSchema), controller.forgotPassword);
  router.post("/reset-password", resetLimit, validateBody(schema.resetPasswordSchema), controller.resetPassword);
  router.get("/me", requireAuthAllowingTemporaryPassword, controller.me);
  router.patch("/me", requireAuth, validateBody(schema.updateProfileSchema), controller.updateProfile);
  router.post(
    "/change-password",
    requireAuthAllowingTemporaryPassword,
    validateBody(schema.changePasswordSchema),
    controller.changePassword,
  );
  // requireAuth runs first, so visitors' uploads are never read.
  router.put("/me/photo", requireAuth, photoLimit, photoUpload.single("photo"), controller.uploadPhoto);
  router.delete("/me/photo", requireAuth, controller.deletePhoto);
  router.get("/photos/:userId", requireAuth, controller.showPhoto);

  return router;
}

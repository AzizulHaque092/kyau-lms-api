import { Router } from "express";
import multer from "multer";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import * as controller from "./users.controller";
import * as schema from "./users.schema";

// Kept in memory and discarded after the import.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 } });

export function usersRouter() {
  const router = Router();
  // Department Admins see and manage only their own department (users.service).
  router.use(requireAuth, requireRole("SUPER_ADMIN", "ADMIN")); // checked before any upload is read

  router.get("/", controller.list);
  router.post("/", validateBody(schema.createUserSchema), controller.create);
  router.post("/import", upload.single("file"), controller.importFile);
  router.get("/:id", controller.get);
  router.patch("/:id", validateBody(schema.updateUserSchema), controller.update);
  router.post("/:id/temporary-password", controller.temporaryPassword);

  return router;
}

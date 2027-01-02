import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import multer, { MulterError } from "multer";
import { HttpError } from "../../lib/errors";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import * as controller from "./content.controller";
import * as schema from "./content.schema";
import { MAX_MATERIAL_BYTES, MAX_MATERIAL_MB } from "./materials.service";

// Section scoping and who may change it (its teachers; for the routine, the department too) are checked in the services;
// the role check here only keeps students' uploads from being read at all.
const teacher = requireRole("TEACHER");
const staff = requireRole("SUPER_ADMIN", "ADMIN", "DEPT_HEAD", "TEACHER");

const multipart = multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8", // Bangla and other non-Latin file names
  limits: { fileSize: MAX_MATERIAL_BYTES, files: 1, fields: 5, fieldSize: 10_000 },
}).single("file");

const upload: RequestHandler = (req, res, next) =>
  multipart(req, res, (err?: unknown) => {
    if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
      return next(new HttpError(413, `File is too large (max ${MAX_MATERIAL_MB} MB)`));
    }
    next(err);
  });

const uploadLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 200,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many uploads. Try again later" },
});

/** Mounted at /sections/:id: a section's materials and classes. */
export function sectionContentRouter() {
  const router = Router({ mergeParams: true });
  // Only these paths: every other /sections/:id request falls through to the sections router.
  router.use(["/materials", "/classes", "/routine"], requireAuth);

  router.get("/materials", controller.listMaterials);
  router.post("/materials", teacher, validateBody(schema.createLinkSchema), controller.addLink);
  router.post("/materials/upload", teacher, uploadLimit, upload, controller.uploadFile);
  router.get("/materials/:itemId/file", controller.downloadFile);
  router.patch("/materials/:itemId", teacher, validateBody(schema.updateMaterialSchema), controller.updateMaterial);
  router.delete("/materials/:itemId", teacher, controller.deleteMaterial);

  router.get("/routine", controller.sectionRoutine);
  router.post("/routine", staff, validateBody(schema.createSlotSchema), controller.addSlot);
  router.patch("/routine/:itemId", staff, validateBody(schema.updateSlotSchema), controller.updateSlot);
  router.delete("/routine/:itemId", staff, controller.deleteSlot);

  router.get("/classes", controller.listClasses);
  router.post("/classes", teacher, validateBody(schema.createClassSchema), controller.addClass);
  router.patch("/classes/:itemId", teacher, validateBody(schema.updateClassSchema), controller.updateClass);
  router.post("/classes/:itemId/cancel", teacher, controller.cancelClass);
  return router;
}

/** Mounted at /me: the caller's own timetable. */
export function myScheduleRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/schedule", controller.schedule);
  router.get("/routine", controller.myRoutine);
  return router;
}

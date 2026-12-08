import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import multer, { MulterError } from "multer";
import { HttpError } from "../../lib/errors";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { MAX_MATERIAL_BYTES, MAX_MATERIAL_MB } from "../content/materials.service";
import * as controller from "./assignments.controller";
import * as schema from "./assignments.schema";
import { MAX_SUBMISSION_FILES } from "./assignments.service";

// Section scoping and "only this section's teachers" are checked in the service.
const teacher = requireRole("TEACHER");
const student = requireRole("STUDENT");

const sizeError = (next: (err?: unknown) => void) => (err?: unknown) => {
  if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
    return next(new HttpError(413, `File is too large (max ${MAX_MATERIAL_MB} MB)`));
  }
  if (err instanceof MulterError && err.code === "LIMIT_FILE_COUNT") {
    return next(new HttpError(400, `Attach at most ${MAX_SUBMISSION_FILES} files`));
  }
  next(err);
};

const multerOptions = (files: number) => ({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8", // Bangla and other non-Latin file names
  limits: { fileSize: MAX_MATERIAL_BYTES, files, fields: 5, fieldSize: 60_000 },
});
const oneFile = multer(multerOptions(1)).single("file");
const someFiles = multer(multerOptions(MAX_SUBMISSION_FILES)).array("files", MAX_SUBMISSION_FILES);
const uploadOne: RequestHandler = (req, res, next) => oneFile(req, res, sizeError(next));
const uploadSome: RequestHandler = (req, res, next) => someFiles(req, res, sizeError(next));

const uploadLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 200,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many uploads. Try again later" },
});

/** Mounted at /sections/:id/assignments. */
export function assignmentsRouter() {
  const router = Router({ mergeParams: true });
  router.use(requireAuth);

  router.get("/", controller.list);
  router.post("/", teacher, validateBody(schema.createAssignmentSchema), controller.create);
  router.get("/:assignmentId", controller.get);
  router.patch("/:assignmentId", teacher, validateBody(schema.updateAssignmentSchema), controller.update);
  router.delete("/:assignmentId", teacher, controller.remove);

  router.post("/:assignmentId/attachments", teacher, uploadLimit, uploadOne, controller.addAttachment);
  router.get("/:assignmentId/attachments/:fileId", controller.downloadAttachment);
  router.delete("/:assignmentId/attachments/:fileId", teacher, controller.deleteAttachment);

  router.put("/:assignmentId/submission", student, uploadLimit, uploadSome, controller.submit);
  router.get("/:assignmentId/submissions", controller.listSubmissions);
  router.get("/:assignmentId/submissions/files/:fileId", controller.downloadSubmissionFile);
  router.patch(
    "/:assignmentId/submissions/:submissionId/grade",
    teacher,
    validateBody(schema.gradeSchema),
    controller.grade,
  );
  router.post("/:assignmentId/release", teacher, controller.release);
  return router;
}

/** Mounted at /me. */
export function myAssignmentsRouter() {
  const router = Router();
  router.get("/assignments", requireAuth, controller.mine);
  return router;
}

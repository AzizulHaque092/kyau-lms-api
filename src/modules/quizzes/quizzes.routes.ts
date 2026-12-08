import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import * as schema from "./quizzes.schema";
import * as service from "./quizzes.service";

// Section scoping and "only this section's teachers" are checked in the service.
const teacher = requireRole("TEACHER");
const student = requireRole("STUDENT");

type P = { id: string; quizId: string; questionId: string; attemptId: string };
type Handler = (req: Request<P>, res: Response) => Promise<unknown>;
const json =
  (fn: (req: Request<P>) => Promise<unknown>, status = 200): Handler =>
  async (req, res) => {
    res.status(status).json(await fn(req));
  };

// Autosave sends one request per answer change; this is far above what a student types.
const answerLimit = rateLimit({
  windowMs: 60_000,
  limit: 240,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many saves. Wait a moment" },
});

/** Mounted at /sections/:id/quizzes. */
export function quizzesRouter() {
  const router = Router({ mergeParams: true });
  router.use(requireAuth);
  const u = (req: Request<P>) => req.auth!.user;

  router.get(
    "/",
    json((req) => service.listQuizzes(u(req), req.params.id)),
  );
  router.post(
    "/",
    teacher,
    validateBody(schema.createQuizSchema),
    json((req) => service.createQuiz(u(req), req.params.id, req.body), 201),
  );
  router.get(
    "/:quizId",
    json((req) => service.getQuiz(u(req), req.params.id, req.params.quizId)),
  );
  router.patch(
    "/:quizId",
    teacher,
    validateBody(schema.updateQuizSchema),
    json((req) =>
      service.updateQuiz(u(req), req.params.id, req.params.quizId, req.body),
    ),
  );
  router.delete("/:quizId", teacher, async (req: Request<P>, res: Response) => {
    await service.deleteQuiz(u(req), req.params.id, req.params.quizId);
    res.status(204).end();
  });
  router.post(
    "/:quizId/publish",
    teacher,
    json((req) =>
      service.publishQuiz(u(req), req.params.id, req.params.quizId),
    ),
  );
  router.post(
    "/:quizId/unpublish",
    teacher,
    json((req) =>
      service.unpublishQuiz(u(req), req.params.id, req.params.quizId),
    ),
  );

  router.post(
    "/:quizId/questions",
    teacher,
    validateBody(schema.questionSchema),
    json(
      (req) =>
        service.addQuestion(u(req), req.params.id, req.params.quizId, req.body),
      201,
    ),
  );
  router.put(
    "/:quizId/questions/order",
    teacher,
    validateBody(schema.reorderSchema),
    json((req) =>
      service.reorderQuestions(
        u(req),
        req.params.id,
        req.params.quizId,
        req.body.questionIds,
      ),
    ),
  );
  router.put(
    "/:quizId/questions/:questionId",
    teacher,
    validateBody(schema.questionSchema),
    json((req) =>
      service.updateQuestion(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.questionId,
        req.body,
      ),
    ),
  );
  router.delete(
    "/:quizId/questions/:questionId",
    teacher,
    json((req) =>
      service.deleteQuestion(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.questionId,
      ),
    ),
  );

  router.post(
    "/:quizId/attempts",
    student,
    json((req) =>
      service.startAttempt(u(req), req.params.id, req.params.quizId),
    ),
  );
  router.get(
    "/:quizId/results",
    json((req) => service.results(u(req), req.params.id, req.params.quizId)),
  );
  router.get(
    "/:quizId/attempts/:attemptId",
    json((req) =>
      service.getAttempt(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.attemptId,
      ),
    ),
  );
  router.put(
    "/:quizId/attempts/:attemptId/answers/:questionId",
    student,
    answerLimit,
    validateBody(schema.answerSchema),
    json((req) =>
      service.saveAnswer(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.attemptId,
        req.params.questionId,
        req.body,
      ),
    ),
  );
  router.post(
    "/:quizId/attempts/:attemptId/submit",
    student,
    json((req) =>
      service.submitAttempt(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.attemptId,
      ),
    ),
  );
  router.patch(
    "/:quizId/attempts/:attemptId/answers/:questionId/grade",
    teacher,
    validateBody(schema.gradeAnswerSchema),
    json((req) =>
      service.gradeAnswer(
        u(req),
        req.params.id,
        req.params.quizId,
        req.params.attemptId,
        req.params.questionId,
        req.body,
      ),
    ),
  );
  return router;
}

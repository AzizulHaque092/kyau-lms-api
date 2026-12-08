import { Router, type Request, type Response } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { takeAttendanceSchema } from "./attendance.schema";
import * as service from "./attendance.service";

type P = { id: string; classId: string };

/** Mounted at /sections/:id/attendance. */
export function attendanceRouter() {
  const router = Router({ mergeParams: true });
  router.use(requireAuth);
  router.get("/", async (req: Request<P>, res: Response) => {
    res.json(await service.sectionAttendance(req.auth!.user, req.params.id));
  });
  router.get("/classes/:classId", async (req: Request<P>, res: Response) => {
    res.json(await service.classAttendance(req.auth!.user, req.params.id, req.params.classId));
  });
  router.put(
    "/classes/:classId",
    requireRole("TEACHER"),
    validateBody(takeAttendanceSchema),
    async (req: Request<P>, res: Response) => {
      res.json(await service.takeAttendance(req.auth!.user, req.params.id, req.params.classId, req.body));
    },
  );
  return router;
}

/** Mounted at /me. */
export function myAttendanceRouter() {
  const router = Router();
  router.get("/attendance", requireAuth, async (req: Request, res: Response) => {
    res.json(await service.myAttendance(req.auth!.user));
  });
  return router;
}

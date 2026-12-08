import { Router, type Request, type Response } from "express";
import { requireAuth } from "../../middleware/auth";
import { listNotificationsSchema } from "./notifications.schema";
import * as service from "./notifications.service";

/** Mounted at /notifications: the caller's own notifications. */
export function notificationsRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", async (req: Request, res: Response) => {
    res.json(await service.listNotifications(req.auth!.user, listNotificationsSchema.parse(req.query)));
  });
  router.get("/unread-count", async (req: Request, res: Response) => {
    res.json(await service.countUnread(req.auth!.user));
  });
  router.post("/read-all", async (req: Request, res: Response) => {
    res.json(await service.markAllRead(req.auth!.user));
  });
  router.patch("/:notificationId/read", async (req: Request<{ notificationId: string }>, res: Response) => {
    res.json(await service.markRead(req.auth!.user, req.params.notificationId));
  });
  return router;
}

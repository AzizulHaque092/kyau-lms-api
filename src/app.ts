import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import swaggerUi from "swagger-ui-express";
import { env, isProduction } from "./config/env";
import { openApiDocument } from "./docs/openapi";
import { logger } from "./lib/logger";
import { csrfProtection } from "./middleware/csrf";
import { errorHandler } from "./middleware/error";
import {
  coursesRouter,
  departmentsRouter,
  facultiesRouter,
  setupRouter,
  programsRouter,
  sectionsRouter,
  semestersRouter,
  teachersRouter,
} from "./modules/academic/academic.routes";
import { assignmentsRouter, myAssignmentsRouter } from "./modules/assignments/assignments.routes";
import { attendanceRouter, myAttendanceRouter } from "./modules/attendance/attendance.routes";
import { authRouter } from "./modules/auth/auth.routes";
import { myScheduleRouter, sectionContentRouter } from "./modules/content/content.routes";
import { notificationsRouter } from "./modules/notifications/notifications.routes";
import { quizzesRouter } from "./modules/quizzes/quizzes.routes";
import { usersRouter } from "./modules/users/users.routes";

export function createApp() {
  const app = express();
  if (isProduction) app.set("trust proxy", 1); // behind Nginx

  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use(cors({ origin: env.APP_URL, credentials: true }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  if (!isProduction) app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument()));

  // The Zoom webhook (later) must be mounted above this point: it has no CSRF token.
  app.use("/api/v1", express.json({ limit: "100kb" }), cookieParser(), csrfProtection);
  app.use("/api/v1/auth", authRouter());
  app.use("/api/v1/users", usersRouter());
  app.use("/api/v1/faculties", facultiesRouter());
  app.use("/api/v1/setup", setupRouter());
  app.use("/api/v1/departments", departmentsRouter());
  app.use("/api/v1/programs", programsRouter());
  app.use("/api/v1/semesters", semestersRouter());
  app.use("/api/v1/courses", coursesRouter());
  app.use("/api/v1/sections/:id/assignments", assignmentsRouter());
  app.use("/api/v1/sections/:id/quizzes", quizzesRouter());
  app.use("/api/v1/sections/:id/attendance", attendanceRouter());
  app.use("/api/v1/sections/:id", sectionContentRouter());
  app.use("/api/v1/sections", sectionsRouter());
  app.use("/api/v1/me", myScheduleRouter());
  app.use("/api/v1/me", myAssignmentsRouter());
  app.use("/api/v1/me", myAttendanceRouter());
  app.use("/api/v1/teachers", teachersRouter());
  app.use("/api/v1/notifications", notificationsRouter());

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}

const app = createApp();

export default app;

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
import { authRouter } from "./modules/auth/auth.routes";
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

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}

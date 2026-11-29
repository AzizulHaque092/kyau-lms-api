import type { ErrorRequestHandler } from "express";
import { MulterError } from "multer";
import { ZodError } from "zod";
import { HttpError } from "../lib/errors";
import { logger } from "../lib/logger";
import { ImportError } from "../modules/users/users.service";
import { invalidCsrfTokenError } from "./csrf";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: "Invalid input",
      details: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
  } else if (err === invalidCsrfTokenError) {
    res.status(403).json({ error: "Invalid CSRF token" });
  } else if (err instanceof MulterError) {
    const tooBig = err.code === "LIMIT_FILE_SIZE";
    res.status(tooBig ? 413 : 400).json({ error: tooBig ? "File is too large (max 2 MB)" : "Invalid upload" });
  } else if (err instanceof ImportError) {
    res.status(err.status).json({ error: err.message, rows: err.rows });
  } else if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
  } else if (err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: "Bad request" }); // e.g. malformed JSON
  } else {
    logger.error(err);
    res.status(500).json({ error: "Something went wrong" });
  }
};

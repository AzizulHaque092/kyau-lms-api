import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./lib/logger";

createApp().listen(env.PORT, (err) => {
  if (err) throw err;
  logger.info(`API on http://localhost:${env.PORT}`);
});

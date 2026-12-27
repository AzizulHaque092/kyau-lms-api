import { createApp } from "./app";
import { env } from "./config/env";
import { startReminders } from "./jobs/reminders";
import { logger } from "./lib/logger";

const app = createApp();

app.listen(env.PORT, () => {
  logger.info(`API on http://localhost:${env.PORT}`);
  startReminders();
});

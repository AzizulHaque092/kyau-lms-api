import { z } from "zod";

export const listNotificationsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** The id of the last notification of the previous page. */
  before: z.uuid().optional(),
  unread: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

export type ListNotifications = z.infer<typeof listNotificationsSchema>;

import type { User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import type { ListNotifications } from "./notifications.schema";

const view = (n: {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
}) => ({ id: n.id, type: n.type, title: n.title, body: n.body, link: n.link, readAt: n.readAt, createdAt: n.createdAt });

const unreadCount = (userId: string) => prisma.notification.count({ where: { userId, readAt: null } });

/** Newest first, a page at a time: pass the last one's id as `before` for the next page. */
export async function listNotifications(actor: User, { limit, before, unread }: ListNotifications) {
  let cursor: { createdAt: Date; id: string } | null = null;
  if (before) {
    cursor = await prisma.notification.findFirst({ where: { id: before, userId: actor.id }, select: { createdAt: true, id: true } });
    if (!cursor) throw new HttpError(400, "Unknown position in the list");
  }
  const rows = await prisma.notification.findMany({
    where: {
      userId: actor.id,
      ...(unread && { readAt: null }),
      ...(cursor && {
        OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    notifications: page.map(view),
    unreadCount: await unreadCount(actor.id),
    nextBefore: more ? page[page.length - 1].id : null,
  };
}

export async function countUnread(actor: User) {
  return { unreadCount: await unreadCount(actor.id) };
}

export async function markRead(actor: User, id: string) {
  const { count } = await prisma.notification.updateMany({
    where: { id, userId: actor.id, readAt: null },
    data: { readAt: new Date() },
  });
  if (!count && !(await prisma.notification.count({ where: { id, userId: actor.id } }))) {
    throw new HttpError(404, "Notification not found");
  }
  return countUnread(actor);
}

export async function markAllRead(actor: User) {
  await prisma.notification.updateMany({ where: { userId: actor.id, readAt: null }, data: { readAt: new Date() } });
  return { unreadCount: 0 };
}

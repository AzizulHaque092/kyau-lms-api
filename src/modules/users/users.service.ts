import { Prisma, type User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { hashPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";
import { randomToken } from "../../lib/tokens";
import { forgotPassword, publicUser } from "../auth/auth.service";
import type { ImportRow } from "./users.import";
import { createUserSchema, type CreateUser, type ListUsers, type UpdateUser } from "./users.schema";

const adminView = (user: User) => ({ ...publicUser(user), status: user.status, createdAt: user.createdAt });

// Admins never choose or see passwords. New accounts get a hash nobody knows,
// and the user sets their own through the reset link.
const unusablePasswordHash = () => hashPassword(randomToken());

const duplicate = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
    ? new HttpError(409, "That email or university ID is already in use")
    : err;

export async function listUsers({ page, limit, search, role, status }: ListUsers) {
  const contains = search ? { contains: search, mode: "insensitive" as const } : undefined;
  const where: Prisma.UserWhereInput = {
    role,
    status,
    ...(contains && { OR: [{ name: contains }, { email: contains }, { universityId: contains }] }),
  };
  const [users, total] = await prisma.$transaction([
    prisma.user.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * limit, take: limit }),
    prisma.user.count({ where }),
  ]);
  return { users: users.map(adminView), total, page, limit };
}

export async function getUser(id: string) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new HttpError(404, "User not found");
  return adminView(user);
}

export async function createUser(data: CreateUser) {
  const passwordHash = await unusablePasswordHash();
  const user = await prisma.user.create({ data: { ...data, passwordHash } }).catch((err) => {
    throw duplicate(err);
  });
  forgotPassword(user.email); // emails the link for setting a password
  return adminView(user);
}

export async function updateUser(actorId: string, id: string, data: UpdateUser) {
  const current = await prisma.user.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, "User not found");

  // Stops the last admin locking everyone out.
  const changesRole = data.role !== undefined && data.role !== current.role;
  if (id === actorId && (changesRole || data.status === "INACTIVE")) {
    throw new HttpError(400, "You can't change your own role or deactivate yourself");
  }

  const deactivated = data.status === "INACTIVE";
  const emailChanged = data.email !== undefined && data.email !== current.email;

  return prisma
    .$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id }, data });
      // Reactivating an account must not revive its old sign-ins.
      if (deactivated) {
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      // A link sent to the old address must stop working.
      if (deactivated || emailChanged) {
        await tx.passwordReset.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
      }
      return adminView(user);
    })
    .catch((err) => {
      throw duplicate(err);
    });
}

export type RowError = { row: number; field: string; message: string };

export class ImportError extends HttpError {
  constructor(public rows: RowError[]) {
    super(400, "Nothing was imported. Fix these rows and upload again");
  }
}

// All or nothing, so the admin can fix the file and upload it again.
export async function importUsers(rows: ImportRow[]) {
  const errors: RowError[] = [];
  const valid: (CreateUser & { row: number })[] = [];

  for (const { row, values } of rows) {
    const result = createUserSchema.safeParse({
      name: values.name,
      email: values.email,
      role: values.role.toUpperCase().replace(/[\s.]+/g, "_"),
      universityId: values.universityid || null,
      phone: values.phone || null,
    });
    if (result.success) valid.push({ row, ...result.data });
    else errors.push(...result.error.issues.map((i) => ({ row, field: i.path.join("."), message: i.message })));
  }

  const existing = await prisma.user.findMany({
    where: {
      OR: [
        { email: { in: valid.map((u) => u.email) } },
        { universityId: { in: valid.flatMap((u) => u.universityId ?? []) } },
      ],
    },
    select: { email: true, universityId: true },
  });

  for (const field of ["email", "universityId"] as const) {
    const taken = new Set(existing.map((u) => u[field]));
    const seen = new Set<string>();
    for (const user of valid) {
      const value = user[field];
      if (!value) continue;
      if (taken.has(value)) errors.push({ row: user.row, field, message: "Already in use" });
      else if (seen.has(value)) errors.push({ row: user.row, field, message: "Repeated in this file" });
      seen.add(value);
    }
  }
  if (errors.length) throw new ImportError(errors.sort((a, b) => a.row - b.row));

  // One hash for the batch: hashing 1000 different random strings would take minutes.
  const passwordHash = await unusablePasswordHash();
  const { count } = await prisma.user
    .createMany({ data: valid.map(({ row: _row, ...user }) => ({ ...user, passwordHash })) })
    .catch((err) => {
      throw duplicate(err);
    });
  return { imported: count };
}

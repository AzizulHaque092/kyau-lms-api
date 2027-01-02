import { ZodError } from "zod";
import { Prisma, type Role, type User, type UserStatus } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { generateTemporaryPassword, hashTemporaryPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";
import { publicUser } from "../auth/auth.service";
import type { ImportRow } from "./users.import";
import {
  createUserSchema,
  DEPARTMENT_ROLES,
  type CreateStudent,
  type CreateUser,
  type ListUsers,
  type UpdateUser,
} from "./users.schema";

const adminView = (user: User) => ({ ...publicUser(user), status: user.status, createdAt: user.createdAt });

// Admins never choose passwords. The server generates a temporary one, returns it once
// for the admin to hand over, and stores only its hash. The user must replace it at
// first sign-in (requireAuth refuses everything else until then).
async function temporaryCredentials() {
  const temporaryPassword = generateTemporaryPassword();
  return { temporaryPassword, passwordHash: await hashTemporaryPassword(temporaryPassword), mustChangePassword: true };
}

const duplicate = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
    ? new HttpError(409, "That email or university ID is already in use")
    : err;

/** Reported like a validation error, so the form highlights the field. */
const fieldError = (field: string, message: string) =>
  new ZodError([{ code: "custom", path: [field], message, input: undefined }]);

// ---- Who may manage whom -----------------------------------------------------
// Super Admin: everyone. Department Admin: the Head, teachers and students of their own
// department; they see their department's other admins but can't change them.

const isDepartmentRole = (role: Role) => (DEPARTMENT_ROLES as readonly Role[]).includes(role);

/** The department a Department Admin (or Head) works in. */
export function ownDepartment(actor: User) {
  if (!actor.departmentId) throw new HttpError(403, "Your account isn't linked to a department. Ask a Super Admin");
  return actor.departmentId;
}

const visible = (actor: User): Prisma.UserWhereInput =>
  actor.role === "SUPER_ADMIN" ? {} : { departmentId: ownDepartment(actor) };

async function findManageable(actor: User, id: string) {
  const user = await prisma.user.findFirst({ where: { id, ...visible(actor) } });
  if (!user) throw new HttpError(404, "User not found");
  if (actor.role !== "SUPER_ADMIN" && !isDepartmentRole(user.role)) {
    throw new HttpError(403, "Only a Super Admin can change admins");
  }
  return user;
}

/** Checks the actor may give this role in this department; returns the department to store. */
async function placement(actor: User, role: Role, departmentId: string | null | undefined) {
  if (actor.role !== "SUPER_ADMIN") {
    const own = ownDepartment(actor);
    if (!isDepartmentRole(role)) throw fieldError("role", "You can add Heads, teachers and students only");
    if (departmentId && departmentId !== own) throw new HttpError(403, "You can only manage users of your own department");
    return own;
  }
  if (role === "SUPER_ADMIN") return null;
  if (!departmentId) throw fieldError("departmentId", "Choose a department");
  if (!(await prisma.department.findUnique({ where: { id: departmentId } }))) {
    throw fieldError("departmentId", "That department doesn't exist");
  }
  return departmentId;
}

/** A department has at most one active Head of Department. */
async function assertSingleHead(user: { role: Role; status: UserStatus; departmentId: string | null }, exceptId?: string) {
  if (user.role !== "DEPT_HEAD" || user.status !== "ACTIVE" || !user.departmentId) return;
  const head = await prisma.user.findFirst({
    where: { departmentId: user.departmentId, role: "DEPT_HEAD", status: "ACTIVE", id: { not: exceptId } },
    include: { department: true },
  });
  if (head) throw new HttpError(409, `${head.name} is already Head of ${head.department!.code}`);
}

// ---- Users -------------------------------------------------------------------

export async function listUsers(actor: User, { page, limit, search, role, status, departmentId }: ListUsers) {
  const contains = search ? { contains: search, mode: "insensitive" as const } : undefined;
  const where: Prisma.UserWhereInput = {
    AND: [
      visible(actor),
      {
        role,
        status,
        departmentId,
        ...(contains && { OR: [{ name: contains }, { email: contains }, { universityId: contains }] }),
      },
    ],
  };
  const [users, total] = await prisma.$transaction([
    prisma.user.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * limit, take: limit }),
    prisma.user.count({ where }),
  ]);
  return { users: users.map(adminView), total, page, limit };
}

export async function getUser(actor: User, id: string) {
  const user = await prisma.user.findFirst({ where: { id, ...visible(actor) } });
  if (!user) throw new HttpError(404, "User not found");
  return adminView(user);
}

export async function createUser(actor: User, data: CreateUser) {
  const departmentId = await placement(actor, data.role, data.departmentId);
  await assertSingleHead({ role: data.role, status: "ACTIVE", departmentId });
  const { temporaryPassword, ...credentials } = await temporaryCredentials();
  const user = await prisma.user.create({ data: { ...data, departmentId, ...credentials } }).catch((err) => {
    throw duplicate(err);
  });
  return { user: adminView(user), temporaryPassword };
}

/** A new student account, enrolled in the section at once. The caller checks who may add to the section. */
export async function createEnrolledStudent(data: CreateStudent, section: { id: string; departmentId: string }) {
  const { temporaryPassword, ...credentials } = await temporaryCredentials();
  const user = await prisma.user
    .create({
      data: {
        ...data,
        role: "STUDENT",
        departmentId: section.departmentId,
        ...credentials,
        enrollments: { create: { sectionId: section.id } },
      },
    })
    .catch((err) => {
      throw duplicate(err);
    });
  return { user: adminView(user), temporaryPassword };
}

// For a user who forgot their password and can't use email, or never signed in.
// Ends their sessions and any reset links, and clears a lockout.
export async function issueTemporaryPassword(actor: User, id: string) {
  if (id === actor.id) throw new HttpError(400, "Use Change password for your own account");
  await findManageable(actor, id);
  const { temporaryPassword, ...credentials } = await temporaryCredentials();
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id, status: "ACTIVE" },
      data: { ...credentials, failedLoginCount: 0, lockedUntil: null },
    });
    if (count === 0) throw new HttpError(404, "No active user with that ID");
    await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.passwordReset.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
  });
  return { temporaryPassword };
}

export async function updateUser(actor: User, id: string, data: UpdateUser) {
  const current = id === actor.id ? actor : await findManageable(actor, id);

  const role = data.role ?? current.role;
  const changesRole = role !== current.role;
  const changesDepartment = data.departmentId !== undefined && data.departmentId !== current.departmentId;
  // Stops the last admin locking everyone out.
  if (id === actor.id && (changesRole || changesDepartment || data.status === "INACTIVE")) {
    throw new HttpError(400, "You can't change your own role or department, or deactivate yourself");
  }

  const departmentId =
    changesRole || changesDepartment
      ? await placement(actor, role, data.departmentId ?? current.departmentId)
      : current.departmentId;
  const status = data.status ?? current.status;
  if (changesRole || changesDepartment || status !== current.status) {
    await assertSingleHead({ role, status, departmentId }, id);
  }

  const deactivated = data.status === "INACTIVE";
  const emailChanged = data.email !== undefined && data.email !== current.email;

  return prisma
    .$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id }, data: { ...data, departmentId } });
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

// ---- Import ------------------------------------------------------------------

export type RowError = { row: number; field: string; message: string };

export class ImportError extends HttpError {
  constructor(
    public rows: RowError[],
    message = "Nothing was imported. Fix these rows and upload again",
  ) {
    super(400, message);
  }
}

// All or nothing, so the admin can fix the file and upload it again.
// A Department Admin's file needs no department column: everyone joins their department.
export async function importUsers(actor: User, rows: ImportRow[]) {
  const isSuper = actor.role === "SUPER_ADMIN";
  const own = isSuper ? null : ownDepartment(actor);
  const departments = await prisma.department.findMany();
  const byCode = new Map(departments.map((d) => [d.code, d]));

  const errors: RowError[] = [];
  const valid: (CreateUser & { row: number; departmentId: string | null })[] = [];

  for (const { row, values } of rows) {
    const result = createUserSchema.safeParse({
      name: values.name,
      email: values.email,
      role: values.role.toUpperCase().replace(/[\s.]+/g, "_"),
      universityId: values.universityid || null,
      phone: values.phone || null,
    });
    if (!result.success) {
      errors.push(...result.error.issues.map((i) => ({ row, field: i.path.join("."), message: i.message })));
      continue;
    }
    const user = result.data;
    const code = values.department.toUpperCase();
    const department = code ? byCode.get(code) : undefined;
    const error = (field: string, message: string) => errors.push({ row, field, message });

    if (!isSuper) {
      if (!isDepartmentRole(user.role)) error("role", "You can add Heads, teachers and students only");
      else if (code && department?.id !== own) error("department", "You can only add users to your own department");
      else valid.push({ row, ...user, departmentId: own });
    } else if (user.role === "SUPER_ADMIN") {
      valid.push({ row, ...user, departmentId: null });
    } else if (!code) error("department", "Required for this role");
    else if (!department) error("department", `No department with code ${code}`);
    else valid.push({ row, ...user, departmentId: department.id });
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

  // One Head per department, counting the file and the database.
  const heads = valid.filter((u) => u.role === "DEPT_HEAD");
  const headed = new Set(
    (
      await prisma.user.findMany({
        where: { role: "DEPT_HEAD", status: "ACTIVE", departmentId: { in: heads.map((u) => u.departmentId!) } },
        select: { departmentId: true },
      })
    ).map((u) => u.departmentId),
  );
  for (const user of heads) {
    if (headed.has(user.departmentId)) errors.push({ row: user.row, field: "role", message: "The department already has a Head" });
    headed.add(user.departmentId);
  }
  if (errors.length) throw new ImportError(errors.sort((a, b) => a.row - b.row));

  // Each user gets their own temporary password. Hashed in parallel, at the lower cost
  // that is safe for random passwords (see hashTemporaryPassword).
  const withPasswords = await Promise.all(
    valid.map(async ({ row: _row, ...user }) => ({ ...user, ...(await temporaryCredentials()) })),
  );
  const { count } = await prisma.user
    .createMany({ data: withPasswords.map(({ temporaryPassword: _p, ...user }) => user) })
    .catch((err) => {
      throw duplicate(err);
    });
  // Returned once so the admin can download and hand them out; never stored in plain text.
  return {
    imported: count,
    credentials: withPasswords.map(({ name, email, universityId, temporaryPassword }) => ({
      name,
      email,
      universityId: universityId ?? null,
      temporaryPassword,
    })),
  };
}

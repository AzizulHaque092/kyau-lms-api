import { z } from "zod";
import { phoneSchema } from "../auth/auth.schema";

export const ROLES = ["SUPER_ADMIN", "ADMIN", "DEPT_HEAD", "TEACHER", "STUDENT"] as const;
/** The roles a Department Admin may give: everyone in their department except other admins. */
export const DEPARTMENT_ROLES = ["DEPT_HEAD", "TEACHER", "STUDENT"] as const;
export const STATUSES = ["ACTIVE", "INACTIVE"] as const;

const name = z.string().trim().min(1, "Name is required").max(100);
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email").max(254));
// No "@": login uses it to tell an email from an ID.
const universityId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._/-]{1,30}$/, "Use up to 30 letters, numbers, . _ / or -");

export const createUserSchema = z.strictObject({
  name,
  email,
  universityId: universityId.nullish(),
  role: z.enum(ROLES),
  phone: phoneSchema.nullish(),
  // Required for every role except SUPER_ADMIN. A Department Admin may leave it out: it is their own.
  departmentId: z.uuid("Choose a department").nullish(),
});

/** A new student added by a section's teacher: the server sets the role and department. */
export const createStudentSchema = createUserSchema.omit({ role: true, departmentId: true });

export const updateUserSchema = createUserSchema
  .partial()
  .extend({ status: z.enum(STATUSES).optional() })
  .refine((data) => Object.keys(data).length > 0, "Nothing to update");

export const listUsersSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(STATUSES).optional(),
  departmentId: z.uuid().optional(),
});

export type CreateUser = z.infer<typeof createUserSchema>;
export type CreateStudent = z.infer<typeof createStudentSchema>;
export type UpdateUser = z.infer<typeof updateUserSchema>;
export type ListUsers = z.infer<typeof listUsersSchema>;

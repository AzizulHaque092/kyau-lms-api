import { z } from "zod";

// bcrypt ignores everything after 72 bytes, so longer passwords are rejected.
const newPassword = z
  .string()
  .min(8, "Use at least 8 characters")
  .refine((p) => Buffer.byteLength(p) <= 72, "Password is too long");

export const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(254), // email or university ID
  password: z.string().min(1).max(200),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  password: newPassword,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword,
});

export const phoneSchema = z.string().regex(/^\+?[0-9]{7,15}$/, "Enter a valid phone number");

// Strict: users must not be able to send fields such as "role".
export const updateProfileSchema = z.strictObject({ phone: phoneSchema.nullable() });

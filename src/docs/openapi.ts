import { extendZodWithOpenApi, OpenAPIRegistry, OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { z, type ZodObject } from "zod";
import * as schema from "../modules/auth/auth.schema";
import * as users from "../modules/users/users.schema";

extendZodWithOpenApi(z);

export function openApiDocument() {
  const registry = new OpenAPIRegistry();
  const add = (method: "get" | "post" | "patch", path: string, summary: string, status: number, body?: ZodObject) =>
    registry.registerPath({
      method,
      path: `/api/v1/auth${path}`,
      summary,
      tags: ["Auth"],
      request: body ? { body: { content: { "application/json": { schema: body } } } } : undefined,
      responses: { [status]: { description: "Success" } },
    });

  add("get", "/csrf-token", "Get a CSRF token (send it as x-csrf-token on POST and PATCH)", 200);
  add("post", "/login", "Log in with email or university ID", 200, schema.loginSchema);
  add("post", "/refresh", "Renew the access token", 204);
  add("post", "/logout", "Log out", 204);
  add("post", "/forgot-password", "Email a password reset link", 202, schema.forgotPasswordSchema);
  add("post", "/reset-password", "Set a new password with a reset token", 204, schema.resetPasswordSchema);
  add("get", "/me", "Current user", 200);
  add("patch", "/me", "Update own phone number", 200, schema.updateProfileSchema);
  add("post", "/change-password", "Change own password", 204, schema.changePasswordSchema);

  const photo = (method: "get" | "put" | "delete", path: string, summary: string, status: number) =>
    registry.registerPath({
      method,
      path: `/api/v1/auth${path}`,
      summary,
      tags: ["Auth"],
      request:
        method === "put"
          ? {
              body: {
                content: {
                  "multipart/form-data": { schema: z.object({ photo: z.string().openapi({ format: "binary" }) }) },
                },
              },
            }
          : method === "get"
            ? { params: z.object({ userId: z.string() }) }
            : undefined,
      responses: { [status]: { description: "Success" } },
    });
  photo("put", "/me/photo", "Upload own photo (JPEG, PNG or WebP, max 2 MB)", 200);
  photo("delete", "/me/photo", "Remove own photo", 204);
  photo("get", "/photos/{userId}", "A user's photo (signed-in users only)", 200);

  const id = z.object({ id: z.string() });
  const json = (body: z.ZodType) => ({ content: { "application/json": { schema: body } } });
  const userRoute = (
    method: "get" | "post" | "patch",
    path: string,
    summary: string,
    status: number,
    request?: Parameters<typeof registry.registerPath>[0]["request"],
  ) =>
    registry.registerPath({
      method,
      path: `/api/v1/users${path}`,
      summary,
      tags: ["Users (admin only)"],
      request,
      responses: { [status]: { description: "Success" } },
    });

  userRoute("get", "", "List and search users", 200, { query: users.listUsersSchema });
  userRoute("post", "", "Create a user and email a set-password link", 201, { body: json(users.createUserSchema) });
  userRoute("post", "/import", "Bulk-import users. Columns: name, email, role, universityId, phone", 201, {
    body: {
      content: {
        "multipart/form-data": { schema: z.object({ file: z.string().openapi({ format: "binary" }) }) },
      },
    },
  });
  userRoute("get", "/{id}", "One user", 200, { params: id });
  userRoute("patch", "/{id}", "Edit, deactivate or reactivate a user", 200, {
    params: id,
    body: json(users.updateUserSchema),
  });

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: { title: "KYAU LMS API", version: "1.0.0" },
  });
}

import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/password";

async function main() {
  const email = env.SEED_ADMIN_EMAIL?.toLowerCase();
  const password = env.SEED_ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in .env");

  // Never overwrites an existing admin's password.
  await prisma.user.upsert({
    where: { email },
    update: {},
    create: { name: "System Admin", email, role: "ADMIN", passwordHash: await hashPassword(password) },
  });
  console.log(`Admin ready: ${email}`);
}

main().finally(() => prisma.$disconnect());

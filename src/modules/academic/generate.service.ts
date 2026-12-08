import { randomInt } from "node:crypto";
import type { Prisma, Role } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { generateTemporaryPassword, hashPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";
import { KYAU_PRESET } from "./kyau-preset";

// "Generate from KYAU" (Super Admin): creates the chosen faculties, departments and programs from
// the preset, and optionally a few test accounts per department. Anything that already exists is
// kept as it is; an existing department without a faculty is placed in its preset faculty.

/** Program names compared loosely: "&" and "and", case, dots and spaces don't matter. */
const normalize = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Test accounts live under this domain, so they are easy to find and deactivate later. */
export const TEST_EMAIL_DOMAIN = "test.kyau.local";
export const TEST_ACCOUNTS = { teachers: 2, students: 5 };

/** The preset, each item marked with whether it already exists. */
export async function kyauPreview() {
  const [faculties, departments, programs] = await Promise.all([
    prisma.faculty.findMany(),
    prisma.department.findMany({ include: { faculty: { select: { code: true, name: true } } } }),
    prisma.program.findMany({ select: { name: true } }),
  ]);
  const programNames = new Set(programs.map((p) => normalize(p.name)));
  return {
    source: "Wikipedia article on Khwaja Yunus Ali University (department names and codes inferred from its program list)",
    testAccounts: TEST_ACCOUNTS,
    faculties: KYAU_PRESET.map((f) => ({
      code: f.code,
      name: f.name,
      exists: faculties.some((x) => x.code === f.code || x.name === f.name),
      departments: f.departments.map((d) => {
        const existing = departments.find((x) => x.code === d.code || x.name === d.name);
        return {
          code: d.code,
          name: d.name,
          exists: !!existing,
          // An existing department already in some faculty stays where it is.
          currentFaculty: existing?.faculty?.name ?? null,
          programs: d.programs.map((name) => ({ name, exists: programNames.has(normalize(name)) })),
        };
      }),
    })),
  };
}

type Credential = { name: string; email: string; universityId: string | null; role: Role; department: string; temporaryPassword: string };

export async function generateKyau({ departmentCodes, testAccounts }: { departmentCodes: string[]; testAccounts: boolean }) {
  const chosen = new Set(departmentCodes);
  const unknown = departmentCodes.filter((c) => !KYAU_PRESET.some((f) => f.departments.some((d) => d.code === c)));
  if (unknown.length) throw new HttpError(400, `Not in the KYAU list: ${unknown.join(", ")}`);

  const created = { faculties: 0, departments: 0, programs: 0, placedInFaculty: 0, accounts: 0 };
  const credentials: Credential[] = [];
  // One password for every test account of this run: easy to share while testing.
  const password = testAccounts ? generateTemporaryPassword() : null;
  const passwordHash = password ? await hashPassword(password) : null;

  await prisma.$transaction(
    async (tx) => {
      const programNames = new Set((await tx.program.findMany({ select: { name: true } })).map((p) => normalize(p.name)));

      for (const f of KYAU_PRESET) {
        const departments = f.departments.filter((d) => chosen.has(d.code));
        if (!departments.length) continue;

        let faculty = await tx.faculty.findFirst({ where: { OR: [{ code: f.code }, { name: f.name }] } });
        if (!faculty) {
          faculty = await tx.faculty.create({ data: { code: f.code, name: f.name } });
          created.faculties++;
        }

        for (const d of departments) {
          let department = await tx.department.findFirst({ where: { OR: [{ code: d.code }, { name: d.name }] } });
          if (!department) {
            department = await tx.department.create({ data: { code: d.code, name: d.name, facultyId: faculty.id } });
            created.departments++;
          } else if (!department.facultyId) {
            department = await tx.department.update({ where: { id: department.id }, data: { facultyId: faculty.id } });
            created.placedInFaculty++;
          }

          for (const name of d.programs) {
            if (programNames.has(normalize(name))) continue;
            await tx.program.create({ data: { name, departmentId: department.id } });
            programNames.add(normalize(name));
            created.programs++;
          }

          if (passwordHash) {
            const accounts = await testAccountsFor(tx, department.id, department.code);
            for (const a of accounts) {
              await tx.user.create({ data: { ...a, departmentId: department.id, passwordHash, mustChangePassword: false } });
              credentials.push({
                name: a.name,
                email: a.email,
                universityId: a.universityId ?? null,
                role: a.role,
                department: department.code,
                temporaryPassword: password!,
              });
            }
            created.accounts += accounts.length;
          }
        }
      }
    },
    // Many small writes; a remote database needs more than the default 5 seconds.
    { timeout: 120_000, maxWait: 10_000 },
  );

  return { created, password, credentials };
}

// ---- Test accounts --------------------------------------------------------------------

const FIRST = [
  "Abir", "Afsana", "Anika", "Arif", "Ayesha", "Fahim", "Farzana", "Habib", "Imran", "Jahid", "Lamia", "Mahin",
  "Maliha", "Mehedi", "Mim", "Nabila", "Nafisa", "Nayeem", "Nusrat", "Rafi", "Raihan", "Rumana", "Sabbir", "Sadia",
  "Sakib", "Samira", "Shanto", "Sharmin", "Tahmid", "Tania", "Tanvir", "Zarin",
];
const LAST = [
  "Ahmed", "Akter", "Alam", "Begum", "Chowdhury", "Haque", "Hasan", "Hossain", "Islam", "Jahan", "Kabir", "Karim",
  "Khan", "Mahmud", "Miah", "Rahman", "Sarkar", "Siddique", "Sultana", "Talukder", "Uddin",
];
const pick = <T,>(list: T[]) => list[randomInt(list.length)];
const digits = (n: number) => String(randomInt(10 ** n)).padStart(n, "0");

type NewUser = { name: string; email: string; role: Role; universityId?: string };

/** 1 Department Admin, a Head if the department has none, 2 teachers and 5 students, with random names. */
async function testAccountsFor(tx: Prisma.TransactionClient, departmentId: string, code: string) {
  const hasHead = await tx.user.count({ where: { departmentId, role: "DEPT_HEAD", status: "ACTIVE" } });
  const people: { role: Role; title?: string }[] = [
    { role: "ADMIN" },
    ...(hasHead ? [] : [{ role: "DEPT_HEAD" as Role, title: "Dr." }]),
    ...Array.from({ length: TEST_ACCOUNTS.teachers }, () => ({ role: "TEACHER" as Role })),
    ...Array.from({ length: TEST_ACCOUNTS.students }, () => ({ role: "STUDENT" as Role })),
  ];
  const lower = code.toLowerCase();
  const year = String(new Date().getUTCFullYear()).slice(-2);
  const users: NewUser[] = [];

  for (const p of people) {
    for (let tries = 0; tries < 20; tries++) {
      const first = pick(FIRST);
      const last = pick(LAST);
      const name = `${p.title ? `${p.title} ` : ""}${first} ${last}`;
      const universityId =
        p.role === "STUDENT" ? `${code}-${year}${digits(4)}` : p.role === "ADMIN" ? undefined : `E-${code}-${digits(3)}`;
      const email =
        p.role === "STUDENT"
          ? `${universityId!.toLowerCase()}@${TEST_EMAIL_DOMAIN}`
          : p.role === "ADMIN"
            ? `admin.${lower}.${digits(3)}@${TEST_EMAIL_DOMAIN}`
            : `${first}.${last}.${digits(2)}@${TEST_EMAIL_DOMAIN}`.toLowerCase();
      const clash =
        users.some((u) => u.email === email || (universityId && u.universityId === universityId)) ||
        (await tx.user.count({ where: { OR: [{ email }, ...(universityId ? [{ universityId }] : [])] } })) > 0;
      if (clash) continue;
      users.push({ name, email, role: p.role, universityId });
      break;
    }
  }
  return users;
}

import { z } from "zod";

const text = (label: string, max: number) => z.string().trim().min(1, `${label} is required`).max(max);
const code = (example: string) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, `Use up to 20 letters, numbers or -, e.g. ${example}`);
const id = z.uuid("Choose one from the list");
const editable = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject(shape)
    .partial()
    .refine((data) => Object.keys(data).length > 0, "Nothing to update");

// ---- Faculties, departments and programs --------------------------------------

const faculty = { name: text("Name", 150), code: code("FSE") };
export const createFacultySchema = z.strictObject(faculty);
export const updateFacultySchema = editable(faculty);

const department = {
  name: text("Name", 100),
  code: code("CSE"),
  // The faculty it belongs to; null: none.
  facultyId: id.nullable().optional(),
};
export const createDepartmentSchema = z.strictObject(department);
export const updateDepartmentSchema = editable(department);

const program = { departmentId: id, name: text("Name", 150) };
export const createProgramSchema = z.strictObject(program);
export const updateProgramSchema = editable(program);
export const listProgramsSchema = z.object({ departmentId: id.optional() });

// ---- Semesters ---------------------------------------------------------------

const date = z.iso.date("Use the format YYYY-MM-DD").transform((d) => new Date(`${d}T00:00:00Z`));
const semester = { name: text("Name", 50), startDate: date, endDate: date };
const datesInOrder = (data: { startDate?: Date; endDate?: Date }) =>
  !data.startDate || !data.endDate || data.startDate < data.endDate;
const datesMessage = { message: "The semester must end after it starts", path: ["endDate"] };

export const createSemesterSchema = z.strictObject(semester).refine(datesInOrder, datesMessage);
export const updateSemesterSchema = editable(semester).refine(datesInOrder, datesMessage);

// ---- Courses -----------------------------------------------------------------

const course = {
  programId: id,
  code: code("CSE-311"),
  title: text("Title", 150),
  credits: z.number().min(0.5, "At least 0.5").max(12, "At most 12").multipleOf(0.5, "Use steps of 0.5"),
};
export const createCourseSchema = z.strictObject(course);
export const updateCourseSchema = editable(course);
export const listCoursesSchema = z.object({
  departmentId: id.optional(),
  programId: id.optional(),
  search: z.string().trim().max(100).optional(),
});

// ---- Sections ----------------------------------------------------------------

const sectionName = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,10}$/, "Use up to 10 letters or numbers, e.g. A");

export const createSectionSchema = z.strictObject({ courseId: id, semesterId: id, name: sectionName });
export const updateSectionSchema = z.strictObject({ name: sectionName });
export const listSectionsSchema = z.object({
  semesterId: id.optional(),
  departmentId: id.optional(),
  courseId: id.optional(),
});

export const findTeachersSchema = z.object({ search: z.string().trim().max(100).optional() });

export const setTeachersSchema = z.strictObject({ teacherIds: z.array(id).max(10, "At most 10 teachers") });

export const MAX_ENROLL = 500;
// University IDs or emails, as pasted from a spreadsheet column.
export const enrollSchema = z.strictObject({
  students: z
    .array(z.string().trim().max(254))
    .transform((list) => list.filter(Boolean))
    .pipe(z.array(z.string()).min(1, "Add at least one student").max(MAX_ENROLL, `At most ${MAX_ENROLL} at a time`)),
});

// Accepts "k7qm x9ta" or "K7QMX9TA" as well as "K7QM-X9TA".
export const joinSchema = z.strictObject({
  code: z
    .string()
    .max(20)
    .transform((c) => c.replace(/[\s-]/g, "").toUpperCase())
    .pipe(z.string().length(8, "The code has 8 characters"))
    .transform((c) => `${c.slice(0, 4)}-${c.slice(4)}`),
});

/** "Generate from KYAU": which preset departments to create, and whether to add test accounts. */
export const generateKyauSchema = z.strictObject({
  departmentCodes: z.array(code("CSE")).min(1, "Choose at least one department").max(100),
  testAccounts: z.boolean().default(false),
});

export type CreateFaculty = z.infer<typeof createFacultySchema>;
export type UpdateFaculty = z.infer<typeof updateFacultySchema>;
export type CreateDepartment = z.infer<typeof createDepartmentSchema>;
export type UpdateDepartment = z.infer<typeof updateDepartmentSchema>;
export type CreateProgram = z.infer<typeof createProgramSchema>;
export type UpdateProgram = z.infer<typeof updateProgramSchema>;
export type CreateSemester = z.infer<typeof createSemesterSchema>;
export type UpdateSemester = z.infer<typeof updateSemesterSchema>;
export type CreateCourse = z.infer<typeof createCourseSchema>;
export type UpdateCourse = z.infer<typeof updateCourseSchema>;
export type ListCourses = z.infer<typeof listCoursesSchema>;
export type CreateSection = z.infer<typeof createSectionSchema>;
export type ListSections = z.infer<typeof listSectionsSchema>;

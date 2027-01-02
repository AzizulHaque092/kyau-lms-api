import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { createStudentSchema } from "../users/users.schema";
import * as controller from "./academic.controller";
import * as generate from "./generate.service";
import * as schema from "./academic.schema";

// Every signed-in user may read the catalogue (departments, programs, semesters, courses).
// Departments and semesters are university-wide: Super Admin only. Programs, courses and
// sections: also Department Admins, for their own department (checked in the services).
const superAdmin = requireRole("SUPER_ADMIN");
const admin = requireRole("SUPER_ADMIN", "ADMIN");

/** Mounted at /setup: one-off helpers for a Super Admin setting up the university. */
export function setupRouter() {
  const router = Router();
  router.use(requireAuth, superAdmin);
  router.get("/kyau", async (_req, res) => {
    res.json(await generate.kyauPreview());
  });
  router.post("/kyau", validateBody(schema.generateKyauSchema), async (req, res) => {
    res.status(201).json(await generate.generateKyau(req.body));
  });
  return router;
}

export function facultiesRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", controller.listFaculties);
  router.post("/", superAdmin, validateBody(schema.createFacultySchema), controller.createFaculty);
  router.patch("/:id", superAdmin, validateBody(schema.updateFacultySchema), controller.updateFaculty);
  router.delete("/:id", superAdmin, controller.deleteFaculty);
  return router;
}

export function departmentsRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", controller.listDepartments);
  router.post("/", superAdmin, validateBody(schema.createDepartmentSchema), controller.createDepartment);
  router.patch("/:id", superAdmin, validateBody(schema.updateDepartmentSchema), controller.updateDepartment);
  router.delete("/:id", superAdmin, controller.deleteDepartment);
  return router;
}

export function programsRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", controller.listPrograms);
  router.post("/", admin, validateBody(schema.createProgramSchema), controller.createProgram);
  router.patch("/:id", admin, validateBody(schema.updateProgramSchema), controller.updateProgram);
  router.delete("/:id", admin, controller.deleteProgram);
  return router;
}

export function semestersRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", controller.listSemesters);
  router.post("/", superAdmin, validateBody(schema.createSemesterSchema), controller.createSemester);
  router.patch("/:id", superAdmin, validateBody(schema.updateSemesterSchema), controller.updateSemester);
  router.post("/:id/make-current", superAdmin, controller.makeCurrent);
  router.delete("/:id", superAdmin, controller.deleteSemester);
  return router;
}

export function coursesRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/", controller.listCourses);
  router.post("/", admin, validateBody(schema.createCourseSchema), controller.createCourse);
  router.patch("/:id", admin, validateBody(schema.updateCourseSchema), controller.updateCourse);
  router.delete("/:id", admin, controller.deleteCourse);
  return router;
}

export function teachersRouter() {
  const router = Router();
  router.get("/", requireAuth, requireRole("SUPER_ADMIN", "ADMIN", "DEPT_HEAD"), controller.findTeachers);
  return router;
}

// Sections are scoped per role in sections.service (scope, canManage): the role checks
// here are only the first gate.
export function sectionsRouter() {
  const router = Router();
  const manager = requireRole("SUPER_ADMIN", "ADMIN", "DEPT_HEAD");
  const staff = requireRole("SUPER_ADMIN", "ADMIN", "DEPT_HEAD", "TEACHER");
  // Per IP, against guessing codes. Generous because a whole class joins at once from one network.
  const joinLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Try again later" },
  });

  router.use(requireAuth);
  router.get("/", controller.listSections);
  router.post("/", admin, validateBody(schema.createSectionSchema), controller.createSection);
  router.post("/join", requireRole("STUDENT"), joinLimit, validateBody(schema.joinSchema), controller.join);
  router.get("/:id", controller.getSection);
  router.patch("/:id", admin, validateBody(schema.updateSectionSchema), controller.renameSection);
  router.delete("/:id", admin, controller.deleteSection);
  router.post("/:id/enrollment-code", manager, controller.newEnrollmentCode);
  router.put("/:id/teachers", manager, validateBody(schema.setTeachersSchema), controller.setTeachers);
  router.get("/:id/students", staff, controller.listStudents);
  // Admins create accounts under /users.
  router.post("/:id/students", requireRole("TEACHER"), validateBody(createStudentSchema), controller.addNewStudent);
  router.post("/:id/enroll", staff, validateBody(schema.enrollSchema), controller.enroll);
  router.delete("/:id/students/:studentId", manager, controller.unenroll);
  return router;
}

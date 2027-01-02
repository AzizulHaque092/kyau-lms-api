import type { Request, Response } from "express";
import { findTeachersSchema, listCoursesSchema, listProgramsSchema, listSectionsSchema } from "./academic.schema";
import * as sections from "./sections.service";
import * as structure from "./structure.service";

type WithId = Request<{ id: string }>;
type WithStudent = Request<{ id: string; studentId: string }>;

const noContent = (res: Response) => res.status(204).end();

// ---- Departments, programs, semesters, courses --------------------------------

export const listDepartments = async (_req: Request, res: Response) => {
  res.json(await structure.listDepartments());
};
export const listFaculties = async (_req: Request, res: Response) => {
  res.json(await structure.listFaculties());
};
export const createFaculty = async (req: Request, res: Response) => {
  res.status(201).json(await structure.createFaculty(req.body));
};
export const updateFaculty = async (req: WithId, res: Response) => {
  res.json(await structure.updateFaculty(req.params.id, req.body));
};
export const deleteFaculty = async (req: WithId, res: Response) => {
  await structure.deleteFaculty(req.params.id);
  res.status(204).end();
};

export const createDepartment = async (req: Request, res: Response) => {
  res.status(201).json(await structure.createDepartment(req.body));
};
export const updateDepartment = async (req: WithId, res: Response) => {
  res.json(await structure.updateDepartment(req.params.id, req.body));
};
export const deleteDepartment = async (req: WithId, res: Response) => {
  await structure.deleteDepartment(req.params.id);
  noContent(res);
};

export const listPrograms = async (req: Request, res: Response) => {
  res.json(await structure.listPrograms(listProgramsSchema.parse(req.query).departmentId));
};
export const createProgram = async (req: Request, res: Response) => {
  res.status(201).json(await structure.createProgram(req.auth!.user, req.body));
};
export const updateProgram = async (req: WithId, res: Response) => {
  res.json(await structure.updateProgram(req.auth!.user, req.params.id, req.body));
};
export const deleteProgram = async (req: WithId, res: Response) => {
  await structure.deleteProgram(req.auth!.user, req.params.id);
  noContent(res);
};

export const listSemesters = async (_req: Request, res: Response) => {
  res.json(await structure.listSemesters());
};
export const createSemester = async (req: Request, res: Response) => {
  res.status(201).json(await structure.createSemester(req.body));
};
export const updateSemester = async (req: WithId, res: Response) => {
  res.json(await structure.updateSemester(req.params.id, req.body));
};
export const makeCurrent = async (req: WithId, res: Response) => {
  res.json(await structure.makeCurrent(req.params.id));
};
export const deleteSemester = async (req: WithId, res: Response) => {
  await structure.deleteSemester(req.params.id);
  noContent(res);
};

export const listCourses = async (req: Request, res: Response) => {
  res.json(await structure.listCourses(listCoursesSchema.parse(req.query)));
};
export const createCourse = async (req: Request, res: Response) => {
  res.status(201).json(await structure.createCourse(req.auth!.user, req.body));
};
export const updateCourse = async (req: WithId, res: Response) => {
  res.json(await structure.updateCourse(req.auth!.user, req.params.id, req.body));
};
export const deleteCourse = async (req: WithId, res: Response) => {
  await structure.deleteCourse(req.auth!.user, req.params.id);
  noContent(res);
};

// ---- Sections ----------------------------------------------------------------

export const listSections = async (req: Request, res: Response) => {
  res.json(await sections.listSections(req.auth!.user, listSectionsSchema.parse(req.query)));
};
export const getSection = async (req: WithId, res: Response) => {
  res.json(await sections.getSection(req.auth!.user, req.params.id));
};
export const createSection = async (req: Request, res: Response) => {
  res.status(201).json(await sections.createSection(req.auth!.user, req.body));
};
export const renameSection = async (req: WithId, res: Response) => {
  res.json(await sections.renameSection(req.auth!.user, req.params.id, req.body.name));
};
export const deleteSection = async (req: WithId, res: Response) => {
  await sections.deleteSection(req.auth!.user, req.params.id);
  noContent(res);
};
export const newEnrollmentCode = async (req: WithId, res: Response) => {
  res.json(await sections.newEnrollmentCode(req.auth!.user, req.params.id));
};
export const setTeachers = async (req: WithId, res: Response) => {
  res.json(await sections.setTeachers(req.auth!.user, req.params.id, req.body.teacherIds));
};
export const findTeachers = async (req: Request, res: Response) => {
  res.json(await sections.findTeachers(findTeachersSchema.parse(req.query).search));
};
export const listStudents = async (req: WithId, res: Response) => {
  res.json(await sections.listStudents(req.auth!.user, req.params.id));
};
export const enroll = async (req: WithId, res: Response) => {
  res.json(await sections.enroll(req.auth!.user, req.params.id, req.body.students));
};
export const addNewStudent = async (req: WithId, res: Response) => {
  // Carries a temporary password: it must never be cached.
  res.set("Cache-Control", "no-store").status(201).json(await sections.addNewStudent(req.auth!.user, req.params.id, req.body));
};
export const unenroll = async (req: WithStudent, res: Response) => {
  await sections.unenroll(req.auth!.user, req.params.id, req.params.studentId);
  noContent(res);
};
export const join = async (req: Request, res: Response) => {
  res.status(201).json(await sections.join(req.auth!.user, req.body.code));
};

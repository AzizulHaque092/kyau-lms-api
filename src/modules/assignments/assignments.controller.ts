import type { Request, Response } from "express";
import { submitFieldsSchema } from "./assignments.schema";
import * as service from "./assignments.service";

type InSection = Request<{ id: string }>;
type Item = Request<{ id: string; assignmentId: string }>;
type ItemFile = Request<{ id: string; assignmentId: string; fileId: string }>;
type ItemSubmission = Request<{ id: string; assignmentId: string; submissionId: string }>;

const sendFile = (res: Response, { data, fileName }: { data: Buffer; fileName: string }) =>
  // Always a download with a neutral type: the API's origin never renders uploaded content.
  res.attachment(fileName).type("application/octet-stream").set("cache-control", "private, no-store").send(data);

export const list = async (req: InSection, res: Response) => {
  res.json(await service.listAssignments(req.auth!.user, req.params.id));
};
export const get = async (req: Item, res: Response) => {
  res.json(await service.getAssignment(req.auth!.user, req.params.id, req.params.assignmentId));
};
export const create = async (req: InSection, res: Response) => {
  res.status(201).json(await service.createAssignment(req.auth!.user, req.params.id, req.body));
};
export const update = async (req: Item, res: Response) => {
  res.json(await service.updateAssignment(req.auth!.user, req.params.id, req.params.assignmentId, req.body));
};
export const remove = async (req: Item, res: Response) => {
  await service.deleteAssignment(req.auth!.user, req.params.id, req.params.assignmentId);
  res.status(204).end();
};

export const addAttachment = async (req: Item, res: Response) => {
  res.status(201).json(await service.addAttachment(req.auth!.user, req.params.id, req.params.assignmentId, req.file));
};
export const deleteAttachment = async (req: ItemFile, res: Response) => {
  await service.deleteAttachment(req.auth!.user, req.params.id, req.params.assignmentId, req.params.fileId);
  res.status(204).end();
};
export const downloadAttachment = async (req: ItemFile, res: Response) => {
  sendFile(res, await service.downloadAttachment(req.auth!.user, req.params.id, req.params.assignmentId, req.params.fileId));
};

export const submit = async (req: Item, res: Response) => {
  const fields = submitFieldsSchema.parse(req.body ?? {});
  const files = Array.isArray(req.files) ? req.files : [];
  res.json(await service.submit(req.auth!.user, req.params.id, req.params.assignmentId, fields, files));
};
export const listSubmissions = async (req: Item, res: Response) => {
  res.json(await service.listSubmissions(req.auth!.user, req.params.id, req.params.assignmentId));
};
export const downloadSubmissionFile = async (req: ItemFile, res: Response) => {
  sendFile(
    res,
    await service.downloadSubmissionFile(req.auth!.user, req.params.id, req.params.assignmentId, req.params.fileId),
  );
};
export const grade = async (req: ItemSubmission, res: Response) => {
  res.json(
    await service.grade(req.auth!.user, req.params.id, req.params.assignmentId, req.params.submissionId, req.body),
  );
};
export const release = async (req: Item, res: Response) => {
  res.json(await service.releaseGrades(req.auth!.user, req.params.id, req.params.assignmentId));
};

export const mine = async (req: Request, res: Response) => {
  res.json(await service.myAssignments(req.auth!.user));
};

import type { Request, Response } from "express";
import * as classes from "./classes.service";
import { scheduleSchema, uploadFieldsSchema } from "./content.schema";
import * as materials from "./materials.service";
import * as routine from "./routine.service";

type InSection = Request<{ id: string }>;
type Item = Request<{ id: string; itemId: string }>;

const noContent = (res: Response) => res.status(204).end();

// ---- Materials ---------------------------------------------------------------

export const listMaterials = async (req: InSection, res: Response) => {
  res.json(await materials.listMaterials(req.auth!.user, req.params.id));
};
export const addLink = async (req: InSection, res: Response) => {
  res.status(201).json(await materials.addLink(req.auth!.user, req.params.id, req.body));
};
export const uploadFile = async (req: InSection, res: Response) => {
  const fields = uploadFieldsSchema.parse(req.body ?? {});
  res.status(201).json(await materials.uploadFile(req.auth!.user, req.params.id, fields, req.file));
};
export const downloadFile = async (req: Item, res: Response) => {
  const { data, fileName } = await materials.downloadMaterial(req.auth!.user, req.params.id, req.params.itemId);
  // Always a download with a neutral type: the API's origin never renders uploaded content.
  res.attachment(fileName).type("application/octet-stream").set("cache-control", "private, no-store").send(data);
};
export const updateMaterial = async (req: Item, res: Response) => {
  res.json(await materials.updateMaterial(req.auth!.user, req.params.id, req.params.itemId, req.body));
};
export const deleteMaterial = async (req: Item, res: Response) => {
  await materials.deleteMaterial(req.auth!.user, req.params.id, req.params.itemId);
  noContent(res);
};

// ---- Routine -----------------------------------------------------------------

export const sectionRoutine = async (req: InSection, res: Response) => {
  res.json(await routine.sectionRoutine(req.auth!.user, req.params.id));
};
export const myRoutine = async (req: Request, res: Response) => {
  res.json(await routine.myRoutine(req.auth!.user));
};
export const addSlot = async (req: InSection, res: Response) => {
  res.status(201).json(await routine.addSlot(req.auth!.user, req.params.id, req.body));
};
export const updateSlot = async (req: Item, res: Response) => {
  res.json(await routine.updateSlot(req.auth!.user, req.params.id, req.params.itemId, req.body));
};
export const deleteSlot = async (req: Item, res: Response) => {
  await routine.deleteSlot(req.auth!.user, req.params.id, req.params.itemId);
  noContent(res);
};

// ---- Classes -----------------------------------------------------------------

export const listClasses = async (req: InSection, res: Response) => {
  res.json(await classes.listClasses(req.auth!.user, req.params.id));
};
export const schedule = async (req: Request, res: Response) => {
  res.json(await classes.schedule(req.auth!.user, scheduleSchema.parse(req.query)));
};
export const addClass = async (req: InSection, res: Response) => {
  res.status(201).json(await classes.addClass(req.auth!.user, req.params.id, req.body));
};
export const updateClass = async (req: Item, res: Response) => {
  res.json(await classes.updateClass(req.auth!.user, req.params.id, req.params.itemId, req.body));
};
export const cancelClass = async (req: Item, res: Response) => {
  res.json(await classes.cancelClass(req.auth!.user, req.params.id, req.params.itemId));
};

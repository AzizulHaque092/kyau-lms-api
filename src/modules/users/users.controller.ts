import type { Request, Response } from "express";
import { HttpError } from "../../lib/errors";
import { readImportFile } from "./users.import";
import { listUsersSchema } from "./users.schema";
import * as users from "./users.service";

type WithId = Request<{ id: string }>;

export async function list(req: Request, res: Response) {
  res.json(await users.listUsers(listUsersSchema.parse(req.query)));
}

export async function get(req: WithId, res: Response) {
  res.json({ user: await users.getUser(req.params.id) });
}

export async function create(req: Request, res: Response) {
  res.status(201).json({ user: await users.createUser(req.body) });
}

export async function update(req: WithId, res: Response) {
  res.json({ user: await users.updateUser(req.auth!.user.id, req.params.id, req.body) });
}

export async function importFile(req: Request, res: Response) {
  if (!req.file) throw new HttpError(400, 'Attach the file in a field named "file"');
  const rows = await readImportFile(req.file.originalname, req.file.buffer);
  res.status(201).json(await users.importUsers(rows));
}

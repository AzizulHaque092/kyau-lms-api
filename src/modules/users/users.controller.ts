import type { Request, Response } from "express";
import { HttpError } from "../../lib/errors";
import { readImportFile } from "./users.import";
import { listUsersSchema } from "./users.schema";
import * as users from "./users.service";

type WithId = Request<{ id: string }>;

export async function list(req: Request, res: Response) {
  res.json(await users.listUsers(req.auth!.user, listUsersSchema.parse(req.query)));
}

export async function get(req: WithId, res: Response) {
  res.json({ user: await users.getUser(req.auth!.user, req.params.id) });
}

// The response carries a temporary password: it must never be cached.
const noStore = (res: Response) => res.set("Cache-Control", "no-store");

export async function create(req: Request, res: Response) {
  noStore(res).status(201).json(await users.createUser(req.auth!.user, req.body));
}

export async function temporaryPassword(req: WithId, res: Response) {
  noStore(res).json(await users.issueTemporaryPassword(req.auth!.user, req.params.id));
}

export async function update(req: WithId, res: Response) {
  res.json({ user: await users.updateUser(req.auth!.user, req.params.id, req.body) });
}

export async function importFile(req: Request, res: Response) {
  if (!req.file) throw new HttpError(400, 'Attach the file in a field named "file"');
  const rows = await readImportFile(req.file.originalname, req.file.buffer);
  noStore(res).status(201).json(await users.importUsers(req.auth!.user, rows));
}

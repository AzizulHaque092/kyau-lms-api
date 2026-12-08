import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { Material, User } from "../../generated/prisma/client";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { deleteFile, readStoredFile, saveFile } from "../../lib/storage";
import { assertWritable } from "../academic/academic.common";
import { teaches, visibleSection } from "../academic/sections.service";
import type { CreateLink, UpdateMaterial, UploadFields } from "./content.schema";

export const MAX_MATERIAL_MB = 25;
export const MAX_MATERIAL_BYTES = MAX_MATERIAL_MB * 1024 * 1024;

// Notes, slides, sheets, images and archives. Files are always served as downloads, never
// shown by the API's own origin, so a disguised HTML or script file can't run there.
const EXTENSIONS = new Set(
  "pdf doc docx ppt pptx pps ppsx xls xlsx csv odt odp ods rtf txt md png jpg jpeg webp gif zip rar 7z".split(" "),
);
export const ALLOWED_EXTENSIONS = [...EXTENSIONS];

// ---- Who may do what ---------------------------------------------------------
// Read: everyone who can see the section; students only what has been released (CONT-04).
// Write: only the section's own teachers (product doc 2.2), and not in a past semester.

const canSeeUnreleased = (actor: User) => actor.role !== "STUDENT";

/** Loads a section the actor teaches and may still change. */
export async function teachingSection(actor: User, sectionId: string) {
  const section = await visibleSection(actor, sectionId);
  if (!teaches(actor, section)) throw new HttpError(403, "Only this section's teachers can do that");
  await assertWritable(section.semester);
  return section;
}

const notFound = () => new HttpError(404, "Material not found");

async function ownMaterial(actor: User, sectionId: string, id: string) {
  await teachingSection(actor, sectionId);
  const material = await prisma.material.findFirst({ where: { id, sectionId } });
  if (!material) throw notFound();
  return material;
}

type Row = Material & {
  author: { id: string; name: string };
  class: { id: string; startsAt: Date; topic: string | null } | null;
};

function view(m: Row) {
  return {
    id: m.id,
    kind: m.kind,
    title: m.title,
    description: m.description,
    url: m.kind === "LINK" ? m.url : null,
    file: m.kind === "FILE" ? { name: m.fileName!, size: m.fileSize! } : null,
    releaseAt: m.releaseAt,
    // The class it is for, if any.
    class: m.class,
    author: m.author,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

const include = {
  author: { select: { id: true, name: true } },
  class: { select: { id: true, startsAt: true, topic: true } },
} as const;

/** A material can be for one of its own section's classes only. */
async function assertClassInSection(sectionId: string, classId: string | null | undefined) {
  if (!classId) return;
  const found = await prisma.classSession.count({ where: { id: classId, sectionId } });
  if (!found) throw new HttpError(400, "That class isn't in this section");
}

// ---- Reading -----------------------------------------------------------------

export async function listMaterials(actor: User, sectionId: string) {
  await visibleSection(actor, sectionId);
  const released = canSeeUnreleased(actor)
    ? {}
    : { OR: [{ releaseAt: null }, { releaseAt: { lte: new Date() } }] };
  const rows = await prisma.material.findMany({
    where: { sectionId, ...released },
    include,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  return { materials: rows.map(view) };
}

/** The stored file and the name to save it as. */
export async function downloadMaterial(actor: User, sectionId: string, id: string) {
  await visibleSection(actor, sectionId);
  const material = await prisma.material.findFirst({ where: { id, sectionId, kind: "FILE" } });
  const hidden = material?.releaseAt && material.releaseAt > new Date() && !canSeeUnreleased(actor);
  if (!material || hidden) throw notFound();
  const data = await readStoredFile(material.fileKey!).catch(() => null);
  if (!data) throw new HttpError(404, "The file is missing. Ask your teacher to upload it again");
  return { data, fileName: material.fileName! };
}

// ---- Writing -----------------------------------------------------------------

export async function addLink(actor: User, sectionId: string, data: CreateLink) {
  await teachingSection(actor, sectionId);
  await assertClassInSection(sectionId, data.classId);
  const row = await prisma.material.create({
    data: { ...data, kind: "LINK", sectionId, authorId: actor.id },
    include,
  });
  return { material: view(row) };
}

/** Keeps the name readable but drops any path and control characters. */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  return clean.slice(-200) || "file";
}

/** The cleaned name of an uploaded file, after checking it isn't empty and its type is allowed. */
export function acceptedFileName(file: { buffer: Buffer; originalname: string }) {
  if (file.buffer.length === 0) throw new HttpError(400, `${cleanFileName(file.originalname)} is empty`);
  const fileName = cleanFileName(file.originalname);
  const extension = extname(fileName).slice(1).toLowerCase();
  if (!EXTENSIONS.has(extension)) {
    throw new HttpError(400, `This file type can't be shared. Use one of: ${ALLOWED_EXTENSIONS.join(", ")}`);
  }
  return fileName;
}

export async function uploadFile(
  actor: User,
  sectionId: string,
  fields: UploadFields,
  file: { buffer: Buffer; originalname: string } | undefined,
) {
  await teachingSection(actor, sectionId);
  await assertClassInSection(sectionId, fields.classId);
  if (!file) throw new HttpError(400, 'Attach the file in a field named "file"');
  const fileName = acceptedFileName(file);

  const fileKey = `materials/${randomUUID()}`;
  await saveFile(fileKey, file.buffer);
  try {
    const row = await prisma.material.create({
      data: { ...fields, kind: "FILE", sectionId, authorId: actor.id, fileKey, fileName, fileSize: file.buffer.length },
      include,
    });
    return { material: view(row) };
  } catch (err) {
    await discard(fileKey);
    throw err;
  }
}

export async function updateMaterial(actor: User, sectionId: string, id: string, data: UpdateMaterial) {
  const material = await ownMaterial(actor, sectionId, id);
  if (data.url !== undefined && material.kind !== "LINK") throw new HttpError(400, "Only a link has a URL");
  await assertClassInSection(sectionId, data.classId);
  const row = await prisma.material.update({ where: { id }, data, include });
  return { material: view(row) };
}

export async function deleteMaterial(actor: User, sectionId: string, id: string) {
  const material = await ownMaterial(actor, sectionId, id);
  await prisma.material.delete({ where: { id } });
  await discard(material.fileKey);
}

// A failed cleanup only leaves an unused file, so it must not fail the request.
const discard = (key: string | null) =>
  key ? deleteFile(key).catch((err) => logger.error(err, "could not delete material file")) : undefined;

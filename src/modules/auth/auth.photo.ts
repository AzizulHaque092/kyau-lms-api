import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { deleteFile, readStoredFile, saveFile } from "../../lib/storage";
import { publicUser } from "./auth.service";

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const SIZE = 256;

// Checks the file's first bytes; the name and content type sent by the client can't be trusted.
const isAllowedImage = (b: Buffer) =>
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || // JPEG
  b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || // PNG
  (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP");

// Re-encoding drops hidden metadata (such as GPS location) and anything appended to the file.
async function toAvatar(input: Buffer) {
  const invalid = new HttpError(400, "Upload a JPEG, PNG or WebP image");
  if (!isAllowedImage(input)) throw invalid;
  try {
    return await sharp(input, { limitInputPixels: 25_000_000 })
      .rotate() // apply the camera's orientation before it is stripped
      .resize(SIZE, SIZE, { fit: "cover" })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw invalid; // damaged, or too many pixels
  }
}

// A failed cleanup only leaves an unused file, so it must not fail the request.
const discard = (key: string | null) =>
  key ? deleteFile(key).catch((err) => logger.error(err, "could not delete old photo")) : undefined;

export async function setPhoto(userId: string, input: Buffer) {
  const image = await toAvatar(input);
  const photoKey = `photos/${randomUUID()}.webp`;
  await saveFile(photoKey, image);

  const { photoKey: oldKey } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const user = await prisma.user.update({ where: { id: userId }, data: { photoKey } });
  await discard(oldKey);
  return publicUser(user);
}

export async function removePhoto(userId: string) {
  const { photoKey } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await prisma.user.update({ where: { id: userId }, data: { photoKey: null } });
  await discard(photoKey);
}

export async function getPhoto(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { photoKey: true } });
  const data = user?.photoKey ? await readStoredFile(user.photoKey).catch(() => null) : null;
  if (!data) throw new HttpError(404, "No photo");
  return data;
}

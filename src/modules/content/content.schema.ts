import { z } from "zod";

const text = (label: string, max: number) => z.string().trim().min(1, `${label} is required`).max(max);
// Multipart fields arrive as strings, and an empty form field means "not set".
const blankToNull = (v: unknown) => (v === "" ? null : v);
const optionalText = (max: number) =>
  z.preprocess(blankToNull, z.string().trim().max(max).nullable().optional()).transform((v) => v || null);
// The frontend sends Dhaka time with its offset, e.g. 2027-01-15T10:00:00+06:00.
const instant = z.iso
  .datetime({ offset: true, message: "Use a date and time such as 2027-01-15T10:00:00+06:00" })
  .transform((v) => new Date(v));
const httpsUrl = z
  .string()
  .trim()
  .max(2000)
  .pipe(z.url({ protocol: /^https$/, message: "Use a full https:// link" }));
const editable = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject(shape)
    .partial()
    .refine((data) => Object.keys(data).length > 0, "Nothing to update");

// ---- Materials (CONT) --------------------------------------------------------

const nullableId = z.preprocess(blankToNull, z.uuid("Choose a class from the list").nullable().optional());

const material = {
  title: text("Title", 200),
  // The class it is for, if any.
  classId: nullableId,
  description: optionalText(2000),
  // Hidden from students until then (CONT-03).
  releaseAt: z.preprocess(blankToNull, instant.nullable().optional()).transform((v) => v ?? null),
};

export const createLinkSchema = z.strictObject({ ...material, url: httpsUrl });
/** The text fields sent along with an uploaded file. */
export const uploadFieldsSchema = z.strictObject(material);
export const updateMaterialSchema = editable({ ...material, url: httpsUrl });

// ---- Routine (set by the department or the teachers) ------------------------------------------

const mode = z.enum(["ONLINE", "IN_PERSON"]);
const duration = z.number().int("Use whole minutes").min(10, "At least 10 minutes").max(300, "At most 5 hours");
const room = optionalText(100); // IN_PERSON only, e.g. "Room 301". Empty clears it.

const slot = {
  dayOfWeek: z.number().int().min(0, "Choose a day").max(6, "Choose a day"), // 0 = Sunday
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use the 24-hour format HH:MM, e.g. 10:30"),
  durationMinutes: duration,
  mode: mode.default("IN_PERSON"),
  room,
  // ONLINE only: a standing meeting link used for every class from this slot.
  joinUrl: z.preprocess(blankToNull, httpsUrl.nullable().optional()),
};
export const createSlotSchema = z.strictObject(slot);
export const updateSlotSchema = editable({ ...slot, mode });

// ---- Classes -----------------------------------------------------------------

const classFields = {
  topic: optionalText(200), // what will be taught
  startsAt: instant,
  durationMinutes: duration,
  room,
  joinUrl: httpsUrl.optional(),
};

/** An extra class a teacher adds. Online needs a link, unless the server creates it on Zoom. */
export const createClassSchema = z.strictObject({ ...classFields, mode: mode.default("IN_PERSON") });
/** Move, switch online/in person, set the topic. createZoom: make a Zoom meeting for an online class. */
export const updateClassSchema = editable({ ...classFields, mode, createZoom: z.literal(true) });

const day = z.iso.date("Use the format YYYY-MM-DD");
export const scheduleSchema = z.object({
  from: day.optional(), // default: today in Dhaka
  days: z.coerce.number().int().min(1).max(62).default(7),
});

export type CreateLink = z.infer<typeof createLinkSchema>;
export type UploadFields = z.infer<typeof uploadFieldsSchema>;
export type UpdateMaterial = z.infer<typeof updateMaterialSchema>;
export type CreateClass = z.infer<typeof createClassSchema>;
export type UpdateClass = z.infer<typeof updateClassSchema>;
export type CreateSlot = z.infer<typeof createSlotSchema>;
export type UpdateSlot = z.infer<typeof updateSlotSchema>;

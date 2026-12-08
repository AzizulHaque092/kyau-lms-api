// The university runs on Dhaka time: UTC+6 all year, no daylight saving (NFR-12).
// A "day" here is a calendar date in Dhaka, written "YYYY-MM-DD".

const OFFSET_MS = 6 * 3600_000;
const DAY_MS = 24 * 3600_000;

/** The Dhaka calendar date of an instant. */
export const dhakaDay = (at: Date) => new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10);

/** The instant a Dhaka wall-clock time happens, e.g. ("2027-01-10", "10:30"). */
export const dhakaInstant = (day: string, time = "00:00") => new Date(`${day}T${time}:00+06:00`);

/** 0 = Sunday … 6 = Saturday. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

export const addDays = (day: string, days: number) =>
  new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** A @db.Date column (stored as midnight UTC) as "YYYY-MM-DD". */
export const dateColumn = (date: Date) => date.toISOString().slice(0, 10);

/** "HH:MM" plus minutes, e.g. ("10:00", 90) → "11:30". Wraps past midnight. */
export function addMinutes(time: string, minutes: number) {
  const [h, m] = time.split(":").map(Number);
  const total = (h * 60 + m + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export const toMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

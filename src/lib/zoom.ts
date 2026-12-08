import { env } from "../config/env";
import { HttpError } from "./errors";
import { logger } from "./logger";

// Zoom Server-to-Server OAuth (product doc, section 5). Secrets stay on the server.
// https://developers.zoom.us/docs/internal-apps/s2s-oauth/

const API = "https://api.zoom.us/v2";
const TIMEOUT_MS = 10_000;

export const isZoomConfigured = () => !!(env.ZOOM_ACCOUNT_ID && env.ZOOM_CLIENT_ID && env.ZOOM_CLIENT_SECRET);

const unavailable = () =>
  new HttpError(502, "Zoom didn't respond as expected. Try again, or paste a meeting link instead");

// ---- Access token: valid about an hour, cached until a minute before it expires ----

let cached: { token: string; expiresAt: number } | null = null;
let pending: Promise<string> | null = null;

async function fetchToken() {
  const credentials = Buffer.from(`${env.ZOOM_CLIENT_ID}:${env.ZOOM_CLIENT_SECRET}`).toString("base64");
  const url = `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(env.ZOOM_ACCOUNT_ID!)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Basic ${credentials}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    logger.error({ status: res.status, body: await res.text().catch(() => "") }, "zoom token request failed");
    throw unavailable();
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 };
  return data.access_token;
}

function accessToken() {
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.token);
  pending ??= fetchToken().finally(() => {
    pending = null;
  });
  return pending;
}

/** For tests: forget the cached token. */
export const resetZoomToken = () => {
  cached = null;
};

async function zoom(method: "POST" | "PATCH" | "DELETE", path: string, body?: object) {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    logger.error(err, "zoom request failed");
    throw unavailable();
  }
  if (res.status === 401) cached = null; // revoked or rotated credentials: fetch a new token next time
  return res;
}

// ---- Meetings ----------------------------------------------------------------

export type MeetingInput = { topic: string; startsAt: Date; durationMinutes: number };

// Zoom wants "yyyy-MM-ddTHH:mm:ssZ" (UTC, no milliseconds).
const zoomTime = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

const meetingBody = ({ topic, startsAt, durationMinutes }: MeetingInput) => ({
  topic: topic.slice(0, 200),
  type: 2, // scheduled
  start_time: zoomTime(startsAt),
  timezone: "Asia/Dhaka",
  duration: durationMinutes,
  settings: { waiting_room: true, mute_upon_entry: true, join_before_host: false },
});

export async function createMeeting(input: MeetingInput) {
  const res = await zoom("POST", `/users/${encodeURIComponent(env.ZOOM_HOST_USER)}/meetings`, meetingBody(input));
  if (res.status !== 201) {
    logger.error({ status: res.status, body: await res.text().catch(() => "") }, "zoom create meeting failed");
    throw unavailable();
  }
  const data = (await res.json()) as { id: number; join_url: string; start_url: string };
  return { zoomMeetingId: String(data.id), joinUrl: data.join_url, startUrl: data.start_url };
}

export async function updateMeeting(meetingId: string, input: MeetingInput) {
  const res = await zoom("PATCH", `/meetings/${encodeURIComponent(meetingId)}`, meetingBody(input));
  if (res.status !== 204) {
    logger.error({ status: res.status, body: await res.text().catch(() => "") }, "zoom update meeting failed");
    throw unavailable();
  }
}

/** A meeting that Zoom no longer has (deleted there by hand) counts as deleted. */
export async function deleteMeeting(meetingId: string) {
  const res = await zoom("DELETE", `/meetings/${encodeURIComponent(meetingId)}`);
  if (res.status !== 204 && res.status !== 404) {
    logger.error({ status: res.status, body: await res.text().catch(() => "") }, "zoom delete meeting failed");
    throw unavailable();
  }
}

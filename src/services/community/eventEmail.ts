/**
 * @file eventEmail.ts
 * @description What an event email carries besides the usual text: a
 *   "join" button with the meeting link and a calendar invite (.ics) that
 *   Gmail, Outlook and Apple Mail turn into "add to calendar".
 *
 *   Kept apart from events.service so notifications.service can use it
 *   without importing events.service (which imports notifications.service).
 *
 *   The invite has a fixed UID per event and a SEQUENCE that grows with
 *   every change, so a changed time replaces the old entry in the member's
 *   calendar and a cancellation removes it.
 */
import { pool } from "../../db/supabase";
import { APP_TIMEZONE } from "../../config/app";
import { EMAIL_FROM } from "../../config/community";

export type EventRow = {
  id: string;
  title: string;
  description: string;
  starts_at: Date;
  ends_at: Date;
  meeting_url: string;
  host_name: string | null;
  status: "scheduled" | "cancelled";
  sequence: number;
};

export type EmailAttachment = { filename: string; content: string; contentType: string };

export const EVENT_KINDS = ["event_new", "event_updated", "event_cancelled", "event_reminder"];

const dateFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", {
  timeZone: APP_TIMEZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const timeFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", {
  timeZone: APP_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** "الخميس، 10 ديسمبر 2026 · 19:00 - 20:30" in the platform's time zone. */
export function eventWhen(e: { starts_at: Date; ends_at: Date }): string {
  return `${dateFmt.format(e.starts_at)} · ${timeFmt.format(e.starts_at)} - ${timeFmt.format(e.ends_at)}`;
}

/** Zoom, Google Meet, Teams or a generic label, from the link's host. */
export function meetingProvider(url: string): "zoom" | "meet" | "teams" | "other" {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "other";
  }
  if (host === "zoom.us" || host.endsWith(".zoom.us")) return "zoom";
  if (host === "meet.google.com") return "meet";
  if (host === "teams.microsoft.com" || host === "teams.live.com") return "teams";
  return "other";
}

const icsText = (v: string) =>
  v
    .replace(/\\/g, "\\\\")
    .replace(/[,;]/g, (c) => `\\${c}`)
    .replace(/\r?\n/g, "\\n");

const icsDate = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** RFC 5545 asks for lines of at most 75 octets; longer ones are folded. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 73) {
      out.push(cur);
      cur = " ";
      bytes = 1;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n");
}

function organizerAddress(): string {
  const m = /<([^>]+)>/.exec(EMAIL_FROM);
  return (m ? m[1] : EMAIL_FROM) || process.env.MAIL_USER || "no-reply@lubnaspace.com";
}

export function eventIcs(e: EventRow, attendeeEmail: string | null): string {
  const cancelled = e.status === "cancelled";
  const description = [
    e.description,
    e.host_name ? `مع ${e.host_name}` : "",
    cancelled ? "" : `رابط الجلسة: ${e.meeting_url}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Lubna Space//Community//AR",
    "CALSCALE:GREGORIAN",
    `METHOD:${cancelled ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${e.id}@lubnaspace`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(e.starts_at)}`,
    `DTEND:${icsDate(e.ends_at)}`,
    `SUMMARY:${icsText(e.title)}`,
    `DESCRIPTION:${icsText(description)}`,
    cancelled ? "" : `LOCATION:${icsText(e.meeting_url)}`,
    cancelled ? "" : `URL:${e.meeting_url}`,
    `ORGANIZER;CN=Lubna Space:mailto:${organizerAddress()}`,
    attendeeEmail
      ? `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${attendeeEmail}`
      : "",
    `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .map(fold)
    .join("\r\n");
}

/**
 * Extras for one event email: the join button (not for a cancellation) and
 * the invite. null when the event no longer exists.
 */
export async function eventEmailExtras(
  eventId: string,
  recipientEmail: string,
): Promise<{
  action: { label: string; url: string } | null;
  attachments: EmailAttachment[];
} | null> {
  const { rows } = await pool.query<EventRow>(
    `SELECT id, title, description, starts_at, ends_at, meeting_url, host_name, status, sequence
       FROM public.community_events WHERE id = $1`,
    [eventId],
  );
  const e = rows[0];
  if (!e) return null;
  const ics = eventIcs(e, recipientEmail);
  return {
    action:
      e.status === "scheduled" && e.ends_at > new Date()
        ? { label: "الانضمام إلى الجلسة", url: e.meeting_url }
        : null,
    attachments: [
      {
        filename: e.status === "cancelled" ? "cancel.ics" : "invite.ics",
        content: ics,
        contentType: `text/calendar; charset=utf-8; method=${e.status === "cancelled" ? "CANCEL" : "REQUEST"}`,
      },
    ],
  };
}

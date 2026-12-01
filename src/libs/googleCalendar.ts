/**
 * @file googleCalendar.ts
 * @description
 *   Google Calendar helpers (service account). Each confirmed booking gets an
 *   event on GOOGLE_CALENDAR_ID and a Jitsi meeting link. Invitations to the
 *   patient and specialist are sent by email with an ICS file (see mailer.ts).
 */

import { google } from "googleapis";
import { APP_TIMEZONE, GOOGLE_CALENDAR_ID } from "../config/app";

interface CreateEventParams {
  patientName: string;
  specialistName: string;
  startsAt: string;
  endsAt: string;
  bookingId: string;
}

export interface CalendarResult {
  googleEventId: string | null;
  googleMeetUrl: string | null;
  calendarProvider: string | null;
}

function getCalendarClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "{}");
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/calendar.events"],
  });
  return google.calendar({ version: "v3", auth });
}

export async function createCalendarEvent({
  patientName,
  specialistName,
  startsAt,
  endsAt,
  bookingId,
}: CreateEventParams): Promise<CalendarResult> {
  const meetUrl = `https://meet.jit.si/pureself-${bookingId}`;
  const calendar = getCalendarClient();

  // A calendar outage should not block confirming the booking: the email + ICS
  // invitation still carry the meeting link.
  let eventId: string | null = null;
  try {
    const event = await calendar.events.insert({
    calendarId: GOOGLE_CALENDAR_ID,
    sendUpdates: "none",
    requestBody: {
      summary: `جلسة مع ${patientName}`,
      description: `جلسة استشارة مع المختصة ${specialistName}\n${meetUrl}`,
      location: meetUrl,
      start: { dateTime: startsAt, timeZone: APP_TIMEZONE },
      end: { dateTime: endsAt, timeZone: APP_TIMEZONE },
    },
    });
    eventId = event.data.id ?? null;
  } catch (err) {
    console.error("Failed to create calendar event:", err);
  }

  return {
    googleEventId: eventId,
    googleMeetUrl: meetUrl,
    calendarProvider: "google",
  };
}

/** Deletes a calendar event. Never throws: failures are logged. */
export async function deleteCalendarEvent(googleEventId: string) {
  if (!googleEventId) return;
  try {
    await getCalendarClient().events.delete({
      calendarId: GOOGLE_CALENDAR_ID,
      eventId: googleEventId,
      sendUpdates: "none",
    });
  } catch (err) {
    console.error("Failed to delete calendar event:", err);
  }
}

-- 006_community_events.up.sql
-- Community calendar: live sessions (Zoom, Google Meet...) that admins and
-- specialists add. Active members see them and get an email with a calendar
-- invite when one is added, changed or cancelled, and a reminder a day before.

CREATE TABLE public.community_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description   text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  meeting_url   text NOT NULL CHECK (meeting_url ~ '^https://' AND char_length(meeting_url) <= 500),
  host_name     text CHECK (host_name IS NULL OR char_length(host_name) <= 120),
  status        text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  -- Bumped on every change members are told about, so calendar apps update the invite
  sequence      integer NOT NULL DEFAULT 0,
  created_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  -- A notice members still have to get; the scheduler (or the request that
  -- made the change, right away) claims and sends it exactly once
  pending_notice    text CHECK (pending_notice IN ('event_new', 'event_updated', 'event_cancelled')),
  pending_notice_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  notified_at   timestamptz,
  reminded_at   timestamptz,
  cancelled_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (ends_at <= starts_at + interval '12 hours')
);
CREATE INDEX community_events_starts_idx ON public.community_events (starts_at);
CREATE TRIGGER community_events_touch BEFORE UPDATE ON public.community_events
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

ALTER TABLE public.community_notifications DROP CONSTRAINT community_notifications_kind_check;
ALTER TABLE public.community_notifications ADD CONSTRAINT community_notifications_kind_check
  CHECK (kind IN (
    'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
    'membership_activated', 'expiring_soon', 'expired', 'custom',
    'event_new', 'event_updated', 'event_cancelled', 'event_reminder'));

-- 005_community_watch_time.up.sql
-- Real watch time per playback session, for the analytics page.
-- The server adds the forward movement of the playback position between two
-- reports, capped by the real time between them, so pauses and seeking ahead
-- are not counted as watching.
ALTER TABLE public.community_playback_sessions
  ADD COLUMN watched_seconds integer NOT NULL DEFAULT 0 CHECK (watched_seconds >= 0),
  ADD COLUMN last_position   integer CHECK (last_position IS NULL OR last_position >= 0),
  ADD COLUMN last_report_at  timestamptz;

CREATE INDEX community_playback_started_idx ON public.community_playback_sessions (started_at);
CREATE INDEX community_members_joined_idx ON public.community_members (joined_at) WHERE joined_at IS NOT NULL;

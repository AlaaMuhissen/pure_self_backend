-- 005_community_watch_time.down.sql
DROP INDEX IF EXISTS public.community_members_joined_idx;
DROP INDEX IF EXISTS public.community_playback_started_idx;
ALTER TABLE public.community_playback_sessions
  DROP COLUMN IF EXISTS last_report_at,
  DROP COLUMN IF EXISTS last_position,
  DROP COLUMN IF EXISTS watched_seconds;

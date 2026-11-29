-- 003_community_videos.down.sql
DROP INDEX IF EXISTS public.community_videos_status_idx;
ALTER TABLE public.community_videos
  DROP COLUMN IF EXISTS last_checked_at,
  DROP COLUMN IF EXISTS encode_progress,
  DROP COLUMN IF EXISTS cover_path;

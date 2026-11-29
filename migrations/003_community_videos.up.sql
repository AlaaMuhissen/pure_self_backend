-- 003_community_videos.up.sql
-- Video library additions: an optional cover image (private bucket path),
-- processing progress, and a description of the last processing error.
ALTER TABLE public.community_videos
  ADD COLUMN cover_path      text,
  ADD COLUMN encode_progress integer NOT NULL DEFAULT 0 CHECK (encode_progress BETWEEN 0 AND 100),
  ADD COLUMN last_checked_at timestamptz;

-- Per-category ordering in the library and quick lookups by status
CREATE INDEX community_videos_status_idx ON public.community_videos (status);

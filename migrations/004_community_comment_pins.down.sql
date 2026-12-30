-- 004_community_comment_pins.down.sql
DROP INDEX IF EXISTS public.community_comments_one_pin_idx;
ALTER TABLE public.community_comments
  DROP CONSTRAINT IF EXISTS community_comments_pin_top_level,
  DROP COLUMN IF EXISTS pinned_by,
  DROP COLUMN IF EXISTS pinned_at;

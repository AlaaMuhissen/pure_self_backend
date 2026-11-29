-- 004_community_comment_pins.up.sql
-- Staff (admin or specialist) can pin one top-level comment per post.
ALTER TABLE public.community_comments
  ADD COLUMN pinned_at timestamptz,
  ADD COLUMN pinned_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT community_comments_pin_top_level CHECK (pinned_at IS NULL OR parent_id IS NULL);

-- At most one pinned comment per post
CREATE UNIQUE INDEX community_comments_one_pin_idx
  ON public.community_comments (post_id) WHERE pinned_at IS NOT NULL;

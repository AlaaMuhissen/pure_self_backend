-- 006_community_events.down.sql
DELETE FROM public.community_notifications
 WHERE kind IN ('event_new', 'event_updated', 'event_cancelled', 'event_reminder');
ALTER TABLE public.community_notifications DROP CONSTRAINT community_notifications_kind_check;
ALTER TABLE public.community_notifications ADD CONSTRAINT community_notifications_kind_check
  CHECK (kind IN (
    'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
    'membership_activated', 'expiring_soon', 'expired', 'custom'));
DROP TABLE IF EXISTS public.community_events;

-- 001_community_core.down.sql
-- Removes the community module. Existing tables are not touched.

DROP TABLE IF EXISTS public.community_audit_log;
DROP TABLE IF EXISTS public.community_deliveries;
DROP TABLE IF EXISTS public.community_push_subscriptions;
DROP TABLE IF EXISTS public.community_notification_prefs;
DROP TABLE IF EXISTS public.community_notifications;
DROP TABLE IF EXISTS public.community_bans;
DROP TABLE IF EXISTS public.community_comment_likes;
DROP TABLE IF EXISTS public.community_likes;
DROP TABLE IF EXISTS public.community_comment_reports;
DROP TABLE IF EXISTS public.community_comments;
DROP TABLE IF EXISTS public.community_post_views;
DROP TABLE IF EXISTS public.community_playback_sessions;
DROP TABLE IF EXISTS public.community_video_progress;
DROP TABLE IF EXISTS public.community_videos;
DROP TABLE IF EXISTS public.community_video_categories;
DROP TABLE IF EXISTS public.community_grants;
DROP TABLE IF EXISTS public.community_post_media;
DROP TABLE IF EXISTS public.community_posts;
DROP TABLE IF EXISTS public.community_member_reminders;
DROP TABLE IF EXISTS public.community_admin_notes;
DROP TABLE IF EXISTS public.community_periods;
DROP TABLE IF EXISTS public.community_payments;
DROP TABLE IF EXISTS public.community_members;
DROP TABLE IF EXISTS public.community_settings;
DROP FUNCTION IF EXISTS public.community_touch_updated_at();

-- 011_welcome_text_and_renewal_reminders.down.sql
DELETE FROM public.community_notifications WHERE kind = 'membership_last_day';
ALTER TABLE public.community_notifications DROP CONSTRAINT community_notifications_kind_check;
ALTER TABLE public.community_notifications ADD CONSTRAINT community_notifications_kind_check
  CHECK (kind IN (
    'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
    'membership_activated', 'expiring_soon', 'expired', 'custom',
    'event_new', 'event_updated', 'event_cancelled', 'event_reminder',
    'membership_welcome', 'payment_receipt'));
DELETE FROM public.community_member_reminders WHERE kind = 'last_day';
ALTER TABLE public.community_member_reminders DROP CONSTRAINT IF EXISTS community_member_reminders_kind_check;
ALTER TABLE public.community_member_reminders ADD CONSTRAINT community_member_reminders_kind_check
  CHECK (kind IN ('expiring_soon', 'expired'));
ALTER TABLE public.community_settings ALTER COLUMN expiry_warning_days SET DEFAULT 7;
ALTER TABLE public.community_settings DROP COLUMN IF EXISTS welcome_email_text;
ALTER TABLE public.community_settings DROP COLUMN IF EXISTS welcome_email_subject;

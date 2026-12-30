-- 009_member_welcome_and_receipts.down.sql
DELETE FROM public.community_notifications WHERE kind IN ('membership_welcome', 'payment_receipt');
ALTER TABLE public.community_notifications DROP CONSTRAINT community_notifications_kind_check;
ALTER TABLE public.community_notifications ADD CONSTRAINT community_notifications_kind_check
  CHECK (kind IN (
    'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
    'membership_activated', 'expiring_soon', 'expired', 'custom',
    'event_new', 'event_updated', 'event_cancelled', 'event_reminder'));
ALTER TABLE public.community_payments DROP COLUMN IF EXISTS receipt_sent_at;
ALTER TABLE public.community_payments DROP COLUMN IF EXISTS receipt_no;
ALTER TABLE public.community_members DROP COLUMN IF EXISTS welcome_sent_at;

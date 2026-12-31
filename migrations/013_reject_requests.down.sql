-- 013_reject_requests.down.sql
UPDATE public.community_members SET status = 'pending' WHERE status = 'rejected';
ALTER TABLE public.community_members DROP CONSTRAINT IF EXISTS community_members_status_check;
ALTER TABLE public.community_members ADD CONSTRAINT community_members_status_check
  CHECK (status IN ('pending', 'active', 'expired', 'suspended', 'revoked'));
ALTER TABLE public.community_settings DROP COLUMN IF EXISTS rejected_whatsapp_message;

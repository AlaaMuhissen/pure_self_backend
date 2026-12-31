-- 013_reject_requests.up.sql
-- The admin can reject a join request. The member then sees "contact the
-- team on WhatsApp" with its own message instead of the join button.
ALTER TABLE public.community_members DROP CONSTRAINT IF EXISTS community_members_status_check;
ALTER TABLE public.community_members ADD CONSTRAINT community_members_status_check
  CHECK (status IN ('pending', 'active', 'expired', 'suspended', 'revoked', 'rejected'));
ALTER TABLE public.community_settings
  ADD COLUMN rejected_whatsapp_message text NOT NULL
    DEFAULT 'مرحبًا، أرغب بالاستفسار عن طلب انضمامي إلى المجتمع. حسابي: {email}';

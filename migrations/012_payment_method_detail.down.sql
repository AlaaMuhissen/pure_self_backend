-- 012_payment_method_detail.down.sql
ALTER TABLE public.community_payments DROP COLUMN IF EXISTS method_detail;

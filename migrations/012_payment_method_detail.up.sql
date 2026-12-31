-- 012_payment_method_detail.up.sql
-- What "other" means for a payment method (written by the admin).
ALTER TABLE public.community_payments
  ADD COLUMN method_detail text CHECK (method_detail IS NULL OR char_length(method_detail) <= 100);

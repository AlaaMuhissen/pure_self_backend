-- 010_payment_methods_bit_paybox.down.sql
-- Bit and PayBox payments become 'other' (the reference and notes are kept).
UPDATE public.community_payments SET method = 'other' WHERE method IN ('bit', 'paybox');
ALTER TABLE public.community_payments DROP CONSTRAINT community_payments_method_check;
ALTER TABLE public.community_payments ADD CONSTRAINT community_payments_method_check
  CHECK (method IN ('whatsapp', 'cash', 'bank_transfer', 'other', 'provider'));
ALTER TABLE public.community_payments ALTER COLUMN method SET DEFAULT 'whatsapp';

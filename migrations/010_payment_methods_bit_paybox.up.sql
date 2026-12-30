-- 010_payment_methods_bit_paybox.up.sql
-- Bit and PayBox as payment methods. 'whatsapp' stays for older payments.
ALTER TABLE public.community_payments DROP CONSTRAINT community_payments_method_check;
ALTER TABLE public.community_payments ADD CONSTRAINT community_payments_method_check
  CHECK (method IN ('bit', 'paybox', 'bank_transfer', 'cash', 'other', 'whatsapp', 'provider'));
ALTER TABLE public.community_payments ALTER COLUMN method SET DEFAULT 'bit';

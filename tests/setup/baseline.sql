-- baseline.sql — tests/setup
--
-- The part of the existing schema the community tests depend on: the users
-- table. The real production tables were created in Supabase before
-- migrations existed; this file only recreates what the tests need, so a
-- fresh Postgres can run them. It is never applied to a real database.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clerk_user_id       text UNIQUE,
  email               text,
  role                text NOT NULL DEFAULT 'user',
  subscription_active boolean DEFAULT false,
  name                text,
  username            text,
  profile_image       text,
  palette_id          text,
  created_at          timestamptz DEFAULT now(),
  updated_at          timestamptz DEFAULT now()
);

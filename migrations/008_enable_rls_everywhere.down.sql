-- 008_enable_rls_everywhere.down.sql
-- Turns RLS back off for the tables 008 turned it on for. The community
-- tables keep it (001 turned it on for them), except community_events,
-- which 006 created without it.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
       AND (c.relname NOT LIKE 'community\_%' OR c.relname = 'community_events')
  LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END $$;

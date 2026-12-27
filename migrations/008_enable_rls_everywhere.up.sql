-- 008_enable_rls_everywhere.up.sql
-- Turns on Row Level Security for every table in the public schema
-- (users, content, bookings, session reports and the rest; the community
-- tables already had it since 001).
--
-- Why: Supabase also exposes the public schema through its own web API
-- (PostgREST) to anyone holding the project's anon key. The site never uses
-- that API, but with RLS on and no policies, that API returns nothing, so a
-- leaked anon key reads no user data.
--
-- The backend is not affected: it connects as the role that owns these
-- tables (or one with BYPASSRLS), and the owner is not subject to RLS unless
-- FORCE is set, which this migration does not do. A table this role could
-- not read afterwards is skipped with a notice instead of being locked.
DO $$
DECLARE
  r record;
  can_bypass boolean;
BEGIN
  SELECT rolbypassrls OR rolsuper INTO can_bypass FROM pg_roles WHERE rolname = current_user;
  FOR r IN
    SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  LOOP
    IF can_bypass OR pg_has_role(current_user, r.owner, 'MEMBER') THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
    ELSE
      RAISE NOTICE 'Skipped public.% (owned by %, which this role cannot act for)', r.relname, r.owner;
    END IF;
  END LOOP;
END $$;

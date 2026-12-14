-- ────────────────────────────────────────────────
-- Closes the hole Supabase opens by default.
--
-- Supabase grants the `anon` and `authenticated` roles full INSERT / UPDATE /
-- DELETE / SELECT on every table created in `public`, and PostgREST exposes
-- those tables at https://<ref>.supabase.co/rest/v1/<table>. The publishable
-- ("anon") key is public by design. With RLS off, anyone holding it could read
-- every phone number and rewrite or delete every row over HTTPS — without ever
-- reaching this API.
--
-- The API does not need those roles: it connects as `postgres`, the table owner,
-- and a table owner bypasses RLS. So this file:
--   1. enables row level security on every public table (no policies = deny),
--   2. revokes the blanket grants from anon / authenticated, and
--   3. stops default privileges from re-granting them to future tables.
--
-- Applied automatically by scripts/migrate.mjs. Safe on plain Postgres too:
-- the role-specific steps are skipped when those roles do not exist.
-- ────────────────────────────────────────────────

DO $$
DECLARE
    tbl record;
BEGIN
    FOR tbl IN
        SELECT c.relname
          FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace
           AND c.relkind = 'r'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.relname);
    END LOOP;
END $$;

DO $$
DECLARE
    grantee text;
BEGIN
    FOREACH grantee IN ARRAY ARRAY['anon', 'authenticated']
    LOOP
        CONTINUE WHEN to_regrole(grantee) IS NULL;

        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', grantee);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', grantee);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', grantee);

        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', grantee);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', grantee);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', grantee);
    END LOOP;
END $$;

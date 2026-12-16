-- ---------------------------------------------------------------------------
-- SUPERSEDED BY 0013. This migration is a no-op and always was.
--
-- It revokes two columns from roles that hold a table wide SELECT on the same
-- table. PostgreSQL privileges are additive, so the table grant keeps covering
-- every column and nothing is actually revoked -- the statement succeeds and
-- changes nothing. 0013 does this correctly. Left in place because it has
-- already been applied; harmless to re-run.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Stop one doctor reading another's registration IP and device.
--
-- Every signed-in user can read the whole profiles table, which is deliberate:
-- the patient app lists doctors, and a secretary needs the name of the doctor
-- they work for. What was never meant to travel with that is the pair of audit
-- columns written at sign-up. They record where a person registered from, they
-- are written by the server and read by nobody, and a colleague has no reason
-- to see them.
--
-- Row level security cannot express this, because the restriction is on a
-- column rather than a row. Column level privileges can, so the grant itself
-- is narrowed instead.
--
-- The service role is unaffected: it bypasses these grants entirely, so the
-- admin endpoints that still select every column keep working, and so does
-- anything written to these columns at registration.
-- ---------------------------------------------------------------------------

begin;

revoke select (created_from_ip, created_from_device)
  on public.profiles
  from authenticated, anon;

commit;

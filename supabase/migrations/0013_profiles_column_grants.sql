-- ---------------------------------------------------------------------------
-- Actually hide the registration IP and device. 0012 tried and could not.
--
-- 0012 issued a column level REVOKE against created_from_ip and
-- created_from_device. That cannot work, and it reported success anyway:
-- PostgreSQL privileges are additive, and `authenticated` holds a table wide
-- SELECT on this table. A table level grant already covers every column, so
-- revoking a column from a role that holds the table is a no-op. The columns
-- stayed readable by every signed-in user.
--
-- The way to express "these columns and no others" is therefore to drop the
-- table wide grant first, then hand back the permitted columns by name.
--
-- READ THIS BEFORE ADDING A COLUMN TO profiles: a new column is NOT covered by
-- the grant below, so it will be invisible to the browser until it is added
-- here. That is deliberate and fail-closed — a column holding something private
-- is denied by default rather than published by default — but it does mean a
-- new column silently missing from a portal page is a grant to fix, not a bug
-- in the page.
--
-- Unaffected, deliberately:
--   * the service role, which bypasses grants, so every admin endpoint and the
--     registration writes themselves keep working;
--   * public.public_doctors, which has its own grant and never selected these
--     two columns;
--   * row level security, which still decides which ROWS each caller sees. This
--     migration only decides which COLUMNS, which RLS cannot express.
-- ---------------------------------------------------------------------------

begin;

revoke select on public.profiles from anon, authenticated;

grant select (
  id,
  role,
  full_name,
  display_name,
  specialty,
  specialty_id,
  phone,
  avatar_url,
  is_active,
  created_by,
  rating,
  review_count,
  created_at,
  updated_at
) on public.profiles to anon, authenticated;

commit;

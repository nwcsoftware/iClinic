-- ---------------------------------------------------------------------------
-- Rate limit login code sends, and bring otp_sessions into the migrations.
--
-- Two things are going on here.
--
-- First, the table. otp_sessions was created by hand against the live database
-- and never written down, so a fresh environment built from this folder did not
-- have it. It is created here if it is missing, which makes the schema
-- reproducible without disturbing the existing table.
--
-- Second, the throttle. send-otp previously reset the failed-attempt counter
-- and cleared the lockout on every send, and nothing limited how often it could
-- be called. That turned the lockout into a formality: guess, re-send to wipe
-- the counter, guess again. The route no longer touches those fields, and the
-- two columns added below let it cap how often a single address can have a code
-- sent to it -- which also stops the endpoint being used to post mail at
-- someone, since the address is not required to belong to the caller.
--
-- Access: service role only. Every read and write goes through the API routes,
-- which use the admin client. RLS is on with no policy, so even though the
-- table sits in the exposed schema, anon and authenticated get nothing. The
-- grants are revoked as well, so the table is not merely empty to them but
-- absent -- otherwise a 200 with an empty array confirms the table exists.
-- ---------------------------------------------------------------------------

begin;

create table if not exists public.otp_sessions (
  id           uuid primary key default gen_random_uuid(),
  email        text not null unique,
  attempts     integer not null default 0,
  locked_until timestamptz,
  sent_at      timestamptz not null,
  updated_at   timestamptz not null default now()
);

-- How many codes have gone to this address in the current window, and when that
-- window opened. Null window means no send has been recorded yet.
alter table public.otp_sessions
  add column if not exists send_count integer not null default 0;

alter table public.otp_sessions
  add column if not exists send_window_started_at timestamptz;

-- Lookups are always by address.
create unique index if not exists otp_sessions_email_key
  on public.otp_sessions (email);

alter table public.otp_sessions enable row level security;

revoke all on public.otp_sessions from anon, authenticated;

commit;

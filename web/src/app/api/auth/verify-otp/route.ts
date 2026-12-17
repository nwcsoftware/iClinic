import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  deriveOtp,
  safeEqual,
  normalizeEmail,
  OTP_TTL_MS,
  MAX_ATTEMPTS,
  LOCKOUT_MS,
} from '@/lib/otp'

export async function POST(request: Request) {
  try {
    const body = await request.json()
    if (!body?.email || !body?.token) {
      return NextResponse.json({ error: 'Email and token required' }, { status: 400 })
    }
    const email = normalizeEmail(String(body.email))
    const token = String(body.token).trim()

    // The web gets its session as an httpOnly cookie and wants nothing in the
    // body. The patient app is not a browser on this origin and cannot use that
    // cookie, so it asks for the tokens instead. Opt-in, so the web's session
    // never becomes readable by script on the page.
    const wantsTokens = body.mode === 'token'

    const admin = createAdminClient()
    const now = Date.now()

    const { data: otpSession } = await admin
      .from('otp_sessions')
      .select('attempts, locked_until, sent_at, send_count, send_window_started_at')
      .eq('email', email)
      .maybeSingle()

    const lockedUntilMs = otpSession?.locked_until
      ? new Date(otpSession.locked_until).getTime()
      : 0

    if (lockedUntilMs > now) {
      const minutesLeft = Math.ceil((lockedUntilMs - now) / 60000)
      return NextResponse.json({
        error: `Account locked. Try again in ${minutesLeft} minute(s).`,
        locked: true,
        locked_until: otpSession!.locked_until,
      }, { status: 429 })
    }

    // Sitting out a lockout earns a fresh allowance. Without this the stale
    // count survived the lockout, so the first wrong guess after waiting out
    // thirty minutes immediately bought another thirty.
    const priorAttempts = lockedUntilMs > 0 ? 0 : (otpSession?.attempts ?? 0)

    if (!otpSession?.sent_at) {
      return NextResponse.json({ error: 'No active code. Please request a new one.', expired: true }, { status: 401 })
    }
    if (now - new Date(otpSession.sent_at).getTime() > OTP_TTL_MS) {
      return NextResponse.json({ error: 'Code has expired. Please request a new one.', expired: true }, { status: 401 })
    }

    const expected = deriveOtp(email, otpSession.sent_at)

    if (!safeEqual(token, expected)) {
      const newAttempts = priorAttempts + 1
      const lockedUntil = newAttempts >= MAX_ATTEMPTS
        ? new Date(now + LOCKOUT_MS).toISOString()
        : null

      await admin.from('otp_sessions').upsert({
        email,
        attempts: newAttempts,
        locked_until: lockedUntil,
        sent_at: otpSession.sent_at,
        send_count: otpSession.send_count ?? 0,
        send_window_started_at: otpSession.send_window_started_at ?? null,
        updated_at: new Date(now).toISOString(),
      }, { onConflict: 'email' })

      if (lockedUntil) {
        return NextResponse.json({
          error: 'Account locked for 30 minutes due to too many failed attempts.',
          locked: true,
          locked_until: lockedUntil,
        }, { status: 429 })
      }

      return NextResponse.json({
        error: `Invalid code. ${MAX_ATTEMPTS - newAttempts} attempt(s) remaining.`,
        attempts_remaining: MAX_ATTEMPTS - newAttempts,
      }, { status: 401 })
    }

    // Correct. Mint a real session through Supabase.
    //
    // generateLink creates the account when the address has none, which is what
    // makes this endpoint double as sign-up for patients.
    const issueLink = () => admin.auth.admin.generateLink({ type: 'magiclink', email })

    let { data: linkData, error: linkError } = await issueLink()

    if (linkError || !linkData?.properties?.email_otp) {
      console.error('generateLink error:', linkError)
      return NextResponse.json({ error: 'Failed to create session.' }, { status: 500 })
    }

    // Confirm the address HERE, before the magic link is redeemed below.
    //
    // Order is not cosmetic. Redeeming a magic link for an address that has
    // never been confirmed does confirm it -- and silently discards the
    // password the account was created with, leaving the person unable to sign
    // in again with the password they just chose. Confirming through the admin
    // API first keeps the password intact, and the redemption that follows is
    // then harmless. Both halves of that were measured against this project's
    // own Supabase before being relied on here.
    const authUser = linkData.user
    if (authUser && !authUser.email_confirmed_at) {
      const { error: confirmError } = await admin.auth.admin.updateUserById(
        authUser.id,
        { email_confirm: true },
      )
      if (confirmError) {
        console.error('could not confirm address:', confirmError)
        return NextResponse.json({ error: 'Failed to confirm your email.' }, { status: 500 })
      }

      // Confirming invalidates the link issued a moment ago -- redeeming it now
      // comes back otp_expired -- so take a fresh one. Safe to reissue here
      // precisely because the address is already confirmed: it is the
      // redemption against a NEVER-confirmed account that discards the
      // password, and that can no longer happen.
      ;({ data: linkData, error: linkError } = await issueLink())
      if (linkError || !linkData?.properties?.email_otp) {
        console.error('generateLink (post-confirm) error:', linkError)
        return NextResponse.json({ error: 'Failed to create session.' }, { status: 500 })
      }
    }

    const supabase = await createClient()
    const { data: sessionData, error: sessionError } = await supabase.auth.verifyOtp({
      email,
      token: linkData.properties.email_otp,
      type: 'email',
    })

    if (sessionError) {
      console.error('verifyOtp error:', sessionError)
      return NextResponse.json({ error: 'Failed to establish session.' }, { status: 500 })
    }

    // Spend the code so the same one cannot be replayed, and give the address a
    // clean slate. The code is retired by backdating the send time out of the
    // validity window rather than clearing it, because sent_at is NOT NULL --
    // and an upsert that violates that would fail silently here, leaving the
    // code live for the rest of its five minutes.
    await admin.from('otp_sessions').upsert({
      email,
      attempts: 0,
      locked_until: null,
      sent_at: new Date(0).toISOString(),
      send_count: 0,
      send_window_started_at: null,
      updated_at: new Date(now).toISOString(),
    }, { onConflict: 'email' })

    if (wantsTokens) {
      const session = sessionData?.session
      if (!session) {
        return NextResponse.json({ error: 'Failed to establish session.' }, { status: 500 })
      }
      return NextResponse.json({
        ok: true,
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('verify-otp error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  deriveOtp,
  normalizeEmail,
  OTP_DIGITS,
  RESEND_COOLDOWN_MS,
  MAX_SENDS_PER_WINDOW,
  SEND_WINDOW_MS,
} from '@/lib/otp'

// Sending a code must never be a way to undo a lockout.
//
// This endpoint used to write `attempts: 0, locked_until: null` on every send.
// Since it needs no authentication and had no rate limit, that handed anyone a
// loop: guess twice, send again to wipe the counter, guess twice more, for as
// long as they liked. With a four digit code that is a few thousand requests to
// walk into an account. The counter and the lockout now belong to verify alone;
// a send never touches them, and refuses outright while a lockout stands.

export async function POST(request: Request) {
  try {
    const body = await request.json()
    if (!body?.email) return NextResponse.json({ error: 'Email required' }, { status: 400 })
    const email = normalizeEmail(String(body.email))

    if (!process.env.RESEND_API_KEY) {
      return NextResponse.json({ error: 'Email service not configured.' }, { status: 500 })
    }

    const admin = createAdminClient()
    const now = Date.now()

    const { data: existing, error: readError } = await admin
      .from('otp_sessions')
      .select('attempts, locked_until, sent_at, send_count, send_window_started_at')
      .eq('email', email)
      .maybeSingle()

    // Fail closed. If this read fails -- most likely because migration 0014 has
    // not run and send_count does not exist yet -- then `existing` is null, and
    // carrying on would skip the lockout and the cooldown and send a code
    // anyway. That is the exact hole this route was changed to close, so a read
    // we cannot trust refuses the send instead of quietly sending unthrottled.
    if (readError) {
      console.error('send-otp could not read otp_sessions:', readError)
      return NextResponse.json(
        { error: 'Login codes are temporarily unavailable. Please try again shortly.' },
        { status: 503 },
      )
    }

    // A standing lockout blocks the send. Previously this cleared it.
    if (existing?.locked_until && new Date(existing.locked_until).getTime() > now) {
      const minutesLeft = Math.ceil((new Date(existing.locked_until).getTime() - now) / 60000)
      return NextResponse.json({
        error: `Too many failed attempts. Try again in ${minutesLeft} minute(s).`,
        locked: true,
        locked_until: existing.locked_until,
      }, { status: 429 })
    }

    // One code a minute.
    if (existing?.sent_at) {
      const since = now - new Date(existing.sent_at).getTime()
      if (since < RESEND_COOLDOWN_MS) {
        const secondsLeft = Math.ceil((RESEND_COOLDOWN_MS - since) / 1000)
        return NextResponse.json({
          error: `A code was just sent. Please wait ${secondsLeft} second(s) before asking for another.`,
          retry_after_seconds: secondsLeft,
        }, { status: 429 })
      }
    }

    // And a ceiling per hour, so the code cannot be rotated indefinitely and the
    // address cannot be used to post mail at someone.
    const windowStartedAt = existing?.send_window_started_at
      ? new Date(existing.send_window_started_at).getTime()
      : 0
    const windowIsOpen = windowStartedAt > 0 && now - windowStartedAt < SEND_WINDOW_MS
    const sendCount = windowIsOpen ? (existing?.send_count ?? 0) : 0

    if (windowIsOpen && sendCount >= MAX_SENDS_PER_WINDOW) {
      const minutesLeft = Math.ceil((SEND_WINDOW_MS - (now - windowStartedAt)) / 60000)
      return NextResponse.json({
        error: `Too many codes requested. Try again in ${minutesLeft} minute(s).`,
        retry_after_seconds: Math.ceil((SEND_WINDOW_MS - (now - windowStartedAt)) / 1000),
      }, { status: 429 })
    }

    const sentAt = new Date(now).toISOString()
    const otpCode = deriveOtp(email, sentAt)

    const fromEmail = process.env.RESEND_FROM_EMAIL ?? 'onboarding@resend.dev'
    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Your iClinic login code',
        html: `
          <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 20px;background:#fff;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="display:inline-block;background:#3056D3;border-radius:12px;padding:12px 20px;">
                <span style="color:#fff;font-size:20px;font-weight:bold;">iClinic</span>
              </div>
            </div>
            <h2 style="color:#1e293b;margin-bottom:8px;">Your login code</h2>
            <p style="color:#475569;margin-bottom:24px;">Enter this ${OTP_DIGITS}-digit code to sign in. It expires in 5 minutes.</p>
            <div style="background:#f1f5f9;border-radius:12px;padding:28px;text-align:center;margin-bottom:24px;">
              <span style="font-size:40px;font-weight:bold;letter-spacing:10px;color:#1e40af;font-family:monospace;">${otpCode}</span>
            </div>
            <p style="color:#94a3b8;font-size:13px;">If you did not request this code, you can safely ignore this email. Nobody can sign in without it.</p>
          </div>
        `,
      }),
    })

    if (!resendRes.ok) {
      const err = await resendRes.json().catch(() => ({}))
      console.error('Resend error:', err)
      return NextResponse.json({ error: 'Failed to send email.' }, { status: 500 })
    }

    // Record the send. `attempts` and `locked_until` are carried through
    // untouched -- they are verify's to change, not ours.
    await admin.from('otp_sessions').upsert({
      email,
      attempts: existing?.attempts ?? 0,
      locked_until: existing?.locked_until ?? null,
      sent_at: sentAt,
      send_count: sendCount + 1,
      send_window_started_at: windowIsOpen
        ? new Date(windowStartedAt).toISOString()
        : sentAt,
      updated_at: sentAt,
    }, { onConflict: 'email' })

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('send-otp error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

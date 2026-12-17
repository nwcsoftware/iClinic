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

    // Deliverability, not decoration. A one-off code from a domain that has
    // only just started sending is exactly the shape of mail filters distrust,
    // so the message carries the things a legitimate transactional mail has and
    // bulk mail usually does not:
    //
    //   * a plain-text alternative. HTML-only is one of the oldest and
    //     strongest spam signals, and this message had no text part at all;
    //   * a display name on the From address, rather than a bare mailbox;
    //   * a Reply-To, when one is configured, so the mail is answerable;
    //   * the code in the subject, which is what every large sender does and
    //     also means the person can read it from the notification.
    //
    // What none of this fixes is reputation: the domain started sending this
    // week and has no history with the big mailbox providers. That improves as
    // real people receive these and open them.
    const fromEmail = process.env.RESEND_FROM_EMAIL ?? 'onboarding@resend.dev'
    const fromName = process.env.RESEND_FROM_NAME ?? 'iClinic'
    const replyTo = process.env.RESEND_REPLY_TO

    const text = [
      `${otpCode} is your iClinic verification code.`,
      '',
      `Enter it to finish signing in. The code expires in 5 minutes and can only be used once.`,
      '',
      'If you did not ask to sign in, you can ignore this email. Nobody can sign in without this code, and it will stop working shortly.',
      '',
      'iClinic',
      'https://iclinic.health',
    ].join('\n')

    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
        to: [email],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: `${otpCode} is your iClinic verification code`,
        text,
        html: `
          <div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 20px;background:#fff;color:#1e293b;">
            <div style="margin-bottom:28px;">
              <span style="font-size:19px;font-weight:700;color:#3056D3;">iClinic</span>
            </div>
            <p style="font-size:15px;line-height:22px;margin:0 0 20px;">
              Enter this ${OTP_DIGITS}-digit code to finish signing in. It expires in 5 minutes and can only be used once.
            </p>
            <div style="background:#f1f5f9;border-radius:12px;padding:24px;text-align:center;margin-bottom:22px;">
              <span style="font-size:34px;font-weight:700;letter-spacing:8px;color:#1e40af;font-family:Menlo,Consolas,monospace;">${otpCode}</span>
            </div>
            <p style="font-size:14px;line-height:21px;color:#475569;margin:0 0 18px;">
              If you did not ask to sign in, you can ignore this email. Nobody can sign in
              without this code, and it will stop working shortly.
            </p>
            <p style="font-size:12.5px;line-height:19px;color:#94a3b8;margin:24px 0 0;border-top:1px solid #e2e8f0;padding-top:16px;">
              iClinic &middot; Book appointments with doctors across Lebanon &middot;
              <a href="https://iclinic.health" style="color:#94a3b8;">iclinic.health</a>
            </p>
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

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Stethoscope, Smartphone, Loader2, AlertCircle, AlertTriangle, ArrowLeft, Check } from 'lucide-react'

// ---------------------------------------------------------------------------
// The web half of billing, which until now existed only in the app.
//
// A doctor locked out of the portal is sent here, so this page has to be able
// to take money on its own. It asks the same endpoint the app does, and the
// price still comes from the server's table: the only thing chosen here is
// which plan key to send.
// ---------------------------------------------------------------------------

type Plan = { key: string; months: number; amount_usd: number; label: string; save_pct: number }

export default function BillingClient({
  name, access, plans, whish,
}: {
  name: string
  access: {
    has_access: boolean
    status: string
    days_left: number
    is_trial: boolean
    current_period_end: string | null
  }
  plans: Plan[]
  whish: { available: boolean; test_mode: boolean }
}) {
  const [plan, setPlan] = useState(plans[0]?.key ?? 'm1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function payWithWhish() {
    setBusy(true)
    setError('')
    try {
      // The API authenticates on a bearer token, not the cookie session, so
      // the token is read from the browser's own session here.
      const supabase = createClient()
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token
      if (!token) throw new Error('Your session has expired. Sign in again.')

      const res = await fetch('/api/doctor/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'checkout', method: 'whish', plan }),
      })
      const body = await res.json()
      if (!res.ok || !body.url) throw new Error(body.error ?? 'Could not start the payment.')
      window.location.href = body.url as string
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  const until = access.current_period_end
    ? new Date(access.current_period_end).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    : null

  const heading = access.is_trial && access.has_access ? 'Free trial'
    : access.has_access ? 'Subscription active'
    : access.is_trial ? 'Your free trial has ended'
    : 'Subscription expired'

  return (
    <div className="icl icl-staff min-h-screen px-5 py-10" style={{ background: 'var(--icl-bg)' }}>
      <div className="mx-auto w-full max-w-lg">

        <div className="mb-7 flex flex-col items-center text-center">
          <div
            className="flex h-14 w-14 items-center justify-center"
            style={{ background: 'var(--icl-accent)', borderRadius: 18, boxShadow: 'var(--icl-shadow-raised)' }}
          >
            <Stethoscope className="h-7 w-7 text-white" />
          </div>
          <h1 className="mt-4" style={{ fontSize: 27, fontWeight: 800, color: 'var(--icl-ink)', letterSpacing: '-0.5px' }}>
            {heading}
          </h1>
          <p className="icl-sub mt-1">
            {access.has_access
              ? `${name}, your account is current.`
              : `${name}, patients cannot see you until this is paid.`}
          </p>
        </div>

        {/* Where they stand */}
        <div
          className="mb-5 p-5"
          style={{ background: 'var(--icl-accent)', borderRadius: 'var(--icl-r-lg)', color: '#fff' }}
        >
          <div className="flex items-baseline gap-1">
            <span style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-1px' }}>$9.99</span>
            <span style={{ fontSize: 15, opacity: 0.85 }}>/ month</span>
          </div>
          <div className="my-3" style={{ height: 1, background: 'rgba(255,255,255,0.25)' }} />
          {access.has_access ? (
            <>
              <p style={{ fontSize: 14, lineHeight: 1.5 }}>
                Active until {until}
                {access.days_left > 0 ? ` · ${access.days_left} day${access.days_left === 1 ? '' : 's'} left` : ''}
              </p>
              <p style={{ fontSize: 12.5, lineHeight: 1.5, opacity: 0.78, marginTop: 6 }}>
                This does not renew by itself. Pay again before it ends to stay listed.
              </p>
            </>
          ) : (
            <ul style={{ fontSize: 14, lineHeight: 1.9, margin: 0, padding: 0, listStyle: 'none' }}>
              {['Appear in the patient app and chatbot results',
                'Accept online bookings around the clock',
                'Manage your weekly hours and days off',
                'See your patient list and daily schedule'].map((t) => (
                <li key={t} className="flex items-start gap-2">
                  <Check className="mt-1 h-4 w-4 shrink-0" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Plans */}
        <p className="icl-label mb-2">Choose how long to pay for</p>
        <div className="icl-stagger mb-4 flex flex-col gap-2">
          {plans.map((p) => {
            const on = p.key === plan
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => setPlan(p.key)}
                aria-pressed={on}
                className="flex items-center gap-3 p-4 text-left transition-colors"
                style={{
                  background: 'var(--icl-card)',
                  borderRadius: 'var(--icl-r-lg)',
                  border: on ? '2px solid var(--icl-accent)' : '1.5px solid var(--icl-border)',
                }}
              >
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                  style={{ border: on ? '6px solid var(--icl-accent)' : '2px solid var(--icl-border)' }}
                />
                <span className="flex-1">
                  <span className="block" style={{ fontSize: 16, fontWeight: 700, color: 'var(--icl-ink)' }}>{p.label}</span>
                  <span className="icl-small block">${(p.amount_usd / p.months).toFixed(2)} per month</span>
                </span>
                {p.save_pct > 0 ? (
                  <span
                    className="px-2 py-1"
                    style={{ background: 'var(--icl-success-bg)', color: 'var(--icl-success)', borderRadius: 'var(--icl-r-sm)', fontSize: 11.5, fontWeight: 800 }}
                  >
                    Save {p.save_pct}%
                  </span>
                ) : null}
                <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--icl-ink)' }}>${p.amount_usd}</span>
              </button>
            )
          })}
        </div>

        {whish.test_mode ? (
          <div
            className="mb-3 flex items-start gap-2 p-3"
            style={{ background: 'var(--icl-amber-bg)', borderRadius: 'var(--icl-r-md)' }}
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--icl-amber)' }} />
            <span className="icl-sub" style={{ color: 'var(--icl-amber)' }}>
              Test mode. No real money will be charged.
            </span>
          </div>
        ) : null}

        {error ? (
          <div
            className="mb-3 flex items-start gap-2 p-3"
            style={{ background: 'var(--icl-danger-bg)', borderRadius: 'var(--icl-r-md)' }}
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--icl-danger)' }} />
            <span className="icl-sub" style={{ color: 'var(--icl-danger)' }}>{error}</span>
          </div>
        ) : null}

        {whish.available ? (
          <>
            <button
              type="button"
              onClick={payWithWhish}
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 py-3.5 transition-opacity"
              style={{ background: '#E8274B', color: '#fff', borderRadius: 'var(--icl-r-md)', fontSize: 16, fontWeight: 700, opacity: busy ? 0.7 : 1 }}
            >
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Smartphone className="h-5 w-5" />}
              Pay with Whish
            </button>
            <p className="icl-small mt-2 text-center">
              Pays from your Whish balance. You confirm with a code Whish sends inside their app, so no card is needed.
            </p>
          </>
        ) : (
          <div className="icl-card p-5 text-center">
            <p className="icl-sub">
              Online payment is not available right now. Contact us to arrange your subscription.
            </p>
          </div>
        )}

        <div className="mt-7 text-center">
          {access.has_access ? (
            <Link href="/dashboard" className="icl-sub inline-flex items-center gap-1.5" style={{ color: 'var(--icl-accent)', fontWeight: 700 }}>
              <ArrowLeft className="h-4 w-4" /> Back to the dashboard
            </Link>
          ) : (
            <form action="/api/auth/signout" method="POST">
              <button type="submit" className="icl-sub" style={{ color: 'var(--icl-muted)', fontWeight: 600 }}>
                Sign out
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}

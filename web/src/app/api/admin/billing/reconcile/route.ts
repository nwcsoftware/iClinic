import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { reconcilePending } from '@/lib/billing-checkout'

// Same guard style as /api/admin/subscription.
//
// Vercel's scheduler sends CRON_SECRET, a human sends ADMIN_API_KEY, and both
// are compared in constant time. A secret shorter than 16 characters is
// treated as unset rather than as a weak key.
function matches(given: string, expected: string): boolean {
  if (expected.length < 16) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function authorized(request: Request): boolean {
  const header = request.headers.get('authorization') ?? ''
  const given = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!given) return false
  return matches(given, process.env.ADMIN_API_KEY ?? '')
    || matches(given, process.env.CRON_SECRET ?? '')
}

// POST /api/admin/billing/reconcile   (Bearer ADMIN_API_KEY)
//
// Re-asks Areeba about every payment we started but never resolved. This is the
// answer to "the doctor paid and nothing happened": a lost browser redirect,
// a closed tab or a dropped connection can no longer strand a payment, because
// the gateway is the source of truth and we re-read it.
//
// Run it on a schedule (every 10-15 minutes is plenty).
export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const admin = createAdminClient()
    const summary = await reconcilePending(admin)
    return NextResponse.json(summary)
  } catch (err) {
    console.error('billing reconcile error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// GET is the same job, for Vercel's scheduler: cron jobs are delivered as GET
// and carry CRON_SECRET. Without that variable set, Vercel sends no
// Authorization header at all and this correctly refuses, so the schedule is
// only live once the secret exists.
export async function GET(request: Request) {
  return POST(request)
}

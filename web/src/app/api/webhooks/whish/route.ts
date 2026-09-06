import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyAndApply } from '@/lib/billing-checkout'

// GET /api/webhooks/whish?externalId=ICL-...&r=ok|fail
//
// Whish calls this once per payment attempt. Three things make it unlike a
// normal webhook, and all three are handled by doing the same thing either way.
//
// 1. It is an UNAUTHENTICATED GET with no body and no signature. Anyone who
//    guesses the URL can call it, so arriving here proves nothing. We grant
//    access only because verifyAndApply asks Whish directly what happened.
//
// 2. Whish sends no identifying parameters of its own. The externalId below is
//    one WE put in the callback URL when the payment was created, and Whish
//    forwards it back untouched. It is a lookup key, never evidence.
//
// 3. `r=fail` does NOT mean the order failed. The link stays payable after a
//    failed attempt, so the customer can simply try again on the same link.
//    That is why we do not read `r` at all: we ask Whish, and Whish keeps
//    reporting `pending` until the payment either succeeds or the link expires.
//    Cancelling an order here would rob a doctor who then pays on their second
//    try.
//
// Always answers 200. A dropped or mishandled callback is not a lost payment,
// because the reconcile job re-asks about every unresolved order.
export async function GET(request: Request) {
  const externalId = new URL(request.url).searchParams.get('externalId')
  if (!externalId) return NextResponse.json({ received: true }, { status: 200 })

  try {
    const admin = createAdminClient()
    // Returns without calling Whish when the order is unknown or already
    // settled, so a forged flood of these cannot be used to hammer the API.
    const r = await verifyAndApply(admin, externalId)
    return NextResponse.json({ received: true, state: r.state }, { status: 200 })
  } catch (err) {
    console.error('whish callback error:', externalId, err)
    return NextResponse.json({ received: true }, { status: 200 })
  }
}

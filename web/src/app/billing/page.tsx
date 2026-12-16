import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAccess } from '@/lib/doctor-auth'
import { PLANS } from '@/lib/billing'
import { whishConfigured, whishIsSandbox } from '@/lib/whish'
import BillingClient from './BillingClient'

// ---------------------------------------------------------------------------
// Billing, on the web.
//
// This page sits OUTSIDE the (app) group on purpose. That group now refuses
// anyone whose subscription has lapsed, and the place it sends them cannot be
// behind the same refusal or they would bounce between the two forever.
//
// It is reachable whether or not the doctor is current: lapsed they land here,
// current they come to pay early or change plan.
// ---------------------------------------------------------------------------

export default async function BillingPage() {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('role, full_name, is_active').eq('id', session.user.id).single()

  if (!profile || !profile.is_active) redirect('/login')
  // A secretary has nothing to pay for.
  if (profile.role !== 'doctor') redirect('/dashboard')

  const access = await getAccess(createAdminClient(), session.user.id)

  return (
    <BillingClient
      name={(profile.full_name as string) ?? ''}
      access={{
        has_access: access.has_access,
        status: access.status,
        days_left: access.days_left,
        is_trial: access.is_trial,
        current_period_end: access.current_period_end,
      }}
      plans={Object.values(PLANS)}
      whish={{ available: whishConfigured(), test_mode: whishConfigured() && whishIsSandbox() }}
    />
  )
}

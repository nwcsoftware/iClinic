import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAccess } from '@/lib/doctor-auth'

// ---------------------------------------------------------------------------
// Server-side route guard for the dashboard.
//
// The sidebar decides what to draw; this decides what is allowed. They are
// deliberately separate: a link that is not rendered is still reachable by
// typing the address, so the answer has to live somewhere the address cannot
// route around.
//
// A secretary runs the diary. Prescriptions, patient records and finances are
// medical or commercial, and neither is theirs — so those routes send them
// back before rendering anything, and the APIs behind them refuse too.
// ---------------------------------------------------------------------------

export async function requireNotSecretary() {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('role').eq('id', session.user.id).single()

  if (!profile) redirect('/login')
  if (profile.role === 'receptionist') redirect('/dashboard')
}

/** The mirror of the above, for pages only a secretary should open. */
export async function requireSecretaryRole() {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('role').eq('id', session.user.id).single()

  if (!profile) redirect('/login')
  if (profile.role !== 'receptionist') redirect('/dashboard')
}

export async function requireDoctor() {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('role').eq('id', session.user.id).single()

  if (!profile) redirect('/login')
  if (profile.role !== 'doctor') redirect('/dashboard')
}

// ---------------------------------------------------------------------------
// Has this doctor actually paid?
//
// The portal used to ask only who you are, never whether you are current, so a
// doctor whose subscription had lapsed kept the whole dashboard. The app's API
// has always answered 402 for the same person; these pages reach Supabase
// directly from the browser and never passed through it.
//
// Billing deliberately lives outside this layout. Redirecting a locked-out
// doctor to a page inside it would send them round the same check forever.
// ---------------------------------------------------------------------------
export async function requireActiveSubscription(): Promise<{ days_left: number } | null> {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles').select('role').eq('id', session.user.id).single()
  if (!profile) redirect('/login')

  // A secretary pays for nothing; their reach is bounded by the grants their
  // doctor gave them, and those stop when the doctor's own access does.
  if (profile.role !== 'doctor') return null

  const access = await getAccess(createAdminClient(), session.user.id)

  // Billing not set up at all (migration not applied): lock nobody out.
  if (!access.billing_enabled) return null
  if (!access.has_access) redirect('/billing')

  return { days_left: access.days_left }
}

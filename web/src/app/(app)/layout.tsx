import { redirect } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import AppSidebar from '@/components/app-sidebar'
import { requireActiveSubscription } from './guard'

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, role, full_name, display_name, specialty, specialty_id, phone, avatar_url, is_active, created_by, rating, review_count, created_at, updated_at')
    .eq('id', session.user.id)
    .single()

  if (!profile || !profile.is_active) redirect('/login')

  // Every page in this group is behind this one call, so a page added later is
  // covered without anyone remembering to add it.
  const sub = await requireActiveSubscription()

  return (
    <div className="icl icl-staff flex h-screen overflow-hidden">
      <AppSidebar profile={profile} />
      <main className="flex-1 overflow-y-auto" style={{ background: 'var(--icl-bg)' }}>
        {/* Nothing renews by itself, so the only warning a doctor gets that
            they are about to vanish from patient search is this one. */}
        {sub && sub.days_left <= 7 ? (
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1 px-6 py-2.5"
            style={{ background: 'var(--icl-amber-bg)', borderBottom: '1px solid var(--icl-border)' }}
          >
            <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--icl-amber)' }}>
              {sub.days_left === 0
                ? 'Your subscription ends today.'
                : `Your subscription ends in ${sub.days_left} day${sub.days_left === 1 ? '' : 's'}.`}
            </span>
            <span style={{ fontSize: 13.5, color: 'var(--icl-amber)' }}>
              It does not renew automatically, and patients stop seeing you when it lapses.
            </span>
            <Link href="/billing" style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--icl-amber)', textDecoration: 'underline' }}>
              Renew now
            </Link>
          </div>
        ) : null}
        {children}
      </main>
    </div>
  )
}

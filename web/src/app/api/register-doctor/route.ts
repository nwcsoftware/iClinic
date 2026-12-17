import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getRequestMeta } from '@/lib/request-meta'

export async function POST(request: Request) {
  try {
    const { email, password, full_name, specialty, phone } = await request.json()

    if (!email || !password || !full_name) {
      return NextResponse.json({ error: 'email, password, and full_name are required' }, { status: 400 })
    }
    if (password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }

    const { ip, device } = getRequestMeta(request)
    const admin = createAdminClient()

    // Created UNCONFIRMED. This used to be email_confirm: true, which made the
    // code we email out pure theatre: the account was live and password-usable
    // the instant this route returned, so dismissing the verification dialog
    // left a working account behind. Worse, nothing tied the account to the
    // address -- anyone could register a colleague's email and use it.
    //
    // Now the account cannot be signed into until the code is entered. Supabase
    // rejects a password sign-in for an unconfirmed address with
    // "Email not confirmed", which the login page already catches and turns
    // into the code dialog, so someone who closes the dialog is not stranded.
    const { data: auth, error: authError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
    })
    if (authError) return NextResponse.json({ error: authError.message }, { status: 400 })

    const { error: profileError } = await admin.from('profiles').insert({
      id: auth.user.id,
      role: 'doctor',
      full_name,
      specialty: specialty ?? null,
      phone: phone ?? null,
      created_from_ip: ip,
      created_from_device: device,
    })

    if (profileError) {
      await admin.auth.admin.deleteUser(auth.user.id)
      return NextResponse.json({ error: profileError.message }, { status: 400 })
    }

    return NextResponse.json({ message: 'Doctor registered', user_id: auth.user.id }, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

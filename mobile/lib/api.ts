import { supabase } from './supabase'

const API_URL = process.env.EXPO_PUBLIC_API_URL!

export type ChatMessage = { role: 'user' | 'assistant'; content: string }

export type Doctor = {
  id: string
  full_name: string
  specialty: string | null
  specialty_slug: string | null
  specialty_name: string | null
  avatar_url: string | null
  rating?: number | null
  review_count?: number | null
}

export type TriageResponse = {
  reply: string
  ready: boolean
  specialty_slug: string | null
  urgency: 'routine' | 'soon' | 'urgent' | 'emergency'
  emergency: boolean
  summary: string
  doctors: Doctor[]
  session_id: string | null
}

export type TriageHistory = {
  session_id: string | null
  messages: ChatMessage[]
  doctors: Doctor[]
  summary: string
}

/** Where a visit takes place. Null when the doctor has not set up workplaces. */
export type VisitLocation = {
  id: string
  name: string
  type: 'hospital' | 'clinic' | 'private_clinic' | 'medical_center'
  address: string | null
  city: string | null
  governorate: string | null
  latitude: number | null
  longitude: number | null
  phone: string | null
  formatted_address?: string | null
  google_maps_url?: string | null
}

export type Appointment = {
  id: string
  doctor_id: string
  appointment_date: string
  start_time: string
  status: string
  reason: string | null
  doctor_name?: string
  specialty_name?: string | null
  my_rating?: number | null
  my_comment?: string | null
  can_review?: boolean
  location?: VisitLocation | null
}

export type Review = {
  id: string
  rating: number
  comment: string | null
  created_at: string
  author: string
}

export type DoctorReviews = {
  reviews: Review[]
  average: number | null
  count: number
  breakdown: Record<string, number>
}

export type PatientInfo = {
  id: string
  full_name: string
  mobile_number: string
  email: string | null
  date_of_birth: string | null
  gender: string | null
  // Medical profile (migration 0008). Absent until that migration runs.
  allergies?: string[] | null
  chronic_conditions?: string[] | null
  blood_type?: string | null
  medical_notes?: string | null
  medical_reviewed_at?: string | null
}

export const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const

export type Medication = {
  id: string
  medication_name: string
  dosage: string | null
  frequency: string | null
  times_of_day: string[] | null
  duration: string | null
  route: string | null
  notes: string | null
  starts_on: string | null
  ends_on: string | null
}

export type Prescription = {
  id: string
  prescription_number: string | null
  diagnosis_note: string | null
  notes: string | null
  created_at: string
  valid_until: string | null
  doctor_name: string
  active: boolean
  items: Medication[]
}

async function authHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function jsonOrThrow(res: Response) {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
  return body
}

// --- Email + password login. Returns session tokens. ---
export async function loginWithPassword(
  username: string,
  password: string,
): Promise<{ access_token: string; refresh_token: string }> {
  // Sign-in goes to Supabase with the email the account registered with. The
  // fixed demo usernames that used to be accepted here are gone: they were
  // hardcoded passwords into real clinician accounts.
  if (username.includes('@')) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: username.trim().toLowerCase(),
      password,
    })
    if (error) {
      // Supabase distinguishes a never-confirmed account from a wrong
      // password, and the difference is the difference between "check your
      // email" and "you typed it wrong".
      if (/not confirmed/i.test(error.message)) {
        throw new Error('That account has not been confirmed yet. Check your email.')
      }
      throw new Error('Wrong email or password.')
    }
    if (!data.session) throw new Error('Wrong email or password.')
    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    }
  }

  throw new Error('Enter the email address you registered with.')
}

// --- AI triage (session-aware; every message is persisted server-side) ---
export async function triage(
  messages: ChatMessage[],
  sessionId?: string | null,
  lang: string = 'en',
): Promise<TriageResponse> {
  const res = await fetch(`${API_URL}/api/triage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify({ messages, session_id: sessionId ?? null, lang }),
  })
  return jsonOrThrow(res)
}

// --- Restore the last active chat ---
export async function getTriageHistory(): Promise<TriageHistory> {
  const res = await fetch(`${API_URL}/api/patient/triage-history`, { headers: await authHeader() })
  return jsonOrThrow(res)
}

// --- Close the active chat and start fresh (history stays stored) ---
export async function closeTriageSession() {
  const res = await fetch(`${API_URL}/api/patient/triage-history`, {
    method: 'DELETE',
    headers: await authHeader(),
  })
  return jsonOrThrow(res)
}

// --- Link/create the patient record for the logged-in user ---
export async function initPatient(input?: { full_name?: string; mobile_number?: string }) {
  const res = await fetch(`${API_URL}/api/patient/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify(input ?? {}),
  })
  return jsonOrThrow(res) as Promise<{ patient: PatientInfo | null; needs_profile?: boolean }>
}

// --- My patient record (served by the API; not dependent on client RLS) ---
export async function getMyPatient(): Promise<PatientInfo | null> {
  const res = await fetch(`${API_URL}/api/patient/me`, { headers: await authHeader() })
  const body = await jsonOrThrow(res)
  return body.patient ?? null
}

// --- Update my patient record (contact details and/or medical profile) ---
export async function updateMyPatient(input: {
  full_name?: string
  mobile_number?: string
  allergies?: string[]
  chronic_conditions?: string[]
  blood_type?: string | null
  medical_notes?: string | null
  mark_reviewed?: boolean
}) {
  const res = await fetch(`${API_URL}/api/patient/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify(input),
  })
  return jsonOrThrow(res)
}

// --- What my doctors have prescribed me ---
export async function getMyPrescriptions(): Promise<Prescription[]> {
  const res = await fetch(`${API_URL}/api/patient/prescriptions`, { headers: await authHeader() })
  const body = await jsonOrThrow(res)
  return body.prescriptions ?? []
}

// --- Rate a visit (1-5). Editing re-submits the same appointment. ---
export async function submitReview(input: { appointment_id: string; rating: number; comment?: string }) {
  const res = await fetch(`${API_URL}/api/patient/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify(input),
  })
  return jsonOrThrow(res)
}

// --- Public reviews for a doctor ---
export async function getDoctorReviews(doctorId: string): Promise<DoctorReviews> {
  const res = await fetch(`${API_URL}/api/doctors/reviews?doctor_id=${doctorId}`)
  return jsonOrThrow(res)
}

// --- Cancel my appointment ---
export async function cancelAppointment(id: string) {
  const res = await fetch(`${API_URL}/api/patient/appointments/${id}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
  })
  return jsonOrThrow(res)
}

// --- Available slots for a doctor on a date ---
export async function getSlots(doctorId: string, date: string): Promise<string[]> {
  return (await getSlotsWithLocation(doctorId, date)).slots
}

// Slots and the place the visit would be, in one request. Both depend on the
// date — a doctor can be at the hospital on Monday and their own clinic on
// Thursday — so they are answered together.
export async function getSlotsWithLocation(
  doctorId: string,
  date: string,
): Promise<{ slots: string[]; location: VisitLocation | null }> {
  const res = await fetch(`${API_URL}/api/patient/slots?doctor_id=${doctorId}&date=${date}`)
  const body = await jsonOrThrow(res)
  return { slots: body.slots ?? [], location: body.location ?? null }
}


// --- Book an appointment ---
export async function book(input: {
  doctor_id: string; date: string; start_time: string; reason?: string
}) {
  const res = await fetch(`${API_URL}/api/patient/book`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
    body: JSON.stringify(input),
  })
  return jsonOrThrow(res) as Promise<{ appointment: Appointment; location: VisitLocation | null }>
}

// One doctor by id, for jumping straight from a map marker into their profile.
// Reads the same public_doctors view, so an unsubscribed doctor is not found
// here either.
export async function getDoctorById(id: string): Promise<Doctor | null> {
  const { data, error } = await supabase
    .from('public_doctors')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (error) return null
  return (data as Doctor) ?? null
}

// --- Read doctors directly from Supabase (public_doctors view, RLS-open) ---
// select('*') keeps this working before AND after the ratings migration.
export async function getDoctors(): Promise<Doctor[]> {
  const { data, error } = await supabase
    .from('public_doctors')
    .select('*')
    .order('full_name')
  if (error) throw error
  const docs = (data ?? []) as Doctor[]
  // Best-rated first when ratings exist, stable by name otherwise.
  return docs.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.full_name.localeCompare(b.full_name))
}

// --- My appointments (served by the API with doctor names included) ---
export async function getMyAppointments(): Promise<Appointment[]> {
  const res = await fetch(`${API_URL}/api/patient/appointments`, { headers: await authHeader() })
  const body = await jsonOrThrow(res)
  return body.appointments ?? []
}

// --- Email code sign-in, which doubles as sign-up ---------------------------
//
// The patient app had no way to create an account at all: the only screen was
// a password form, and nothing anywhere called the sign-up helpers sitting in
// lib/supabase.ts. A new patient could install the app and get no further.
//
// These two go to the same endpoints the web portal uses, so there is one code
// path, one email template, and one set of rate limits rather than a second
// implementation that has to be hardened all over again. Supabase creates the
// account when a code is verified for an address that has none, so the same
// two calls serve a returning patient and a new one.

/** Emails a login code. Throws with the server's reason, which may be a cooldown. */
export async function sendEmailCode(email: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/auth/send-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'Could not send a code. Try again.')
}

/**
 * Exchanges the code for session tokens.
 *
 * `mode: 'token'` is what makes this usable here: without it the endpoint only
 * sets a cookie for the web portal's own origin, which this app cannot read.
 */
export async function verifyEmailCode(
  email: string,
  token: string,
): Promise<{ access_token: string; refresh_token: string }> {
  const res = await fetch(`${API_URL}/api/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim().toLowerCase(), token: token.trim(), mode: 'token' }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'That code was not accepted.')
  if (!body.access_token || !body.refresh_token) throw new Error('Could not sign you in. Try again.')
  return { access_token: body.access_token, refresh_token: body.refresh_token }
}

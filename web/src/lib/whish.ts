// ---------------------------------------------------------------------------
// Whish Pay.
//
// A wallet, not a card rail: the payer authorises from their Whish balance on
// a page Whish hosts, and confirms with an OTP delivered inside the Whish app.
// We never see or handle the OTP.
//
//   POST /payment/whish                create a payment, returns collectUrl
//   POST /payment/collect/status       ask what actually happened
//   POST /payment/whish/refund         refund a settled payment
//   GET  /payment/account/balance      what we have collected
//
// Three things about this API decide the shape of everything below.
//
// 1. Every response is HTTP 200, including failures. The outcome lives in the
//    body, in `status` and `code`, so branching on the HTTP code is wrong.
//
// 2. `status:false` with `code:"500"` is PENDING, not failed. The call did not
//    return an outcome, so the result is unknown. Treating it as a failure
//    loses real money.
//
// 3. A failed ATTEMPT is not a failed PAYMENT. The link stays payable until it
//    is paid or expires, which is why the status keeps reporting `pending`
//    after a failure callback. Only `success` and `failed` are settled.
//
// Re-sending an externalId never re-executes: the recorded result is replayed
// verbatim, flagged `retrieved: true`. So a retry must reuse the same
// externalId, never a fresh one.
// ---------------------------------------------------------------------------

const SANDBOX = 'https://partner.api.sbx.whish.money/itel-service/api'

const BASE = process.env.WHISH_BASE_URL ?? SANDBOX
const CHANNEL = process.env.WHISH_CHANNEL ?? ''
const SECRET = process.env.WHISH_SECRET ?? ''
const SITE = process.env.WHISH_WEBSITE_URL ?? ''

export function whishIsSandbox(): boolean {
  return BASE.includes('sbx.whish.money')
}

// Sandbox money must never buy real access. Sandbox payments settle with a
// fixed test OTP that anyone reading the public docs knows, so pointing a
// production deployment at the sandbox would hand out free subscriptions.
// Testing against the live deployment has to be switched on deliberately with
// WHISH_ALLOW_SANDBOX=1, and switched back off afterwards.
export function whishConfigured(): boolean {
  if (!(CHANNEL && SECRET && SITE)) return false
  if (whishIsSandbox() && process.env.NODE_ENV === 'production') {
    return process.env.WHISH_ALLOW_SANDBOX === '1'
  }
  return true
}

// websiteUrl is a credential, not an address: Whish never fetches it, and a
// value other than the one issued with these keys fails authentication exactly
// as a wrong secret does. Send the issued string verbatim.
function headers(): Record<string, string> {
  const site = process.env.PUBLIC_WEB_URL ?? 'https://app.iclinic.health'
  return {
    channel: CHANNEL,
    secret: SECRET,
    websiteUrl: SITE,
    'User-Agent': `iClinic/1.0 (${site})`,
  }
}

// The envelope, decoded. `pending` exists because code 500 means "no outcome
// yet", which is neither success nor failure.
type Call<T> =
  | { kind: 'ok'; data: T; retrieved: boolean }
  | { kind: 'pending'; code: string }
  | { kind: 'error'; code: string; message: string | null }

async function call<T>(path: string, body?: unknown): Promise<Call<T>> {
  if (!whishConfigured()) throw new Error('Whish is not configured')

  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? headers() : { ...headers(), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
  })

  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!json) throw new Error(`Whish returned a non-JSON response (HTTP ${res.status})`)

  if (json.status === true) {
    return { kind: 'ok', data: json.data as T, retrieved: json.retrieved === true }
  }

  const code = String(json.code ?? 'itel.unknown_error')
  // The one code that is not a failure.
  if (code === '500') return { kind: 'pending', code }

  const dialog = json.dialog as { message?: string } | null
  return { kind: 'error', code, message: dialog?.message ?? null }
}

// ---------------------------------------------------------------------------
// Create a payment. Returns the hosted page to send the payer to.
// ---------------------------------------------------------------------------
export async function createPayment(input: {
  externalId: string
  amount: number
  currency?: 'USD' | 'LBP'
  invoice: string
  successCallbackUrl: string
  failureCallbackUrl: string
  successRedirectUrl: string
  failureRedirectUrl: string
}): Promise<{ collectUrl: string; replayed: boolean }> {
  const currency = input.currency ?? 'USD'

  // Amount goes as a JSON string. USD takes 2 decimals and a 1.00 minimum;
  // LBP takes none and a 1000 minimum.
  const amount = currency === 'LBP'
    ? String(Math.round(input.amount))
    : input.amount.toFixed(2)

  const r = await call<{ collectUrl: string }>('/payment/whish', {
    amount,
    currency,
    invoice: input.invoice,
    externalId: input.externalId,
    successCallbackUrl: input.successCallbackUrl,
    failureCallbackUrl: input.failureCallbackUrl,
    successRedirectUrl: input.successRedirectUrl,
    failureRedirectUrl: input.failureRedirectUrl,
  })

  if (r.kind === 'ok') {
    if (!r.data?.collectUrl) throw new Error('Whish accepted the payment but returned no collectUrl')
    return { collectUrl: r.data.collectUrl, replayed: r.retrieved }
  }
  if (r.kind === 'pending') throw new Error('Whish did not confirm the payment was created. Try again.')
  throw new Error(`Whish rejected the payment (${r.code})`)
}

// ---------------------------------------------------------------------------
// Ask what happened. This is the only thing we trust, because the callback is
// an unauthenticated GET that anyone could forge.
// ---------------------------------------------------------------------------
export type WhishOutcome = {
  state: 'paid' | 'failed' | 'pending' | 'not_found'
  collect_status: string | null
  payer_phone: string | null
  raw: unknown
}

export async function getPaymentStatus(
  externalId: string,
  currency: 'USD' | 'LBP' = 'USD',
): Promise<WhishOutcome> {
  const r = await call<{ collectStatus?: string; payerPhoneNumber?: string }>(
    '/payment/collect/status', { currency, externalId },
  )

  // No outcome returned: unknown, so keep waiting rather than settling.
  if (r.kind === 'pending') {
    return { state: 'pending', collect_status: null, payer_phone: null, raw: { code: r.code } }
  }

  if (r.kind === 'error') {
    if (r.code === 'external_id.not_exists') {
      return { state: 'not_found', collect_status: null, payer_phone: null, raw: { code: r.code } }
    }
    throw new Error(`Whish status lookup failed (${r.code})`)
  }

  const collect = String(r.data?.collectStatus ?? '').toLowerCase()
  const phone = r.data?.payerPhoneNumber?.trim() || null

  return { state: mapCollect(collect), collect_status: collect || null, payer_phone: phone, raw: r.data }
}

// success  paid, and the link is now dead.
// failed   the link expired without ever being paid. Settled.
// refunded it was paid, then given back. Never grants access.
// pending  still payable, INCLUDING after a failed attempt.
// unknown  Whish could not determine it, so treat it as still open.
function mapCollect(collect: string): WhishOutcome['state'] {
  if (collect === 'success') return 'paid'
  if (collect === 'failed' || collect === 'refunded') return 'failed'
  return 'pending'
}

// ---------------------------------------------------------------------------
// Refund. Only accepted from source IPs Whish has registered for the account,
// so this fails from anywhere with a floating egress address.
// ---------------------------------------------------------------------------
export async function refundPayment(
  externalId: string,
  currency: 'USD' | 'LBP' = 'USD',
  refundReason?: string,
): Promise<{ refunded: boolean; alreadyDone: boolean }> {
  const r = await call<unknown>('/payment/whish/refund', { currency, externalId, refundReason })

  if (r.kind === 'ok') return { refunded: true, alreadyDone: r.retrieved }
  if (r.kind === 'pending') throw new Error('Whish did not confirm the refund. Check the status before retrying.')

  // Observed, and not in their error table: an unregistered source IP is
  // rejected as `auth.error`, which reads like a bad secret but is not. The
  // same credentials work on every other endpoint, so say what is actually
  // wrong rather than sending someone to re-check their keys.
  if (r.code === 'auth.error') {
    throw new Error(
      'Whish refused the refund because this server\'s IP is not on their allowlist. ' +
      'Send Whish the egress IP to register it.',
    )
  }
  throw new Error(`Whish refused the refund (${r.code})`)
}

// ---------------------------------------------------------------------------
// What we have collected. Used by the admin health check.
// ---------------------------------------------------------------------------
export async function getBalance(currency: 'USD' | 'LBP' = 'USD'): Promise<number> {
  const r = await call<{ balance: number }>(`/payment/account/balance?currency=${currency}`)
  if (r.kind !== 'ok') throw new Error(`Whish balance lookup failed (${r.code})`)
  return Number(r.data?.balance ?? 0)
}

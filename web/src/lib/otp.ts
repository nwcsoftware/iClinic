import { createHmac, timingSafeEqual } from 'crypto'

/**
 * How many digits a login code has.
 *
 * Six, not four. The code is the only thing standing between a stranger and
 * somebody's medical records, and four digits is ten thousand guesses. Keep
 * this in step with OTP_LENGTH in components/otp-dialog.tsx.
 */
export const OTP_DIGITS = 6

/** Codes are good for five minutes. */
export const OTP_TTL_MS = 5 * 60 * 1000

/** Wrong guesses allowed before the address is locked out. */
export const MAX_ATTEMPTS = 5

/** How long a lockout lasts. */
export const LOCKOUT_MS = 30 * 60 * 1000

/** Shortest gap between two sends to the same address. */
export const RESEND_COOLDOWN_MS = 60 * 1000

/** Most sends to one address per rolling window. */
export const MAX_SENDS_PER_WINDOW = 5
export const SEND_WINDOW_MS = 60 * 60 * 1000

/**
 * Derives the code from the address and the moment it was sent, so nothing has
 * to be stored: verify recomputes it from the same two inputs.
 *
 * The timestamp is normalised to epoch milliseconds because the two call sites
 * disagree on formatting -- send passes a JS ISO string ("...Z") while verify
 * reads it back from a Postgres timestamptz ("...+00:00"). Both must hash the
 * same bytes or a correct code would never match.
 */
export function deriveOtp(email: string, sentAt: string): string {
  const ts = new Date(sentAt).getTime()
  const hmac = createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY!)
  hmac.update(`${email.trim().toLowerCase()}:${ts}`)
  // Take 48 bits and reduce. The modulo bias across 2^48 into 10^6 is far below
  // anything that helps a guesser.
  const num = parseInt(hmac.digest('hex').slice(0, 12), 16)
  return String(num % 10 ** OTP_DIGITS).padStart(OTP_DIGITS, '0')
}

/** Length-safe constant-time compare. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  if (x.length !== y.length) return false
  return timingSafeEqual(x, y)
}

/** One spelling of an address, so throttling cannot be dodged by changing case. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

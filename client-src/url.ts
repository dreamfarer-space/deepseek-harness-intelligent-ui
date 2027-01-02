/** Reason an untrusted URL failed strict absolute https validation. */
export type HttpsUrlRejection = 'invalid' | 'protocol' | 'credentials'

export type HttpsUrlResult =
  | { ok: true; url: URL }
  | { ok: false; reason: HttpsUrlRejection }

/**
 * Parse and validate an absolute `https:` URL without embedded credentials
 * (`user:pass@host`). Shared across bridge guards and catalog media checks.
 */
export function parseHttpsUrl(raw: unknown): HttpsUrlResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid' }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'protocol' }
  if (url.username || url.password) return { ok: false, reason: 'credentials' }
  return { ok: true, url }
}

/** Absolute https URL without credentials, or undefined. */
export function httpsUrl(raw: unknown): URL | undefined {
  const parsed = parseHttpsUrl(raw)
  return parsed.ok ? parsed.url : undefined
}

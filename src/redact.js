/**
 * Shared credential & PII redaction utility used by both real-model evaluation
 * reports (`scripts/eval/report.mjs`) and the CLI diagnostic bundle exporter
 * (`bin/cli.mjs diagnose`). Pure Node ESM with zero external dependencies so it
 * ships safely inside the npm package.
 * @module deepseek-harness-intelligent-ui/redact
 */
import os from 'node:os';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(Bearer)\s+[A-Za-z0-9._-]{12,}/gi,
  /([?&](?:token|key|api_key|apikey|secret|password|auth)=)[^&\s"'#]+/gi,
  /(https?:\/\/)[^/\s@:]+:[^/\s@]+@/gi,
];

/**
 * Remove credentials, Bearer tokens, URL basic-auth / query tokens, and local
 * home directory paths from every string in `value`.
 * @param {unknown} value
 * @param {readonly string[]} [secrets] - exact values to strip (length >= 8).
 * @param {{ home?: string }} [options]
 */
export function redact(value, secrets = [], options = {}) {
  const known = secrets.filter(s => typeof s === 'string' && s.length >= 8);
  const home = options.home ?? os.homedir();
  const homePosix = home.replace(/\\/g, '/');
  const scrub = (s) => {
    for (const secret of known) s = s.split(secret).join('[redacted]');
    s = s
      .replace(SECRET_PATTERNS[0], '[redacted]')
      .replace(SECRET_PATTERNS[1], '$1 [redacted]')
      .replace(SECRET_PATTERNS[2], '$1[redacted]')
      .replace(SECRET_PATTERNS[3], '$1[redacted]@');
    if (home.length > 3) {
      s = s.split(home).join('~').split(homePosix).join('~');
    }
    return s;
  };
  const walk = (v) => {
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value);
}

/**
 * Scan serialized text for residual credentials or (optionally) local home paths.
 * @param {string} text
 * @param {readonly string[]} [secrets]
 * @param {{ checkHomePath?: boolean, home?: string }} [options]
 * @returns {string[]} list of leak kinds found (empty when clean).
 */
export function findLeaks(text, secrets = [], options = {}) {
  const leaks = [];
  if (secrets.some(s => typeof s === 'string' && s.length >= 8 && text.includes(s))) {
    leaks.push('explicit-secret');
  }
  if (/\bsk-[A-Za-z0-9_-]{16,}/.test(text)) leaks.push('api-key');
  if (/\bBearer\s+(?!\[redacted\])[A-Za-z0-9._-]{12,}/i.test(text)) leaks.push('bearer-token');
  if (/[?&](?:token|key|api_key|apikey|secret|password|auth)=(?!\[redacted\])[^&\s"'#]+/i.test(text)) leaks.push('url-query-token');
  if (/https?:\/\/(?!\[redacted\]@)[^/\s@:]+:[^/\s@]+@/i.test(text)) leaks.push('url-credentials');
  if (options.checkHomePath) {
    const home = options.home ?? os.homedir();
    const homePosix = home.replace(/\\/g, '/');
    if (home.length > 3 && (text.includes(home) || text.includes(homePosix))) {
      leaks.push('home-path');
    }
  }
  return leaks;
}

/** Throw rather than write a report or diagnostic bundle that still contains a secret. */
export function assertNoSecrets(text, secrets = [], options = {}) {
  const leaks = findLeaks(text, secrets, options);
  if (leaks.length) {
    throw new Error(`Refusing to write the report: it still contains a credential (${leaks.join(', ')}).`);
  }
}

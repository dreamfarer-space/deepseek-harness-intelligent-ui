/**
 * Shared credential & PII redaction utility used by both real-model evaluation
 * reports (`scripts/eval/report.mjs`) and the CLI diagnostic bundle exporter
 * (`bin/cli.mjs diagnose`). Pure Node ESM with zero external dependencies so it
 * ships safely inside the npm package.
 * @module deepseek-harness-intelligent-ui/redact
 */
import os from 'node:os';

const QUERY_SECRET_KEYS = 'token|key|api_key|apikey|secret|password|auth|access_token|refresh_token|client_secret|id_token|sig|signature|x-api-key';

const SECRET_REPLACEMENTS = [
  // PEM private keys (full block first, then any truncated header line)
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted]'],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*/g, '[redacted]'],
  // Provider-prefixed keys & tokens
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]'],
  [/\bxox[baprs]-[0-9A-Za-z-]{10,}/g, '[redacted]'],
  [/\bnpm_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bhf_[A-Za-z0-9]{16,}/g, '[redacted]'],
  [/\bwhsec_[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  // Bare JWTs (header.payload.signature)
  [/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g, '[redacted]'],
  // Authorization headers (Bearer, Basic, Token)
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [redacted]'],
  // Extended URL query parameters
  [new RegExp(`([?&](?:${QUERY_SECRET_KEYS})=)[^&\\s"'#]+`, 'gi'), '$1[redacted]'],
  // Generic URI credentials across schemes (e.g. https://token@, https://user:pass@, postgres://, redis://:pass@, git+https://)
  [/([a-z][a-z0-9+.-]*:\/\/)[^/\s?#"'@]+@/gi, '$1[redacted]@'],
];

const LEAK_DETECTORS = [
  ['private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['api-key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github-token', /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/],
  ['aws-access-key', /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{20,}/],
  ['slack-token', /\bxox[baprs]-[0-9A-Za-z-]{10,}/],
  ['npm-token', /\bnpm_[A-Za-z0-9]{20,}/],
  ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{16,}/],
  ['huggingface-token', /\bhf_[A-Za-z0-9]{16,}/],
  ['webhook-secret', /\bwhsec_[A-Za-z0-9_-]{16,}/],
  ['jwt-token', /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/],
  ['auth-header', /\b(?:Bearer|Basic|Token)\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]{12,}/i],
  ['url-query-token', new RegExp(`[?&](?:${QUERY_SECRET_KEYS})=(?!\\[redacted\\])[^&\\s"'#]+`, 'i')],
  ['url-credentials', /[a-z][a-z0-9+.-]*:\/\/(?!\[redacted\]@)[^/\s?#"'@]+@/i],
];

const SENSITIVE_ASSIGNMENT_KEYS = 'api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bot[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|webhook[_-]?secret|password|passwd|session[_-]?secret|signing[_-]?secret|bearer[_-]?token';

const SENSITIVE_KEY_PREFIX = '(?:[A-Za-z0-9]+[_-])*';

const SENSITIVE_KEY_EXACT_RE = new RegExp(`^${SENSITIVE_KEY_PREFIX}(?:${SENSITIVE_ASSIGNMENT_KEYS})$`, 'i');

const SENSITIVE_ASSIGNMENT_SCAN_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(["']?${SENSITIVE_KEY_PREFIX}(?:${SENSITIVE_ASSIGNMENT_KEYS})["']?\\s*[:=]\\s*)(?:"([^"\\r\\n]{8,})"|'([^'\\r\\n]{8,})'|([A-Za-z0-9._~+/=-]{8,}))`,
  'gi',
);

const SAFE_ASSIGNMENT_LITERALS = new Set([
  'true', 'false', 'null', 'undefined', 'redacted', '[redacted]', '[redacted-url]', '[local-path]', 'masked', 'hidden', 'none', 'empty', 'anonymous', 'public',
]);

const CODE_ENV_REF_RE = /^(?:process\.env|import\.meta\.env|os\.environ|env|config|options|opts|settings|this|props|state|ctx|req|res)\.[A-Za-z0-9_.-]+$/i;

const PLACEHOLDER_VALUE_RE = /^(?:placeholder|example|sample|dummy|fake|mock|changeme|change[_-]?me|replace[_-]?me|your[_-]|test[_-]?only|todo|x{8,})/i;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KNOWN_NON_SECRET_ID_RE = /^(?:call|toolu|tool|chatcmpl|cmpl|msg|req|resp|run|step|thread|asst|file|batch|evt|fp|fc|ui)[_-][A-Za-z0-9_-]+$/i;

function isSafeAssignmentValue(value) {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (SAFE_ASSIGNMENT_LITERALS.has(trimmed.toLowerCase())) return true;
  if (CODE_ENV_REF_RE.test(trimmed)) return true;
  if (PLACEHOLDER_VALUE_RE.test(trimmed)) return true;
  return false;
}

function scrubSensitiveAssignments(str) {
  return str.replace(SENSITIVE_ASSIGNMENT_SCAN_RE, (match, prefix, dq, sq, uq) => {
    const value = dq ?? sq ?? uq ?? '';
    if (isSafeAssignmentValue(value)) return match;
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
    return `${prefix}${quote}[redacted]${quote}`;
  });
}

function hasSensitiveAssignment(str) {
  SENSITIVE_ASSIGNMENT_SCAN_RE.lastIndex = 0;
  let m;
  while ((m = SENSITIVE_ASSIGNMENT_SCAN_RE.exec(str)) !== null) {
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    if (!isSafeAssignmentValue(value)) return true;
  }
  return false;
}

function isLikelyIdentifier(token) {
  const camelWords = token.match(/[A-Z][a-z]{3,}/g);
  if (camelWords && camelWords.length >= 2) return true;
  if (/[_-]/.test(token)) {
    const parts = token.split(/[_-]+/).filter(Boolean);
    if (parts.length >= 3 && parts.some(p => /^[A-Z]?[a-z]{4,}$/.test(p) || /[A-Z][a-z]{3,}/.test(p))) {
      return true;
    }
  }
  return false;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWindowsPath(p) {
  return /^[A-Za-z]:[\\/]/.test(p);
}

/**
 * Build deduplicated home path variants sorted longest-first so escaped forms
 * (`C:\\Users\\Alice`) match before unescaped forms (`C:\Users\Alice`).
 */
function homePathMatchers(home) {
  if (typeof home !== 'string') return [];
  const trimmed = home.replace(/[\\/]+$/, '');
  if (trimmed.length <= 3) return [];
  const posix = trimmed.replace(/\\/g, '/');
  const win = trimmed.replace(/\//g, '\\');
  const escaped = win.replace(/\\/g, '\\\\');
  const variants = [...new Set([trimmed, posix, win, escaped].filter(v => v.length > 3))]
    .sort((a, b) => b.length - a.length);
  const flags = isWindowsPath(trimmed) ? 'gi' : 'g';
  return variants.map(v => ({
    variant: v,
    replaceRe: new RegExp(escapeRegExp(v), flags),
    testRe: new RegExp(escapeRegExp(v), isWindowsPath(trimmed) ? 'i' : ''),
  }));
}

function shannonEntropy(str) {
  const counts = new Map();
  for (const ch of str) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const c of counts.values()) {
    const p = c / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const HEX_HASH_RE = /^[0-9a-f]{32,}$/i;
const STATIC_ASSET_EXT_RE = /^\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|wasm)\b/i;
const LOCAL_PATH_PREFIX_RE = /^(?:[A-Za-z]:[\\/]|~\/|\/(?:Users|home|tmp|var|usr|opt|etc|app|nix\/store|private|Volumes)\/|(?:\.{0,2}\/)?(?:node_modules|\.pnpm|\.cache|dist|build)\/)/;

function isKnownNonSecretPathToken(text, matchIndex, token) {
  if (HEX_HASH_RE.test(token)) return true;
  const afterSlice = text.slice(matchIndex + token.length, matchIndex + token.length + 12);
  if (STATIC_ASSET_EXT_RE.test(afterSlice)) return true;
  let spanStart = matchIndex;
  while (spanStart > 0 && !/[\s"'`<>()[\]{},;]/.test(text[spanStart - 1])) {
    spanStart--;
  }
  const spanPrefix = text.slice(spanStart, matchIndex);
  if (/:\/\//.test(spanPrefix)) return false;
  return LOCAL_PATH_PREFIX_RE.test(spanPrefix);
}

function hasHighEntropyToken(text) {
  const re = /\b[A-Za-z0-9_-]{32,}\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const token = m[0];
    const before = m.index > 0 ? text.slice(Math.max(0, m.index - 4), m.index) : '';
    const afterChar = text[m.index + token.length] ?? '';
    // Skip URL hostnames (after :// unless followed by @ userinfo), query video IDs (v=),
    // and known non-secret path segments (git SHAs, static assets, local/package paths).
    if (before.endsWith('://')) {
      if (afterChar !== '@') continue;
    } else if (before.endsWith('/')) {
      if (isKnownNonSecretPathToken(text, m.index, token)) continue;
    } else if (before.endsWith('v=')) {
      continue;
    }
    if (UUID_RE.test(token)) continue;
    if (KNOWN_NON_SECRET_ID_RE.test(token)) continue;
    if (isLikelyIdentifier(token)) continue;
    let classes = 0;
    if (/[a-z]/.test(token)) classes++;
    if (/[A-Z]/.test(token)) classes++;
    if (/[0-9]/.test(token)) classes++;
    if (classes < 3) continue;
    if (shannonEntropy(token) >= 4.0) return true;
  }
  return false;
}

function collectJsonStrings(value, out) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectJsonStrings(v, out);
    }
  }
}

function buildScanViews(text) {
  const views = [text];
  if (text.includes('\\\\')) {
    views.push(text.replace(/\\\\/g, '\\'));
  }
  try {
    const parsed = JSON.parse(text);
    const strings = [];
    collectJsonStrings(parsed, strings);
    if (strings.length > 0) views.push(strings.join('\n'));
  } catch {
    // Not a standalone JSON document (e.g. Markdown or concatenated output)
  }
  return views;
}

/**
 * Remove credentials, auth headers, URL credentials / query tokens, and local
 * home directory paths from every string and object key in `value`.
 * @param {unknown} value
 * @param {readonly string[]} [secrets] - exact values to strip (length >= 8).
 * @param {{ home?: string }} [options]
 */
export function redact(value, secrets = [], options = {}) {
  const known = secrets.filter(s => typeof s === 'string' && s.length >= 8);
  const home = options.home ?? os.homedir();
  const homeMatchers = homePathMatchers(home);
  const scrub = (s) => {
    for (const secret of known) s = s.split(secret).join('[redacted]');
    for (const [re, replacement] of SECRET_REPLACEMENTS) {
      s = s.replace(re, replacement);
    }
    s = scrubSensitiveAssignments(s);
    for (const { replaceRe } of homeMatchers) {
      s = s.replace(replaceRe, '~');
    }
    return s;
  };
  const walk = (v) => {
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => {
        const cleanKey = scrub(k);
        if (SENSITIVE_KEY_EXACT_RE.test(cleanKey)) {
          if (typeof x === 'string' && x.length >= 8 && x !== '[redacted]' && !isSafeAssignmentValue(x)) {
            return [cleanKey, '[redacted]'];
          }
          if (typeof x === 'number' && String(x).length >= 8) {
            return [cleanKey, '[redacted]'];
          }
        }
        return [cleanKey, walk(x)];
      }));
    }
    return v;
  };
  return walk(value);
}

/**
 * Scan serialized text for residual credentials or (optionally) local home paths.
 * Runs an independent verification pass over both raw text and JSON-unescaped strings.
 * @param {string} text
 * @param {readonly string[]} [secrets]
 * @param {{ checkHomePath?: boolean, checkHighEntropy?: boolean, home?: string }} [options]
 * @returns {string[]} list of leak kinds found (empty when clean).
 */
export function findLeaks(text, secrets = [], options = {}) {
  const str = String(text ?? '');
  const views = buildScanViews(str);
  const leaks = new Set();

  const known = secrets.filter(s => typeof s === 'string' && s.length >= 8);
  if (known.some(s => views.some(v => v.includes(s)))) {
    leaks.add('explicit-secret');
  }

  for (const [kind, re] of LEAK_DETECTORS) {
    if (views.some(v => re.test(v))) {
      leaks.add(kind);
    }
  }

  if (views.some(v => hasSensitiveAssignment(v))) {
    leaks.add('sensitive-assignment');
  }

  if (options.checkHighEntropy !== false && views.some(v => hasHighEntropyToken(v))) {
    leaks.add('high-entropy-token');
  }

  if (options.checkHomePath) {
    const home = options.home ?? os.homedir();
    const matchers = homePathMatchers(home);
    if (matchers.some(({ testRe }) => views.some(v => testRe.test(v)))) {
      leaks.add('home-path');
    }
  }

  return [...leaks];
}

/** Throw rather than write a report or diagnostic bundle that still contains a secret. */
export function assertNoSecrets(text, secrets = [], options = {}) {
  const leaks = findLeaks(text, secrets, options);
  if (leaks.length) {
    throw new Error(`Refusing to write the report: it still contains a credential (${leaks.join(', ')}).`);
  }
}

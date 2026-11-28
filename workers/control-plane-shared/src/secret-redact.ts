// CG1b (owner 2026-11-28: "ya versi penuh"; ADR-0017 amendment 2026-11-28): the redactor that runs on every report
// ChatGPT reads in full (report_detail). It replaces a credential's value and never refuses: the rest of the report,
// identities, hostnames and account IDs included, passes as it is. Defense in depth: no allowed report kind is known
// to carry a credential.
//
// Redacted: tokens and API keys (sk-, ghp_/gho_/ghu_/ghs_/ghr_, github_pat_, xox*, AKIA/ASIA, a Telegram bot token,
// a Cloudflare *_token assignment), JWTs, PEM private keys, Authorization/Cookie/Set-Cookie header values and Bearer
// credentials, the value of a field or an assignment named password, secret, token, api_key, private_key (and their
// usual kin), OAUTH_STORE and Secrets Store values, and signed URLs' credentials (the query of a URL carrying
// X-Amz-Signature or X-Goog-Signature; the value of sig=, signature=, token= and the like in any other URL).

export const REDACTED = "[redacted]";
const MAX_DEPTH = 32;

// Text shapes, applied in order. Each replaces the whole match, or keeps group 1 (a name or a URL prefix) and redacts
// the rest. The PEM block runs before the header-only rule, so a key body never passes.
const TEXT_RULES: ReadonlyArray<{ re: RegExp; keep?: boolean }> = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  // A URL signed in its query: everything after the "?" goes.
  { re: /(\bhttps?:\/\/[^\s"'<>?#]+\?)[^\s"'<>#]*\bX-(?:Amz|Goog)-Signature=[^\s"'<>#]*/gi, keep: true },
  // A credential in any other URL's query.
  { re: /([?&](?:sig|signature|token|access_token|refresh_token|id_token|auth_token|api_key|apikey|client_secret|password|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Credential)=)[^&#\s"'<>]+/gi, keep: true },
  // Header values.
  { re: /(\b(?:proxy-)?authorization\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,;}]+)/gi, keep: true },
  { re: /(\b(?:set-)?cookie\s*:\s*)[^\r\n]+/gi, keep: true },
  { re: /(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+\/=-]{8,}/g, keep: true },
  // Assignments named like a credential, in text (key=value, key: value, "key": "value").
  { re: /(\b(?:[A-Za-z0-9]+[_-])*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?key|oauth_store|secrets?_store)"?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&"'}\]]+)/gi, keep: true },
  // Token shapes anywhere.
  { re: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
];

// A field whose name says it holds a credential: its value goes, whatever it is (only a boolean stays: a
// count such as token_count is not a credential, and the name rule is exact, so input_tokens or secret_name pass).
const CREDENTIAL_FIELD = /^(?:[a-z0-9]+_)*(?:password|passwd|secret|token|api_?key|private_?key|client_secret|access_key|authorization|cookie|set_cookie|bearer|oauth_store|secrets?_store|pin|otp)$/;
const STORE_FIELD = /^(?:[a-z0-9]+_)*(?:oauth_store|secrets?_store)$/;
const fieldName = (k: string) => k.trim().toLowerCase().replace(/[-\s]+/g, "_");
export const isCredentialField = (k: string) => CREDENTIAL_FIELD.test(fieldName(k));

export interface Redaction { value: unknown; redactions: number }

/** Redacts the credential shapes in a text; the count is the number of replacements. */
export function redactText(s: string): { text: string; redactions: number } {
  let n = 0, out = s;
  for (const { re, keep } of TEXT_RULES) {
    re.lastIndex = 0;
    out = out.replace(re, (_m: string, g1?: unknown) => { n += 1; return keep && typeof g1 === "string" ? `${g1}${REDACTED}` : REDACTED; });
  }
  return { text: out, redactions: n };
}

/** Redacts a JSON value recursively: credential-named fields, OAUTH_STORE/Secrets Store values and credential shapes. */
export function redactSecrets(value: unknown): Redaction {
  let n = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") { const r = redactText(v); n += r.redactions; return r.text; }
    if (v === null || typeof v !== "object") return v;
    if (depth >= MAX_DEPTH) { n += 1; return "[depth limit]"; }
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const key = redactText(k); n += key.redactions;
      const f = fieldName(k);
      if (STORE_FIELD.test(f) && x !== null) { n += 1; o[key.text] = REDACTED; continue; }
      // Any non-null value under a credential field goes, numbers included (a numeric PIN or key); a boolean stays
      // (has_token: true says nothing secret). The field match is exact, so token_count or input_tokens never match.
      if (CREDENTIAL_FIELD.test(f) && x !== null && typeof x !== "boolean" && x !== "") { n += 1; o[key.text] = REDACTED; continue; }
      o[key.text] = walk(x, depth + 1);
    }
    return o;
  };
  return { value: walk(value, 0), redactions: n };
}

// Removes secrets from text before it is logged, exported or shown in a diagnostic report.
// ponytail: pattern list, not a secret scanner; add a pattern when a new token format turns up.
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key removed]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[token removed]'],
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [removed]'],
  [/\b((?:password|passwd|secret|api[_-]?key|token|private[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[removed]'],
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1[removed]@']
]

export function redact(text: string): string {
  let out = text
  for (const [re, by] of PATTERNS) out = out.replace(re, by)
  return out
}

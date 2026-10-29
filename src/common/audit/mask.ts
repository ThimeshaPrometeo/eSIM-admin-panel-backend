// Masks secrets before anything reaches audit JSON (architecture §5.6): hashes, tokens, TOTP secrets,
// PIN/PUK, activation codes, passwords.
const SECRET_KEY = /pass(word)?|secret|token|hash|^pin|^puk|pin[12]$|puk[12]$|activation|lpa|recovery|ciphertext|^iv$|^tag$/i;

export function mask(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 6) return value ?? null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return '[bytes]';
  if (Array.isArray(value)) return value.map((v) => mask(v, depth + 1));
  if (typeof value === 'object') {
    if (typeof (value as { toFixed?: unknown }).toFixed === 'function' && 'd' in (value as object)) return String(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '***' : mask(v, depth + 1);
    }
    return out;
  }
  return value;
}

// Yesim error mapping shared by every caller (CONVENTIONS "Yesim"). Connection failures and error 9 point at the
// network: Yesim only accepts our office's whitelisted IP (D100).
export const NETWORK_HINT = "check you're on the office network (Yesim only accepts its IP)";

export const STATUS_HINTS: Readonly<Record<number, string>> = {
  1: 'command name or URL path is wrong; check YESIM_URL',
  8: 'ask Yesim to enable API access for this reseller',
  9: NETWORK_HINT, // SRC_IP_NOT_AUTHORISED
  10: 'the reseller ID is not visible to this token',
  11: 'the account/reseller ID is not visible to this token',
};

const NO_ANSWER_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

/** Yesim answered with status.code ≠ 0. */
export class YesimStatusError extends Error {
  constructor(readonly command: string, readonly code: number, readonly yesimMessage: string) {
    super(`${command}: Yesim code ${code}: ${yesimMessage}${STATUS_HINTS[code] ? ` (${STATUS_HINTS[code]})` : ''}`);
  }
}

/** No usable answer: connection failure, timeout, non-JSON. `noAnswer` = the request may never have reached Yesim. */
export class YesimTransportError extends Error {
  constructor(readonly command: string, message: string, readonly noAnswer: boolean) {
    super(`${command}: ${message}${noAnswer ? ` - ${NETWORK_HINT}` : ''}`);
  }
}

export function isNoAnswer(err: unknown): boolean {
  const e = err as { name?: string; message?: string; cause?: { code?: string } };
  return e?.name === 'AbortError' || NO_ANSWER_CODES.has(e?.cause?.code ?? '') || e?.message === 'fetch failed';
}

import { base32Decode, base32Encode, totpAt, totpValid } from './totp';

describe('TOTP', () => {
  // RFC 6238 appendix B, SHA-1 seed "12345678901234567890", 8 digits truncated to the last 6.
  const secret = base32Encode(Buffer.from('12345678901234567890'));

  it('round-trips base32', () => {
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it.each([
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'],
  ])('matches the RFC 6238 vector at %i', (t, code) => {
    expect(totpAt(secret, t)).toBe(code);
  });

  it('accepts one step of drift, not two', async () => {
    const t = 1_700_000_000;
    expect(await totpValid(secret, totpAt(secret, t - 30), t * 1000)).toBe(true);
    expect(await totpValid(secret, totpAt(secret, t + 30), t * 1000)).toBe(true);
    expect(await totpValid(secret, totpAt(secret, t - 60), t * 1000)).toBe(false);
    expect(await totpValid(secret, '12345', t * 1000)).toBe(false);
  });
});

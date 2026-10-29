import { open, openFromBytes, seal, sealToBytes } from './aes-gcm';

const ring = (current: string) => ({ keys: new Map([['k1', Buffer.alloc(32, 1)], ['k2', Buffer.alloc(32, 2)]]), currentKeyId: current });

describe('AES-256-GCM key ring', () => {
  it('round-trips and decrypts with an older key after rotation', () => {
    const sealed = seal(ring('k1'), 'db-password');
    expect(open(ring('k2'), sealed).toString()).toBe('db-password');
    expect(openFromBytes(ring('k2'), sealToBytes(ring('k1'), 'totp-secret'))).toBe('totp-secret');
  });

  it('detects tampering', () => {
    const sealed = seal(ring('k1'), 'secret');
    sealed.ciphertext[0] = (sealed.ciphertext[0] ?? 0) ^ 1;
    expect(() => open(ring('k1'), sealed)).toThrow();
  });
});

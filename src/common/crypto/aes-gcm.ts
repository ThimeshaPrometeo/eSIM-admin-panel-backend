// AES-256-GCM with a key ring (key version -> key), for stored secrets: tenant DB passwords, TOTP secrets and Yesim
// tokens. Each purpose has its own key, derived from ENCRYPTION_KEY with HKDF (config/env.ts deriveKeyRing); the key
// version is stored with every ciphertext so a rotation can be added later. Plaintext never leaves the caller.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyRing } from '../../config/env';

export interface Sealed {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  keyId: string;
}

export function seal(ring: KeyRing, plaintext: string | Buffer): Sealed {
  const key = ring.keys.get(ring.currentKeyId);
  if (!key) throw new Error(`Encryption key ${ring.currentKeyId} is not configured`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag(), keyId: ring.currentKeyId };
}

export function open(ring: KeyRing, sealed: Sealed): Buffer {
  const key = ring.keys.get(sealed.keyId);
  if (!key) throw new Error(`Encryption key ${sealed.keyId} is not configured`);
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.iv);
  decipher.setAuthTag(sealed.tag);
  return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]);
}

/**
 * One-column form for secrets stored in a single VARBINARY (TOTP): version byte, key-ID length, key ID,
 * IV (12), tag (16), ciphertext.
 */
export function sealToBytes(ring: KeyRing, plaintext: string): Buffer {
  const s = seal(ring, plaintext);
  const id = Buffer.from(s.keyId, 'utf8');
  return Buffer.concat([Buffer.from([1, id.length]), id, s.iv, s.tag, s.ciphertext]);
}

export function openFromBytes(ring: KeyRing, blob: Uint8Array): string {
  const buf = Buffer.from(blob);
  if (buf[0] !== 1) throw new Error('Unknown sealed-secret format');
  const idLen = buf[1] ?? 0;
  const keyId = buf.subarray(2, 2 + idLen).toString('utf8');
  const iv = buf.subarray(2 + idLen, 14 + idLen);
  const tag = buf.subarray(14 + idLen, 30 + idLen);
  const ciphertext = buf.subarray(30 + idLen);
  return open(ring, { keyId, iv, tag, ciphertext }).toString('utf8');
}

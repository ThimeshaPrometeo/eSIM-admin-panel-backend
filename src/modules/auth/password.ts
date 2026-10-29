// Passwords (architecture §9): bcrypt cost 12, at least 10 characters.
import bcrypt from 'bcrypt';
import { randomBytes } from 'node:crypto';

export const PASSWORD_MIN_LENGTH = 10;
const COST = 12;
let dummy: Promise<string> | undefined;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, COST);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

/** Same work as a real check, so an unknown username takes as long as a wrong password. */
export async function burnPasswordCheck(plain: string): Promise<void> {
  dummy ??= bcrypt.hash(randomBytes(16).toString('hex'), COST);
  await bcrypt.compare(plain, await dummy);
}

/** A one-time password for a new account, shown once and never stored in plain text. */
export function oneTimePassword(): string {
  return randomBytes(12).toString('base64url');
}

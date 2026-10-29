// JWT claims (architecture §5.1). `sub` is the user's ID inside its own database.
export const SESSION_COOKIE = 'esim_session';
export const MFA_COOKIE = 'esim_mfa';

export interface SessionClaims {
  sub: number;
  kind: 'tenant' | 'platform';
  tid?: number;
  role: string;
  rid?: number;
  tv: number;
}

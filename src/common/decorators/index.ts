// Route decorators (architecture §3, endpoints.md legend).
import { applyDecorators, createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import type { AuthUser, TenantRole } from '../scope/scope.types';

export const IS_PUBLIC = 'esim:public';
export const ROLES = 'esim:roles';
export const PERMISSION = 'esim:permission';
export const ALLOW_PASSWORD_CHANGE_ONLY = 'esim:allow-password-change-only';
export const ALLOW_MFA_ENROLMENT_ONLY = 'esim:allow-mfa-enrolment-only';
export const SKIP_ORIGIN_CHECK = 'esim:skip-origin-check';
export const PLATFORM_API = 'esim:platform-api';
export const SKIP_AUDIT_CHECK = 'esim:skip-audit-check';

export type AnyRole = TenantRole | 'platform_owner';

// Each access decorator also stamps an `x-esim-*` OpenAPI extension, so the API docs are generated from the same
// metadata the guards enforce (src/docs/openapi.ts turns them into auth, permission and error documentation).
const tagged = (key: string, value: unknown, docKey: string, docValue: unknown = value) =>
  applyDecorators(SetMetadata(key, value), ApiExtension(docKey, docValue));

export interface PermissionRequirement {
  modules: readonly string[];
  level: 'view' | 'manage';
}

/** No authentication (health, login, forgot/reset, webhooks). */
export const Public = () => tagged(IS_PUBLIC, true, 'x-esim-public');
export const Roles = (...roles: AnyRole[]) => tagged(ROLES, roles, 'x-esim-roles');
/** Effective permission at view or manage; an array means "any of" (D23). */
export const RequirePermission = (module: string | readonly string[], level: 'view' | 'manage') => {
  const requirement: PermissionRequirement = { modules: typeof module === 'string' ? [module] : module, level };
  return tagged(PERMISSION, requirement, 'x-esim-permission');
};
export const AllowPasswordChangeOnly = () => tagged(ALLOW_PASSWORD_CHANGE_ONLY, true, 'x-esim-allow-password-change-only');
export const AllowMfaEnrolmentOnly = () => tagged(ALLOW_MFA_ENROLMENT_ONLY, true, 'x-esim-allow-mfa-enrolment-only');
export const SkipOriginCheck = () => tagged(SKIP_ORIGIN_CHECK, true, 'x-esim-skip-origin-check');
/** Controller-level: platform-database API for platform_owner tokens only (architecture §14.3). */
export const PlatformApi = () => tagged(PLATFORM_API, true, 'x-esim-platform-api');
/** A mutating route that legitimately writes no audit entry; the reason documents why (architecture §5.6). */
export const SkipAuditCheck = (reason: string) => SetMetadata(SKIP_AUDIT_CHECK, reason);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<{ user?: AuthUser }>().user;
  if (!user) throw new Error('@CurrentUser() on a route without an authenticated user');
  return user;
});

export const THROTTLE = 'esim:throttle';
export type ThrottleName = 'login' | 'password' | 'forgot' | 'webhook';
/** Named rate limit instead of the default one (architecture §9). */
export const Throttle = (name: ThrottleName) => tagged(THROTTLE, name, 'x-esim-rate-limit');

export const ANY_PRINCIPAL = 'esim:any-principal';
/** Routes both tenant users and platform owners use: their own session, password and 2FA (auth module). */
export const AnyPrincipal = () => tagged(ANY_PRINCIPAL, true, 'x-esim-any-principal');

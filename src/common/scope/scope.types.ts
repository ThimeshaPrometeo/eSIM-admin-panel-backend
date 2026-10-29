// Data-level scope (architecture §5.4). Built only by ScopeService; passed explicitly to every repository.
export type TenantRole = 'admin' | 'staff' | 'reseller' | 'assistant';

export type Scope =
  | { readonly kind: 'tenant'; readonly tenantId: number; readonly userId: number; readonly role: 'admin' | 'staff' }
  | {
      readonly kind: 'reseller';
      readonly tenantId: number;
      readonly userId: number;
      readonly role: 'reseller' | 'assistant';
      readonly resellerId: number;
    }
  | { readonly kind: 'system'; readonly tenantId: number; readonly job: string };

/** The authenticated principal (req.user / @CurrentUser()). */
export type AuthUser =
  | {
      readonly kind: 'tenant';
      readonly id: number;
      readonly tenantId: number;
      readonly role: TenantRole;
      readonly resellerId: number | null;
      readonly staffRoleId: number | null;
      readonly mustChangePassword: boolean;
      readonly mfaEnrolled: boolean;
      readonly permissionsVersion: number;
      readonly grantsVersion: number;
    }
  | {
      readonly kind: 'platform';
      readonly id: number;
      readonly role: 'platform_owner';
      readonly mustChangePassword: boolean;
      readonly mfaEnrolled: boolean;
    };

export type TenantAuthUser = Extract<AuthUser, { kind: 'tenant' }>;

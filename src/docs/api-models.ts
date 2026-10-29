// Response shapes for the API docs. They mirror the presenters (*.presenter.ts) and service return values;
// they are documentation only and never used to build responses.
import { applyDecorators, type Type } from '@nestjs/common';
import { ApiCreatedResponse, ApiExtraModels, ApiOkResponse, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';

const LEVEL: { type: 'string'; enum: string[] } = { type: 'string', enum: ['none', 'view', 'manage'] };
const PERMISSION_MAP: { type: 'object'; additionalProperties: typeof LEVEL; example: Record<string, string> } = {
  type: 'object', additionalProperties: LEVEL, example: { users: 'manage', esims: 'view', team: 'none' },
};

export class ErrorDetail {
  @ApiProperty({ example: 'VALIDATION_FAILED' }) code!: string;
  @ApiProperty({ example: 'Invalid request' }) message!: string;
  @ApiPropertyOptional({ description: 'Per-field problems, when there are any', example: ['email must be an email'] }) details?: unknown;
}

export class ErrorResponse {
  @ApiProperty({ type: ErrorDetail }) error!: ErrorDetail;
}

export class OkResponse {
  @ApiProperty({ example: true }) ok!: boolean;
}

export class HealthView {
  @ApiProperty({ enum: ['ok', 'degraded'] }) status!: string;
  @ApiProperty({ enum: ['up', 'down'] }) db!: string;
  @ApiProperty({ example: '0.1.0' }) version!: string;
  @ApiProperty({ example: '2026-10-29T10:47:15.543Z' }) time!: string;
  @ApiProperty({ nullable: true, description: 'Active tenants that cannot be served (schema behind or failed). Count only.', example: 0 })
  tenantsUnavailable!: number | null;
}

export class LoginResponse {
  @ApiProperty({ description: 'true: call POST /auth/mfa/verify next (the esim_mfa cookie is set). false: the session cookie is set.' })
  mfaRequired!: boolean;
  @ApiPropertyOptional({ example: ['totp', 'recovery'] }) methods?: string[];
}

class MeTenant {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'EUR' }) currency!: string;
}

class MeReseller {
  @ApiProperty() id!: number;
  @ApiProperty() companyName!: string;
  @ApiProperty({ enum: ['active', 'suspended'] }) status!: string;
}

export class MeView {
  @ApiProperty({ enum: ['tenant', 'platform'] }) kind!: string;
  @ApiProperty() id!: number;
  @ApiProperty() username!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) fullName!: string | null;
  @ApiProperty({ enum: ['admin', 'staff', 'reseller', 'assistant', 'platform_owner'] }) role!: string;
  @ApiProperty() mustChangePassword!: boolean;
  @ApiProperty() mfaEnabled!: boolean;
  @ApiPropertyOptional({ type: MeTenant, description: 'Tenant users only' }) tenant?: MeTenant;
  @ApiPropertyOptional({ type: MeReseller, nullable: true, description: 'Resellers and assistants' }) reseller?: MeReseller | null;
  @ApiProperty({ ...PERMISSION_MAP, description: 'Effective permission per module (D23); empty for platform owners' })
  permissions!: Record<string, string>;
}

export class TotpSetupView {
  @ApiProperty({ example: 'otpauth://totp/eSIM%20Platform:admin?secret=...&issuer=eSIM%20Platform' }) otpauthUrl!: string;
  @ApiProperty({ description: 'PNG QR code of otpauthUrl as a data URL' }) qrDataUrl!: string;
  @ApiProperty({ description: 'Base32 secret, for typing into the authenticator app' }) secret!: string;
}

export class RecoveryCodesView {
  @ApiProperty({ description: 'Shown once; stored only as hashes (D61)', example: ['abcde-fghjk'] }) recoveryCodes!: string[];
}

export class UserView {
  @ApiProperty() id!: number;
  @ApiProperty({ enum: ['admin', 'staff', 'reseller', 'assistant'] }) role!: string;
  @ApiProperty() username!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) fullName!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ enum: ['active', 'disabled'] }) status!: string;
  @ApiProperty({ nullable: true, type: Number }) resellerId!: number | null;
  @ApiProperty({ nullable: true, type: Number }) staffRoleId!: number | null;
  @ApiProperty() mustChangePassword!: boolean;
  @ApiProperty() mfaEnabled!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastLoginAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class GrantView {
  @ApiProperty({ example: 'esims' }) module!: string;
  @ApiProperty() canView!: boolean;
  @ApiProperty() canManage!: boolean;
}

export class AssistantView extends UserView {
  @ApiProperty({ type: [GrantView], description: 'Toggles; never above the reseller, never team (D23)' }) permissions!: GrantView[];
}

export class StaffRoleView {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() userCount!: number;
  @ApiProperty({ type: [GrantView] }) permissions!: GrantView[];
}

class ModuleView {
  @ApiProperty({ example: 'users' }) key!: string;
  @ApiProperty({ example: 'Users' }) label!: string;
  @ApiProperty() description!: string;
}

export class PermissionModulesView {
  @ApiProperty({ type: [ModuleView] }) modules!: ModuleView[];
  @ApiProperty({ ...PERMISSION_MAP, description: "The caller's effective permissions" }) effective!: Record<string, string>;
  @ApiPropertyOptional({
    type: 'object', additionalProperties: PERMISSION_MAP,
    description: 'For editors: admin/staff get `staff` (what a staff role can be granted); resellers get `assistant` and `reseller`',
  })
  envelopes?: Record<string, Record<string, string>>;
}

class ResellerOwnerView {
  @ApiProperty() id!: number;
  @ApiProperty() username!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) fullName!: string | null;
  @ApiProperty({ enum: ['active', 'disabled'] }) status!: string;
}

export class ResellerProfileView {
  @ApiProperty() id!: number;
  @ApiProperty() companyName!: string;
  @ApiProperty({ nullable: true, type: String }) contactName!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactEmail!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactPhone!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'lk' }) countryIso2!: string | null;
  @ApiProperty({ nullable: true, type: String }) billingAddress!: string | null;
  @ApiProperty({ nullable: true, type: String }) taxId!: string | null;
  @ApiProperty({ enum: ['active', 'suspended'] }) status!: string;
  @ApiProperty({ type: ResellerOwnerView, nullable: true }) owner!: ResellerOwnerView | null;
}

export class ResellerView extends ResellerProfileView {
  @ApiProperty({ example: '12.50', description: 'Admin/staff only; resellers never see any markup (A-MKUP, D81)' }) markupPercent!: string;
  @ApiProperty({ nullable: true, type: String }) notes!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AuditEntryView {
  @ApiProperty({ example: '42', description: 'BigInt ID as a string' }) id!: string;
  @ApiProperty({ nullable: true, type: Number }) actorUserId!: number | null;
  @ApiProperty({ nullable: true, type: String }) actorRole!: string | null;
  @ApiProperty({ enum: ['user', 'job', 'webhook', 'system'] }) actorType!: string;
  @ApiProperty({ example: 'user.created' }) action!: string;
  @ApiProperty({ example: 'user' }) entityType!: string;
  @ApiProperty({ nullable: true, type: String }) entityId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) resellerId!: number | null;
  @ApiProperty({ nullable: true, type: String }) ip!: string | null;
  @ApiProperty({ nullable: true, type: String }) requestId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AuditEntryDetailView extends AuditEntryView {
  @ApiProperty({ nullable: true, description: 'State before the change; secrets masked' }) before!: unknown;
  @ApiProperty({ nullable: true, description: 'State after the change; secrets masked' }) after!: unknown;
  @ApiProperty({ nullable: true, type: String }) userAgent!: string | null;
}

export class TenantView {
  @ApiProperty() id!: number;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['provisioning', 'provisioning_failed', 'active', 'suspended', 'archived'] }) status!: string;
  @ApiProperty({ example: 'EUR' }) currency!: string;
  @ApiProperty({ example: 'UTC' }) timezone!: string;
  @ApiProperty({ nullable: true, type: String }) provisioningStep!: string | null;
  @ApiProperty({ nullable: true, type: String }) provisioningError!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) activatedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) schemaVersion!: string | null;
  @ApiProperty({ nullable: true, type: String, enum: ['ok', 'migrating', 'failed'] }) schemaStatus!: string | null;
  @ApiProperty({ nullable: true, type: String }) lastMigrationError!: string | null;
}

class TenantDatabaseView {
  @ApiProperty({ example: 'esim_t_1' }) name!: string;
  @ApiProperty({ example: '127.0.0.1' }) host!: string;
}

export class TenantDetailView extends TenantView {
  @ApiPropertyOptional({ type: TenantDatabaseView, description: 'Never credentials' }) database?: TenantDatabaseView;
}

export class PlatformModuleView {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() defaultForAllTenants!: boolean;
}

export class EnvelopeEntryView {
  @ApiProperty({ example: 'users' }) module!: string;
  @ApiProperty({ enum: ['view', 'manage'] }) maxLevel!: string;
}

export class RoleEnvelopesView {
  @ApiProperty({ type: [EnvelopeEntryView] }) admin!: EnvelopeEntryView[];
  @ApiProperty({ type: [EnvelopeEntryView] }) staff!: EnvelopeEntryView[];
  @ApiProperty({ type: [EnvelopeEntryView] }) reseller!: EnvelopeEntryView[];
  @ApiProperty({ type: [EnvelopeEntryView] }) assistant!: EnvelopeEntryView[];
}

export class MigrationRunView {
  @ApiProperty() id!: number;
  @ApiProperty({ example: '20261029071249_phase1_core' }) targetVersion!: string;
  @ApiProperty({ enum: ['running', 'succeeded', 'failed', 'aborted'] }) status!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) startedBy?: string | null;
  @ApiProperty({ nullable: true, example: { applied: 0, upToDate: 2, failed: 0, notAttempted: 0 } }) summary!: unknown;
  @ApiProperty({ format: 'date-time' }) startedAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) finishedAt!: string | null;
}

class MigrationResultView {
  @ApiProperty() tenantId!: number;
  @ApiProperty({ nullable: true, type: String }) fromVersion!: string | null;
  @ApiProperty({ nullable: true, type: String }) toVersion!: string | null;
  @ApiProperty({ enum: ['applied', 'up_to_date', 'failed', 'not_attempted'] }) outcome!: string;
  @ApiProperty({ nullable: true, type: String }) error!: string | null;
  @ApiProperty({ nullable: true, type: Number }) durationMs!: number | null;
}

export class MigrationRunDetailView extends MigrationRunView {
  @ApiProperty({ type: [MigrationResultView] }) results!: MigrationResultView[];
}

/** 200 with `{ data, page, pageSize, total }` (endpoints.md: lists). */
export function ApiPagedResponse(model: Type<unknown>) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiOkResponse({
      schema: {
        type: 'object', required: ['data', 'page', 'pageSize', 'total'],
        properties: {
          data: { type: 'array', items: { $ref: getSchemaPath(model) } },
          page: { type: 'integer', example: 1 }, pageSize: { type: 'integer', example: 25 }, total: { type: 'integer', example: 1 },
        },
      },
    }),
  );
}

/** 200 with `{ data: [...] }` (unpaged lists). */
export function ApiListResponse(model: Type<unknown>) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiOkResponse({ schema: { type: 'object', required: ['data'], properties: { data: { type: 'array', items: { $ref: getSchemaPath(model) } } } } }),
  );
}

export const ApiOk = (type: Type<unknown>, description?: string) => ApiOkResponse({ type, ...(description ? { description } : {}) });
export const ApiCreated = (type: Type<unknown>, description?: string) => ApiCreatedResponse({ type, ...(description ? { description } : {}) });

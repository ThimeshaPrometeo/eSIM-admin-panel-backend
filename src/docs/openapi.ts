// OpenAPI document for the API. Served at /api-docs (UI) and /api-docs-json in development only; exported to
// postman/esim-platform.openapi.json by `npm run docs:openapi`. Auth, roles, permissions, rate limits, the
// Origin header and the standard errors are derived from the same decorator metadata the guards enforce
// (x-esim-* extensions), so the docs can't drift from the rules.
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { OperationObject, ParameterObject, SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { AppEnv } from '../config/env';
import { SETTINGS, SETTINGS_BY_KEY } from '../modules/settings/settings.catalogue';
import { ErrorResponse } from './api-models';

export const API_DOCS_PATH = 'api-docs';
export const API_DOCS_JSON_PATH = 'api-docs-json';
export const SESSION_SECURITY = 'session';

const VERSION = process.env.npm_package_version ?? '0.1.0';
const MUTATING = new Set(['post', 'put', 'patch', 'delete']);
const RATE_LIMITS: Record<string, string> = {
  login: '5 per 15 minutes per IP + username (successful logins count)',
  password: '5 per 15 minutes per session',
  forgot: '5 per hour per IP',
  webhook: 'high (WEBHOOK_RATE_LIMIT_PER_MIN)',
};

const DESCRIPTION = `JSON API of the multi-tenant eSIM platform. Base path \`/api/v1\` (health at \`/health\`).

**Sessions are cookies.** \`POST /api/v1/auth/login\` sets the httpOnly \`esim_session\` cookie; send it back on every
request (browsers and Postman do this automatically). With 2FA on, login returns \`{"mfaRequired": true}\` and sets
a short-lived \`esim_mfa\` cookie; finish with \`POST /api/v1/auth/mfa/verify\`.

**Every POST, PUT, PATCH and DELETE needs an allowed \`Origin\` header** (CSRF protection, D15): \`APP_ORIGIN\` (the frontend's address). Without it: 403 \`ORIGIN_NOT_ALLOWED\`.

**Errors** always look like \`{"error": {"code": "STRING_CODE", "message": "...", "details": ...}}\`. Login failures are
always the same generic 401.

**Lists** take \`page\`, \`pageSize\` (max 100), \`order\`, \`q\` and return \`{data, page, pageSize, total}\`.

**Permissions** (D23): each operation lists its required role and/or permission module. Effective permission =
tenant envelope ∩ role envelope ∩ grants; \`GET /api/v1/permissions/modules\` shows yours.`;

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('eSIM Platform API (our backend)')
    .setDescription(DESCRIPTION)
    .setVersion(VERSION)
    .addServer('http://localhost:4000', 'Local development')
    .addCookieAuth('esim_session', { type: 'apiKey', in: 'cookie', name: 'esim_session', description: 'Set by POST /auth/login' }, SESSION_SECURITY)
    .build();
  const doc = SwaggerModule.createDocument(app, config, {
    extraModels: [ErrorResponse],
    operationIdFactory: (controllerKey, methodKey) => `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
  addSettingsSchema(doc);
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      const op = item[method];
      if (op) describeAccess(path, method, op);
    }
  }
  return doc;
}

function ext<T>(op: OperationObject, key: string): T | undefined {
  return (op as unknown as Record<string, unknown>)[key] as T | undefined;
}

function describeAccess(path: string, method: string, op: OperationObject): void {
  const isPublic = ext<boolean>(op, 'x-esim-public') === true;
  const lines: string[] = [];
  if (isPublic) {
    op.security = [];
    lines.push('**Auth:** none (public).');
  } else {
    op.security = [{ [SESSION_SECURITY]: [] }];
    const who = ext<boolean>(op, 'x-esim-platform-api')
      ? 'platform owner session'
      : ext<boolean>(op, 'x-esim-any-principal')
        ? 'any signed-in user (tenant user or platform owner)'
        : 'tenant user session (admin, staff, reseller or assistant)';
    lines.push(`**Auth:** ${who}, cookie \`esim_session\`.`);
  }
  const roles = ext<string[]>(op, 'x-esim-roles');
  if (roles?.length) lines.push(`**Roles:** ${roles.join(', ')}.`);
  const perm = ext<{ modules: string[]; level: string }>(op, 'x-esim-permission');
  if (perm) {
    const mods = perm.modules.map((m) => `\`${m}:${perm.level}\``);
    lines.push(`**Permission:** ${mods.length > 1 ? `any of ${mods.join(', ')}` : mods[0]}.`);
  }
  const limit = ext<string>(op, 'x-esim-rate-limit');
  lines.push(`**Rate limit:** ${limit ? `${limit}: ${RATE_LIMITS[limit] ?? ''}` : 'default, 300 per minute per IP'}.`);
  if (ext<boolean>(op, 'x-esim-allow-password-change-only')) lines.push('Allowed while a password change is still required.');
  if (ext<boolean>(op, 'x-esim-allow-mfa-enrolment-only')) lines.push('Allowed before 2FA enrolment (enforced from go-live, D86).');

  const mutating = MUTATING.has(method) && !ext<boolean>(op, 'x-esim-skip-origin-check');
  if (mutating) {
    const origin: ParameterObject = {
      name: 'Origin', in: 'header', required: true, schema: { type: 'string', example: '{{origin}}' },
      description: 'Must be APP_ORIGIN (CSRF protection). Browsers set it themselves; in Postman use {{origin}}.',
    };
    op.parameters = [...(op.parameters ?? []), origin];
  }
  op.description = [op.description, lines.join('\n\n')].filter(Boolean).join('\n\n');

  const error = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } });
  const responses = op.responses;
  const add = (code: string, description: string) => {
    if (!responses[code]) responses[code] = error(description);
  };
  if (op.requestBody || (op.parameters ?? []).some((p) => 'in' in p && p.in !== 'header')) add('400', 'Invalid request (VALIDATION_FAILED and per-field details)');
  if (!isPublic) add('401', 'Not signed in, or the session ended (generic UNAUTHENTICATED)');
  if (!isPublic || mutating) add('403', 'ORIGIN_NOT_ALLOWED, PERMISSION_DENIED, ROLE_NOT_ALLOWED, PRINCIPAL_KIND, PASSWORD_CHANGE_REQUIRED or MFA_ENROLMENT_REQUIRED');
  if (/\{id\}|\{role\}/.test(path)) add('404', 'Not found, or outside your scope (never 403 for rows)');
  add('429', 'RATE_LIMITED');
  if (!isPublic && !ext<boolean>(op, 'x-esim-platform-api')) add('503', 'TENANT_MAINTENANCE: your tenant is being migrated or failed a migration');
}

/** Known tenant settings as one schema (GET returns all of them; PATCH takes any subset). */
function addSettingsSchema(doc: OpenAPIObject): void {
  const properties: Record<string, SchemaObject> = {};
  for (const s of SETTINGS) {
    const d = s.default;
    const schema: SchemaObject = Array.isArray(d)
      ? { type: 'array', items: { type: typeof d[0] === 'number' ? 'integer' : 'string' } }
      : typeof d === 'number' ? { type: 'integer' }
        : typeof d === 'object' ? { type: 'object', additionalProperties: { type: 'string' } }
          : { type: 'string' };
    properties[s.key] = { ...schema, example: d, description: s.adminOnly ? 'Admin only' : undefined };
  }
  doc.components ??= {};
  doc.components.schemas ??= {};
  doc.components.schemas.Settings = {
    type: 'object', properties, additionalProperties: false,
    description: `Known tenant settings (${SETTINGS_BY_KEY.size}). Pricing keys are admin-only; each value is validated.`,
  };
}

/** /api-docs and /api-docs-json, in development only. */
export function setupApiDocs(app: INestApplication, env: AppEnv): boolean {
  if (env.nodeEnv !== 'development') return false;
  SwaggerModule.setup(API_DOCS_PATH, app, () => createOpenApiDocument(app), {
    jsonDocumentUrl: API_DOCS_JSON_PATH,
    customSiteTitle: 'eSIM Platform API',
    swaggerOptions: { withCredentials: true, persistAuthorization: true, displayOperationId: true },
  });
  return true;
}

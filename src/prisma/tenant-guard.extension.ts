// Tenant-guard extension (architecture §10 layer 4, A40/A47): bound to one tenant client, it rejects any query
// on a tenant model whose tenantId is missing or differs from the client's tenant. Throws in every environment.
import { Prisma } from '../generated/tenant/client';

const EXEMPT_MODELS = new Set(['Tenant', 'JobLock']);

const WHERE_OPERATIONS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy',
  'update', 'updateMany', 'updateManyAndReturn', 'delete', 'deleteMany', 'upsert',
]);
const UPDATE_OPERATIONS = new Set(['update', 'updateMany', 'updateManyAndReturn', 'upsert']);

export class TenantGuardError extends Error {
  readonly code = 'TENANT_GUARD';
}

function tenantIdOf(value: unknown): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>).tenantId : undefined;
}

export function assertTenantArgs(tenantId: number, model: string, operation: string, args: unknown): void {
  if (EXEMPT_MODELS.has(model)) return;
  const a = (args ?? {}) as Record<string, unknown>;
  const fail = (part: string, got: unknown) => {
    throw new TenantGuardError(`${model}.${operation}: ${part}.tenantId must be ${tenantId} (got ${String(got)})`);
  };
  if (WHERE_OPERATIONS.has(operation) && tenantIdOf(a.where) !== tenantId) fail('where', tenantIdOf(a.where));
  if (operation === 'create' && tenantIdOf(a.data) !== tenantId) fail('data', tenantIdOf(a.data));
  if (operation === 'upsert' && tenantIdOf(a.create) !== tenantId) fail('create', tenantIdOf(a.create));
  if (operation === 'createMany' || operation === 'createManyAndReturn') {
    const rows = Array.isArray(a.data) ? a.data : [a.data];
    for (const row of rows) if (tenantIdOf(row) !== tenantId) fail('data[]', tenantIdOf(row));
  }
  if (UPDATE_OPERATIONS.has(operation)) {
    const data = operation === 'upsert' ? a.update : a.data;
    const v = tenantIdOf(data);
    if (v !== undefined && v !== tenantId) fail(operation === 'upsert' ? 'update' : 'data', v);
  }
}

export function tenantGuardExtension(tenantId: number) {
  return Prisma.defineExtension({
    name: 'tenant-guard',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          assertTenantArgs(tenantId, model, operation, args);
          return query(args);
        },
      },
    },
  });
}

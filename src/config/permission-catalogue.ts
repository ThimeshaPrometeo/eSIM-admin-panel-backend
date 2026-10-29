// The permission catalogue (D23, D65; permissions.md §4): modules and the default role envelopes. The single
// definition; `npm run permissions:sync` writes it to the platform database and the API refuses to start if
// the stored hash differs.
import { createHash } from 'node:crypto';

export type Level = 'none' | 'view' | 'manage';
export type EnvelopeRole = 'admin' | 'staff' | 'reseller' | 'assistant';

export interface CatalogueModule {
  key: string;
  label: string;
  description: string;
  defaultForAllTenants: boolean;
  defaults: Record<EnvelopeRole, Level>;
}

const M = 'manage' as const;
const V = 'view' as const;
const N = 'none' as const;

function mod(key: string, label: string, description: string, admin: Level, staff: Level, reseller: Level, assistant: Level): CatalogueModule {
  return { key, label, description, defaultForAllTenants: true, defaults: { admin, staff, reseller, assistant } };
}

export const PERMISSION_CATALOGUE: readonly CatalogueModule[] = Object.freeze([
  mod('dashboard', 'Dashboard', 'Usage, status and sales overview', V, V, V, V),
  mod('esims', 'eSIMs', 'eSIM list, details, actions, PIN/PUK and install details (D28)', M, M, M, M),
  mod('usage', 'Usage', 'Usage reports and CSV/PDF export (D31)', V, V, V, V),
  mod('inventory', 'Inventory', 'Yesim stock and the eSIM pool (tenant only)', M, M, N, N),
  mod('alerts', 'Alerts', 'Alerts; rules are set by admins and staff (D65)', M, M, V, V),
  mod('plans', 'Plans', 'Real (Yesim) plans (D65)', M, M, N, N),
  mod('reseller_plans', 'Reseller plans', "A reseller's own plans, informational (D48, D65)", V, V, M, M),
  mod('price_lists', 'Price lists', "Yesim prices synced from the API; resellers download their own (D85)", M, M, V, V),
  mod('coverage', 'Coverage', 'Countries and networks', V, V, V, V),
  mod('discounts', 'Discounts', 'Per reseller, optionally per plan (D77)', M, M, V, V),
  mod('resellers', 'Resellers', 'Resellers and their markup (admin-only edit, D76)', M, M, N, N),
  mod('customers', 'Customers', 'End customers', M, M, M, M),
  mod('assistants', 'Assistants', 'Admin/staff overview of all assistants (D11, D65)', V, V, N, N),
  mod('team', 'My team', "A reseller's own assistants (D11)", N, N, M, N),
  mod('wallets', 'Wallets', 'Wallets, holds and reserved amounts (D24)', M, M, V, V),
  mod('transactions', 'Transactions', 'Wallet ledger', V, V, V, V),
  mod('topup_requests', 'Wallet top-ups', 'Wallet top-up requests (D26, D66)', M, M, M, M),
  mod('invoices', 'Invoices', 'Invoices, receipts, statements, credit notes', M, M, V, V),
  mod('users', 'Users', 'Admin and staff accounts', M, M, N, N),
  mod('staff_roles', 'Staff roles', 'Staff roles and their permissions', M, V, N, N),
  mod('settings', 'Settings', 'Tenant settings', M, V, N, N),
  mod('yesim_connection', 'Yesim connection', 'Yesim connection, logs and jobs', M, V, N, N),
  mod('audit_log', 'Audit log', 'Who changed what', V, V, N, N),
  mod('sell_esim', 'Sell eSIM', 'New eSIM and add plan', M, M, M, M),
  mod('profit_reports', 'Profit reports', 'Revenue, profit, Yesim cost, reconciliation (D64)', M, V, N, N),
]);

export const MODULE_KEYS: ReadonlySet<string> = new Set(PERMISSION_CATALOGUE.map((m) => m.key));

/** Admin's envelope can never drop these below manage, so a tenant can't lock itself out (permissions.md §8). */
export const ADMIN_LOCKED_MODULES: readonly string[] = ['users', 'staff_roles', 'settings'];

export function catalogueHash(catalogue: readonly CatalogueModule[] = PERMISSION_CATALOGUE): string {
  const canonical = catalogue.map((m, i) => [m.key, m.label, m.description, i, m.defaultForAllTenants,
    m.defaults.admin, m.defaults.staff, m.defaults.reseller, m.defaults.assistant]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

const RANK: Record<Level, number> = { none: 0, view: 1, manage: 2 };

export function minLevel(...levels: Level[]): Level {
  return levels.reduce((a, b) => (RANK[a] <= RANK[b] ? a : b), 'manage' as Level);
}

export function atLeast(have: Level, need: 'view' | 'manage'): boolean {
  return RANK[have] >= RANK[need];
}

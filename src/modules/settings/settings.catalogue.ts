// Known tenant settings (schema-tenant.md §4 "Settings", "Pricing inputs"), typed and validated here.
// Pricing keys are admin-only (D76, D79); others need settings:manage.

export type SettingValue = string | number | boolean | string[] | number[] | Record<string, string>;

export class Invalid {
  constructor(readonly expected: string) {}
}

export interface SettingDef {
  key: string;
  adminOnly: boolean;
  default: SettingValue;
  /** Returns the normalised value, or Invalid. */
  parse(v: unknown): SettingValue | Invalid;
}

const DECIMAL = /^\d{1,10}(\.\d{1,4})?$/;

function int(min: number, max: number) {
  return (v: unknown) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : new Invalid(`an integer ${min}-${max}`));
}
function decimal(min: number, max: number) {
  return (v: unknown) => {
    const s = typeof v === 'number' ? String(v) : v;
    if (typeof s !== 'string' || !DECIMAL.test(s) || Number(s) < min || Number(s) > max) return new Invalid(`a decimal ${min}-${max}`);
    return Number(s).toFixed(2);
  };
}
function text(max: number) {
  return (v: unknown) => (typeof v === 'string' && v.length <= max ? v : new Invalid(`text up to ${max} characters`));
}
const emails = (v: unknown) =>
  Array.isArray(v) && v.length <= 20 && v.every((e) => typeof e === 'string' && /^[^@\s]+@[^@\s]+$/.test(e) && e.length <= 190)
    ? (v as string[]).map((e) => e.trim().toLowerCase()) : new Invalid('a list of up to 20 email addresses');
const percents = (v: unknown) =>
  Array.isArray(v) && v.length <= 10 && v.every((n) => Number.isInteger(n) && n > 0 && n <= 100)
    ? [...new Set(v as number[])].sort((a, b) => a - b) : new Invalid('a list of whole percentages 1-100');
const stringMap = (keys: readonly string[] | null, max: number) => (v: unknown) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return new Invalid('an object of text values');
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if ((keys && !keys.includes(k)) || typeof val !== 'string' || val.length > max) return new Invalid(`an object with ${keys ? keys.join('/') : 'text'} values`);
    out[k] = val;
  }
  return out;
};

function def(key: string, dflt: SettingValue, parse: SettingDef['parse'], adminOnly = false): SettingDef {
  return { key, default: dflt, parse, adminOnly };
}

export const SETTINGS: readonly SettingDef[] = [
  def('daily_sale_limit', 200, int(0, 100_000)),
  def('low_stock_threshold', 50, int(0, 1_000_000)),
  def('house_wallet_low_balance_threshold', '0.00', decimal(0, 10_000_000)),
  def('pool_low_threshold', 20, int(0, 1_000_000)),
  def('usage_alert_thresholds', [50, 80, 100], percents),
  def('document_prefixes', { invoice: 'INV', receipt: 'RCP', statement: 'STM', credit_note: 'CRN' },
    stringMap(['invoice', 'receipt', 'statement', 'credit_note'], 10)),
  def('tax_rate', '0.00', decimal(0, 100)),
  def('tax_wording', '', text(500)), // D88
  def('invoice_footer', '', text(1000)),
  def('company_details', {}, stringMap(null, 500)),
  def('notification_emails', [], emails),
  def('waiting_plan_cancel_days', 30, int(1, 365)), // D53
  def('usage_rating_alert_days', 2, int(1, 30)), // D83
  def('usage_rating_finalise_days', 7, int(1, 90)), // D83
  def('yesim_reconciliation_tolerance', '1.00', decimal(0, 1_000_000)), // A-RECON
  def('default_reseller_markup_percent', '0.00', decimal(0, 1000), true), // D76
  def('retail_markup_percent', '0.00', decimal(0, 1000), true), // D79
  def('zone_price_spread_warning_ratio', '3.00', decimal(1, 1000), true), // D84, warning only
];

export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDef> = new Map(SETTINGS.map((s) => [s.key, s]));

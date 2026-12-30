
/** Action identity leaf: schema modules and the registry share these constants. */
/**
 * The user-invocable Home-governance intents.
 *
 * This module owns the family's vocabulary and nothing else. Each intent's
 * transport path and its strict input/output contract are declared once on its
 * Action row, and every lookup is derived from those rows — a schema or path
 * table here would be a second declaration of the same facts.
 *
 * The ids live in the domain rather than beside the rows so the shared Action id
 * registry can consume them without importing the Action spec module.
 */
export const HOME_GOVERNANCE_GET_ACTION_ID_V1 = 'home.governance.get';
export const HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1 = 'home.economics.overview.read';
export const HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1 = 'home.billing.plan.cancel';
export const HOME_BILLING_QUEUE_LIST_ACTION_ID_V1 = 'home.billing.queue.list';
export const HOME_BILLING_RESYNC_ACTION_ID_V1 = 'home.billing.resync';
export const HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1 = 'home.economics.analysis.read';
export const HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1 = 'home.economics.csv.export';
export const HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1 = 'home.economics.period.read';
export const HOME_ECONOMICS_RATES_READ_ACTION_ID_V1 = 'home.economics.rates.read';
export const HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1 = 'home.economics.rates.apply';
export const HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1 = 'home.economics.fixedCosts.read';
export const HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1 = 'home.economics.fixedCosts.apply';
export const HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1 = 'home.compute.providers.connect';
export const HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 = 'home.compute.providers.key.replace';

export const HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_IDS_V1 = [
  'home.billing.people.list',
  'home.billing.people.get',
  HOME_BILLING_QUEUE_LIST_ACTION_ID_V1,
  HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1,
  HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1,
  HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1,
  HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1,
  HOME_ECONOMICS_RATES_READ_ACTION_ID_V1,
  HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1,
  'home.plans.editor.read',
  'home.plans.editor.preview',
] as const;

export const HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_ID_SET_V1: ReadonlySet<string> =
  new Set(HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_IDS_V1);

export const HOME_GOVERNANCE_ACTION_IDS_V1 = [
  HOME_GOVERNANCE_GET_ACTION_ID_V1,
  'home.governance.eligibility.get',
  'home.emptiness.get',
  'home.governance.claim',
  'home.accounts.list',
  ...HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_IDS_V1,
  'home.billing.plan.set',
  HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1,
  'home.billing.credits.adjust',
  HOME_BILLING_RESYNC_ACTION_ID_V1,
  'home.billing.reset.grant',
  'home.billing.reset.token.issue',
  'home.billing.bulk.preview',
  'home.billing.bulk.apply',
  HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1,
  HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1,
  'home.plans.editor.apply',
  'home.accounts.search',
  'home.accounts.get',
  'home.accounts.role.set',
  'home.accounts.disable',
  'home.accounts.enable',
  'home.accounts.delete',
  'home.accounts.signOutEverywhere',
  'home.public_profiles.restrict',
  'home.public_profiles.restore',
  'home.public_profiles.handle_reclaim',
  'home.policy.set',
  'home.settings.get',
  'home.settings.set',
  'home.compute.get',
  'home.compute.providers.set',
  HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
  HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
  'home.compute.providers.remove',
  'home.compute.access.set',
  'home.compute.machines.list',
  'home.compute.machines.stop',
  'home.mailDelivery.get',
  'home.mailDelivery.test',
  'home.mtls.test',
  'home.audit.list',
  'home.reachability.get',
  'home.reachability.iroh.set',
  'home.retention.dryRun',
  'home.search.rebuild',
] as const;

import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

export const ALWAYS_ON_PLAN_CHECKOUT_URL = 'https://checkout.example/always-on';

const BASE_LIMITS = {
  sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = { ...BASE_LIMITS, includedManagedServers: 3, includedServerMonitors: 25 };

/**
 * The account plan a Home answers when it offers Always-On (a Cloud Home): `free` has not bought it; `proAtLimit`
 * has Pro with its three included servers already looked after. Deploy's Setup reads it for "Looked after by".
 */
export function alwaysOnAccountPlanFixture(state: 'free' | 'proAtLimit'): AccountPlanResponseV1 {
  const active = state === 'proAtLimit';
  const enrolled = active ? ['other-1', 'other-2', 'other-3'] : [];
  return {
    plan: active ? { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true,
      graceEndsAt: null, overdue: false } : null,
    limits: active ? { ...ALWAYS_ON_LIMITS, managedServers: 3 } : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account',
      plans: [{ id: 'always-on', name: 'Pro', limits: ALWAYS_ON_LIMITS,
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'USD', checkoutUrl: ALWAYS_ON_PLAN_CHECKOUT_URL }] }],
      alwaysOn: {
        homeKind: 'cloud', homeName: 'Fathom Cloud',
        alwaysOn: { status: active ? 'active' : 'available', monthlyPriceCents: 1900, currency: 'USD' },
        managedServers: { active: enrolled.length, included: 3, addOnUnits: 0, unitPriceCents: 400,
          enrolledMachines: enrolled.map(machineId => ({ machineId, canControlPower: false })) },
        serverMonitors: { active: 0, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 },
      },
    },
  };
}

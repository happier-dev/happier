import { PlansConfigV1Schema, SERVER_MONITOR_ADD_ON_PACK_SIZE, type AccountLimitsV1, type PlansConfigV1 } from './accountPlanV1.js';
import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS } from '../sessions/organization/constants.js';

const GB = 1_000_000_000;
const MB = 1_000_000;
const CLOUD_PRO_PLAN_ID = 'pro';
const CLOUD_TEAM_ANALYTICS_EVENTS_PER_MONTH = 500_000;
export const HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT = 5;

/** Guest places follow seated members. Billing quantity may differ during provider reconciliation. */
export function paidTeamGuestCapacity(
  population: Readonly<{ activeMemberCount: number; activeGuestCount: number }>,
  seatDelta = 0,
): number {
  return (population.activeMemberCount - population.activeGuestCount + seatDelta) * HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT;
}

/**
 * Canonical Happier Cloud Free base limits.
 * Self-hosted Homes remain unlimited (`plans: []`) and do not read this catalog.
 */
export const HAPPIER_CLOUD_FREE_LIMITS_V1: Readonly<AccountLimitsV1> = Object.freeze({
  sessionRetentionDays: 60,
  subagentRetentionDays: 7,
  toolOutputRetentionDays: 30,
  pinnedSessions: 50,
  artifactStorageBytes: 500 * MB,
  registeredPersistentMachinesMax: 15,
  concurrentInteractiveRuns: 30,
  hostedIngressEventsPerMonth: 1_000,
  automationConcurrentRuns: 3,
  includedManagedServers: 0,
  includedServerMonitors: 0,
  voiceMinutesPerMonth: 0,
  voiceConcurrentSessions: 0,
  hostedAnalyticsEventsPerMonth: 0,
  hostedHomesMax: 0,
  growthCrawlPagesPerMonth: 0,
  growthGscSyncsPerMonth: 0,
  growthSocialJobsPerMonth: 0,
});

/**
 * Canonical Happier Cloud monthly plans configuration (validated by `PlansConfigV1Schema`).
 * Live production UI always reads dynamically from `GET /v1/account/plan`; this catalog is the
 * single source of truth for `apps/website`, `apps/docs`, UI dev specimens, and Cloud defaults.
 */
export const HAPPIER_CLOUD_PLANS_CONFIG_V1: Readonly<PlansConfigV1> = PlansConfigV1Schema.parse({
  v: 1,
  graceDays: 90,
  plans: [
    {
      id: 'lite',
      name: 'Lite',
      limits: {
        sessionRetentionDays: 90,
        subagentRetentionDays: 14,
        toolOutputRetentionDays: 30,
        pinnedSessions: 100,
        artifactStorageBytes: GB,
        registeredPersistentMachinesMax: 20,
        concurrentInteractiveRuns: 60,
        hostedIngressEventsPerMonth: 2_500,
        automationConcurrentRuns: 5,
        includedManagedServers: 0,
        includedServerMonitors: 0,
        voiceMinutesPerMonth: 0,
        voiceConcurrentSessions: 0,
        hostedAnalyticsEventsPerMonth: 0,
        growthCrawlPagesPerMonth: 0,
        growthGscSyncsPerMonth: 0,
        growthSocialJobsPerMonth: 0,
        hostedHomesMax: 0,
      },
      prices: [{ interval: 'month', amountMinor: 299, currency: 'usd' }],
    },
    {
      id: 'plus',
      name: 'Plus',
      limits: {
        sessionRetentionDays: 365,
        subagentRetentionDays: 30,
        toolOutputRetentionDays: 30,
        pinnedSessions: 500,
        artifactStorageBytes: 5 * GB,
        registeredPersistentMachinesMax: 30,
        concurrentInteractiveRuns: 120,
        hostedIngressEventsPerMonth: 5_000,
        automationConcurrentRuns: 10,
        includedManagedServers: 0,
        includedServerMonitors: 0,
        voiceMinutesPerMonth: 0,
        voiceConcurrentSessions: 0,
        hostedAnalyticsEventsPerMonth: 0,
        growthCrawlPagesPerMonth: 0,
        growthGscSyncsPerMonth: 0,
        growthSocialJobsPerMonth: 0,
        hostedHomesMax: 0,
      },
      prices: [{ interval: 'month', amountMinor: 699, currency: 'usd' }],
    },
    {
      id: CLOUD_PRO_PLAN_ID,
      name: 'Pro · Always-On',
      limits: {
        sessionRetentionDays: 365,
        subagentRetentionDays: 90,
        toolOutputRetentionDays: 90,
        pinnedSessions: SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
        artifactStorageBytes: 5 * GB,
        registeredPersistentMachinesMax: 50,
        concurrentInteractiveRuns: 250,
        hostedIngressEventsPerMonth: 25_000,
        automationConcurrentRuns: 25,
        includedManagedServers: 3,
        includedServerMonitors: 25,
        voiceMinutesPerMonth: 60,
        voiceConcurrentSessions: 1,
        hostedAnalyticsEventsPerMonth: 250_000,
        growthCrawlPagesPerMonth: 5_000,
        growthGscSyncsPerMonth: 31,
        growthSocialJobsPerMonth: 62,
        hostedHomesMax: 0,
      },
      prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
    },
  ],
  teams: {
    freeSeats: 3,
    limitsFromPlanId: CLOUD_PRO_PLAN_ID,
    hostedAnalyticsEventsPerMonthPooled: CLOUD_TEAM_ANALYTICS_EVENTS_PER_MONTH,
    seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }],
  },
  supporter: {
    suggestedMonthlyMinor: 500,
    minimumMinor: 300,
    currency: 'usd',
    presets: {
      monthly: [300, 500, 1000, 2500],
      once: [1000, 2500, 5000],
    },
  },
});

/**
 * Complete public Happier Cloud plans, team seat pooling, voice rate, and add-on catalog.
 * Hosted Homes are deferred and intentionally excluded from the live catalog.
 */
export const HAPPIER_CLOUD_PLANS_CATALOG_V1 = Object.freeze({
  currency: 'usd' as const,
  billingInterval: 'month' as const,
  alwaysOnPlanId: CLOUD_PRO_PLAN_ID,
  free: Object.freeze({
    id: 'free' as const,
    name: 'Cloud Free' as const,
    amountMinor: 0,
    limits: HAPPIER_CLOUD_FREE_LIMITS_V1,
  }),
  config: HAPPIER_CLOUD_PLANS_CONFIG_V1,
  team: Object.freeze({
    freeMaxMembers: 3,
    freeMaxWorkspacesPerOwner: 1,
    seatPriceMinor: 2400,
    billableRoles: Object.freeze(['owner', 'admin', 'member'] as const),
    freeRoles: Object.freeze(['guest'] as const),
    maxFreeGuestsPerPaidSeat: HAPPIER_CLOUD_PAID_TEAM_GUESTS_PER_SEAT,
    registeredPersistentMachinesPerSeat: 25,
    concurrentInteractiveRunsPerSeat: 250,
    hostedIngressEventsPerSeatPerMonth: 10_000,
    includedManagedServers: 3,
    voiceMinutesPerMemberPerMonth: 60,
    hostedAnalyticsEventsPerMonthPooled: CLOUD_TEAM_ANALYTICS_EVENTS_PER_MONTH,
    hostedAnalyticsRetentionDays: 90,
  }),
  analytics: Object.freeze({
    free: Object.freeze({ eventsPerMonth: 0, retentionDays: 0 }),
    lite: Object.freeze({ eventsPerMonth: 0, retentionDays: 0 }),
    plus: Object.freeze({ eventsPerMonth: 0, retentionDays: 0 }),
    pro: Object.freeze({ eventsPerMonth: 250_000, retentionDays: 90 }),
    teamFree: Object.freeze({ eventsPerMonth: 0, retentionDays: 0 }),
    team: Object.freeze({ eventsPerMonthPooled: CLOUD_TEAM_ANALYTICS_EVENTS_PER_MONTH, retentionDays: 90 }),
  }),
  voice: Object.freeze({
    dictationRateMultiplier: 0.5,
  }),
  addOns: Object.freeze({
    extraManagedServer: Object.freeze({
      amountMinor: 400,
      interval: 'month' as const,
      currency: 'usd' as const,
      unitsPerPack: 1,
    }),
    extraServerMonitors: Object.freeze({
      amountMinor: 500,
      interval: 'month' as const,
      currency: 'usd' as const,
      unitsPerPack: SERVER_MONITOR_ADD_ON_PACK_SIZE,
    }),
    voicePack: Object.freeze({
      minutes: 200,
      amountMinor: 1200,
      currency: 'usd' as const,
    }),
    backupVault: Object.freeze([
      Object.freeze({ storageGb: 100, amountMinor: 500, interval: 'month' as const, currency: 'usd' as const }),
      Object.freeze({ storageGb: 500, amountMinor: 1500, interval: 'month' as const, currency: 'usd' as const }),
    ]),
    supporterPack: Object.freeze({
      minimumAmountMinor: 300,
      currency: 'usd' as const,
    }),
    companySupporterPass: Object.freeze({
      amountMinor: 10_000,
      interval: 'once' as const,
      currency: 'usd' as const,
    }),
  }),
});

export type HappierCloudPlansCatalogV1 = typeof HAPPIER_CLOUD_PLANS_CATALOG_V1;

/** Cloud Team allowances defined per member by the catalog, independently of its configured tier. */
const cloudTeam = HAPPIER_CLOUD_PLANS_CATALOG_V1.team;
export const CLOUD_TEAM_MEMBER_LIMITS = Object.freeze({
  registeredPersistentMachinesMax: cloudTeam.registeredPersistentMachinesPerSeat,
  concurrentInteractiveRuns: cloudTeam.concurrentInteractiveRunsPerSeat,
  hostedIngressEventsPerMonth: cloudTeam.hostedIngressEventsPerSeatPerMonth,
  includedManagedServers: cloudTeam.includedManagedServers,
  voiceMinutesPerMonth: cloudTeam.voiceMinutesPerMemberPerMonth,
} satisfies Partial<AccountLimitsV1>);

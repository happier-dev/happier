import {
    AccountLimitsV1Schema,
    HAPPIER_CLOUD_FREE_LIMITS_V1,
    SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
    SPEND_BEARING_HOSTED_LIMIT_KEYS_V1,
} from "@happier-dev/protocol";
import type { AccountLimitsV1, PlanDefinitionV1, PlansConfigV1 } from "@happier-dev/protocol";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { readServerConfig } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { FEATURE_CONFIG } from "@/app/features/catalog/featureServerConfig";

import { isCloudPlansCatalog, readPlansConfig } from "./plansConfig";
import { isSandboxPlanSource } from "./accountPlanState";

const DAY_MS = 24 * 60 * 60 * 1000;

export function capPinLimit(limit: number | null): number | null {
    return limit === null ? null : Math.min(limit, SESSION_ORGANIZATION_MAX_PINNED_SESSIONS);
}

export const UNLIMITED_ACCOUNT_LIMITS: AccountLimitsV1 = Object.freeze({
    sessionRetentionDays: null,
    subagentRetentionDays: null,
    toolOutputRetentionDays: null,
    pinnedSessions: null,
    artifactStorageBytes: null,
    includedManagedServers: null,
    includedServerMonitors: null,
});

/**
 * Single server-owned resolved allowance shape so consumers never interpret raw nullable numbers
 * inconsistently:
 * - `disabled`: explicitly `0`, or unset/null on a spend-bearing hosted service
 * - `limited`: positive finite cap
 * - `unlimited`: only valid for non-spend-bearing limits or self-hosted (no paid plans configured)
 */
export type ResolvedAllowance =
    | Readonly<{ kind: "disabled" }>
    | Readonly<{ kind: "limited"; value: number }>
    | Readonly<{ kind: "unlimited" }>;

export type ResolvedAccountAllowances = Readonly<Record<keyof AccountLimitsV1, ResolvedAllowance>>;

const ACCOUNT_LIMIT_KEYS = Object.keys(AccountLimitsV1Schema.shape) as (keyof AccountLimitsV1)[];

const SPEND_BEARING_LIMIT_SET: ReadonlySet<keyof AccountLimitsV1> = new Set<keyof AccountLimitsV1>([
    ...SPEND_BEARING_HOSTED_LIMIT_KEYS_V1,
    "managedServers",
    "serverMonitors",
]);

export function resolveAllowance(
    raw: number | null | undefined,
    options: Readonly<{ spendBearing: boolean; selfHosted: boolean }>,
): ResolvedAllowance {
    if (typeof raw === "number") {
        if (!Number.isFinite(raw) || raw <= 0) return { kind: "disabled" };
        return { kind: "limited", value: Math.floor(raw) };
    }
    if (options.selfHosted) return { kind: "unlimited" };
    if (options.spendBearing) return { kind: "disabled" };
    return { kind: "unlimited" };
}

export function resolveAccountAllowances(
    limits: AccountLimitsV1,
    options: Readonly<{ selfHosted: boolean }>,
): ResolvedAccountAllowances {
    const resolved = {} as Record<keyof AccountLimitsV1, ResolvedAllowance>;
    for (const key of ACCOUNT_LIMIT_KEYS) {
        resolved[key] = resolveAllowance(limits[key], {
            spendBearing: SPEND_BEARING_LIMIT_SET.has(key),
            selfHosted: options.selfHosted,
        });
    }
    return Object.freeze(resolved);
}

/**
 * The one limit table every consumer reads: the base tier (from the existing owners of each
 * fact) plus the operator's plans, in configured order (lowest first).
 *
 * `ok: false` means the config or a base-tier key is unreadable. Consumers must then stop rather
 * than fall back to the base tier: for deletion that is the only safe direction.
 */
export type LimitTable =
    | Readonly<{
        ok: true;
        base: AccountLimitsV1;
        plans: ReadonlyMap<string, PlanDefinitionV1>;
        planOrder: readonly string[];
        graceDays: number;
        config: PlansConfigV1 | null;
        teamPlan: PlanDefinitionV1 | null;
        cloudCatalog: boolean;
    }>
    | Readonly<{ ok: false; error: string }>;

export type PlanStateColumns = Readonly<{
    plan: string | null;
    planEndsAt: Date | null;
    planSource?: string | null;
}>;

export type ResolvedAccountPlan = Readonly<{
    /** The live plan whose limits apply (in its paid period or its grace), or null. */
    plan: PlanDefinitionV1 | null;
    limits: AccountLimitsV1;
    /** Set only while the plan's paid period has ended and its grace still applies. */
    graceEndsAt: Date | null;
    /** Last grace deadline for a known, expired plan, used as a retention notice floor. */
    previousGraceEndsAt?: Date;
}>;

const cloudTeam = HAPPIER_CLOUD_PLANS_CATALOG_V1.team;

/** Cloud Team allowances that have their own catalog amounts instead of following the configured tier. */
export const CLOUD_TEAM_MEMBER_LIMITS = Object.freeze({
    registeredPersistentMachinesMax: cloudTeam.registeredPersistentMachinesPerSeat,
    concurrentInteractiveRuns: cloudTeam.concurrentInteractiveRunsPerSeat,
    hostedIngressEventsPerMonth: cloudTeam.hostedIngressEventsPerSeatPerMonth,
    includedManagedServers: cloudTeam.includedManagedServers,
    voiceMinutesPerMonth: cloudTeam.voiceMinutesPerMemberPerMonth,
} satisfies Partial<AccountLimitsV1>);

function parseOptionalPositiveIntEnv(raw: string | undefined): number | undefined {
    if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
    return parsed;
}

function parseOptionalNonNegativeIntEnv(raw: string | undefined): number | undefined {
    if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    return parsed;
}

function readBaseLimits(env: NodeJS.ProcessEnv, hasPaidPlans: boolean, cloudCatalog: boolean): AccountLimitsV1 {
    // `domains` is the configured policy, not the effective one (which reads keep-forever while
    // retention is disabled): limits describe the tier, the sweep still obeys `enabled`.
    const domains = readRetentionPolicyFromEnv(env).domains;
    const voiceMinutesPerMonth = cloudCatalog ? HAPPIER_CLOUD_FREE_LIMITS_V1.voiceMinutesPerMonth
        : parseOptionalPositiveIntEnv(env.VOICE_FREE_MINUTES_PER_MONTH);
    const voiceConcurrentSessions = cloudCatalog ? HAPPIER_CLOUD_FREE_LIMITS_V1.voiceConcurrentSessions
        : parseOptionalPositiveIntEnv(env.VOICE_MAX_CONCURRENT_SESSIONS);
    const registeredPersistentMachinesMax = parseOptionalNonNegativeIntEnv(env.HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX)
        ?? (hasPaidPlans ? HAPPIER_CLOUD_FREE_LIMITS_V1.registeredPersistentMachinesMax ?? undefined : undefined);
    const concurrentInteractiveRuns = parseOptionalNonNegativeIntEnv(env.HAPPIER_RUNS__CONCURRENT_INTERACTIVE_MAX)
        ?? (hasPaidPlans ? HAPPIER_CLOUD_FREE_LIMITS_V1.concurrentInteractiveRuns ?? undefined : undefined);
    const automationConcurrentRuns = parseOptionalNonNegativeIntEnv(env.HAPPIER_AUTOMATIONS__CONCURRENT_RUNS_MAX)
        ?? (hasPaidPlans ? HAPPIER_CLOUD_FREE_LIMITS_V1.automationConcurrentRuns ?? undefined : undefined);
    const catalogIngressEvents = HAPPIER_CLOUD_FREE_LIMITS_V1.hostedIngressEventsPerMonth ?? undefined;
    const hostedIngressEventsPerMonth = cloudCatalog ? catalogIngressEvents
        : parseOptionalNonNegativeIntEnv(env.HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX)
            ?? (hasPaidPlans ? catalogIngressEvents : undefined);
    return {
        sessionRetentionDays: domains.sessions.mode === "keep_forever" ? null : domains.sessions.inactivityDays,
        subagentRetentionDays: domains.sessionSidechainMessages.mode === "delete_older_than" ? domains.sessionSidechainMessages.days : null,
        toolOutputRetentionDays: cloudCatalog
            ? HAPPIER_CLOUD_FREE_LIMITS_V1.toolOutputRetentionDays
            : domains.toolOutputs.mode === "delete_older_than" ? domains.toolOutputs.days : null,
        pinnedSessions: capPinLimit(readPlansFeatureEnv(env).sessionPinsMax),
        artifactStorageBytes: readServerConfig(env, FEATURE_CONFIG.artifactAccountLimitBytes) ?? null,
        includedManagedServers: hasPaidPlans
            ? (HAPPIER_CLOUD_FREE_LIMITS_V1.includedManagedServers ?? 0)
            : UNLIMITED_ACCOUNT_LIMITS.includedManagedServers,
        includedServerMonitors: hasPaidPlans
            ? (HAPPIER_CLOUD_FREE_LIMITS_V1.includedServerMonitors ?? 0)
            : UNLIMITED_ACCOUNT_LIMITS.includedServerMonitors,
        ...(hasPaidPlans ? {
            growthCrawlPagesPerMonth: HAPPIER_CLOUD_FREE_LIMITS_V1.growthCrawlPagesPerMonth,
            growthGscSyncsPerMonth: HAPPIER_CLOUD_FREE_LIMITS_V1.growthGscSyncsPerMonth,
            growthSocialJobsPerMonth: HAPPIER_CLOUD_FREE_LIMITS_V1.growthSocialJobsPerMonth,
        } : {}),
        ...(registeredPersistentMachinesMax !== undefined ? { registeredPersistentMachinesMax } : {}),
        ...(concurrentInteractiveRuns !== undefined ? { concurrentInteractiveRuns } : {}),
        ...(automationConcurrentRuns !== undefined ? { automationConcurrentRuns } : {}),
        ...(hostedIngressEventsPerMonth !== undefined ? { hostedIngressEventsPerMonth } : {}),
        ...(voiceMinutesPerMonth !== undefined ? { voiceMinutesPerMonth } : {}),
        ...(voiceConcurrentSessions !== undefined ? { voiceConcurrentSessions } : {}),
    };
}

export function resolveLimitTable(env: NodeJS.ProcessEnv, now?: Date): LimitTable {
    const configRead = readPlansConfig(env, now);
    if (!configRead.ok) return { ok: false, error: configRead.error };
    return resolveLimitTableForConfig(env, configRead.config);
}

/** Projects a validated Plans config using the Home's catalog mode and base limits. */
export function resolveLimitTableForConfig(env: NodeJS.ProcessEnv, configured: PlansConfigV1 | null): LimitTable {
    const cloudCatalog = isCloudPlansCatalog(env);
    let base: AccountLimitsV1;
    try {
        base = readBaseLimits(env, Boolean(configured?.plans.length), cloudCatalog);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "retention configuration is invalid" };
    }
    const config = configured && {
        ...configured,
        plans: configured.plans.map((plan) => {
            const limits: AccountLimitsV1 = {
                ...plan.limits,
                ...(plan.limits.hostedIngressEventsPerMonth === undefined && plan.limits.webhookDeliveriesPerMonth !== undefined
                    ? { hostedIngressEventsPerMonth: plan.limits.webhookDeliveriesPerMonth }
                    : {}),
            };
            const inheritedSpendLimits: Partial<AccountLimitsV1> = {};
            for (const key of SPEND_BEARING_HOSTED_LIMIT_KEYS_V1) {
                const baseLimit = base[key];
                if (limits[key] === undefined && typeof baseLimit === "number") {
                    inheritedSpendLimits[key] = baseLimit;
                }
            }
            return {
                ...plan,
                limits: {
                    ...limits,
                    ...inheritedSpendLimits,
                    pinnedSessions: capPinLimit(plan.limits.pinnedSessions),
                    includedManagedServers: plan.limits.includedManagedServers ?? base.includedManagedServers,
                    includedServerMonitors: plan.limits.includedServerMonitors ?? base.includedServerMonitors,
                },
            };
        }),
    };
    const plans = new Map((config?.plans ?? []).map((plan) => [plan.id, plan] as const));
    const teamTier = config?.teams ? plans.get(config.teams.limitsFromPlanId) : undefined;
    return {
        ok: true,
        base,
        plans,
        planOrder: (config?.plans ?? []).map((plan) => plan.id),
        graceDays: config?.graceDays ?? 0,
        config,
        teamPlan: teamTier && cloudCatalog
            ? { ...teamTier, limits: { ...teamTier.limits, ...CLOUD_TEAM_MEMBER_LIMITS } }
            : teamTier ?? null,
        cloudCatalog,
    };
}

/**
 * 90-day grace protects history/read retention only; paid operational allowances
 * revert immediately to the base tier once `planEndsAt` passes.
 */
function graceRetentionOnlyLimits(planLimits: AccountLimitsV1, baseLimits: AccountLimitsV1): AccountLimitsV1 {
    return {
        ...baseLimits,
        sessionRetentionDays: planLimits.sessionRetentionDays,
        subagentRetentionDays: planLimits.subagentRetentionDays,
        toolOutputRetentionDays: planLimits.toolOutputRetentionDays,
        pinnedSessions: planLimits.pinnedSessions,
        artifactStorageBytes: planLimits.artifactStorageBytes,
    };
}

/**
 * Resolves which limits apply to one Account. One truth table drives this function and
 * `accountTierWhere`:
 * 1. unreadable table → no limits (the session and sidechain rules do not run at all);
 * 2. a plan id absent from the table is unknown → no limits, with no expiry check;
 * 3. a known plan is live until `planEndsAt`, then retains history/read limits only until `planEndsAt + graceDays`;
 * 4. otherwise the base tier.
 */
export function resolveAccountPlan(input: Readonly<{
    account: PlanStateColumns;
    table: LimitTable;
    now: Date;
}>): ResolvedAccountPlan {
    const { account, table, now } = input;
    if (!table.ok) return { plan: null, limits: UNLIMITED_ACCOUNT_LIMITS, graceEndsAt: null };
    if (account.plan === null) return { plan: null, limits: table.base, graceEndsAt: null };
    const plan = table.plans.get(account.plan);
    if (!plan) return { plan: null, limits: UNLIMITED_ACCOUNT_LIMITS, graceEndsAt: null };
    return resolveKnownPlan(plan, account, table, now);
}

/** Resolve the configured Team tier with its own allowances and the common plan grace rules. */
export function resolveTeamPlanLimits(table: Extract<LimitTable, { ok: true }>, planEndsAt: Date | null, now: Date) {
    const plan = table.teamPlan;
    return plan ? resolveKnownPlan(plan, { planEndsAt }, table, now) : null;
}

/** The Team Analytics allowance belongs to the workspace pool. */
export function withTeamAnalyticsPoolLimit(table: Extract<LimitTable, { ok: true }>, limits: AccountLimitsV1, inGrace: boolean) {
    const pooled = table.cloudCatalog
        ? (inGrace ? undefined : cloudTeam.hostedAnalyticsEventsPerMonthPooled)
        : table.config?.teams?.hostedAnalyticsEventsPerMonthPooled;
    return pooled === undefined ? limits : { ...limits, hostedAnalyticsEventsPerMonth: pooled };
}

function resolveKnownPlan(
    plan: PlanDefinitionV1,
    account: Pick<PlanStateColumns, 'planEndsAt' | 'planSource'>,
    table: Extract<LimitTable, { ok: true }>,
    now: Date,
): ResolvedAccountPlan {
    if (account.planEndsAt === null) return { plan, limits: plan.limits, graceEndsAt: null };
    if (isSandboxPlanSource(account.planSource)) {
        return account.planEndsAt <= now
            ? { plan: null, limits: table.base, graceEndsAt: null }
            : { plan, limits: plan.limits, graceEndsAt: null };
    }
    const graceEndsAt = new Date(account.planEndsAt.getTime() + table.graceDays * DAY_MS);
    if (graceEndsAt.getTime() <= now.getTime()) {
        return { plan: null, limits: table.base, graceEndsAt: null, previousGraceEndsAt: graceEndsAt };
    }
    const inGrace = account.planEndsAt.getTime() <= now.getTime();
    return {
        plan,
        limits: inGrace ? graceRetentionOnlyLimits(plan.limits, table.base) : plan.limits,
        graceEndsAt: inGrace ? graceEndsAt : null,
    };
}

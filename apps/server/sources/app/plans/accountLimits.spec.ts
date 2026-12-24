import { describe, expect, it } from "vitest";
import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS, readServerEnabledBit } from "@happier-dev/protocol";

import { resolveAccountAllowances, resolveAccountPlan, resolveLimitTable } from "./accountLimits";
import { defaultSupporterOffer, readPlansConfig } from "./plansConfig";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { resolvePlansFeature } from "@/app/features/plansFeature";
import { resolveServerFeaturePayload } from "@/app/features/catalog/resolveServerFeaturePayload";
import { serverFeatureRegistry } from "@/app/features/catalog/serverFeatureRegistry";

it("offers public Supporter checkout only with explicit opt-in", () => {
    expect(defaultSupporterOffer().checkoutUrls).toEqual({ monthly: null, once: null });
    expect(defaultSupporterOffer(true).checkoutUrls).toEqual({
        monthly: expect.any(String),
        once: expect.any(String),
    });
});

it("reads the canonical Cloud catalog from the Cloud selector", () => {
    expect(readPlansConfig({ HAPPIER_PLANS__CONFIG: "cloud" })).toEqual({ ok: true, config: HAPPIER_CLOUD_PLANS_CONFIG_V1 });
    const table = resolveLimitTable({ HAPPIER_PLANS__CONFIG: "cloud" });
    expect(table.ok && table.plans.get("pro")?.limits).toMatchObject(
        HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.find(plan => plan.id === "pro")?.limits ?? {},
    );
    expect(table.ok && (table.plans.get("pro")?.limits.growthCrawlPagesPerMonth ?? 0)).toBeGreaterThan(0);
});

it("uses the Cloud Free catalog defaults and preserves explicit operator overrides", () => {
    const cloud = { HAPPIER_PLANS__CONFIG: "cloud" };
    const readBase = (env: NodeJS.ProcessEnv) => {
        const table = resolveLimitTable(env);
        if (!table.ok) throw new Error(table.error);
        return table.base;
    };
    expect(readBase(cloud)).toMatchObject({
        sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: 30,
        pinnedSessions: 50, artifactStorageBytes: 500_000_000,
    });
    expect(readBase({ ...cloud,
        HAPPIER_SERVER_RETENTION__SESSIONS__MODE: "keep_forever",
        HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: "9",
        HAPPIER_SESSION_PINS__MAX: "75",
        HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: "1000000000",
    })).toMatchObject({
        sessionRetentionDays: null, subagentRetentionDays: 9, pinnedSessions: 75, artifactStorageBytes: 1_000_000_000,
    });
    expect(readBase({})).toMatchObject({
        sessionRetentionDays: null, subagentRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null,
    });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-01T00:00:00.000Z");

const ENTRY = {
    id: "entry",
    name: "Happier Entry",
    limits: { sessionRetentionDays: 90, subagentRetentionDays: 14, toolOutputRetentionDays: 60, pinnedSessions: 100, artifactStorageBytes: null, includedManagedServers: 0, includedServerMonitors: 0 },
    prices: [{ interval: "month", amountMinor: 299, currency: "usd" }],
} as const;
const PLUS = {
    id: "plus",
    name: "Happier Plus",
    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: 90, pinnedSessions: 500, artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25 },
    prices: [{ interval: "month", amountMinor: 699, currency: "usd" }],
} as const;

const TEAM_SEATS = { freeSeats: 3, limitsFromPlanId: "pro", seatPrices: [{ interval: "month", amountMinor: 2400, currency: "usd" }] } as const;

const CLOUD_ENV: NodeJS.ProcessEnv = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null }),
    HAPPIER_SESSION_PINS__MAX: "50",
    HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE: "delete_older_than",
    HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: "30",
    HAPPIER_SERVER_RETENTION__SESSIONS__MODE: "delete_inactive",
    HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: "60",
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: "delete_older_than",
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: "7",
};

const DISABLED_GROWTH_LIMITS = {
    growthCrawlPagesPerMonth: 0,
    growthGscSyncsPerMonth: 0,
    growthSocialJobsPerMonth: 0,
};
const FREE_LIMITS = { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: 30, pinnedSessions: 50, artifactStorageBytes: null, includedManagedServers: 0, includedServerMonitors: 0, registeredPersistentMachinesMax: 15, concurrentInteractiveRuns: 30, automationConcurrentRuns: 3, hostedIngressEventsPerMonth: 1_000, ...DISABLED_GROWTH_LIMITS };
const ENTRY_RESOLVED_LIMITS = { ...ENTRY.limits, concurrentInteractiveRuns: 30, automationConcurrentRuns: 3, hostedIngressEventsPerMonth: 1_000, ...DISABLED_GROWTH_LIMITS };
const PLUS_RESOLVED_LIMITS = { ...PLUS.limits, concurrentInteractiveRuns: 30, automationConcurrentRuns: 3, hostedIngressEventsPerMonth: 1_000, ...DISABLED_GROWTH_LIMITS };
const ALL_NULL = { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null };

function at(offsetDays: number): Date {
    return new Date(NOW.getTime() + offsetDays * DAY_MS);
}

describe("resolveAccountPlan truth table", () => {
    const table = resolveLimitTable(CLOUD_ENV);

    it("gives Free zero Always-On resources and an empty plan catalog unlimited resources", () => {
        const account = { plan: null, planEndsAt: null };
        const selfHosted = resolveLimitTable({
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [], teams: null, supporter: null }),
        });
        expect(resolveAccountPlan({ account, table, now: NOW }).limits)
            .toMatchObject({ includedManagedServers: 0, includedServerMonitors: 0 });
        expect(resolveAccountPlan({ account, table: selfHosted, now: NOW }).limits)
            .toMatchObject({ includedManagedServers: null, includedServerMonitors: null });
    });

    it("defaults Cloud Free directly from HAPPIER_CLOUD_FREE_LIMITS_V1 with zero env overrides", () => {
        const cloudOnly = resolveLimitTable({
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [ENTRY, PLUS], teams: null, supporter: null }),
        });
        expect(cloudOnly.ok).toBe(true);
        const { limits } = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: cloudOnly, now: NOW });
        expect(limits).toMatchObject({
            registeredPersistentMachinesMax: 15,
            concurrentInteractiveRuns: 30,
            hostedIngressEventsPerMonth: 1_000,
            automationConcurrentRuns: 3,
            includedManagedServers: 0,
            includedServerMonitors: 0,
        });
        const selfHosted = resolveLimitTable({});
        const { limits: selfHostedLimits } = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: selfHosted, now: NOW });
        expect(selfHostedLimits.registeredPersistentMachinesMax).toBeUndefined();
        expect(selfHostedLimits.concurrentInteractiveRuns).toBeUndefined();
        expect(selfHostedLimits.hostedIngressEventsPerMonth).toBeUndefined();
        expect(selfHostedLimits.automationConcurrentRuns).toBeUndefined();
        expect(selfHostedLimits.includedManagedServers).toBeNull();
        expect(selfHostedLimits.includedServerMonitors).toBeNull();
    });

    it("defaults registeredPersistentMachinesMax to unlimited when unset and honors base env vars and plan overrides", () => {
        const selfHostedUnlimited = resolveLimitTable({});
        const { limits: unlimitedLimits } = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: selfHostedUnlimited, now: NOW });
        expect(unlimitedLimits.registeredPersistentMachinesMax).toBeUndefined();
        expect(resolveAccountAllowances(unlimitedLimits, { selfHosted: true }).registeredPersistentMachinesMax).toEqual({ kind: "unlimited" });

        const capEnv = { HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX: "15" };
        const selfHostedCapped = resolveLimitTable(capEnv);
        const { limits: selfHostedCapLimits } = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: selfHostedCapped, now: NOW });
        expect(selfHostedCapLimits.registeredPersistentMachinesMax).toBe(15);
        expect(resolveAccountAllowances(selfHostedCapLimits, { selfHosted: true }).registeredPersistentMachinesMax).toEqual({ kind: "limited", value: 15 });

        const hosted = resolveLimitTable({
            ...capEnv,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, supporter: null, teams: null,
                plans: [{
                    ...PLUS,
                    name: "Pro · Always-On",
                    prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
                    limits: { ...PLUS.limits, registeredPersistentMachinesMax: 50 },
                }],
            }),
        });
        const freeResolved = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: hosted, now: NOW });
        expect(freeResolved.limits.registeredPersistentMachinesMax).toBe(15);
        expect(resolveAccountAllowances(freeResolved.limits, { selfHosted: false }).registeredPersistentMachinesMax).toEqual({ kind: "limited", value: 15 });

        const proResolved = resolveAccountPlan({ account: { plan: PLUS.id, planEndsAt: null }, table: hosted, now: NOW });
        expect(proResolved.limits.registeredPersistentMachinesMax).toBe(50);
        expect(resolveAccountAllowances(proResolved.limits, { selfHosted: false }).registeredPersistentMachinesMax).toEqual({ kind: "limited", value: 50 });
    });

    it("publishes and applies the organization pin ceiling to configured base and paid tiers", () => {
        const max = SESSION_ORGANIZATION_MAX_PINNED_SESSIONS;
        const table = resolveLimitTable({
            ...CLOUD_ENV,
            HAPPIER_SESSION_PINS__MAX: String(max + 1),
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90,
                plans: [{ ...PLUS, limits: { ...PLUS.limits, pinnedSessions: max + 1 } }],
                teams: null, supporter: null,
            }),
        });
        expect(table.ok).toBe(true);
        if (!table.ok) throw new Error(table.error);
        expect(table.base.pinnedSessions).toBe(max);
        expect(table.config?.plans[0]?.limits.pinnedSessions).toBe(max);
        expect(resolveAccountPlan({
            account: { plan: "plus", planEndsAt: null }, table, now: NOW,
        }).limits.pinnedSessions).toBe(max);
    });

    it("returns every Cloud allowance except history and pins to Free when Plus enters its grace", () => {
        const cloud = resolveLimitTable({ HAPPIER_PLANS__CONFIG: "cloud" });
        if (!cloud.ok) throw new Error("the Cloud catalog must resolve");
        const paid = resolveAccountPlan({ account: { plan: "plus", planEndsAt: at(20) }, table: cloud, now: NOW }).limits;
        const ended = resolveAccountPlan({ account: { plan: "plus", planEndsAt: at(-10) }, table: cloud, now: NOW }).limits;
        const free = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: cloud, now: NOW }).limits;

        // Stored files are what the two tiers and the grace could silently disagree on.
        expect(paid.artifactStorageBytes).not.toBe(free.artifactStorageBytes);
        expect(ended).toEqual({
            ...free,
            sessionRetentionDays: paid.sessionRetentionDays,
            subagentRetentionDays: paid.subagentRetentionDays,
            toolOutputRetentionDays: paid.toolOutputRetentionDays,
            pinnedSessions: paid.pinnedSessions,
        });
    });

    it.each([
        { name: "no plan", plan: null, endsAt: null, limits: FREE_LIMITS, planId: null, graceEndsAt: null },
        { name: "plus active", plan: "plus", endsAt: at(20), limits: PLUS_RESOLVED_LIMITS, planId: "plus", graceEndsAt: null },
        { name: "plus manual grant without end", plan: "plus", endsAt: null, limits: PLUS_RESOLVED_LIMITS, planId: "plus", graceEndsAt: null },
        { name: "entry active", plan: "entry", endsAt: at(20), limits: ENTRY_RESOLVED_LIMITS, planId: "entry", graceEndsAt: null },
        {
            name: "plus in grace keeps history limits and pins only; stored files and every other allowance return to Free at once",
            plan: "plus",
            endsAt: at(-10),
            limits: {
                ...FREE_LIMITS,
                sessionRetentionDays: PLUS.limits.sessionRetentionDays,
                subagentRetentionDays: PLUS.limits.subagentRetentionDays,
                toolOutputRetentionDays: PLUS.limits.toolOutputRetentionDays,
                pinnedSessions: PLUS.limits.pinnedSessions,
            },
            planId: "plus",
            graceEndsAt: at(80),
        },
        { name: "plus past grace", plan: "plus", endsAt: at(-91), limits: FREE_LIMITS, planId: null, graceEndsAt: null },
        { name: "unknown id past its end", plan: "gold", endsAt: at(-400), limits: ALL_NULL, planId: null, graceEndsAt: null },
    ])("$name", ({ plan, endsAt, limits, planId, graceEndsAt }) => {
        const resolved = resolveAccountPlan({ account: { plan, planEndsAt: endsAt }, table, now: NOW });
        expect(resolved.limits).toEqual(limits);
        expect(resolved.plan?.id ?? null).toBe(planId);
        expect(resolved.graceEndsAt).toEqual(graceEndsAt);
    });

    it("an unreadable config stops every tiered limit instead of falling back to the base tier", () => {
        const broken = resolveLimitTable({ ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: '{"v":1,"graceDays":90,"plans":[],"teems":null}' });
        expect(broken.ok).toBe(false);
        const resolved = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: broken, now: NOW });
        expect(resolved.limits).toEqual(ALL_NULL);
    });

    it("an empty environment has no limits at all", () => {
        const resolved = resolveAccountPlan({ account: { plan: null, planEndsAt: null }, table: resolveLimitTable({}), now: NOW });
        expect(resolved.limits).toEqual(ALL_NULL);
    });
});

describe("plans and supporter gates", () => {
    // `paid`: the Home sells something (a paid plan or Team seats), not merely has limits to show.
    it.each([
        { name: "default server", env: {}, plans: false, paid: false, supporter: true },
        { name: "configured cloud", env: CLOUD_ENV, plans: true, paid: true, supporter: true },
        { name: "the Cloud catalog", env: { HAPPIER_PLANS__CONFIG: "cloud" }, plans: true, paid: true, supporter: true },
        { name: "base limit only", env: { HAPPIER_SESSION_PINS__MAX: "20" }, plans: true, paid: false, supporter: true },
        { name: "base limits and an empty catalog", env: { HAPPIER_SESSION_PINS__MAX: "20", HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [], teams: null, supporter: null }) }, plans: true, paid: false, supporter: true },
        { name: "tier with empty prices", env: { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [{ ...ENTRY, prices: [] }], teams: null, supporter: null }) }, plans: true, paid: false, supporter: true },
        { name: "tier with only zero prices", env: { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [{ ...ENTRY, prices: [{ ...ENTRY.prices[0], amountMinor: 0 }] }], teams: null, supporter: null }) }, plans: true, paid: false, supporter: true },
        { name: "Team offer without a billing provider that can confirm checkout", env: { HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [{ ...ENTRY, prices: [] }], teams: { ...TEAM_SEATS, limitsFromPlanId: ENTRY.id }, supporter: null }) }, plans: true, paid: false, supporter: true },
        { name: "Team offer with no priced personal tier", env: { POLAR_ACCESS_TOKEN: "polar-token", POLAR_WEBHOOK_SECRET: "polar-webhook-secret", HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [{ ...ENTRY, prices: [] }], teams: { ...TEAM_SEATS, polarProductId: "00000000-0000-4000-8000-000000000001", limitsFromPlanId: ENTRY.id }, supporter: null }) }, plans: true, paid: true, supporter: true },
        { name: "Team seats reference an unconfigured plan", env: { HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 0, plans: [], teams: TEAM_SEATS, supporter: null }) }, plans: false, paid: false, supporter: true },
        { name: "operator hides both", env: { ...CLOUD_ENV, HAPPIER_FEATURE_PLANS__ENABLED: "0", HAPPIER_FEATURE_SUPPORTER__ENABLED: "0" }, plans: false, paid: false, supporter: false },
        { name: "malformed config", env: { ...CLOUD_ENV, HAPPIER_PLANS__CONFIG: "{not json" }, plans: false, paid: false, supporter: true },
    ])("$name", ({ env, plans, paid, supporter }) => {
        const delta = resolvePlansFeature(env as NodeJS.ProcessEnv);
        expect(delta.features?.plans?.enabled).toBe(plans);
        expect(delta.features?.plans?.paid?.enabled).toBe(paid);
        expect(delta.features?.supporter?.enabled).toBe(supporter);
    });

    it("publishes both bits through the Home feature registry", () => {
        const selfHosted = resolveServerFeaturePayload({ HAPPIER_SESSION_PINS__MAX: "20" }, serverFeatureRegistry);
        expect(readServerEnabledBit(selfHosted, "plans")).toBe(true);
        expect(readServerEnabledBit(selfHosted, "plans.paid")).toBe(false);
        const cloud = resolveServerFeaturePayload({ HAPPIER_PLANS__CONFIG: "cloud" }, serverFeatureRegistry);
        expect(readServerEnabledBit(cloud, "plans")).toBe(true);
        expect(readServerEnabledBit(cloud, "plans.paid")).toBe(true);
    });
});

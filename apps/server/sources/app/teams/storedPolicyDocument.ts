import { getActivePrismaRuntime } from '@/storage/prisma';
import type { Prisma } from '@prisma/client';
import { isRecord } from '@happier-dev/protocol/common/records';
import { ReviewRequiredReviewerAccountIdsV1Schema } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { ComputePayerSpendLimitsV1Schema, TeamComputeMemberLimitV1Schema, TeamComputeMemberOverridesV1Schema } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { replaceStoredObject } from '@happier-dev/protocol/json/storedReadSchema';
import { z } from 'zod/mini';
import { BrowserUserBrowserExtensionPolicyV1Schema, type BrowserUserBrowserExtensionPolicyV1 } from '@happier-dev/protocol/browser/policy/v1';
import { ManagedDefaultsV1Schema, readManagedDefaultsV1, replaceStoredSessionDefaultsV1, TeamManagedDefaultsRevisionV1Schema, type ManagedDefaultsV1 } from '@happier-dev/protocol/teams';
import { LeveledSettingChoicesV1Schema } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { TeamUsageBudgetV1Schema, type TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';

const StoredTeamPolicyDocumentSchema = z.looseObject({
    userBrowserExtension: z.optional(z.unknown()),
    usageBudgets: z.optional(z.unknown()),
    computeMemberLimit: z.optional(StrictJsonValueSchema),
    managedDefaultsRevision: z.optional(z.unknown()),
    requiredReviewerAccountIds: z.optional(z.unknown()),
});
const StoredComputeMemberLimitSchema = z.extend(TeamComputeMemberLimitV1Schema, {
    memberOverrides: z.optional(TeamComputeMemberOverridesV1Schema),
    payerSpendLimits: z.optional(ComputePayerSpendLimitsV1Schema),
});
type StoredComputeMemberLimit = z.infer<typeof StoredComputeMemberLimitSchema>;
const StoredUsageBudgetsSchema = z.array(TeamUsageBudgetV1Schema);
const StoredRequiredReviewerAccountIds = z.optional(ReviewRequiredReviewerAccountIdsV1Schema);

export function readStoredTeamRequiredReviewerAccountIds(raw: unknown) {
    return StoredRequiredReviewerAccountIds.safeParse(isRecord(raw) ? raw.requiredReviewerAccountIds : undefined);
}

/** Erase only the matching rule entry. Other Team settings retain their exact JSON. */
export function eraseAccountFromStoredTeamReviewerPolicy(raw: unknown, accountId: string) {
    // The Team row's JSON column; its reader gives it no type.
    const document = raw as Prisma.JsonValue | undefined;
    if (!document || typeof document !== 'object' || Array.isArray(document)) return undefined;
    const { requiredReviewerAccountIds, ...otherPolicies } = document;
    const current = StoredRequiredReviewerAccountIds.safeParse(requiredReviewerAccountIds);
    if (!current.success || !current.data?.includes(accountId)) return undefined;
    const after = current.data.filter(id => id !== accountId);
    if (after.length > 0) return { ...otherPolicies, requiredReviewerAccountIds: after };
    return Object.keys(otherPolicies).length === 0 ? getActivePrismaRuntime().DbNull : otherPolicies;
}

/** Read the Team policies that share the existing managedDefaults document. */
export function readStoredTeamPolicyDocument(raw: unknown, options?: Parameters<typeof readManagedDefaultsV1>[1]) {
    const stored = StoredTeamPolicyDocumentSchema.safeParse(raw);
    if (!stored.success) return { managedDefaults: readManagedDefaultsV1(raw, options), managedDefaultsRevision: 0,
        userBrowserExtension: undefined, usageBudgets: [], computeMemberLimit: undefined, requiredReviewerAccountIds: undefined };
    const { userBrowserExtension, usageBudgets, computeMemberLimit, managedDefaultsRevision, requiredReviewerAccountIds, ...defaults } = stored.data;
    const revision = z.optional(TeamManagedDefaultsRevisionV1Schema).safeParse(managedDefaultsRevision);
    const browserPolicy = BrowserUserBrowserExtensionPolicyV1Schema.safeParse(userBrowserExtension);
    const budgets = StoredUsageBudgetsSchema.safeParse(usageBudgets);
    const onlyOtherPolicies = Object.keys(defaults).length === 0
        && (userBrowserExtension !== undefined || usageBudgets !== undefined || computeMemberLimit !== undefined
            || managedDefaultsRevision !== undefined || requiredReviewerAccountIds !== undefined);
    return {
        managedDefaults: revision.success
            ? readManagedDefaultsV1(onlyOtherPolicies ? null : defaults, options)
            : { defaults: null, status: 'repair_required' as const },
        managedDefaultsRevision: revision.success ? revision.data ?? 0 : 0,
        userBrowserExtension: userBrowserExtension === undefined ? undefined : browserPolicy.success ? browserPolicy.data : 'deny' as const,
        // Amounts only inform, so unreadable ones are as good as not set.
        usageBudgets: budgets.success ? budgets.data : [],
        computeMemberLimit,
        requiredReviewerAccountIds: StoredRequiredReviewerAccountIds.safeParse(requiredReviewerAccountIds).data,
    };
}

export function writeStoredTeamPolicyDocument(raw: unknown, defaults: ManagedDefaultsV1 | null | undefined, others: Readonly<{
    userBrowserExtension: BrowserUserBrowserExtensionPolicyV1 | undefined;
    usageBudgets: readonly TeamUsageBudgetV1[];
    computeMemberLimit?: JsonValue;
    managedDefaultsRevision: number;
    requiredReviewerAccountIds?: readonly string[];
}>): Prisma.InputJsonObject | null {
    const { userBrowserExtension, usageBudgets, computeMemberLimit, managedDefaultsRevision } = others;
    // The Team row's JSON column; its reader gives it no type.
    const document = raw as Prisma.JsonValue | undefined;
    const {
        userBrowserExtension: _browser, usageBudgets: _budgets, computeMemberLimit: _compute,
        managedDefaultsRevision: _revision, requiredReviewerAccountIds: previousReviewerAccountIds, ...prior
    } = document && typeof document === 'object' && !Array.isArray(document) ? document : {};
    const reviewerAccountIds = others.requiredReviewerAccountIds === undefined ? previousReviewerAccountIds
        : others.requiredReviewerAccountIds.length > 0 ? [...others.requiredReviewerAccountIds] : undefined;
    const previousGroups = prior.groups && typeof prior.groups === 'object' && !Array.isArray(prior.groups) ? prior.groups : {};
    const nextGroups = defaults?.groups ?? {};
    const groupIds = new Set([...Object.keys(previousGroups), ...Object.keys(nextGroups)]);
    const groups = Object.fromEntries([...groupIds].flatMap(id => {
        const group = replaceStoredSessionDefaultsV1(
            Object.hasOwn(previousGroups, id) ? previousGroups[id] : undefined,
            Object.hasOwn(nextGroups, id) ? nextGroups[id]! : null,
        );
        return group === null ? [] : [[id, group]];
    }));
    const team = replaceStoredSessionDefaultsV1(prior.team, defaults?.team ?? null);
    // An explicit edit removes the carrier with its final entry. Legacy omission preserves it.
    if (team && defaults?.team.fixedSettings && Object.keys(defaults.team.fixedSettings).length === 0) {
        delete team.fixedSettings;
    }
    const previousDefaults = Object.keys(prior).length === 0 ? null : prior;
    const merged = defaults === undefined
        ? previousDefaults
        : replaceStoredObject(ManagedDefaultsV1Schema.shape, prior,
            defaults === null && team === null && Object.keys(groups).length === 0 ? null : { team: team ?? {}, groups });
    let retained = merged && !Object.hasOwn(merged, 'team') ? { ...merged, team: {}, groups: {} } : merged;
    let restoredFixedChoices = false;
    if (retained && isRecord(retained.team) && Object.hasOwn(retained.team, 'fixedSettings')) {
        const fixed = LeveledSettingChoicesV1Schema.safeParse(retained.team.fixedSettings);
        const settings = isRecord(retained.team.settings) ? retained.team.settings : {};
        // A full save can carry older choices. Keeping the fixed value here also keeps it when freed later.
        if (fixed.success && Object.entries(fixed.data).some(([id, value]) =>
            !Object.hasOwn(settings, id) || !sameStrictJsonValue(settings[id], value))) {
            retained = { ...retained, team: { ...retained.team, settings: { ...settings, ...fixed.data } } };
            restoredFixedChoices = true;
        }
    }
    const revision = (defaults !== undefined || restoredFixedChoices) && !sameStrictJsonValue(previousDefaults, retained)
        ? managedDefaultsRevision + 1
        : managedDefaultsRevision;
    return (userBrowserExtension === undefined && usageBudgets.length === 0 && computeMemberLimit === undefined && reviewerAccountIds === undefined && revision === 0 ? retained : {
        ...retained,
        ...(revision === 0 ? {} : { managedDefaultsRevision: revision }),
        ...(computeMemberLimit === undefined ? {} : { computeMemberLimit }),
        ...(reviewerAccountIds === undefined ? {} : { requiredReviewerAccountIds: reviewerAccountIds }),
        ...(userBrowserExtension === undefined ? {} : { userBrowserExtension }),
        ...(usageBudgets.length === 0 ? {} : { usageBudgets: [...usageBudgets] }),
    }) as Prisma.InputJsonObject | null;
}

export function readStoredTeamComputeMemberLimit(raw: unknown): StoredComputeMemberLimit {
    const value = raw && typeof raw === 'object' && !Array.isArray(raw) && 'computeMemberLimit' in raw ? raw.computeMemberLimit : undefined;
    if (value === undefined) return { revision: 0, standardHoursPerMemberPerMonth: null };
    const parsed = StoredComputeMemberLimitSchema.safeParse(value);
    return parsed.success ? parsed.data : { revision: 0, standardHoursPerMemberPerMonth: 0 };
}

export function readTeamComputeHoursForMember(raw: unknown, accountId: string): number | null {
    const { standardHoursPerMemberPerMonth, memberOverrides } = readStoredTeamComputeMemberLimit(raw);
    return memberOverrides && Object.hasOwn(memberOverrides, accountId) ? memberOverrides[accountId]! : standardHoursPerMemberPerMonth;
}

export function projectTeamComputeMemberLimit(raw: unknown, flags: { includeMemberOverrides?: true; includePayerSpendLimits?: true }) {
    const { memberOverrides, payerSpendLimits, ...memberLimit } = readStoredTeamComputeMemberLimit(raw);
    return { memberLimit, ...(flags.includeMemberOverrides ? { memberOverrides: memberOverrides ?? {} } : {}),
        ...(flags.includePayerSpendLimits ? { payerSpendLimits: payerSpendLimits ?? {} } : {}) };
}

export function writeStoredTeamComputeMemberLimit(raw: unknown, computeMemberLimit: StoredComputeMemberLimit): Prisma.InputJsonObject {
    return { ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}), computeMemberLimit };
}

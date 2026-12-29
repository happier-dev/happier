import type { Prisma } from '@prisma/client';
import { ComputePayerSpendLimitsV1Schema, TeamComputeMemberLimitV1Schema, TeamComputeMemberOverridesV1Schema } from '@happier-dev/protocol/home/governance';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { z } from 'zod/mini';
import { BrowserUserBrowserExtensionPolicyV1Schema, type BrowserUserBrowserExtensionPolicyV1 } from '@happier-dev/protocol/browser/policy/v1';
import { readManagedDefaultsV1, type ManagedDefaultsV1 } from '@happier-dev/protocol/teams';
import { TeamUsageBudgetV1Schema, type TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';

const StoredTeamPolicyDocumentSchema = z.looseObject({ userBrowserExtension: z.optional(z.unknown()), usageBudgets: z.optional(z.unknown()), computeMemberLimit: z.optional(StrictJsonValueSchema) });
const StoredComputeMemberLimitSchema = z.extend(TeamComputeMemberLimitV1Schema, {
    memberOverrides: z.optional(TeamComputeMemberOverridesV1Schema),
    payerSpendLimits: z.optional(ComputePayerSpendLimitsV1Schema),
});
type StoredComputeMemberLimit = z.infer<typeof StoredComputeMemberLimitSchema>;
const StoredUsageBudgetsSchema = z.array(TeamUsageBudgetV1Schema);

/** Read the Team policies that share the existing managedDefaults document. */
export function readStoredTeamPolicyDocument(raw: unknown) {
    const stored = StoredTeamPolicyDocumentSchema.safeParse(raw);
    if (!stored.success) return { managedDefaults: readManagedDefaultsV1(raw), userBrowserExtension: undefined, usageBudgets: [], computeMemberLimit: undefined };
    const { userBrowserExtension, usageBudgets, computeMemberLimit, ...defaults } = stored.data;
    const browserPolicy = BrowserUserBrowserExtensionPolicyV1Schema.safeParse(userBrowserExtension);
    const budgets = StoredUsageBudgetsSchema.safeParse(usageBudgets);
    const onlyOtherPolicies = Object.keys(defaults).length === 0 && (userBrowserExtension !== undefined || usageBudgets !== undefined || computeMemberLimit !== undefined);
    return {
        managedDefaults: readManagedDefaultsV1(onlyOtherPolicies ? null : defaults),
        userBrowserExtension: userBrowserExtension === undefined ? undefined : browserPolicy.success ? browserPolicy.data : 'deny' as const,
        // Amounts only inform, so unreadable ones are as good as not set.
        usageBudgets: budgets.success ? budgets.data : [],
        computeMemberLimit,
    };
}

export function writeStoredTeamPolicyDocument(defaults: ManagedDefaultsV1 | null, others: Readonly<{
    userBrowserExtension: BrowserUserBrowserExtensionPolicyV1 | undefined;
    usageBudgets: readonly TeamUsageBudgetV1[];
    computeMemberLimit?: JsonValue;
}>) {
    const { userBrowserExtension, usageBudgets, computeMemberLimit } = others;
    return userBrowserExtension === undefined && usageBudgets.length === 0 && computeMemberLimit === undefined ? defaults : {
        ...defaults,
        ...(computeMemberLimit === undefined ? {} : { computeMemberLimit }),
        ...(userBrowserExtension === undefined ? {} : { userBrowserExtension }),
        ...(usageBudgets.length === 0 ? {} : { usageBudgets: [...usageBudgets] }),
    };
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

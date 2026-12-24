import { z } from 'zod/mini';
import { BrowserUserBrowserExtensionPolicyV1Schema, type BrowserUserBrowserExtensionPolicyV1 } from '@happier-dev/protocol/browser/policy/v1';
import { readManagedDefaultsV1, type ManagedDefaultsV1 } from '@happier-dev/protocol/teams';
import { TeamUsageBudgetV1Schema, type TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';

const StoredTeamPolicyDocumentSchema = z.looseObject({ userBrowserExtension: z.optional(z.unknown()), usageBudgets: z.optional(z.unknown()) });
const StoredUsageBudgetsSchema = z.array(TeamUsageBudgetV1Schema);

/** Read the Team policies that share the existing managedDefaults document. */
export function readStoredTeamPolicyDocument(raw: unknown) {
    const stored = StoredTeamPolicyDocumentSchema.safeParse(raw);
    if (!stored.success) return { managedDefaults: readManagedDefaultsV1(raw), userBrowserExtension: undefined, usageBudgets: [] };
    const { userBrowserExtension, usageBudgets, ...defaults } = stored.data;
    const browserPolicy = BrowserUserBrowserExtensionPolicyV1Schema.safeParse(userBrowserExtension);
    const budgets = StoredUsageBudgetsSchema.safeParse(usageBudgets);
    const onlyOtherPolicies = Object.keys(defaults).length === 0 && (userBrowserExtension !== undefined || usageBudgets !== undefined);
    return {
        managedDefaults: readManagedDefaultsV1(onlyOtherPolicies ? null : defaults),
        userBrowserExtension: userBrowserExtension === undefined ? undefined : browserPolicy.success ? browserPolicy.data : 'deny' as const,
        // Amounts only inform, so unreadable ones are as good as not set.
        usageBudgets: budgets.success ? budgets.data : [],
    };
}

export function writeStoredTeamPolicyDocument(defaults: ManagedDefaultsV1 | null, others: Readonly<{
    userBrowserExtension: BrowserUserBrowserExtensionPolicyV1 | undefined;
    usageBudgets: readonly TeamUsageBudgetV1[];
}>) {
    const { userBrowserExtension, usageBudgets } = others;
    return userBrowserExtension === undefined && usageBudgets.length === 0 ? defaults : {
        ...defaults,
        ...(userBrowserExtension === undefined ? {} : { userBrowserExtension }),
        ...(usageBudgets.length === 0 ? {} : { usageBudgets: [...usageBudgets] }),
    };
}

import { describeLinkedIdsInTx } from "@/app/auth/providers/identityProviderCatalog";
import { isAccountIdentityEligibleForGenericPresentation } from "@/app/auth/methods/registry";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { LinkedProvider } from '@happier-dev/protocol/account/profile';

export type { LinkedProvider } from '@happier-dev/protocol/account/profile';

export interface LinkedIdentityPresentationRow {
    accountId: string;
    provider: string;
    providerLogin: string | null;
    profile: unknown;
    showOnProfile: boolean;
}

function projectLinkedProvider(
    identity: Omit<LinkedIdentityPresentationRow, "accountId">,
    presentation: Awaited<ReturnType<typeof describeLinkedIdsInTx>>,
): LinkedProvider {
    const providerId = identity.provider.toString().trim().toLowerCase();
    if (providerId === "mtls") {
        return { id: providerId, login: null, displayName: null, avatarUrl: null, profileUrl: null, showOnProfile: false };
    }
    const providerLogin = identity.providerLogin ?? null;
    const provider = presentation.get(providerId);
    const extracted = provider?.extractLinkedProvider
        ? provider.extractLinkedProvider({ profile: identity.profile, providerLogin })
        : { displayName: null, avatarUrl: null, profileUrl: null };

    return {
        id: providerId,
        login: providerLogin,
        displayName: extracted.displayName,
        avatarUrl: extracted.avatarUrl,
        profileUrl: extracted.profileUrl,
        showOnProfile: Boolean(identity.showOnProfile),
    };
}

export async function fetchLinkedProvidersForAccounts(params: {
    tx: Tx;
    accountIds: readonly string[];
}): Promise<ReadonlyMap<string, LinkedProvider[]>> {
    const accountIds = [...new Set(params.accountIds)].sort();
    const linkedProvidersByAccountId = new Map<string, LinkedProvider[]>(
        accountIds.map((accountId) => [accountId, []]),
    );
    if (accountIds.length === 0) return linkedProvidersByAccountId;

    const identities: LinkedIdentityPresentationRow[] = [];
    for (const accountIdChunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const chunkIdentities = await params.tx.accountIdentity.findMany({
            where: { accountId: { in: [...accountIdChunk] } },
            select: { accountId: true, provider: true, providerLogin: true, profile: true, showOnProfile: true },
            orderBy: [{ accountId: "asc" }, { provider: "asc" }],
        });
        for (const identity of chunkIdentities) {
            if (isAccountIdentityEligibleForGenericPresentation(process.env, identity.provider)) {
                identities.push(identity);
            }
        }
    }
    const presentation = await describeLinkedIdsInTx(params.tx, {
        env: process.env,
        providerIds: identities.map((identity) => identity.provider),
    });

    for (const identity of identities) {
        linkedProvidersByAccountId.get(identity.accountId)?.push(projectLinkedProvider(identity, presentation));
    }
    return linkedProvidersByAccountId;
}

export async function fetchLinkedProvidersForAccount(params: {
    tx: Tx;
    accountId: string;
    /** Already loaded AccountIdentity rows in the same snapshot, avoiding a duplicate read. */
    preloadedIdentities?: readonly Omit<LinkedIdentityPresentationRow, "accountId">[];
    homeGovernancePolicy?: HomeGovernancePolicyRecord;
}): Promise<LinkedProvider[]> {
    if (params.preloadedIdentities !== undefined) {
        const eligible = params.preloadedIdentities.filter((identity) =>
            isAccountIdentityEligibleForGenericPresentation(process.env, identity.provider));
        if (eligible.length === 0) return [];
        const presentation = await describeLinkedIdsInTx(params.tx, {
            env: process.env,
            providerIds: eligible.map((identity) => identity.provider),
            ...(params.homeGovernancePolicy ? { homeGovernancePolicy: params.homeGovernancePolicy } : {}),
        });
        return eligible.map((identity) => projectLinkedProvider(identity, presentation));
    }
    const linkedProvidersByAccountId = await fetchLinkedProvidersForAccounts({
        tx: params.tx,
        accountIds: [params.accountId],
    });
    return linkedProvidersByAccountId.get(params.accountId) ?? [];
}

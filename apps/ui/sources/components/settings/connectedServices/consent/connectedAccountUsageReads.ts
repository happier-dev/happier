import { useCallback } from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    hasConnectedAccountUsageReadsSwitch,
    isConnectedAccountUsageReadConsented,
    readConnectedAccountUsageConsentPoolMembers,
    usesQualifiedAccountUsageReads,
} from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import {
    buildQualifiedConnectedAccountLocalSubjectId,
    type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useSetting } from '@/sync/domains/state/storage';
import {
    getConnectedAccountAuthentication,
    readConnectedAccountStatusConsent,
    readConnectedServiceDeclaredCapabilities,
} from '@/sync/domains/connectedServices/connectedServiceRegistry';

import type { useConnectedServicesAgents } from '../model/useConnectedServicesAgents';

type Registry = ReturnType<typeof useProjectedConnectedServicesRegistry>;
type AgentEntries = ReturnType<typeof useConnectedServicesAgents>['agentEntries'];

export type UsageReadsService = Readonly<{ service: PluginContributionIdentityV1; serviceKey: string; accountId?: string; consentRequired: boolean }>;

/** The "Read account usage" switch of a service, or of one account when each account has its own; null without one. */
export function readUsageReadsService(
    service: PluginContributionIdentityV1, registry: Registry, viewAccountId: string | undefined,
): UsageReadsService | null {
    const accountStatusConsent = readConnectedAccountStatusConsent(service, registry);
    const capabilities = readConnectedServiceDeclaredCapabilities(service, registry);
    if (!hasConnectedAccountUsageReadsSwitch({ capabilities, accountStatusConsent })) return null;
    const accountScoped = usesQualifiedAccountUsageReads(service, accountStatusConsent,
        getConnectedAccountAuthentication(service, registry)?.modes);
    if (accountScoped && viewAccountId === undefined) return null;
    const accountId = accountScoped ? viewAccountId : undefined;
    const serviceKey = accountId === undefined
        ? buildQualifiedPluginContributionKey(service)
        : buildQualifiedConnectedAccountLocalSubjectId({ service, accountId });
    return { service, serviceKey, accountId, consentRequired: accountStatusConsent !== null };
}

/** The Agents that use a service: their earlier per-Agent values still answer for its switch. */
export function readUsageReadsAgentTargets(service: PluginContributionIdentityV1, agentEntries: AgentEntries) {
    const serviceKey = buildQualifiedPluginContributionKey(service);
    return agentEntries.flatMap(({ identity, connectedAccounts }) =>
        identity && connectedAccounts.some(declaration => buildQualifiedPluginContributionKey(declaration.service) === serviceKey)
            ? [buildBackendTargetKeyV2({ kind: 'agent', identity })] : []);
}

/** Whether the account's page offers "Read account usage" and it is off, so its usage isn't read. */
export function isConnectedAccountUsageOff(input: Readonly<{
    account: QualifiedConnectedAccountRef;
    registry: Registry;
    /** Null until the Agents are known. */
    agentEntries: AgentEntries | null;
    pools: readonly QualifiedConnectedAccountGroupV4[];
    accountSettings: unknown;
}>): boolean {
    const { service, accountId } = input.account;
    if (!readConnectedAccountStatusConsent(service, input.registry)) return false;
    const entry = readUsageReadsService(service, input.registry, accountId);
    if (!entry) return false;
    const accountScoped = entry.accountId !== undefined;
    if (!accountScoped && input.agentEntries === null) return false;
    return !isConnectedAccountUsageReadConsented({
        service, accountScoped, accountId, consentRequired: entry.consentRequired,
        poolMember: input.pools.some(pool => readConnectedAccountUsageConsentPoolMembers(pool.members).includes(accountId)),
        consentAgentTargets: accountScoped ? [] : readUsageReadsAgentTargets(service, input.agentEntries ?? []),
        accountSettings: input.accountSettings,
    });
}

/** Use the same account preferences for every presentation of the usage switch. */
export function useConnectedAccountUsageOff(agentEntries: AgentEntries | null) {
    const registry = useProjectedConnectedServicesRegistry();
    const usageReads = useSetting('connectedServicesAccountUsageReadsByServiceIdV1');
    const agentAccountStatus = useSetting('connectedAccountStatusEnabledByTargetKey');
    return useCallback((account: QualifiedConnectedAccountRef, pools: readonly QualifiedConnectedAccountGroupV4[]) =>
        isConnectedAccountUsageOff({ account, registry, agentEntries, pools,
            accountSettings: { connectedServicesAccountUsageReadsByServiceIdV1: usageReads, connectedAccountStatusEnabledByTargetKey: agentAccountStatus },
        }), [registry, agentEntries, usageReads, agentAccountStatus]);
}

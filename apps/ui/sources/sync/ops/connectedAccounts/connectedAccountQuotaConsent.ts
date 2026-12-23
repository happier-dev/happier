import { hasConnectedAccountUsageReadsSwitch, isConnectedAccountUsageReadConsented,
    readConnectedAccountUsageConsentPoolMembers, usesQualifiedAccountUsageReads } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import type { PluginConnectedAccountDescriptorContributionV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { listQualifiedConnectedAccountGroupsV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export async function readQualifiedAccountQuotaConsent(
    account: LazyActionAccountContext, ref: QualifiedConnectedAccountRef,
    descriptor: PluginConnectedAccountDescriptorContributionV2, signal?: AbortSignal,
): Promise<boolean> {
    if (!hasConnectedAccountUsageReadsSwitch(descriptor)) return true;
    const consentRequired = Boolean(descriptor.accountStatusConsent);
    const accountScoped = usesQualifiedAccountUsageReads(ref.service, descriptor.accountStatusConsent, descriptor.authentication.modes);
    const serviceKey = buildQualifiedPluginContributionKey(ref.service);
    const consentAgentTargets = consentRequired && !accountScoped
        ? readPluginAccountAvailability(account.accountLifetime.scope).readCurrentAccountExecutionDeclarations().flatMap(({ manifest }) =>
            (manifest.contributes.agents ?? []).flatMap(agent => {
                if (!agent.connectedAccounts?.some(purpose => buildQualifiedPluginContributionKey(
                    qualifyPluginContributionReferenceV1(purpose.service, manifest.id)) === serviceKey)) return [];
                return [buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: manifest.id, localId: agent.id } })];
            }))
        : [];
    const accountSettings = await account.readSettings();
    const scope = { service: ref.service, accountScoped, accountId: ref.accountId, consentRequired, consentAgentTargets, accountSettings };
    if (isConnectedAccountUsageReadConsented({ ...scope, poolMember: false })) return true;
    if (accountScoped || !consentRequired) return false;
    const { groups } = await listQualifiedConnectedAccountGroupsV4(account.credentials, { service: ref.service, request: account.request, signal });
    const poolMember = groups.some(group => readConnectedAccountUsageConsentPoolMembers(group.members).includes(ref.accountId));
    return isConnectedAccountUsageReadConsented({ ...scope, poolMember });
}

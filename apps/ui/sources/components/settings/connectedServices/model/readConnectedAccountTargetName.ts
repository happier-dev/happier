import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';
import { presentQualifiedConnectedAccountTargets, type QualifiedConnectedAccountTargetPresentation } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { t } from '@/text';

import { resolveQualifiedConnectedServiceRegistryDisplayName } from './resolveConnectedServiceDisplayName';

/**
 * The name of a connected account or pool outside a mounted view, from the facts this Account has already read:
 * the same one naming rule the rows use. Null while they are not this Account's.
 */
export function readConnectedAccountTargetName(scope: ServerAccountScope | null | undefined,
    reference: Readonly<{ service: string; id: string; pool?: true }>): QualifiedConnectedAccountTargetPresentation | null {
    const { profile, profileScope, localSettings } = storage.getState();
    const service = parseQualifiedPluginContributionKey(reference.service);
    if (!service || !scope || !profileScope || !areServerAccountScopesEqual(scope, profileScope) || profile.id !== scope.accountId) return null;
    return presentQualifiedConnectedAccountTargets({
        targets: [{ key: reference.id, target: reference.pool ? { kind: 'group', service, groupId: reference.id }
            : { kind: 'account', account: { service, accountId: reference.id } },
            serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(getConnectedServiceRegistrySnapshot(scope), service, t) }],
        accounts: profile.connectedAccountsV4, groups: profile.connectedAccountGroupsV4,
        labelsByKey: getConnectedMetadataCatalog(scope).labelsByKey, sourceNegotiation: 'advertised-v4',
        presentIdentity: input => presentConnectedAccountIdentity({ hidden: localSettings.hideConnectedAccountIdentities === true,
            label: input.label ?? null, labelKind: input.labelKind, email: input.email ?? null, accountId: input.accountId ?? null }),
    })[reference.id] ?? null;
}

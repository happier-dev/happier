import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readConnectedAccountTargetName } from '@/components/settings/connectedServices/model/readConnectedAccountTargetName';
import { readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { formatConnectedAccountNameInline } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';

export type SavedSignIn = Readonly<{
    name: string;
    route: ReturnType<typeof buildConnectedAccountSettingsRoute>;
    apiKeyNames: ReadonlyMap<string, string>;
}>;
export type SavedSignIns = ReadonlyMap<string, SavedSignIn>;

/** The connected accounts behind the entries a standing permission names. One that can't be read keeps the caller's plain words. */
export async function readSavedSignIns(account: LazyActionAccountContext, signal?: AbortSignal): Promise<SavedSignIns> {
    const bound = bindUiBrokerAccount(account, signal);
    if (bound.kind !== 'bound') return new Map();
    const { persistence } = bound.broker;
    const { connectedAccountsV4 } = await readConnectedMetadataProfileInContext(account);
    const signIns = await Promise.all(connectedAccountsV4.filter(({ secretLocation }) => secretLocation === 'broker').map(async ({ ref }) => {
        try {
            const row = await persistence.readBrokerCredentialSnapshot(ref);
            if (!row) return [];
            const entry = await persistence.openBrokerCredential(row);
            const target = readConnectedAccountTargetName(account.accountLifetime.scope,
                { service: buildQualifiedPluginContributionKey(ref.service), id: ref.accountId });
            return target ? [[entry.entryDigest, { name: formatConnectedAccountNameInline({
                    primaryLabel: target.primaryLabel, identityLabel: target.identityLabel ?? null,
                }),
                route: buildConnectedAccountSettingsRoute(ref.service, { kind: 'account', accountId: ref.accountId }),
                apiKeyNames: new Map(entry.apiKeyPermissions?.map(({ tokenId, name }) => [tokenId, name])) }] as const] : [];
        } catch { return []; }
    }));
    return new Map(signIns.flat());
}

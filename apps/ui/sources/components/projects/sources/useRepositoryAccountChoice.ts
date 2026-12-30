import * as React from 'react';
import { parseScmRemoteUrl } from '@happier-dev/plugin-sdk/scm';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { parseScmHostingRepositoryAddressV1 } from '@happier-dev/protocol/scm/repositoryClone';

import { openPluginConnectedAccountSheet } from '@/components/plugins/surfaces/openPluginConnectedAccountSheet';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveUiConnectedAccountAppRuntime } from '@/sync/ops/connectedAccounts/connectedAccountAppRuntime';
import { useActiveServerAccountScopeLifetime, useProfile } from '@/sync/store/hooks';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { fireAndForget } from '@/utils/system/fireAndForget';

type Service = QualifiedConnectedAccountRef['service'];
/** A code host's repository access, for a service with a connected account on the address's host. */
type RepositoryAccess = Readonly<{ service: Service; purpose: QualifiedConnectedAccountPurposeV1 }>;
type HostRead = Readonly<{ address: string; lifetime: ServerAccountScopeLifetime; host: string; access: readonly RepositoryAccess[] }>;

/** The address's host with the port it names, as a web address spells it. */
function readAddressHost(address: string): string | null {
    const locator = parseScmHostingRepositoryAddressV1(address, parseScmRemoteUrl);
    const remote = locator.kind === 'remote' ? parseScmRemoteUrl(locator.url) : null;
    if (!remote) return null;
    return remote.syntax === 'url' && remote.port !== null ? `${remote.host}:${remote.port}` : remote.host;
}

/** Each account's own host comes from the connected account owner; the provider's manifest names its repository access. */
async function readRepositoryAccessOnHost(lifetime: ServerAccountScopeLifetime, host: string,
    accounts: readonly QualifiedConnectedAccountRef[], signal: AbortSignal): Promise<readonly RepositoryAccess[]> {
    const services = [...new Map(accounts.map(({ service }) => [`${service.pluginId}/${service.localId}`, service])).values()];
    const read = await Promise.all(services.map(async (service): Promise<RepositoryAccess | null> => {
        const declared = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecution(service.pluginId);
        if (declared.kind !== 'available') return null;
        const access = declared.manifest.contributes.scmHostingProviders.flatMap(provider => provider.authService
            ? [resolveScmHostingConnectedAccountPurposeV1({ pluginId: service.pluginId, localId: provider.id }, provider.authService)] : [])
            .find(({ serviceRefs }) => serviceRefs.some(ref => ref.pluginId === service.pluginId && ref.localId === service.localId));
        if (!access) return null;
        const established = await (await resolveUiConnectedAccountAppRuntime(lifetime, service, signal))?.acquire();
        if (!established) return null;
        const endpoints = await Promise.all(accounts.filter(account => account.service.pluginId === service.pluginId
            && account.service.localId === service.localId)
            .map(account => established.readConfiguredEndpoints({ account, signal }).catch(() => [])));
        return endpoints.flat().some(endpoint => new URL(endpoint.origin).host === host) ? { service, purpose: access.purpose } : null;
    }));
    signal.throwIfAborted();
    return read.filter(access => access !== null);
}

/**
 * Why a right address can still name an unknown Git host: a self-managed host is recognized through the account chosen
 * for its repositories. When a connected account is on the address's host and that choice is still open, this names the
 * host and opens the choice; the person chooses. Null while that is not established, and for a null address.
 */
export function useRepositoryAccountChoice(scope: ServerAccountScope, address: string | null) {
    const enabled = address !== null;
    const active = useActiveServerAccountScopeLifetime(enabled);
    const lifetime = enabled && active && areServerAccountScopesEqual(active.scope, scope) ? active : null;
    const profileAccounts = useProfile(profile => lifetime && profile.id === lifetime.scope.accountId ? profile.connectedAccountsV4 : null,
        ['id', 'connectedAccountsV4']);
    const purposes = useConnectedAccountCatalog('purposes', lifetime?.scope ?? null, { enabled: lifetime !== null });
    const [result, setResult] = React.useState<HostRead | null>(null);
    React.useEffect(() => {
        const host = address === null ? null : readAddressHost(address);
        const accounts = (profileAccounts ?? []).filter(account => isQualifiedConnectedAccountProfileActiveV4(account, Date.now())).map(account => account.ref);
        if (address === null || !lifetime || !host || accounts.length === 0) return;
        const controller = new AbortController();
        const retire = lifetime.onRetire(() => controller.abort());
        fireAndForget(readRepositoryAccessOnHost(lifetime, host, accounts, controller.signal).then(access => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setResult({ address, lifetime, host, access });
        }), { tag: 'useRepositoryAccountChoice.read' });
        return () => { controller.abort(); retire.dispose(); };
    }, [address, lifetime, profileAccounts]);
    if (!result || result.address !== address || result.lifetime !== lifetime
        || purposes.status !== 'ready' || purposes.stale || !purposes.value) return null;
    const chosen = new Set([...purposes.value.bindings, ...purposes.value.teamResourceSelections ?? []]
        .map(entry => qualifiedPurposeKey(entry.purpose)));
    const open = result.access.find(access => !chosen.has(qualifiedPurposeKey(access.purpose)));
    if (!open) return null;
    return {
        host: result.host,
        choose(onChosen?: () => void) {
            fireAndForget(openPluginConnectedAccountSheet({ request: open, scope }).then(outcome => {
                if (outcome.kind !== 'dismissed') onChosen?.();
            }), { tag: 'useRepositoryAccountChoice.choose' });
        },
    };
}

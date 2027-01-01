import * as React from 'react';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useConnectedAccountTargetLabels } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

const NO_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

export type PrivateSavedCredential = Readonly<{ key: string; ref: QualifiedConnectedAccountRef; name: string }>;

/** Whether the Account has a saved credential the private service keeps: only those can be given to a token. */
export function useHasPrivateSavedCredentials(): boolean {
    return useProfile(profile => profile.connectedAccountsV4?.some(row => row.secretLocation === 'broker') === true, ['connectedAccountsV4']);
}

/** The saved credentials a token can be given, and how each is named here: its service, then the account. */
export function usePrivateSavedCredentials(): Readonly<{
    credentials: readonly PrivateSavedCredential[];
    /** One that is gone since is named by its service. */
    nameOf: (ref: QualifiedConnectedAccountRef) => string;
}> {
    const listed = useProfile(profile => profile.connectedAccountsV4 ?? NO_ACCOUNTS, ['connectedAccountsV4']);
    const accounts = React.useMemo(() => listed.filter(row => row.secretLocation === 'broker'), [listed]);
    const labels = useConnectedAccountTargetLabels(accounts);
    const registry = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    return React.useMemo(() => {
        const serviceOf = (ref: QualifiedConnectedAccountRef) =>
            resolveQualifiedConnectedServiceRegistryDisplayName(registry, ref.service, t, localizePluginText);
        const credentials = accounts.map(({ ref }, index): PrivateSavedCredential => {
            const service = serviceOf(ref);
            const label = labels[index];
            return {
                key: savedCredentialKey(ref), ref,
                // An account without a name of its own is already called after its service.
                name: !label ? service : label.includes(service) ? label : `${service} · ${label}`,
            };
        });
        return { credentials, nameOf: ref => credentials.find(row => row.key === savedCredentialKey(ref))?.name ?? serviceOf(ref) };
    }, [accounts, labels, localizePluginText, registry]);
}

export function savedCredentialKey(ref: QualifiedConnectedAccountRef): string {
    return connectedEntitySubjectKeyV1({ kind: 'account', account: ref });
}

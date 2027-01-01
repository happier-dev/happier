import * as React from 'react';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { useConnectedAccountIdentityPrivacy, type ConnectedAccountIdentityPresenter } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Profile } from '@/sync/domains/profiles/profile';
import { presentQualifiedConnectedAccountTargets, type QualifiedConnectedAccountTargetPresentation } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from './useConnectedMetadataCatalog';

import { useQualifiedConnectedAccountProfileSource, type ProfilePresentationSource } from './useQualifiedConnectedAccountProfileSource';

export type QualifiedConnectedAccountPresentationTarget = Readonly<{
    /** Caller-owned row identity, not a visible account or purpose label. */
    key: string;
    target: QualifiedConnectedAccountPurposeBindingTargetV1;
    serviceTitle?: string | null;
}>;

const NO_ACCOUNTS: Profile['connectedAccountsV4'] = [];
const NO_GROUPS: Profile['connectedAccountGroupsV4'] = [];

/** Display only: an Account inventory never grants permission for a credential purpose. */
export function useQualifiedConnectedAccountTargetPresentations(input: Readonly<{
    binding: ServerCredentialAccountScopeBinding | null;
    targets: readonly QualifiedConnectedAccountPresentationTarget[];
    /** Demand scoped connection facts without resolving target names or metadata labels. */
    readAccounts?: boolean;
    /** A passive surface can observe the matching synced Profile without fetching an addressed Profile. */
    allowProfileFetch?: boolean;
    /** A caller already reading the bound Home's inventory can share that projection. */
    profileSource?: ProfilePresentationSource | null;
}>): Readonly<{
    presentationsByKey: Readonly<Record<string, QualifiedConnectedAccountTargetPresentation>>;
    /** Exact captured Account facts for consumers presenting several historical targets together. */
    accounts: readonly QualifiedConnectedAccountProfileV4[];
    /** The same Account's Pools, with their members. */
    groups: Profile['connectedAccountGroupsV4'];
    labelsByKey: Readonly<Record<string, string | undefined>>;
    presentIdentity: ConnectedAccountIdentityPresenter;
    loading: boolean;
    /** The names come from a read profile of this Account (kept while a refresh runs). */
    resolved: boolean;
    error: string | null;
    /** Reads the Account's accounts and Pools again. */
    refresh: () => void;
}> {
    const { binding, targets } = input;
    const { present } = useConnectedAccountIdentityPrivacy();
    const hasTargets = targets.length > 0;
    const captured = useQualifiedConnectedAccountProfileSource(
        binding, input.profileSource === undefined && (hasTargets || input.readAccounts === true), input.allowProfileFetch !== false,
    );
    const source = input.profileSource === undefined ? captured.source : input.profileSource;
    const { loading, error, refresh } = captured;
    const labelsByKey = useConnectedMetadataCatalog(binding?.isCurrent() && hasTargets ? binding.scope : null, selectConnectedMetadataLabels);
    const presentationsByKey = React.useMemo(() => presentQualifiedConnectedAccountTargets({
        targets,
        accounts: source?.connectedAccountsV4 ?? [],
        groups: source?.connectedAccountGroupsV4 ?? [],
        labelsByKey,
        sourceNegotiation: loading ? 'indeterminate' : 'advertised-v4',
        presentIdentity: present,
    }), [targets, source, labelsByKey, loading, present]);
    return { presentationsByKey, accounts: source?.connectedAccountsV4 ?? NO_ACCOUNTS, groups: source?.connectedAccountGroupsV4 ?? NO_GROUPS, labelsByKey, presentIdentity: present,
        loading, resolved: Boolean(source), error, refresh };
}

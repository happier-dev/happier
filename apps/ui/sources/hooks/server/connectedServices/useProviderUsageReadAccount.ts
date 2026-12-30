import * as React from 'react';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { useServerAccountReadContext } from '@/hooks/server/useServerAccountReadContext';
import type { ServerAccountReadContext } from '@/sync/api/account/serverAccountReadContext';
import { resolveRuntimeFeatureDecisionFromSnapshot, useServerFeaturesMainSelectionSnapshot, type ServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { useStorage } from '@/sync/domains/state/storage';
import type { Profile } from '@/sync/domains/profiles/profile';

export type ProviderUsageReadAccount = Readonly<{
    read: ServerAccountReadContext;
    serverFeatures: ServerFeaturesRuntimeSnapshot;
    quotasEnabled: boolean;
    profile: Profile;
    scopeKey: string;
}>;

const LOADING: ServerFeaturesRuntimeSnapshot = { status: 'loading' };
const NO_HOMES: readonly string[] = [];

/** Resolve the feature and profile against the same Account that lends the Session its reader. */
export function useProviderUsageReadAccount(
    authority: ServerAccountScopeLifetime | null | undefined,
): ProviderUsageReadAccount | null | undefined {
    const read = useServerAccountReadContext(authority);
    const scope = read?.accountLifetime.scope;
    const ids = React.useMemo(() => scope ? [scope.serverId] : NO_HOMES, [scope]);
    const snapshots = useServerFeaturesMainSelectionSnapshot(ids, { enabled: !!scope });
    const serverFeatures = scope ? snapshots.snapshotsByServerId[scope.serverId] ?? LOADING : LOADING;
    const settings = useFeatureLocalPolicySettings();
    const focusedProfile = useStorage(state => scope && areServerAccountScopesEqual(state.profileScope, scope) ? state.profile : null, {
        profileScope: scope ? true : [],
        profile: scope ? ['connectedAccountsV4', 'connectedAccountGroupsV4'] : [],
    });
    const profile = React.useMemo(() => focusedProfile ?? (scope ? loadAccountProfile(scope) : null), [focusedProfile, scope]);
    const quotasEnabled = React.useMemo(() => !!read && resolveRuntimeFeatureDecisionFromSnapshot({
        featureId: 'connectedServices.quotas', settings, snapshot: serverFeatures,
    })?.state === 'enabled', [read, serverFeatures, settings]);
    return React.useMemo(() => {
        if (authority === undefined) return undefined;
        if (!read || !profile) return null;
        const scopeKey = serverAccountScopedResourceKey(read.accountLifetime.scope, read.serverUrl, resolveAuthCredentialsScopeKey(read.credentials));
        return { read, serverFeatures, quotasEnabled, profile, scopeKey };
    }, [authority, read, profile, serverFeatures, quotasEnabled]);
}

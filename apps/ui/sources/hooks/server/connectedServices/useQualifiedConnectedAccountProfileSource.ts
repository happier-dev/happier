import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Profile } from '@/sync/domains/profiles/profile';
import { useStorage } from '@/sync/domains/state/storageStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { fetchAndApplyProfile } from '@/sync/engine/account/syncAccount';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type ProfilePresentationSource = Pick<Profile, 'connectedAccountsV4' | 'connectedAccountGroupsV4'>;
type ReadState = Readonly<{
    scopeKey: string;
    source: ProfilePresentationSource | null;
    loading: boolean;
    error: string | null;
}>;

export function useQualifiedConnectedAccountProfileSource(
    binding: ServerCredentialAccountScopeBinding | null,
    readsSource: boolean,
    allowProfileFetch: boolean,
) {
    const scopeKey = `${binding?.serverId ?? ''}\u0000${binding?.accountId ?? ''}\u0000${binding?.revision ?? ''}`;
    const canReadAddressedProfile = readsSource && allowProfileFetch;
    // Sync and update-account already publish these display facts. Reading a
    // matching Profile must not wait on a second Account request per route.
    const syncedSource = useStorage(useShallow(state => binding && readsSource
        && state.profileScope?.accountId === binding.accountId
        && areServerProfileIdentifiersEquivalent(state.profileScope.serverId, binding.serverId)
        && state.profile.id === binding.accountId
        ? { connectedAccountsV4: state.profile.connectedAccountsV4, connectedAccountGroupsV4: state.profile.connectedAccountGroupsV4 }
        : null), { profileScope: true, profile: ['id', 'connectedAccountsV4', 'connectedAccountGroupsV4'] });
    const [state, setState] = React.useState<ReadState>({ scopeKey: '', source: null, loading: false, error: null });
    const stateRef = React.useRef(state);
    stateRef.current = state;
    const [revision, refresh] = React.useReducer(value => value + 1, 0);
    const readsSynced = syncedSource !== null;
    const refreshSource = React.useCallback(() => {
        if (readsSynced) fireAndForget(sync.refreshProfile(), { tag: 'useQualifiedConnectedAccountTargetPresentations.refresh' });
        else if (binding?.isCurrent() && canReadAddressedProfile) {
            setState(current => ({ scopeKey, source: current.scopeKey === scopeKey ? current.source : null, loading: true, error: null }));
            refresh();
        }
    }, [binding, canReadAddressedProfile, readsSynced, scopeKey]);
    React.useEffect(() => {
        if (!binding || !canReadAddressedProfile || syncedSource) return;
        return subscribeHomeAccountChange(event => {
            if (event.connectedAccountProfileAffects) refreshSource();
        }, { serverIds: [binding.serverId], reconnect: { readNotCurrent: () => stateRef.current.source === null || stateRef.current.error !== null } });
    }, [binding, canReadAddressedProfile, refreshSource, syncedSource]);
    React.useEffect(() => {
        if (!binding?.isCurrent() || !canReadAddressedProfile) return;
        const abort = new AbortController();
        const current = () => !abort.signal.aborted && binding.isCurrent();
        const retirement = binding.onRetire(() => {
            abort.abort();
            setState({ scopeKey, source: null, loading: false, error: 'action_account_scope_changed' });
        });
        // Other Homes still need the captured read; the focused Profile is
        // usable only for its exact Account and Home, never ambient fallback.
        if (syncedSource) return () => { abort.abort(); retirement.dispose(); };
        // A same-lifetime refresh keeps display-only facts; retirement still withdraws them immediately.
        setState(current => ({ scopeKey, source: current.scopeKey === scopeKey ? current.source : null, loading: true, error: null }));
        void (async () => {
            const account = await captureLazyActionAccountContext(binding.serverId, abort.signal);
            try {
                if (!current() || account.accountId !== binding.accountId) throw new Error('action_account_scope_changed');
                const projection: { profile: Profile | null } = { profile: null };
                await fetchAndApplyProfile({ credentials: account.credentials, request: account.request,
                    serverId: account.serverId, accountId: account.accountId, endpointUrl: account.endpointUrl,
                    shouldContinue: current, applyProfile: value => { projection.profile = value; } });
                account.assertCurrent();
                if (!current()) return;
                const capturedProfile = projection.profile;
                if (!capturedProfile || capturedProfile.id !== binding.accountId) throw new Error('qualified_account_profile_unavailable');
                setState({ scopeKey, source: capturedProfile, loading: false, error: null });
            } finally { account.dispose(); }
        })().catch(() => {
            if (current()) setState(previous => ({ scopeKey, source: previous.scopeKey === scopeKey ? previous.source : null,
                loading: false, error: 'qualified_account_profile_unavailable' }));
        });
        return () => { abort.abort(); retirement.dispose(); };
    }, [binding, scopeKey, canReadAddressedProfile, revision, syncedSource]);
    const visible = binding?.isCurrent() && canReadAddressedProfile && state.scopeKey === scopeKey ? state : null;
    const loading = Boolean(binding?.isCurrent() && canReadAddressedProfile && !syncedSource && (!visible || visible.loading));
    const source = binding?.isCurrent() && readsSource ? syncedSource ?? visible?.source : null;
    return { source: source ?? null, loading, error: syncedSource && binding?.isCurrent() ? null : visible?.error ?? null, refresh: refreshSource };
}

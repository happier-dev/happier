import * as React from 'react';

import { useEffectiveServerSelection } from '@/hooks/server/useEffectiveServerSelection';
import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { isHomeNameSettingEditable, selectHomeNameSetting } from '@/sync/domains/home/governance/homeNameSetting';
import {
    resolveHomeAdministrationSettingsAdmission,
    type HomeAdministrationHomeObservation,
    type HomeAdministrationSettingsAdmission,
} from '@/sync/domains/home/governance/homeAdministrationSettingsAdmission';
import { observeHomeGovernance, refreshHomeGovernanceSnapshot } from '@/sync/engine/home/governance/homeGovernanceEngine';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import {
    getHomeGovernanceSnapshot,
    getHomeGovernanceAuthoritySelectionKey,
    readHomeGovernanceViewerAccess,
    subscribeHomeGovernanceSnapshots,
} from '@/sync/store/home/governance/homeGovernanceSnapshots';

import { useServerCredentialAccountScopeResolutions } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { serverAccountScopeListKey } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

import { useHomeSettingsSelection } from './useHomeSettingsWithCompanion';

export type {
    HomeAdministrationHomeEntry,
    HomeAdministrationSettingsAdmission,
} from '@/sync/domains/home/governance/homeAdministrationSettingsAdmission';

const NO_SERVER_IDS: readonly string[] = Object.freeze([]);

function selectHomeNameEditability(settings: HomeSettingsProjectionV1): boolean {
    return isHomeNameSettingEditable(selectHomeNameSetting(settings));
}

export type HomeAdministrationSettingsAdmissionBinding = HomeAdministrationSettingsAdmission & Readonly<{
    /** Asks one Home again: its administration projection, or its credential when that is unreadable. */
    retry: (serverId: string) => void;
    /** Whether the requested Home name editor is available. */
    canEditHomeName: boolean;
}>;

/**
 * The Settings admission decision for the Home Administration destination.
 *
 * It reads the exact Home set the user is looking at, binds each of those Homes
 * to the Account this device holds *there*, and asks each Home's own projection
 * whether it offers administration. The focused Home's role and the server
 * feature payload take no part: administering Home A says nothing about Home B,
 * and Home governance is core behavior rather than a gated capability.
 *
 * Mounting this hook is also what keeps those Homes observed, so a Settings
 * entry that offers the destination is looking at live state rather than a
 * projection nobody is refreshing.
 */
export function useHomeAdministrationSettingsAdmission(
    options?: Readonly<{
        enabled?: boolean;
        /**
         * The Homes to answer for, instead of the Homes in view. The Homes page lists every Home this
         * device knows and offers the console on each one that admits this account.
         */
        serverIds?: readonly string[];
        /** Observe name editability when a surface offers a shortcut to this Home's editor. */
        nameEditorServerId?: string;
    }>,
): HomeAdministrationSettingsAdmissionBinding {
    const enabled = options?.enabled ?? true;
    const selection = useEffectiveServerSelection();
    const serverIds = enabled ? options?.serverIds ?? selection.serverIds : NO_SERVER_IDS;
    const serverIdsKey = JSON.stringify([...serverIds]);
    const nameEditorServerId = options?.nameEditorServerId;

    const scopes = useServerCredentialAccountScopeResolutions(serverIds);

    // Every resolution matters to the decision, so this key covers all of them:
    // a Home moving from resolving to signed out changes what may be offered
    // even though no Account was ever bound.
    const scopesKey = JSON.stringify([...scopes.entries()]
        .map(([serverId, resolution]) => (resolution.kind === 'bound'
            ? [serverId, resolution.kind, resolution.scope.accountId]
            : [serverId, resolution.kind]))
        .sort(([left], [right]) => left.localeCompare(right)));

    // Observing is what declares this surface a live consumer of each Home. The
    // engine still owns when each one is actually read.
    const boundScopesKey = [...scopes.entries()]
        .filter(([, resolution]) => resolution.kind === 'bound')
        .map(([, resolution]) => resolution.kind === 'bound' ? resolution.scope : null)
        .filter((scope) => scope !== null)
        .sort((left, right) => left.serverId.localeCompare(right.serverId));
    const boundScopesIdentity = serverAccountScopeListKey(boundScopesKey);

    React.useEffect(() => {
        const releases: (() => void)[] = [];
        for (const resolution of scopes.values()) {
            if (resolution.kind !== 'bound') continue;
            releases.push(observeHomeGovernance(resolution.scope));
        }
        return () => {
            for (const release of releases) release();
        };
        // The bound set is the identity of what is observed; `scopes` itself
        // changes identity on unrelated resolution churn.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [boundScopesIdentity]);

    const getSelectionKey = React.useCallback(
        () => getHomeGovernanceAuthoritySelectionKey(boundScopesKey),
        // Only the exact bound scopes select governance snapshots.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [boundScopesIdentity],
    );
    const selectionKey = React.useSyncExternalStore(
        subscribeHomeGovernanceSnapshots,
        getSelectionKey,
        getSelectionKey,
    );

    const scopesRef = React.useRef(scopes);
    scopesRef.current = scopes;
    const retry = React.useCallback((serverId: string) => {
        const resolution = scopesRef.current.get(resolveServerProfileScopeIdForIdentifier(serverId));
        if (resolution?.kind === 'bound') void refreshHomeGovernanceSnapshot(resolution.scope);
        else retryServerCredentialAccountScope(serverId);
    }, []);

    const { admission, nameEditorScope } = React.useMemo(() => {
        const observationsByServerId: Record<string, HomeAdministrationHomeObservation> = {};
        for (const serverId of serverIds) {
            const resolution = scopes.get(resolveServerProfileScopeIdForIdentifier(serverId));
            if (!resolution) continue;
            const snapshot = resolution.kind === 'bound'
                ? getHomeGovernanceSnapshot(resolution.scope)
                : null;
            // Until the Home answers, this device's last answer decides what Settings offers, so the entry stands
            // from the first frame; the Home's answer replaces it, and a refusal withdraws it.
            const viewer = resolution.kind === 'bound' ? readHomeGovernanceViewerAccess(resolution.scope) : null;
            observationsByServerId[serverId] = {
                scope: resolution.kind,
                projection: viewer?.access ?? null,
                error: snapshot?.error ?? null,
                stale: snapshot?.stale ?? false,
            };
        }
        const admission = resolveHomeAdministrationSettingsAdmission({ serverIds, observationsByServerId });
        const nameEditor = nameEditorServerId ? admission.homes.find(({ serverId }) => serverId === nameEditorServerId) : undefined;
        const nameEditorBinding = nameEditor?.state === 'admitted' && nameEditor.reason === 'capability'
            && observationsByServerId[nameEditor.serverId].projection?.capabilities.manageHomeSettings
            ? scopes.get(resolveServerProfileScopeIdForIdentifier(nameEditor.serverId))
            : undefined;
        return { admission, nameEditorScope: nameEditorBinding?.kind === 'bound' ? nameEditorBinding.scope : null };
        // `selectionKey` signals changes to the exact snapshots for the requested Homes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverIdsKey, scopesKey, selectionKey, nameEditorServerId]);

    const { settings: nameEditable } = useHomeSettingsSelection(nameEditorScope, nameEditorScope !== null, selectHomeNameEditability);
    const canEditHomeName = nameEditable === true;
    return React.useMemo(() => ({ ...admission, retry, canEditHomeName }), [admission, retry, canEditHomeName]);
}

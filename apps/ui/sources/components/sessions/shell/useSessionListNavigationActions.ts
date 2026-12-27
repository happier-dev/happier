import * as React from 'react';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';

import { buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { openSessionAuthoringSeed, type SessionAuthoringSeedInput } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage, useSetting } from '@/sync/domains/state/storage';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { useOpenProject } from '@/components/projects/useOpenProject';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import {
    useUniversalSearchRuntime,
    type UniversalSearchScopeSeed,
} from '@/components/appShell/search/UniversalSearchRuntimeContext';

import type { CreateSessionFromWorkspaceScopeOptions, NewSessionGroupTarget } from './resolveSessionListHeaderActionHandlers';
import { selectSessionViewShellSessionForRouteState } from './sessionViewStableSession';

function normalizeString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0
        ? value.trim()
        : null;
}

export function useSessionListNavigationActions(
    universalSearchScope?: UniversalSearchScopeSeed,
) {
    const router = useRouter();
    const openProject = useOpenProject();
    const universalSearch = useUniversalSearchRuntime();
    const rememberLastProjectSessionSelections = useSetting('rememberLastProjectSessionSelections') !== false;

    // Handlers read the latest closure but keep one identity, so memoized list chrome and rows that
    // receive them do not rebuild on every render of the list.
    const handleOpenProject = useEventCallback((workspaceRefId: string, serverId?: string) => {
        fireAndForget(openProject(workspaceRefId, { serverId }), { tag: 'SessionList.openProject' });
    });
    const handleCreateSessionFromWorkspaceScope = useEventCallback(async (
            target: NewSessionGroupTarget,
            options?: CreateSessionFromWorkspaceScopeOptions,
        ) => {
            const active = captureActiveServerAccountScopeLifetime();
            const isActiveHome = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, target.serverId);
            const binding = isActiveHome ? null : await resolveServerCredentialAccountScope(target.serverId);
            const lifetime = binding?.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(binding)
                : isActiveHome ? active : null;
            if (!lifetime) return;

            const seedSessionId = normalizeString(options?.seedSessionId);
            const source = rememberLastProjectSessionSelections && seedSessionId
                ? selectSessionViewShellSessionForRouteState(storage.getState(), seedSessionId, lifetime.scope.serverId)
                : null;
            const sourceSession = source ? { serverId: lifetime.scope.serverId, sessionId: source.id } : undefined;
            const navigateToNewSession: SessionAuthoringSeedInput['navigateToNewSession'] = ({ draftId }) => router.push({
                pathname: '/new',
                params: buildNewSessionLaunchRouteParams({ draftId, targetServerId: isActiveHome ? undefined : target.serverId }),
            });
            const placement = { kind: 'exactTarget' as const, serverId: target.serverId, machineId: target.machineId };
            const presentation = { sourceSession, accountLifetime: lifetime, scope: lifetime.scope, isCurrent: lifetime.isCurrent, navigateToNewSession };
            if (!('rootPath' in target)) {
                return openSessionAuthoringSeed({ ...presentation, seed: { placement, directoryIntent: { kind: 'managed' } } });
            }
            const seedMachineTarget = seedSessionId
                ? readMachineControlTargetForSession({ ...lifetime.scope, sessionId: seedSessionId })
                : null;
            const directory = seedMachineTarget?.machineId === target.machineId ? seedMachineTarget.basePath : target.rootPath;
            const launchDirectory = source ? buildNewSessionTempDataFromSessionConfiguration({
                session: source, machineId: target.machineId, directoryOverride: directory,
            }).directory : directory;
            return openSessionAuthoringSeed({
                ...presentation,
                seed: { placement: { ...placement, ...(launchDirectory ? { directory: launchDirectory } : {}) } },
            });
        });
    const handleOpenArchivedSessions = useEventCallback(() => {
        router.push('/session/archived');
    });
    /**
     * Escalates the contextual query through the canonical Search opener,
     * which chooses the modal or native route for the current platform.
     */
    const handleOpenUniversalSearch = useEventCallback((query: string) => {
        const normalizedQuery = normalizeString(query);
        if (universalSearchScope) {
            universalSearch.open(normalizedQuery ?? undefined, universalSearchScope);
            return;
        }
        universalSearch.open(normalizedQuery ?? undefined);
    });

    return React.useMemo(() => ({
        handleOpenProject,
        handleCreateSessionFromWorkspaceScope,
        handleOpenArchivedSessions,
        handleOpenUniversalSearch,
    }), [handleCreateSessionFromWorkspaceScope, handleOpenArchivedSessions, handleOpenProject, handleOpenUniversalSearch]);
}

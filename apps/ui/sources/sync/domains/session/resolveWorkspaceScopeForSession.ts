import * as React from 'react';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import { resolveWorkspaceTargetForSessionFromState, type WorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { storage, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useShallow } from 'zustand/react/shallow';
import type { StorageState } from '@/sync/store/types';

const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});

export function resolveWorkspaceScopeForSession(sessionId: string): WorkspaceScopeBase | null {
    return resolveWorkspaceTargetForSession(sessionId);
}

export function useWorkspaceScopeForSession(
    sessionId: string | null | undefined,
    serverId?: string | null,
    options?: Readonly<{ includeOffline?: boolean }>,
): WorkspaceTargetForSession | null {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const normalizedServerId = typeof serverId === 'string' ? serverId.trim() : '';
    const subscriptionScope = React.useMemo<StorageSubscriptionScope>(
        () => (normalizedSessionId ? { sessions: [normalizedSessionId] } : EMPTY_STORAGE_SCOPE),
        [normalizedSessionId],
    );
    const selector = useShallow((state: StorageState): WorkspaceTargetForSession | null => {
        if (!normalizedSessionId) return null;
        // Pass the tracked state directly so scopedStorage records only the root slices
        // actually consulted by the canonical resolver instead of eagerly subscribing to all six.
        // A qualified caller names the Home; only an unqualified one may fall back to same-id
        // discovery, which cannot separate two Homes hosting one Session id.
        return resolveWorkspaceTargetForSessionFromState(
            state,
            normalizedServerId ? { sessionId: normalizedSessionId, serverId: normalizedServerId } : normalizedSessionId,
            options,
        );
    });
    const workspaceState = typeof storage === 'function'
        ? useStorage(selector, subscriptionScope)
        : (
            (storage as unknown as { getState?: () => StorageState }).getState
                ? selector((storage as unknown as { getState: () => StorageState }).getState())
                : null
        );
    return workspaceState;
}

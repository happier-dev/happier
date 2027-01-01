import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionListRowSelector, useSessionSelector } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { useSessionMessageViewerScope } from './useSessionMessageViewerScope';

export type SessionMessageAuthorshipScope = Readonly<{
    /** The Account whose messages read as "You", resolved for the exact Home. */
    viewerScope: ServerAccountScope | null;
    /** Whether this Session's audience contains another named human Account. */
    hasOtherNamedCollaborator: boolean;
    ownerAccountId?: string;
}>;

/**
 * Resolves the Session audience, owner, and viewer for transcript attribution.
 *
 * Raw Session IDs repeat across Homes. Resolving these facts from
 * the active Home can name the wrong viewer ("You" versus a
 * colleague) or suppress the byline entirely because the *other* Home's Session
 * happens to be solo. Committed messages and the pending/discarded queue both
 * consume this owner so they cannot disagree about authorship for one row that
 * crosses over from pending to committed.
 *
 * `sessionServerId` is the exact Home carried by the mounted transcript host.
 * When it is absent the resolution keeps its historical active-Home behavior
 * rather than guessing a Home.
 */
export function useSessionMessageAuthorshipScope(
    sessionId: string,
    sessionServerId?: string | null,
): SessionMessageAuthorshipScope {
    const exactSessionServerId = sessionServerId?.trim() || null;
    const row = useSessionListRowSelector(exactSessionServerId, sessionId, useShallow((row) => row ? {
        hasOtherNamedCollaborator: row.hasOtherNamedCollaborator === true,
        ownerAccountId: row.ownerAccountId,
    } : null));
    const session = useSessionSelector(sessionId, sessionServerId, useShallow((session) => (
        session && (!exactSessionServerId || areServerProfileIdentifiersEquivalent(session.serverId, exactSessionServerId))
            ? { hasOtherNamedCollaborator: session.hasOtherNamedCollaborator === true, ownerAccountId: session.ownerAccountId }
            : null
    )));
    const viewerScope = useSessionMessageViewerScope(sessionId, sessionServerId);
    const hasOtherNamedCollaborator = row?.hasOtherNamedCollaborator ?? session?.hasOtherNamedCollaborator ?? false;
    const ownerAccountId = row?.ownerAccountId ?? session?.ownerAccountId;
    return React.useMemo(
        () => ({ viewerScope, hasOtherNamedCollaborator, ownerAccountId }),
        [hasOtherNamedCollaborator, ownerAccountId, viewerScope],
    );
}

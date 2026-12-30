import * as React from 'react';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import { readReturned, type ReturnedResultRow } from '@/components/results/useReturnedResults';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readRepeatSessionId } from './repeatResultCard';

const readMayRepeat = (session: Session | null) => session !== null && session.accessLevel !== 'view';

/**
 * Who made this version and when. A report's file says it itself. A file the Agent saved while it answered has no such
 * stamp: the answer it stands under says it (`sessionId`), or the note of who saved it.
 */
function readMade(artifact: DecryptedArtifact, bodyVersion: number, sessionId: string | undefined): ArtifactReturnedV1 | null {
    const returned = artifact.rawHeader ? readReturned(artifact.rawHeader) : null;
    if (returned) return returned;
    const savedBy = artifact.provenance?.savedBy;
    const id = sessionId ?? (savedBy?.kind === 'agent' ? savedBy.sessionId : undefined);
    // Only the first and the newest version have a time of their own.
    const at = bodyVersion === 1 ? artifact.createdAt : bodyVersion === artifact.bodyVersion ? artifact.updatedAt : undefined;
    return id === undefined || at === undefined ? null : { v: 1, at, by: { kind: 'session', id }, bodyVersion };
}

export function readRepeatResultRow(artifact: DecryptedArtifact, bodyVersion: number, serverId: string, answeredIn?: string): ReturnedResultRow | null {
    const returned = readMade(artifact, bodyVersion, answeredIn);
    return returned && { key: artifact.id, serverId, artifact, returned, returnedVersion: bodyVersion, latestVersion: artifact.bodyVersion };
}

/** A finished result that its own conversation can make again; null when none gave it back, or the viewer may only read there. */
export function useRepeatResultRow(artifact: DecryptedArtifact | null, bodyVersion: number | undefined, serverId: string | null, answeredIn?: string): Readonly<{ row: ReturnedResultRow; sessionId: string }> | null {
    const found = React.useMemo(() => {
        const row = artifact && bodyVersion !== undefined && serverId !== null ? readRepeatResultRow(artifact, bodyVersion, serverId, answeredIn) : null;
        const sessionId = row ? readRepeatSessionId(row.returned) : null;
        return row && sessionId !== null ? { row, sessionId } : null;
    }, [answeredIn, artifact, bodyVersion, serverId]);
    const mayRepeat = useSessionSelector(found?.sessionId ?? '', serverId, readMayRepeat);
    return mayRepeat ? found : null;
}

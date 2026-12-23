import * as React from 'react';
import type { ScmDiffSummaryOutputKind } from '@happier-dev/protocol/scm/diffSummary';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionExecutionRunLaunchability } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { useSessionExternalSessionRuntime } from '@/components/sessions/model/useSessionExternalSessionRuntime';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { useScmDiffSummaryBinding } from './useScmDiffSummaryBinding';
import type { ScmWalkthroughRestoration } from '@/components/sessions/files/walkthrough/useSessionScmWalkthrough';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';

type DiffSummarySessionSlice = Readonly<Pick<
    Session,
    'id' | 'serverId' | 'active' | 'access' | 'historicalContentReadOnly' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'metadata'
>>;

/** Session authority and launch policy feed the shared saved-result binding without waking on unrelated Session ticks. */
export function useSessionScmDiffSummaryBinding(params: Readonly<{
    sessionId: string; serverId?: string | null; comparison: SessionScmReviewComparison | null; output: ScmDiffSummaryOutputKind;
    paneScopeId?: string;
    active?: boolean;
    restoration?: ScmWalkthroughRestoration;
}>) {
    const serverId = usePreferredServerIdForSession(params);
    const previousSliceRef = React.useRef<DiffSummarySessionSlice | null>(null);
    const selectSessionSlice = React.useCallback((session: Session | null): DiffSummarySessionSlice | null => {
        if (!session) {
            previousSliceRef.current = null;
            return null;
        }
        const next: DiffSummarySessionSlice = {
            id: session.id,
            serverId: session.serverId,
            active: session.active,
            access: session.access,
            historicalContentReadOnly: session.historicalContentReadOnly,
            metadataLayoutVersion: session.metadataLayoutVersion,
            ownerMetadataView: session.ownerMetadataView,
            metadata: session.metadataLayoutVersion === 1 ? null : session.metadata,
        };
        const retained = retainShallow(previousSliceRef.current ?? undefined, next);
        previousSliceRef.current = retained;
        return retained;
    }, []);
    const session = useSessionSelector(params.sessionId, serverId, selectSessionSlice);
    const machine = useSessionMachineTarget(params.sessionId, serverId);
    const { machineReachable } = useSessionMachineReachability(params.sessionId, serverId);
    const launch = useSessionExecutionRunLaunchability(params.sessionId, session as Session | null, serverId);
    const external = useSessionExternalSessionRuntime({ sessionId: params.sessionId,
        metadata: session ? readSessionOwnerMetadataView(session) : null, serverId });
    const canControl = machineReachable && (external.externalSessionLink === null || external.status?.runnerActive === true);
    const canSend = canControl && Boolean(session && deriveTranscriptInteractionFromSession(session).canSendMessages);
    return useScmDiffSummaryBinding({ ...params, serverId, host: { sessionId: params.sessionId }, machine, machineReachable, launch, canControl, canSend });
}

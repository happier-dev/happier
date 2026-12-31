import { useSessionListRuntimeNowMs, useSessionListRuntimeWake } from './sessionListRuntimeClock';
import { readSessionRuntimePresentationFreshnessExpirations } from '@/sync/domains/session/attention/runtimePresentation';
import * as React from 'react';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import type { Message } from "@happier-dev/session-core/messages";
import { shouldEnableExecutionRunPolling } from '@/sync/domains/session/participants/shouldEnableExecutionRunPolling';
import { deriveExecutionRunPollingRefreshKey } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';
import { deriveEndedSessionSubagentRecipients, deriveSessionSubagentRecipients } from '@/sync/domains/session/subagents/deriveSessionSubagentRecipients';
import { deriveSessionSubagents } from '@/sync/domains/session/subagents/deriveSessionSubagents';
import { applyExecutionRunControlCapabilities } from '@/sync/domains/session/subagents/executionRuns/applyExecutionRunControlCapabilities';
import { deriveSessionSubagentSidechainIds } from '@/sync/domains/session/subagents/sidechains/deriveSessionSubagentSidechainIds';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnWorkEnd } from '@/sync/domains/session/control/sessionStopHold';
import type { SessionOwnWorkEnd } from '@happier-dev/session-core/transcript';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { UseExternalSessionRuntimeResult } from '@/components/sessions/model/useExternalSessionRuntime';
import { useSessionExternalSessionRuntime } from '@/components/sessions/model/useSessionExternalSessionRuntime';
import { useSessionFinishedExecutionRuns, useSessionRunListAnswered, useSessionRunListUnanswered, useSessionRunningExecutionRuns } from './useSessionRunningExecutionRuns';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

function normalizeSessionId(sessionId: string): string {
    return String(sessionId ?? '').trim();
}

function buildStableJsonSignature(value: unknown): string {
    try {
        return JSON.stringify(value ?? null) ?? 'null';
    } catch {
        return String(value);
    }
}

function useStableValueBySignature<T>(value: T, signature: string): T {
    const ref = React.useRef<{ signature: string; value: T }>({
        signature,
        value,
    });
    if (ref.current.signature !== signature) {
        ref.current = { signature, value };
    }
    return ref.current.value;
}

export function useSessionSubagents(params: Readonly<{
    sessionId: string;
    /** Exact Home selected by the route/pane when the Session id is ambiguous. */
    serverId?: string | null;
    session: Session | null;
    messages: readonly Message[];
    externalSessionRuntime?: UseExternalSessionRuntimeResult;
}>): Readonly<{
    subagents: readonly SessionSubagent[];
    ownWorkEnd: SessionOwnWorkEnd | null;
    runListAnswered: boolean;
    participantTargets: ReturnType<typeof deriveSessionSubagentRecipients>;
    /** Helpers that can't take a message again, for somebody who still has one chosen. */
    endedRecipients: ReturnType<typeof deriveEndedSessionSubagentRecipients>;
    sidechainIds: readonly string[];
}> {
    const sessionServerId = params.serverId ?? params.session?.serverId ?? null;
    const executionRunsEnabled = useFeatureEnabled('execution.runs', sessionServerId
        ? { scopeKind: 'spawn', serverId: sessionServerId }
        : undefined);
    const accountScopeResolution = useServerCredentialAccountScopeResolution(sessionServerId);
    const accountScope = sessionServerId === null ? undefined
        : accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;
    const normalizedSessionId = React.useMemo(() => normalizeSessionId(params.sessionId), [params.sessionId]);
    const sessionMetadata = params.session
        ? readSessionOwnerMetadataView(params.session)
        : null;
    const sessionMetadataSignature = React.useMemo(
        () => buildStableJsonSignature(sessionMetadata),
        [sessionMetadata],
    );
    const stableSessionMetadata = useStableValueBySignature(sessionMetadata, sessionMetadataSignature);
    const subagentMessages = params.messages;

    const executionRunPollingEnabled = React.useMemo(() => {
        return shouldEnableExecutionRunPolling({
            executionRunsFeatureEnabled: executionRunsEnabled,
            messages: subagentMessages,
        });
    }, [executionRunsEnabled, subagentMessages]);

    const executionRunPollingRefreshKey = React.useMemo(() => {
        return deriveExecutionRunPollingRefreshKey(subagentMessages);
    }, [subagentMessages]);

    const executionRunRoster = {
        sessionId: normalizedSessionId,
        serverId: sessionServerId,
        enabled: executionRunPollingEnabled
            && params.session !== null && params.session.metadataProjection !== 'displayOnly',
    };
    const runningExecutionRuns = useSessionRunningExecutionRuns({ ...executionRunRoster, refreshKey: executionRunPollingRefreshKey });
    const finishedExecutionRuns = useSessionFinishedExecutionRuns(executionRunRoster);
    const runListAnswered = useSessionRunListAnswered(executionRunRoster);
    const runListUnanswered = useSessionRunListUnanswered(executionRunRoster);
    const internalExternalSessionRuntime = useSessionExternalSessionRuntime({
        sessionId: normalizedSessionId,
        serverId: sessionServerId,
        metadata: stableSessionMetadata,
        // A Home-qualified activity caller deliberately gives us `null` when
        // the legacy id-keyed live cache belongs to another Home.  It must not
        // turn that cache miss into a raw-id external-runtime request.
        enabled: params.externalSessionRuntime == null && params.session !== null,
    });
    const externalSessionRuntime = params.externalSessionRuntime ?? internalExternalSessionRuntime;

    // The roster's only use of session liveness is "have these rows ended with their session" — so
    // that answer, not the raw fields, is what the derivation depends on. Keying the memo on it keeps
    // the roster off the heartbeat: it stays `null` while the session is attached.
    const runtimeNowMs = useSessionListRuntimeNowMs(params.session !== null);
    const currentOwnWorkEnd = params.session
        ? readSessionOwnWorkEnd(params.session, Math.max(runtimeNowMs, Date.now()))
        : null;
    const ownWorkEnd = useStableValueBySignature(currentOwnWorkEnd, buildStableJsonSignature(currentOwnWorkEnd));
    const expirations = params.session ? readSessionRuntimePresentationFreshnessExpirations(params.session, Math.max(runtimeNowMs, Date.now())) : [];
    useSessionListRuntimeWake(expirations.length > 0 ? Math.min(...expirations) : null);

    const derivedSubagents = React.useMemo(() => {
        if (!params.session) return [] as const;
        const derivedSubagents = deriveSessionSubagents({
            accountScope,
            session: {
                metadataLayoutVersion: 0,
                metadata: stableSessionMetadata,
                active: params.session.active,
                activeAt: params.session.activeAt,
                archivedAt: params.session.archivedAt ?? null,
                presence: params.session.presence,
            },
            messages: subagentMessages,
            ownWorkEnd,
            activeExecutionRuns: finishedExecutionRuns.length > 0 ? [...runningExecutionRuns, ...finishedExecutionRuns] : runningExecutionRuns,
            runListUnanswered,
        });
        return applyExecutionRunControlCapabilities(derivedSubagents, {
            canControlExecutionRuns: !externalSessionRuntime.takeoverRequired,
        });
    }, [
        accountScope,
        externalSessionRuntime.takeoverRequired,
        params.session != null,
        finishedExecutionRuns,
        runListUnanswered,
        runningExecutionRuns,
        ownWorkEnd,
        stableSessionMetadata,
        subagentMessages,
    ]);
    const subagentsSignature = React.useMemo(
        () => buildStableJsonSignature(derivedSubagents),
        [derivedSubagents],
    );
    const subagents = useStableValueBySignature(derivedSubagents, subagentsSignature);

    const derivedParticipantTargets = React.useMemo(() => {
        return deriveSessionSubagentRecipients(subagents);
    }, [subagents]);
    const participantTargetsSignature = React.useMemo(
        () => buildStableJsonSignature(derivedParticipantTargets),
        [derivedParticipantTargets],
    );
    const participantTargets = useStableValueBySignature(derivedParticipantTargets, participantTargetsSignature);

    const derivedEndedRecipients = React.useMemo(() => deriveEndedSessionSubagentRecipients(subagents), [subagents]);
    const endedRecipients = useStableValueBySignature(derivedEndedRecipients, buildStableJsonSignature(derivedEndedRecipients));

    const derivedSidechainIds = React.useMemo(() => {
        return deriveSessionSubagentSidechainIds(subagents);
    }, [subagents]);
    const sidechainIdsSignature = derivedSidechainIds.join('\0');
    const sidechainIds = useStableValueBySignature(derivedSidechainIds, sidechainIdsSignature);

    return { subagents, ownWorkEnd, runListAnswered, participantTargets, endedRecipients, sidechainIds };
}

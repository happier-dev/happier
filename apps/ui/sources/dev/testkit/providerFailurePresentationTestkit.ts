import type { PrimaryTurnStatusV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { canManagePendingMessages, offersPendingDeliverAndResume } from '@/components/sessions/pending/pendingMessageVisualState';
import { hasMeaningfulActivityAfterRuntimeIssue } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitActivityStaleness';
import {
    buildSessionUsageLimitRecoveryPresentation,
    readSessionUsageLimitRecoveryFromMetadata,
} from '@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import { translateUsageLimitRecoveryPresentationKey } from '@/components/sessions/usageLimitRecovery/translateUsageLimitRecoveryPresentationKey';
import { storage } from '@/sync/domains/state/storage';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { t } from '@/text';

export function presentUiProviderSpawnFailure(input: Extract<SessionSpawnNewResultV1, { type: 'error' }>) {
    return {
        message: resolveSessionSpawnNewResultFailureMessage(input),
        incompatibilityTitle: t('settingsProviders.errors.incompatibleTitle'),
    };
}

export function presentUiProviderRuntimeIssue(issue: SessionRuntimeIssueV1 | null) {
    return presentSessionRuntimeIssue(issue);
}

/** The owner's saved Ask case, using the Session fields read by the composer. */
export function showsUiProviderUsageLimitCard(input: Readonly<{
    session: Readonly<{
        active: boolean;
        lastRuntimeIssue: SessionRuntimeIssueV1 | null;
        latestTurnStatus: PrimaryTurnStatusV1 | null;
        latestTurnStatusObservedAt?: number | null;
        meaningfulActivityAt?: number | null;
    }>;
    metadata: unknown;
    nowMs: number;
}>): boolean {
    const { session, metadata, nowMs } = input;
    return buildSessionUsageLimitRecoveryPresentation({
        featureEnabled: true,
        lastRuntimeIssue: session.lastRuntimeIssue,
        latestTurnStatus: session.latestTurnStatus,
        recoveryState: readSessionUsageLimitRecoveryFromMetadata(metadata),
        machineReachable: true,
        hasActivityAfterRuntimeIssue: hasMeaningfulActivityAfterRuntimeIssue(session),
        hasInterruptedWorkToResume: !session.active,
        nowMs,
        settings: { v: 1, mode: 'ask', preference: 'ask' },
        translate: translateUsageLimitRecoveryPresentationKey,
    }) !== null;
}

/** The action on this exact row in the opened Session's queue. */
export function offersUiProviderDeliverAndResume(sessionId: string, localId: string): boolean {
    const state = storage.getState();
    const session = state.sessions[sessionId];
    const original = (state.sessionPending[sessionId]?.messages ?? []).filter(row => row.localId === localId);
    return canManagePendingMessages(session) && offersPendingDeliverAndResume(original, session);
}

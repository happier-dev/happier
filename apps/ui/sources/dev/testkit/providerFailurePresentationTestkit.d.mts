import type { PrimaryTurnStatusV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

export function presentUiProviderSpawnFailure(input: Extract<SessionSpawnNewResultV1, { type: 'error' }>): Readonly<{
    message: string;
    incompatibilityTitle: string;
}>;

export function presentUiProviderRuntimeIssue(issue: SessionRuntimeIssueV1 | null): Readonly<{
    recoveryAction: 'choose_model' | null;
    unexplained: boolean;
}>;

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
}>): boolean;

export function offersUiProviderDeliverAndResume(sessionId: string, localId: string): boolean;

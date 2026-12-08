import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

export function presentUiProviderSpawnFailure(input: Extract<SessionSpawnNewResultV1, { type: 'error' }>): Readonly<{
    message: string;
    incompatibilityTitle: string;
}>;

export function presentUiProviderRuntimeIssue(issue: SessionRuntimeIssueV1 | null): Readonly<{
    recoveryAction: 'choose_model' | null;
    unexplained: boolean;
}>;

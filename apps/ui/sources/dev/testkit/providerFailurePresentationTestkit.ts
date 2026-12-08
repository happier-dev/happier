import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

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

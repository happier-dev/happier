import { t } from '@/text';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';

const EXECUTION_RUN_REQUESTED_ACTION_ORDER = [
    'enqueue',
    'steer_if_active',
    'steer_now',
    'send_now',
] as const satisfies readonly PendingRequestedActionV1['kind'][];

export type ExecutionRunRequestedActionKind = (typeof EXECUTION_RUN_REQUESTED_ACTION_ORDER)[number];

export function resolveExecutionRunRequestedActionLabel(kind: PendingRequestedActionV1['kind']): string {
    if (kind === 'send_now') return t('settingsSessionPages.composer.stopAndSend');
    if (kind === 'enqueue') return t('settingsSessionPages.composer.waitForTurn');
    if (kind === 'steer_now') return t('session.pendingMessages.actions.steerNow');
    return t('settingsSessionPages.composer.addToTurn');
}

function resolveExecutionRunRequestedActionSubtitle(kind: PendingRequestedActionV1['kind']): string | undefined {
    if (kind === 'send_now') return t('runs.delivery.interruptHelp');
    if (kind === 'enqueue' || kind === 'steer_now') return undefined;
    return t('runs.delivery.steerHelp');
}

export function buildExecutionRunRequestedActionPickerOptions(): ReadonlyArray<AgentInputChipPickerOption & Readonly<{ id: ExecutionRunRequestedActionKind }>> {
    return EXECUTION_RUN_REQUESTED_ACTION_ORDER.map((kind) => ({
        id: kind,
        label: resolveExecutionRunRequestedActionLabel(kind),
        subtitle: resolveExecutionRunRequestedActionSubtitle(kind),
    }));
}

import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import { ComputerRecordingCapturePreparedV1Schema, ComputerRecordingSessionV1Schema, type ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { downloadComputerRecording } from '@/sync/domains/transfers/runtime/transferRuntime/families/computerRecordingTransfers';

import type { ComputerActionExecute } from './computerControlClient';

export function readComputerRecordings(answer: unknown): readonly ComputerRecordingSessionV1[] {
    return Array.isArray(answer) ? answer.flatMap(entry => {
        const parsed = ComputerRecordingSessionV1Schema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
    }) : [];
}

/** Every recording Action that succeeds answers with the recording's latest state. */
export function readAnsweredComputerRecording(answer: unknown): ComputerRecordingSessionV1 | null {
    return answer && typeof answer === 'object'
        ? ComputerRecordingSessionV1Schema.safeParse((answer as { recording?: unknown }).recording).data ?? null : null;
}

/** A recording Voice started outside the viewer; `endsAt` (performance time) is the requested end of a timed one. */
export type PublishedComputerRecording = Readonly<{ recording: ComputerRecordingSessionV1; endsAt?: number }>;

export function isFinishedComputerCapture(recording: ComputerRecordingSessionV1): boolean {
    return 'destination' in recording && (recording.status === 'finalized' || recording.status === 'completed');
}

/** Fetches one finished clip from its Machine to this device, for the person who recorded it. */
export async function openComputerRecording(input: Readonly<{
    recording: Pick<ComputerRecordingSessionV1, 'machineId' | 'sourceId' | 'recordingId'>;
    accountLifetime: ServerAccountScopeLifetime;
    execute: ComputerActionExecute;
    maxBytes: number;
    signal: AbortSignal;
}>) {
    const { accountLifetime, execute, maxBytes, signal } = input;
    const { machineId, sourceId, recordingId } = input.recording;
    const { serverId, accountId } = accountLifetime.scope;
    const result = await execute(ids.attachToComposer, { machineId, sourceId, recordingId, destination: { kind: 'draft' } }, {
        signal, surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: accountId, expectedAccountId: accountId,
        externalActionTarget: { kind: 'machine', machineId },
    });
    if (!result.ok) return result;
    const prepared = ComputerRecordingCapturePreparedV1Schema.safeParse(result.result);
    if (!prepared.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } as const;
    const transfer = await downloadComputerRecording({ machineId, accountLifetime, capture: prepared.data, signal, maxBytes });
    return transfer.ok ? transfer : { ...transfer, errorCode: transfer.errorCode ?? 'computer_recording_transfer_unavailable' };
}

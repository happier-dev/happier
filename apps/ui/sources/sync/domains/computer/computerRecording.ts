import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import { ComputerRecordingCapturePreparedV1Schema, ComputerRecordingSessionV1Schema, type ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createPreviewSource } from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';
import { downloadComputerRecording, downloadComputerRecordingToDestination } from '@/sync/domains/transfers/runtime/transferRuntime/families/computerRecordingTransfers';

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

export function isRunningComputerRecording(recording: Pick<ComputerRecordingSessionV1, 'status'>): boolean {
    return recording.status === 'starting' || recording.status === 'recording' || recording.status === 'stopping';
}

export function isFinishedComputerCapture(recording: ComputerRecordingSessionV1): boolean {
    return 'destination' in recording && (recording.status === 'finalized' || recording.status === 'completed');
}

/** Fetches one finished clip from its Machine to this device, for the person who recorded it. */
type OpenComputerRecordingInput = Readonly<{
    recording: Pick<ComputerRecordingSessionV1, 'machineId' | 'recordingId'> & Partial<Pick<ComputerRecordingSessionV1, 'sourceId'>>;
    accountLifetime: ServerAccountScopeLifetime;
    execute: ComputerActionExecute;
    signal: AbortSignal;
}>;

async function prepareComputerRecording(input: OpenComputerRecordingInput) {
    const { accountLifetime, execute, signal } = input;
    const { machineId, sourceId, recordingId } = input.recording;
    const { serverId, accountId } = accountLifetime.scope;
    const result = await execute(ids.attachToComposer, { machineId, ...(sourceId ? { sourceId } : {}), recordingId, destination: { kind: 'draft' } }, {
        signal, surface: 'ui', authority: 'present_user', defaultSessionId: null, serverId, runtimeAccountId: accountId, expectedAccountId: accountId,
        externalActionTarget: { kind: 'machine', machineId },
    });
    if (!result.ok) return result;
    const prepared = ComputerRecordingCapturePreparedV1Schema.safeParse(result.result);
    if (!prepared.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } as const;
    return { ok: true, capture: prepared.data } as const;
}

export async function openComputerRecording(input: OpenComputerRecordingInput & Readonly<{ maxBytes: number }>) {
    const prepared = await prepareComputerRecording(input);
    if (!prepared.ok) return prepared;
    const transfer = await downloadComputerRecording({ machineId: input.recording.machineId,
        accountLifetime: input.accountLifetime, capture: prepared.capture, signal: input.signal, maxBytes: input.maxBytes });
    return transfer.ok ? transfer : { ...transfer, errorCode: transfer.errorCode ?? 'computer_recording_transfer_unavailable' };
}

export async function previewComputerRecording(input: OpenComputerRecordingInput) {
    const prepared = await prepareComputerRecording(input);
    if (!prepared.ok) return prepared;
    const { capture } = prepared;
    const preview = await createPreviewSource({
        filePath: capture.prepared.name, mimeType: capture.mimeType, expectedSizeBytes: capture.prepared.sizeBytes,
        maxBytes: null, signal: input.signal, fileBacked: true,
        load: ({ destination }) => downloadComputerRecordingToDestination({
            machineId: input.recording.machineId, accountLifetime: input.accountLifetime, capture, destination, signal: input.signal,
        }),
    });
    return preview.ok ? { ...preview, name: capture.prepared.name } : { ...preview, errorCode: preview.errorCode ?? 'computer_recording_transfer_unavailable' };
}

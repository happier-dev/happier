import type { SimulatorDeviceResourceV1, SimulatorSidebandMessageV1 } from '@happier-dev/protocol';
import { SIMULATOR_RECORDING_CHANGED_V1 } from '@happier-dev/protocol/devices/simulator/sidebandV1';
import type { MachineLiveStreamCaptureAdapter } from '../../../peer/mediation/stream/captureAdapter';
import { resolveAndroidAdbTooling } from '../android/tooling';
import { startSimulatorLogs } from '../logs';

type LogMessage = Extract<SimulatorSidebandMessageV1, { kind: 'logs' }>;
const activeLogs = new Map<symbol, Readonly<{ simulatorId: string; latest?: LogMessage }>>();

/** Snapshot of the same pushed producer, for the sideband Action. No second read channel. */
export function readSimulatorLogSideband(simulatorId: string): LogMessage | undefined {
    let latest: LogMessage | undefined;
    for (const log of activeLogs.values()) {
        if (log.simulatorId === simulatorId && log.latest && (!latest || latest.emittedAtMs <= log.latest.emittedAtMs)) latest = log.latest;
    }
    return latest;
}

const recordingChangePayload = Buffer.from(JSON.stringify(SIMULATOR_RECORDING_CHANGED_V1));

export function withSimulatorSidebands(
    resource: SimulatorDeviceResourceV1,
    adapter: MachineLiveStreamCaptureAdapter,
    subscribeRecordingChanges?: (sourceId: string, listener: () => void) => () => void,
): MachineLiveStreamCaptureAdapter {
    return { start: async input => {
        let sequence = 1;
        let stopped = false;
        let releaseRecordingChanges: (() => void) | undefined;
        let logs: ReturnType<typeof startSimulatorLogs> | undefined;
        let inFlightLog: Readonly<{ sequence: number; message: LogMessage }> | undefined;
        const key = Symbol(resource.simulatorId);
        let logsStopped = false;
        const stopLogs = () => { logsStopped = true; inFlightLog = undefined; activeLogs.delete(key); logs?.stop(); };
        const stopSidebands = () => {
            if (stopped) return;
            stopped = true;
            stopLogs();
            releaseRecordingChanges?.();
            releaseRecordingChanges = undefined;
            input.signal?.removeEventListener('abort', stopSidebands);
        };
        const result = await adapter.start({ ...input,
            offerFrame: frame => input.offerFrame({ ...frame, sequence: sequence++ }),
            emitReceipt: receipt => { if (receipt.terminal) stopSidebands(); input.emitReceipt(receipt); },
        });
        if (!result.ok || stopped || input.signal?.aborted) return result;
        input.signal?.addEventListener('abort', stopSidebands, { once: true });
        const sourceId = resource.capture.sourceId;
        if (sourceId && input.startRequest.routeKind === 'server_relay') {
            releaseRecordingChanges = subscribeRecordingChanges?.(sourceId, () => {
                if (stopped) return;
                const frame = {
                    v: 1, streamId: input.streamId, sequence, timestampMs: input.nowMs(), payloadKind: 'metadata',
                    payloadEncoding: 'binary_base64', payloadBase64: recordingChangePayload.toString('base64'),
                    payloadSizeBytes: recordingChangePayload.length,
                } as const;
                const limit = input.getFramePayloadByteLimit?.(frame) ?? input.caps.maxFrameBytes;
                if (limit !== undefined && frame.payloadSizeBytes > limit) return;
                if (input.offerFrame(frame).ok) sequence++;
            });
        }
        const empty: LogMessage = { v: 1, kind: 'logs', simulatorId: resource.simulatorId, emittedAtMs: input.nowMs(), level: 'info', message: '' };
        const emit = (message: LogMessage) => {
            if (logsStopped) return;
            activeLogs.set(key, { simulatorId: resource.simulatorId, latest: message });
            // The viewer shows the latest log, not history. Keep its next
            // observation here until the existing ACK consumes the offered one.
            if (inFlightLog) return;
            const payload = Buffer.from(JSON.stringify(message));
            const logSequence = sequence++;
            const offered = input.offerFrame({ v: 1, streamId: input.streamId, sequence: logSequence, timestampMs: message.emittedAtMs,
                payloadKind: 'metadata', payloadEncoding: 'binary_base64', payloadBase64: payload.toString('base64'),
                payloadSizeBytes: payload.length });
            if (offered.ok) inFlightLog = { sequence: logSequence, message };
            else if (offered.reasonCode !== 'backpressure_window_exhausted') stopLogs();
        };
        const reportFailure = (reason: string) => emit({ ...empty, emittedAtMs: input.nowMs(), level: 'error', message: reason });
        const startLogs = async () => {
            const tooling = resource.platform === 'android' ? await resolveAndroidAdbTooling() : { ok: true as const, command: 'xcrun' };
            if (logsStopped) return;
            if (!tooling.ok) { reportFailure(tooling.reasonCode); return; }
            activeLogs.set(key, { simulatorId: resource.simulatorId });
            // JSON can expand each UTF-8 byte into six bytes (escaped controls).
            // Reserve the envelope, using the admitted frame ceiling as the only budget.
            const ceiling = input.getFramePayloadByteLimit?.({ v: 1, streamId: input.streamId, sequence, timestampMs: empty.emittedAtMs,
                payloadKind: 'metadata', payloadEncoding: 'binary_base64', payloadBase64: '', payloadSizeBytes: 0 }) ?? input.caps.maxFrameBytes ?? Infinity;
            const maxLineBytes = Math.floor((ceiling - Buffer.byteLength(JSON.stringify(empty))) / 6);
            if (maxLineBytes <= 0) { reportFailure('max_frame_bytes'); return; }
            logs = startSimulatorLogs({ platform: resource.platform, deviceId: resource.deviceId,
                simulatorId: resource.simulatorId, command: tooling.command, maxLineBytes, now: input.nowMs, emit,
                failed: reportFailure,
            });
            if (logsStopped) logs?.stop();
        };
        // Optional logs never delay video readiness. The capture lifetime also
        // covers tooling resolution, so a late resolution cannot orphan a child.
        if (!resource.pool) void startLogs().catch(() => reportFailure('simulator_logs_tooling_failed'));
        return { ...result, session: { ...result.session,
            applyControl: control => {
                const applied = result.session.applyControl?.(control) ?? { ok: true as const };
                if (!applied.ok) return applied;
                if (control.kind === 'ack' && control.streamId === input.streamId
                    && inFlightLog && control.nextSequence > inFlightLog.sequence) {
                    const consumed = inFlightLog.message;
                    inFlightLog = undefined;
                    const latest = activeLogs.get(key)?.latest;
                    if (latest && latest !== consumed) emit(latest);
                }
                return applied;
            },
            stop: async () => { stopSidebands(); await result.session.stop(); },
        } };
    } };
}

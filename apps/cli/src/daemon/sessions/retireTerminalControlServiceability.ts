import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { StoredCredentials } from '@/persistence';
import { assertSessionMetadataMutationCurrentness, isOldLayoutKeptForWaitingMessage, updateSessionMetadataWithRetry, verifySessionMetadataMutationCurrentness,
    type SessionMetadataMutationCurrentness } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { resolveSessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { TerminalMode } from '@/terminal/runtime/terminalConfig';
import { configuration } from '@/configuration';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { logger } from '@/ui/logger';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { inspectProcessGeneration } from '../processIdentity';
import { readSessionMarker, retainHostedCommandEnd, type DaemonSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { resolveTrackedSessionRunnerIdentity } from './sessionReportCorrelation';

import { clearTerminalControlServiceabilityProjection } from '../startup/terminalControlServiceabilityProjection';
import { buildPlainRunnerNativeWriterStopEvidence, isUnrecordedPlainRunner, readRetiredPlainRunnerObservation,
    type PlainRunnerStopTarget } from './plainRunnerRetirement';

export type ExactTerminalControlServiceabilityRetirement = 'retired' | 'superseded';
export type RetainedPlainRunnerRetirement = ExactTerminalControlServiceabilityRetirement | 'deferred';
export type TerminalControlServiceabilityRetirementTarget = Readonly<{ attachmentId: string; terminalMode: TerminalMode; expectedRunner?: never; expectedPlainRetirement?: never }>
    | Readonly<{ attachmentId?: never; terminalMode: 'plain'; expectedRunner: PlainRunnerStopTarget; expectedPlainRetirement?: never }>
    // null selects an unrecorded plain runner; a number selects a retained exit observation.
    | Readonly<{ attachmentId?: never; terminalMode: 'plain'; expectedRunner?: never; expectedPlainRetirement: number | null }>;

/** Home recovery needs the exact marker for either a departed runner or an ended hosted command. */
export async function readObservedRunnerExitMarker(
    tracked: TrackedSession, reportedHostedEnd: boolean,
): Promise<DaemonSessionMarker | null> {
    const runner = resolveTrackedSessionRunnerIdentity(tracked);
    if (!runner) return null;
    const { pid, processStartTimeMs: startTimeMs } = runner;
    if (!tracked.happySessionId || startTimeMs === undefined) return null;
    const marker = await readSessionMarker(tracked.trackingKey);
    if (!marker || marker.pid !== pid || marker.startedBy !== tracked.startedBy || marker.happySessionId !== tracked.happySessionId
        || marker.processStartTimeMs !== startTimeMs) return null;
    if (!reportedHostedEnd && !marker.hostedCommandEnded
        && (await inspectProcessGeneration(runner) !== 'verified_stopped'
            || (pid !== tracked.pid && await inspectProcessGeneration(tracked) !== 'verified_stopped'))) return null;
    return marker;
}

export async function readRetainedPlainRunnerExitMarker(
    tracked: TrackedSession, retainReportedHostedEnd = false,
): Promise<DaemonSessionMarker | null> {
    const marker = await readObservedRunnerExitMarker(tracked, retainReportedHostedEnd);
    if (!marker) return null;
    const attachment = await readTerminalHostAttachmentState({ happyHomeDir: configuration.happyHomeDir, sessionId: marker.happySessionId });
    if (attachment.status !== 'absent') return null;
    return retainReportedHostedEnd ? await retainHostedCommandEnd(marker) : marker;
}

export async function retireStoppedPlainRunnerControlServiceability(params: Readonly<{
    sessionId: string;
    trackedSession: TrackedSession;
    publishRetirement: (expectedRunner: PlainRunnerStopTarget & Readonly<{ startTimeMs: number }>) => Promise<ExactTerminalControlServiceabilityRetirement>;
}>): Promise<RetainedPlainRunnerRetirement> {
    try {
        const runner = resolveTrackedSessionRunnerIdentity(params.trackedSession);
        const startTimeMs = runner?.processStartTimeMs;
        if (!runner || typeof startTimeMs !== 'number' || !Number.isInteger(startTimeMs) || startTimeMs < 0) {
            throw new Error('terminal_control_serviceability_retirement_runner_or_host_unresolved');
        }
        const hosted = params.trackedSession.hostedSession;
        if (hosted && params.trackedSession.happySessionId !== params.sessionId) {
            throw new Error('terminal_control_serviceability_retirement_runner_or_host_unresolved');
        }
        if (hosted && (await readRetainedPlainRunnerExitMarker(params.trackedSession))?.hostedCommandEnded) {
            return 'deferred';
        }
        return await params.publishRetirement({ pid: runner.pid, startTimeMs,
            ...(hosted ? { hostedSessionEndReported: hosted.observed.then(() => hosted.hasReportedCommandEnd()) } : {}) });
    } catch (error) {
        if (params.trackedSession.happySessionId !== params.sessionId
            || !await readRetainedPlainRunnerExitMarker(params.trackedSession)) throw error;
        logger.warn('[DAEMON STOP] Home retirement deferred to retained Session marker', {
            sessionId: params.sessionId, error: serializeAxiosErrorForLog(error),
        });
        return 'deferred';
    }
}

export async function retireExactTerminalControlServiceability(params: Readonly<{
    credentials: StoredCredentials;
    sessionId: string;
    currentness?: SessionMetadataMutationCurrentness;
    resolveAuthorizationHeaders?: Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders'];
    /** Supplied only by the Stop owner after positive runner or hosted Session retirement. */
    stoppedAt?: number;
    lifecycleStateReason?: SessionLifecycleStateReason;
    /** Untracked Stop must recheck the runner and local topology on each CAS attempt. */
    verifyStrandedEvidence?: (metadata: Readonly<Record<string, unknown>>) => Promise<boolean>;
}> & TerminalControlServiceabilityRetirementTarget): Promise<ExactTerminalControlServiceabilityRetirement> {
    const matchesRetirementTarget = (metadata: Readonly<Record<string, unknown>>) => {
        if (params.expectedPlainRetirement !== undefined) {
            if (params.expectedPlainRetirement === null) return isUnrecordedPlainRunner(metadata);
            return readRetiredPlainRunnerObservation(metadata) === params.expectedPlainRetirement;
        }
        if (!params.expectedRunner) return true;
        if (metadata.hostPid !== undefined || metadata.hostProcessStartTimeMs !== undefined) {
            return metadata.hostPid === params.expectedRunner.pid
                && (params.expectedRunner.startTimeMs === undefined || metadata.hostProcessStartTimeMs === params.expectedRunner.startTimeMs);
        }
        // Startup may never publish a runner tuple; confirmed exit may already
        // retire it. Neither absence can supersede this Stop. Still require the
        // local runner-end/absent-attachment proof below.
        if (metadata.terminal === undefined || readRetiredPlainRunnerObservation(metadata) !== null) return true;
        const terminal = metadata.terminal;
        return !!terminal && typeof terminal === 'object' && !Array.isArray(terminal)
            && (terminal as Record<string, unknown>).mode === 'plain'
            && (terminal as Record<string, unknown>).controlServiceabilityV1 === undefined;
    };
    // A shared host stays alive for its other Sessions. Its existing per-Session
    // end report settles this runner's custody without lending a sibling's exit.
    const hostedSessionEndReported = await params.expectedRunner?.hostedSessionEndReported;
    assertSessionMetadataMutationCurrentness(params.currentness);
    const currentnessHeaders = params.resolveAuthorizationHeaders?.({ method: 'GET', path: '/v1/account/encryption/currentness' });
    if (params.resolveAuthorizationHeaders && !currentnessHeaders) throw new Error('Terminal retirement Account authorization unavailable');
    // Fetch independent facts under the captured Account together. Opening the
    // tuple awaits admission; the writer rechecks currentness before its CAS.
    const [, rawSession, accountEncryptionCurrentness] = await Promise.all([
        verifySessionMetadataMutationCurrentness(params.currentness),
        fetchSessionByIdCompat({ reason: 'session-control',
            token: params.credentials.token,
            sessionId: params.sessionId,
            ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        }),
        fetchAccountEncryptionCurrentness({ credentials: params.credentials, token: params.credentials.token,
            ...(currentnessHeaders ? { authorizationHeaders: currentnessHeaders } : {}) }),
    ]);
    if (!rawSession || !params.credentials.encryption && resolveSessionStoredContentEncryptionMode(rawSession, false, { credentials: params.credentials }) === 'e2ee') {
        // Callers prove physical retirement before reaching this publication step.
        // A deleted Session has no remaining control projection to clear. An encrypted guest's keys stay on
        // their own devices: this computer can't open the projection, now or later, and the Stop is done.
        await verifySessionMetadataMutationCurrentness(params.currentness);
        return 'retired';
    }
    // Only a person's Stop writes here: the departed runner's own projection isn't worth the waiting message.
    if (params.stoppedAt === undefined && isOldLayoutKeptForWaitingMessage(rawSession)) return 'retired';
    let retiredAttachmentId = params.attachmentId;
    let projectionAlreadyAbsent = false;
    const withStoppedLifecycle = (metadata: Record<string, unknown>) => params.stoppedAt === undefined
        || metadata.lifecycleState === 'stopped' && typeof metadata.lifecycleStateSince === 'number'
            && (params.lifecycleStateReason === undefined || metadata.lifecycleStateReason === params.lifecycleStateReason)
        ? metadata
        : { ...metadata, lifecycleState: 'stopped',
            lifecycleStateSince: metadata.lifecycleState === 'stopped' && typeof metadata.lifecycleStateSince === 'number'
                ? metadata.lifecycleStateSince : params.stoppedAt,
            ...(params.lifecycleStateReason ? { lifecycleStateReason: params.lifecycleStateReason } : {}) };
    const updated = await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        credentials: params.credentials,
        sessionId: params.sessionId,
        rawSession,
        accountEncryptionCurrentness,
        currentness: params.currentness,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        updater: async (metadata) => {
            retiredAttachmentId = params.attachmentId;
            projectionAlreadyAbsent = false;
            if (!matchesRetirementTarget(metadata)) return metadata;
            if (params.verifyStrandedEvidence && !await params.verifyStrandedEvidence(metadata)) {
                throw new Error('terminal_control_serviceability_retirement_runner_or_host_unresolved');
            }
            const runner = params.expectedRunner;
            let nativeWriterStop: ReturnType<typeof buildPlainRunnerNativeWriterStopEvidence>;
            if (runner || params.expectedPlainRetirement !== undefined) {
                const attachment = await readTerminalHostAttachmentState({
                    happyHomeDir: configuration.happyHomeDir, sessionId: params.sessionId,
                });
                if (attachment.status !== 'absent' || runner
                    && !runner.hostedSessionEndReported && await inspectProcessGeneration({
                        pid: runner.pid, processStartTimeMs: runner.startTimeMs,
                    }) !== 'verified_stopped') {
                    throw new Error('terminal_control_serviceability_retirement_runner_or_host_unresolved');
                }
                if (params.stoppedAt !== undefined && runner) nativeWriterStop = buildPlainRunnerNativeWriterStopEvidence({
                    metadata, sessionId: params.sessionId, runner, hostedSessionEndReported,
                });
                // Runner-bound retirement also clears that departed runner's
                // historical host projection. A current descriptor or a newer
                // metadata runner cannot lend authority to this mutation.
                const terminal = metadata.terminal;
                // A mode-only terminal needs a retirement projection when the
                // departed runner owns a recorded native transcript.
                if (!nativeWriterStop && (params.expectedPlainRetirement === null || (terminal && typeof terminal === 'object' && !Array.isArray(terminal)
                    && !('controlServiceabilityV1' in terminal)))) {
                    projectionAlreadyAbsent = true;
                    return withStoppedLifecycle(metadata);
                }
                if (terminal && typeof terminal === 'object' && !Array.isArray(terminal)) {
                    const serviceability = (terminal as Record<string, unknown>).controlServiceabilityV1;
                    if (serviceability && typeof serviceability === 'object' && !Array.isArray(serviceability)) {
                        const attachmentId = (serviceability as Record<string, unknown>).attachmentId;
                        if (typeof attachmentId === 'string' && attachmentId.trim()) retiredAttachmentId = attachmentId;
                    }
                }
            }
            const retired = clearTerminalControlServiceabilityProjection({
                metadata,
                retiredAttachmentId,
                retiredAt: Date.now(),
                terminalMode: params.terminalMode,
                ...(nativeWriterStop ? { nativeWriterStop } : {}),
            });
            const serviceability = retired.terminal && typeof retired.terminal === 'object' && !Array.isArray(retired.terminal)
                ? (retired.terminal as Record<string, unknown>).controlServiceabilityV1 : null;
            // Clearing a stale attachment is a no-op. It cannot authorize a
            // terminal fact about the replacement that now owns the Session.
            return serviceability && typeof serviceability === 'object' && !Array.isArray(serviceability)
                && (serviceability as Record<string, unknown>).attachmentId === retiredAttachmentId
                && (serviceability as Record<string, unknown>).retired === true
                ? withStoppedLifecycle(retired) : retired;
        },
    });
    if (!matchesRetirementTarget(updated.metadata)) return 'superseded';
    if (projectionAlreadyAbsent) return 'retired';
    const terminal = updated.metadata.terminal;
    if (!terminal || typeof terminal !== 'object' || Array.isArray(terminal)) return 'superseded';
    const serviceability = (terminal as Record<string, unknown>).controlServiceabilityV1;
    if (!serviceability || typeof serviceability !== 'object' || Array.isArray(serviceability)) return 'superseded';
    const projection = serviceability as Record<string, unknown>;
    return projection.attachmentId === retiredAttachmentId && projection.retired === true
        ? 'retired'
        : 'superseded';
}

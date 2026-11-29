import type { DaemonExecutionRunEntry} from '@happier-dev/protocol/daemon/executionRuns';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { convertBackendTargetRefV2ToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { Message } from "@happier-dev/session-core/messages";

import { machineExecutionRunsList } from '@/sync/ops/machineExecutionRuns';
import { storage } from '@/sync/domains/state/storage';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { readDisplayMachineIdForSession } from '@/sync/ops/sessionMachineTarget';
import { t } from '@/text';
import { selectSessionViewShellSessionForRouteState } from '@/components/sessions/shell/sessionViewStableSession';

export type ExecutionRunTranscriptFallback = Readonly<{
    run: ExecutionRunPublicState;
    latestToolResult?: unknown;
    message?: Message | null;
}>;

export type ExecutionRunDaemonFallback = Readonly<{
    run: ExecutionRunPublicState;
    daemonProcessLine: string | null;
}>;

function buildDaemonProcessLine(entry: DaemonExecutionRunEntry | null): string | null {
    const processInfo = entry?.process;
    if (!processInfo || typeof processInfo !== 'object') return null;

    const pid = typeof processInfo.pid === 'number' ? processInfo.pid : null;
    const cpu = typeof processInfo.cpu === 'number' ? processInfo.cpu : null;
    const memory = typeof processInfo.memory === 'number' ? processInfo.memory : null;
    const memoryMb = typeof memory === 'number' && Number.isFinite(memory)
        ? Math.round((memory / (1024 * 1024)) * 10) / 10
        : null;
    const parts = [
        typeof pid === 'number' ? t('runs.detail.pid', { pid }) : null,
        typeof cpu === 'number' ? t('runs.detail.cpu', { percent: String(cpu) }) : null,
        typeof memoryMb === 'number' ? t('runs.detail.memory', { megabytes: memoryMb }) : null,
    ].filter((value): value is string => Boolean(value));
    return parts.length > 0 ? parts.join(' · ') : null;
}

function buildExecutionRunPublicStateFromDaemonEntry(params: Readonly<{
    entry: DaemonExecutionRunEntry;
    transcriptFallback?: ExecutionRunTranscriptFallback | null;
}>): ExecutionRunPublicState | null {
    const fallbackRun = params.transcriptFallback?.run ?? null;
    // Marker persistence retains bounded identity/status and resolved display facts.
    // Do not fabricate the run's configuration or resumability from that marker;
    // a matching transcript state remains the canonical source for those fields.
    if (!fallbackRun || fallbackRun.runId !== params.entry.runId) return null;
    const resolvedSelection = params.entry.resolvedSelection ?? fallbackRun.resolvedSelection;

    return {
        runId: params.entry.runId,
        callId: params.entry.callId,
        sidechainId: params.entry.sidechainId,
        intent: params.entry.intent,
        backendTarget: convertBackendTargetRefV2ToV1(params.entry.backendTarget),
        permissionMode: fallbackRun.permissionMode,
        retentionPolicy: fallbackRun.retentionPolicy,
        runClass: fallbackRun.runClass,
        ioMode: fallbackRun.ioMode,
        status: params.entry.status,
        startedAtMs: params.entry.startedAtMs,
        ...(typeof params.entry.finishedAtMs === 'number' ? { finishedAtMs: params.entry.finishedAtMs } : {}),
        ...(fallbackRun.resumeHandle ? { resumeHandle: fallbackRun.resumeHandle } : {}),
        ...(fallbackRun.display ? { display: fallbackRun.display } : {}),
        ...(fallbackRun.transcript ? { transcript: fallbackRun.transcript } : {}),
        ...(fallbackRun.error ? { error: fallbackRun.error } : {}),
        ...(resolvedSelection ? { resolvedSelection } : {}),
    };
}

type DaemonExecutionRunAddress = Readonly<{
    sessionId: string;
    serverId?: string | null;
    runId: string;
    signal?: AbortSignal;
}>;

async function readDaemonExecutionRunEntry(params: DaemonExecutionRunAddress): Promise<DaemonExecutionRunEntry | null> {
    const normalizedSessionId = normalizeSessionId(params.sessionId);
    const explicitServerId = params.serverId?.trim() || null;
    if (!explicitServerId) return null;
    const state = storage.getState();
    const session = selectSessionViewShellSessionForRouteState(
        state,
        normalizedSessionId,
        explicitServerId,
    );
    if (!session) return null;
    const machineId = readDisplayMachineIdForSession({
        sessionId: normalizedSessionId,
        metadata: session?.metadata ?? null,
    }) || null;
    if (!machineId) return null;
    const listed = await machineExecutionRunsList(machineId, { serverId: explicitServerId,
        ...(params.signal ? { signal: params.signal } : {}) });
    if (!listed || listed.ok !== true) return null;

    return listed.runs.find((run) => run.runId === params.runId) ?? null;
}

export async function readDaemonExecutionRunProcessLine(params: DaemonExecutionRunAddress): Promise<string | null> {
    return buildDaemonProcessLine(await readDaemonExecutionRunEntry(params));
}

export async function resolveDaemonExecutionRunFallback(params: DaemonExecutionRunAddress & Readonly<{
    transcriptFallback?: ExecutionRunTranscriptFallback | null;
}>): Promise<ExecutionRunDaemonFallback | null> {
    const match = await readDaemonExecutionRunEntry(params);
    if (!match) return null;

    const run = buildExecutionRunPublicStateFromDaemonEntry({
        entry: match,
        transcriptFallback: params.transcriptFallback ?? null,
    });
    if (!run) return null;

    return {
        run,
        daemonProcessLine: buildDaemonProcessLine(match),
    };
}

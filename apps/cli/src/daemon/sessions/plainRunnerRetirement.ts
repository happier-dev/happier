import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { SessionTerminalMetadataSchema } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { retireSessionRunnerMetadata } from '@/session/metadata/sessionRunnerMetadata';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { clearTerminalControlServiceabilityProjection, type NativeWriterStopEvidence } from '../startup/terminalControlServiceabilityProjection';
import { inspectProcessGeneration } from '../processIdentity';
import type { TrackedSession } from '../types';

export type PlainRunnerStopTarget = Readonly<{
  pid: number;
  startTimeMs?: number;
  hostedSessionEndReported?: Promise<boolean>;
}>;

/** Called inside the exact Stop metadata update after its local retirement check. */
export function buildPlainRunnerNativeWriterStopEvidence(params: Readonly<{
  metadata: Record<string, unknown>;
  sessionId: string;
  runner: PlainRunnerStopTarget;
  hostedSessionEndReported: boolean | undefined;
}>): NativeWriterStopEvidence | undefined {
  const { metadata, runner } = params;
  const { pid, startTimeMs } = runner;
  if (startTimeMs === undefined || metadata.hostPid !== pid || metadata.hostProcessStartTimeMs !== startTimeMs) return undefined;
  if (params.hostedSessionEndReported === false) return undefined;
  const source = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
  if (!source) return undefined;
  const identity = {
    sessionId: params.sessionId,
    agentId: source.agentId,
    address: { machineId: source.machineId, remoteSessionId: source.remoteSessionId, source: source.source },
    pid,
    startedAtMs: startTimeMs,
  };
  return params.hostedSessionEndReported
    ? { nativeWriterSessionEndV1: { kind: 'happier_managed_process_state', ...identity } }
    : { nativeWriterExitV1: identity };
}

/** Startup and older exit writers can leave no runner tuple or control projection. */
export function isUnrecordedPlainRunner(metadata: Readonly<Record<string, unknown>>): boolean {
  if (metadata.hostPid !== undefined || metadata.hostProcessStartTimeMs !== undefined) return false;
  if (metadata.terminal === undefined) return true;
  const terminal = SessionTerminalMetadataSchema.safeParse(metadata.terminal);
  return terminal.success && terminal.data.mode === 'plain' && terminal.data.controlServiceabilityV1 === undefined;
}

/** A retired plain projection is process absence, never an attachment's retirement. */
export function readRetiredPlainRunnerObservation(metadata: Readonly<Record<string, unknown>>): number | null {
  if (metadata.hostPid !== undefined || metadata.hostProcessStartTimeMs !== undefined) return null;
  const terminal = SessionTerminalMetadataSchema.safeParse(metadata.terminal);
  if (!terminal.success || terminal.data.mode !== 'plain') return null;
  const proof = terminal.data.controlServiceabilityV1;
  return proof?.retired === true && proof.attachmentId === undefined && Number.isFinite(proof.observedAt)
    ? proof.observedAt : null;
}

/** Called only by confirmed exit tracking, not a runner's pre-exit startup unwind. */
export async function retireObservedSessionRunnerMetadata(params: Readonly<{
  metadata: Record<string, unknown>;
  expectedRunner: Readonly<{ pid: number; startTimeMs: number }>;
  trackedSession: TrackedSession;
  sessionId: string;
  happyHomeDir: string;
}>): Promise<Record<string, unknown>> {
  const retired = retireSessionRunnerMetadata(params.metadata, params.expectedRunner);
  if (retired === params.metadata) return retired;
  const tracked = params.trackedSession;
  if (typeof tracked.tmuxSessionId === 'string'
    || tracked.hostedTerminal?.mode !== undefined && tracked.hostedTerminal.mode !== 'plain'
    || tracked.spawnOptions?.terminal?.mode !== undefined && tracked.spawnOptions.terminal.mode !== 'plain') return retired;
  const terminal = SessionTerminalMetadataSchema.safeParse(params.metadata.terminal);
  if (params.metadata.terminal !== undefined && (!terminal.success || terminal.data.mode !== 'plain')) return retired;
  if (await inspectProcessGeneration({
    pid: params.expectedRunner.pid, processStartTimeMs: params.expectedRunner.startTimeMs,
  }) !== 'verified_stopped') return retired;
  const attachment = await readTerminalHostAttachmentState({
    happyHomeDir: params.happyHomeDir, sessionId: params.sessionId,
  });
  if (attachment.status !== 'absent') return retired;
  // Keep the existing process-tuple retirement contract. Its durable plain
  // absence projection lets a later Stop prove topology without reviving a PID.
  return clearTerminalControlServiceabilityProjection({ metadata: retired,
    retiredAt: Date.now(), terminalMode: 'plain' });
}

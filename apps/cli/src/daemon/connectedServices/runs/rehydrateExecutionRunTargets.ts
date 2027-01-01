import { ExecutionRunConnectedServicesCleanupReceiptV1Schema, ExecutionRunConnectedServicesLaunchV1Schema, isPersistedExecutionRunConnectedServicesLaunchIdentityExact, normalizePersistedExecutionRunConnectedServicesLaunchV1 } from '@happier-dev/protocol/daemon/executionRuns';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { isCatalogAgentId } from '@/agent/catalog/resolution';
import { logger } from '@/ui/logger';

import { sanitizeConnectedServiceDiagnosticError } from '../runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import type { ExecutionRunConnectedServicesBridge } from './executionRunMaterialization';

type CandidateMarker = Readonly<{
  runId: string;
  happySessionId: string | null;
  pid: number;
  status: unknown;
  finishedAtMs?: unknown;
  executionRunConnectedServicesLaunchV1?: unknown;
  executionRunConnectedServicesCleanupReceiptV1?: unknown;
}>;

/**
 * Re-attests one still-running current-writer run over the existing scoped
 * runner/daemon channel. The public marker remains cleanup-only: its receipt
 * can only join the runner-carried registration to the exact running
 * run/activation/Agent. Only terminal cleanup can consume the recorded root.
 */
export async function reattestRunningExecutionRunConnectedServices(input: Readonly<{
  markers: readonly CandidateMarker[] | (() => Promise<readonly CandidateMarker[]>);
  runId: string;
  runnerPid: number;
  registration: unknown;
  proveRunnerLive: (marker: CandidateMarker) => boolean | Promise<boolean>;
  adopt: ExecutionRunConnectedServicesBridge['adoptLiveMaterialization'];
}>): Promise<boolean> {
  const parsedRegistration =
    ExecutionRunConnectedServicesLaunchV1Schema.safeParse(input.registration);
  if (!parsedRegistration.success) return false;
  const registration = parsedRegistration.data;
  if (
    !registration.activationId
    || registration.runKey !== input.runId
    || registration.materializationKey !== input.runId
  ) {
    return false;
  }
  const markers = typeof input.markers === 'function'
    ? await input.markers()
    : input.markers;
  const matches = markers.filter((marker) => marker.runId === input.runId);
  if (matches.length !== 1) return false;
  const marker = matches[0]!;
  if (
    marker.pid !== input.runnerPid
    || marker.happySessionId === null
    || marker.status !== 'running'
    || typeof marker.finishedAtMs === 'number'
  ) {
    return false;
  }
  const parsedReceipt =
    createStoredReadSchema(ExecutionRunConnectedServicesCleanupReceiptV1Schema).safeParse(
      marker.executionRunConnectedServicesCleanupReceiptV1,
    );
  if (
    !parsedReceipt.success
    || parsedReceipt.data.runKey !== registration.runKey
    || parsedReceipt.data.activationId !== registration.activationId
    || parsedReceipt.data.agentId !== registration.agentId
    || !(await input.proveRunnerLive(marker))
  ) {
    return false;
  }
  return await input.adopt({
    runId: input.runId,
    runnerPid: input.runnerPid,
    sessionId: marker.happySessionId,
    persistedLaunch: registration,
  });
}

/** Completes a terminal receipt after startup or a newly observed host loss. */
export async function cleanupTerminalExecutionRunMaterialization(input: Readonly<{
  marker: CandidateMarker;
  cleanupTerminal?: ExecutionRunConnectedServicesBridge['cleanupTerminalMaterialization'];
  clearTerminalCleanupReceipt?: (runId: string) => Promise<void>;
}>): Promise<void> {
  const { marker, cleanupTerminal, clearTerminalCleanupReceipt } = input;
  const receipt = marker.executionRunConnectedServicesCleanupReceiptV1;
  if (!receipt || !cleanupTerminal) return;
  const materializedRoot = normalizePersistedExecutionRunConnectedServicesLaunchV1(
    marker.executionRunConnectedServicesLaunchV1,
  )?.registration.materializedRoot;
  try {
    const cleaned = await cleanupTerminal({
      runId: marker.runId,
      runnerPid: marker.pid,
      sessionId: marker.happySessionId,
      receipt,
      ...(materializedRoot ? { materializedRoot } : {}),
    });
    if (cleaned) await clearTerminalCleanupReceipt?.(marker.runId);
  } catch (error) {
    logger.warn('[DAEMON RUN] Terminal materialization cleanup did not complete', {
      runId: marker.runId,
      error: sanitizeConnectedServiceDiagnosticError(error),
    });
  }
}

/**
 * Rebuilds daemon-local run distribution and cleanup ownership only after runner liveness is
 * independently proven. Persisted marker data never grants authority to launch, resume, replay,
 * send, or drain work.
 */
export async function rehydrateLiveExecutionRunTargets(input: Readonly<{
  markers: readonly CandidateMarker[] | (() => Promise<readonly CandidateMarker[]>);
  proveRunnerLive: (marker: CandidateMarker) => boolean | Promise<boolean>;
  adopt: ExecutionRunConnectedServicesBridge['adoptLiveMaterialization'];
  cleanupTerminal?: ExecutionRunConnectedServicesBridge['cleanupTerminalMaterialization'];
  clearTerminalCleanupReceipt?: (runId: string) => Promise<void>;
}>): Promise<Readonly<{ registeredRunIds: string[]; inactiveRunIds: string[] }>> {
  const markers = typeof input.markers === 'function' ? await input.markers() : input.markers;
  const candidates = markers.map((marker) => ({
    marker,
    normalized: normalizePersistedExecutionRunConnectedServicesLaunchV1(
      marker.executionRunConnectedServicesLaunchV1,
    ),
  }));
  const runKeyCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (!candidate.normalized) continue;
    const runKey = candidate.normalized.registration.runKey;
    runKeyCounts.set(runKey, (runKeyCounts.get(runKey) ?? 0) + 1);
  }

  const outcomes = await Promise.all(candidates.map(async (candidate): Promise<{ kind: 'registered' | 'inactive'; runId: string }> => {
    const { marker, normalized } = candidate;
    const isRunning = marker.status === 'running' && typeof marker.finishedAtMs !== 'number';
    if (!isRunning) {
      await cleanupTerminalExecutionRunMaterialization({
        marker,
        cleanupTerminal: input.cleanupTerminal,
        clearTerminalCleanupReceipt: input.clearTerminalCleanupReceipt,
      });
      return { kind: 'inactive', runId: marker.runId };
    }
    // A detached running marker cannot re-create the lost daemon owner.
    // Terminal cleanup above has no execution authority and also serves it.
    if (marker.happySessionId === null) {
      return { kind: 'inactive', runId: marker.runId };
    }
    const registration = normalized?.registration;
    const isExact = Boolean(
      registration
      && normalized
      && isPersistedExecutionRunConnectedServicesLaunchIdentityExact({
        markerRunId: marker.runId,
        normalized,
      })
      && registration.materializationKey === registration.runKey
      && isCatalogAgentId(registration.agentId)
      && runKeyCounts.get(registration.runKey) === 1,
    );
    if (!isExact || !(await input.proveRunnerLive(marker))) {
      return { kind: 'inactive', runId: marker.runId };
    }
    if (
      !registration
      || !normalized
      || !(await input.adopt({
        runId: marker.runId,
        runnerPid: marker.pid,
        sessionId: marker.happySessionId,
        persistedLaunch: marker.executionRunConnectedServicesLaunchV1,
      }))
    ) {
      return { kind: 'inactive', runId: marker.runId };
    }
    return { kind: 'registered', runId: marker.runId };
  }));
  const registeredRunIds: string[] = [];
  const inactiveRunIds: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.kind === 'registered') registeredRunIds.push(outcome.runId);
    else inactiveRunIds.push(outcome.runId);
  }
  return { registeredRunIds, inactiveRunIds };
}

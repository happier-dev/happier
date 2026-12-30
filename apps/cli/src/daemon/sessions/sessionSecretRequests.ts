import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ExecFileTerminationError } from '@happier-dev/cli-common/process';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { projectUnexpectedActionFailureV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';

import type { ApiMachineClient } from '@/api/apiMachine';
import { authorizeResolvedProjectExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { logger } from '@/ui/logger';
import { registerLocalSessionTranscriptSecrets } from '@/session/transport/rpc/localSessionRpcChannel';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { configuration } from '@/configuration';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import type { PreparedRequesterNativeIdentity } from '../agentIsolation/prepareNativeOperation';
import { deriveAgentIsolationMemberIdentity } from '../agentIsolation/provisioning';
import { readHostAgentIsolationLaunchBinary } from '../agentIsolation/agentIsolationLaunchPolicy';
import { runMemberAgentEffect } from '../agentIsolation/runMemberNativeOperation';
import { findTrackedSessionByHappySessionId } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { registerSessionSpawnResourceCleanup, type SpawnResourceCleanupByKey } from './cleanupSessionResources';
import { isCurrentTrackedSession, type ReadonlyTrackedSessionMap } from './sessionTrackingKey';
import { executeSessionSecretFileOperation, type SessionSecretFileOperation } from './sessionSecretFile';
import type { StoredSessionCommandSecretCustody } from '../sessionRegistry';
import type { TrackedSession } from '../types';

type MemberIdentity = Extract<PreparedRequesterNativeIdentity, { kind: 'member' }>;
type StoredMemberCustody = Extract<StoredSessionCommandSecretCustody, { kind: 'member' }>;
/** The Session marker keeps this without `native`, which only the daemon that prepared the member's launch has. */
export type SessionCommandSecretCustody = Exclude<StoredSessionCommandSecretCustody, StoredMemberCustody>
  | StoredMemberCustody & Readonly<{ native?: MemberIdentity }>;

const localStateRoot = () => join(configuration.activeServerDir, 'session-command-secrets');
const SESSION_FOLDER_PREFIX = 'session-secret-';
/** One folder per Session, so that a later daemon can tell whose files these are. */
const sessionFolderName = (sessionId: string) => `${SESSION_FOLDER_PREFIX}${encodeURIComponent(sessionId)}`;

/**
 * Projects the admitted OS placement. A guest whose Agent runs as the daemon's own user is served like the owner;
 * the separate Agent user can't read a file of this daemon, so it isn't served.
 */
export function projectSessionCommandSecretCustody(input: Readonly<{
  accountId: string | null | undefined;
  daemonAccountId: string | null | undefined;
  native?: PreparedRequesterNativeIdentity;
  nativeStateRoot?: string;
}>): SessionCommandSecretCustody | undefined {
  const { accountId, native, nativeStateRoot } = input;
  if (!accountId) return undefined;
  if (native?.kind === 'member' && nativeStateRoot && native.requesterIdentity.requester.accountId === accountId
    && isCanonicalAbsolutePathInsideRoot(native.identity.home, nativeStateRoot)) {
    return { kind: 'member', accountId, stateRoot: nativeStateRoot, requesterIdentity: native.requesterIdentity, native };
  }
  if (!native && input.daemonAccountId) {
    return { kind: 'local', accountId, stateRoot: localStateRoot() };
  }
  return undefined;
}

type PrepareNativeOperation = ApiMachineClient['prepareNativeOperation'];
type ResolveTarget = NonNullable<ActionExecutorDeps['resolveSessionSecretRequestTarget']>;
const targetUnavailable: ActionExecuteFailure = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
const cancelled: ActionExecuteFailure = { ok: false, errorCode: 'cancelled', error: 'cancelled' };
const NativeResult = z.strictObject({ ok: z.boolean() });

async function executeMemberSecretFileOperation(input: Readonly<{
  prepareNativeOperation: PrepareNativeOperation;
  custody: Extract<SessionCommandSecretCustody, { kind: 'member' }>;
  operation: SessionSecretFileOperation;
  signal: AbortSignal;
}>): Promise<void> {
  const { requesterIdentity, native: preparedIdentity } = input.custody;
  const environment = buildMemberAgentInstallEnvironment(deriveAgentIsolationMemberIdentity(requesterIdentity).home);
  const material = { materializationKey: randomUUID(), environment, selectedMaterials: [] };
  const native = await input.prepareNativeOperation({ requesterIdentity,
    ...(preparedIdentity ? { preparedIdentity } : {}),
    allowMemberPreparation: false, signal: input.signal, readMaterial: () => material });
  let nativeProcessSettled = true;
  try {
    const command = readHostAgentIsolationLaunchBinary(native.agentIsolation);
    if (!command) throw new Error('Session command secret native execution unavailable');
    const launch = await authorizeResolvedProjectExecLaunchForHost({
      launch: { command, args: ['filesystem-effect'], cwd: native.workingDirectory, env: environment },
      agentIsolation: native.agentIsolation, requesterIdentity, agentLaunchKind: 'exec', signal: input.signal,
      assertCurrent: () => input.signal.throwIfAborted(),
    });
    const result = await runMemberAgentEffect({ launch, signal: input.signal, request: input.operation,
      readRecord: record => NativeResult.parse(record) });
    if (!result.ok) throw new Error('Session command secret file operation failed');
  } catch (error) {
    if (error instanceof ExecFileTerminationError) nativeProcessSettled = false;
    throw error;
  } finally {
    if (nativeProcessSettled) {
      await native.dispose().catch(() => logger.warnLocalFile('[SESSION SECRET] Native operation cleanup was unconfirmed'));
    }
  }
}

async function executeSecretFileOperation(input: Readonly<{
  custody: SessionCommandSecretCustody;
  prepareNativeOperation: PrepareNativeOperation | undefined;
  operation: SessionSecretFileOperation;
  signal?: AbortSignal;
}>): Promise<void> {
  const { custody, prepareNativeOperation, operation, signal = new AbortController().signal } = input;
  if (custody.kind === 'local') return await executeSessionSecretFileOperation(operation);
  if (!prepareNativeOperation) throw new Error('Session command secret native execution unavailable');
  await executeMemberSecretFileOperation({ prepareNativeOperation, custody, operation, signal });
}

export function removeSessionCommandSecretFiles(input: Readonly<{
  custody: SessionCommandSecretCustody; sessionId: string; prepareNativeOperation?: PrepareNativeOperation;
}>): Promise<void> {
  return executeSecretFileOperation({ custody: input.custody, prepareNativeOperation: input.prepareNativeOperation,
    operation: { kind: 'session_secret_file', operation: 'remove', path: join(input.custody.stateRoot, sessionFolderName(input.sessionId)) },
  }).catch(() => logger.warnLocalFile('[SESSION SECRET] Session file cleanup was unconfirmed'));
}

/**
 * Takes over the secret files an earlier daemon wrote. A running Session's go when it ends, like those this daemon
 * writes; those of a Session that ended while no daemon ran go now, unless it isn't certain what still runs.
 */
export async function adoptSessionSecretFiles(input: Readonly<{
  trackedSessions: ReadonlyTrackedSessionMap;
  cleanup: SpawnResourceCleanupByKey;
  inventoryReliable: boolean;
  prepareNativeOperation?: PrepareNativeOperation;
}>): Promise<void> {
  const running = new Set<string>();
  for (const tracked of input.trackedSessions.values()) {
    const { commandSecretCustody: custody, happySessionId: sessionId } = tracked;
    if (!sessionId) continue;
    running.add(sessionFolderName(sessionId));
    if (!custody) continue;
    registerSessionSpawnResourceCleanup({ trackingKey: tracked.trackingKey, spawnResourceCleanupByKey: input.cleanup,
      isCurrentOwner: () => isCurrentTrackedSession(input.trackedSessions, tracked), label: 'earlier command secrets',
      // Not known to have files, so a failure here must not hold up the Session's end.
      cleanup: () => removeSessionCommandSecretFiles({ custody, sessionId, prepareNativeOperation: input.prepareNativeOperation }) });
  }
  if (!input.inventoryReliable) return;
  const root = localStateRoot();
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') logger.warnLocalFile('[SESSION SECRET] Files of ended Sessions could not be listed');
    return [];
  });
  await Promise.all(entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith(SESSION_FOLDER_PREFIX) && !running.has(entry.name))
    .map(entry => executeSessionSecretFileOperation({ kind: 'session_secret_file', operation: 'remove', path: join(root, entry.name) })
      .catch(() => logger.warnLocalFile('[SESSION SECRET] Session file cleanup was unconfirmed'))));
}

export function createSessionSecretRequestTargetResolver(input: Readonly<{
  trackedSessions: ReadonlyTrackedSessionMap;
  cleanup: SpawnResourceCleanupByKey;
  machineId(): string | null;
  daemonAccountId: string | null;
  isQuiescing(): boolean;
  prepareNativeOperation?: PrepareNativeOperation;
  registerTranscriptSecrets?: typeof registerLocalSessionTranscriptSecrets;
}>): ResolveTarget {
  const registerTranscriptSecrets = input.registerTranscriptSecrets ?? registerLocalSessionTranscriptSecrets;
  const pendingApprovals = new WeakMap<TrackedSession, Map<string, () => Promise<void>>>();
  const coordinator = getSharedBlockingApprovalCoordinator();
  return ({ sessionId, accountId }) => {
    const tracked = findTrackedSessionByHappySessionId(input.trackedSessions.values(), sessionId);
    const custody = tracked?.commandSecretCustody;
    const machineId = input.machineId();
    if (!machineId || !tracked || !custody || custody.accountId !== accountId) return null;
    const prepareNativeOperation = input.prepareNativeOperation;
    if (custody.kind === 'member' && !prepareNativeOperation) return null;
    const isCurrent = () => !input.isQuiescing() && input.machineId() === machineId && tracked.stopRequestedAtMs === undefined
      && !tracked.spawnStartupReadinessFailure && !tracked.reportMarkerCustody?.retiring
      && tracked.commandSecretCustody === custody && isCurrentTrackedSession(input.trackedSessions, tracked);
    if (!isCurrent()) return null;
    return { machineId, instanceKey: tracked.trackingKey,
      ...(custody.kind === 'local' && accountId !== input.daemonAccountId ? { sharedComputerUser: true as const } : {}),
      async onUnavailable({ artifactId, request }, notify) {
      if (!isCurrent()) {
        await notify();
        return false;
      }
      let pending = pendingApprovals.get(tracked);
      if (!pending) {
        const asks = new Map<string, () => Promise<void>>();
        const registered = registerSessionSpawnResourceCleanup({ trackingKey: tracked.trackingKey,
          spawnResourceCleanupByKey: input.cleanup, isCurrentOwner: isCurrent, label: 'command secret approval',
          cleanup: async () => {
            if (tracked.commandSecretCustody === custody) delete tracked.commandSecretCustody;
            pendingApprovals.delete(tracked);
            await Promise.all([...asks.values()].map(retire => retire()));
          },
        });
        if (!registered) {
          await notify();
          return false;
        }
        pending = asks;
        pendingApprovals.set(tracked, pending);
      }
      const asks = pending;
      if (asks.has(artifactId)) return true;
      const forget = () => {
        asks.delete(artifactId);
        changes.dispose();
      };
      const changes = coordinator.subscribeApprovalChanges(change => {
        if (!change.invalidateOnly && change.artifactId === artifactId && change.request.v === 2 && change.request.status !== 'open'
          && decideApprovalRequestTransition(request, change.request).ok) forget();
      });
      asks.set(artifactId, async () => { forget(); await notify(); });
      return true;
    }, async deliver({ variable, value, signal }) {
      if (!isCurrent()) return targetUnavailable;
      if (signal?.aborted) return cancelled;
      try {
        // The channel is local-only, proves the daemon peer and binds to this Session's transcript writer.
        await registerTranscriptSecrets({ sessionId, values: [value], expectedHostPid: tracked.sessionRunnerPid ?? tracked.pid, signal });
      } catch { return signal?.aborted ? cancelled : targetUnavailable; }
      if (signal?.aborted) return cancelled;

      const folder = join(custody.stateRoot, sessionFolderName(sessionId));
      const path = join(folder, randomUUID());
      const execute = (operation: SessionSecretFileOperation, operationSignal?: AbortSignal) =>
        executeSecretFileOperation({ custody, prepareNativeOperation, operation, signal: operationSignal });
      let write: Promise<void> | undefined;
      let removal: Promise<void> | undefined;
      const remove = (target: string) => removal ??= (async () => {
        if (!write) return;
        await write.catch(() => undefined);
        await execute({ kind: 'session_secret_file', operation: 'remove', path: target });
      })().catch(error => { removal = undefined; throw error; });
      const release = registerSessionSpawnResourceCleanup({ trackingKey: tracked.trackingKey,
        spawnResourceCleanupByKey: input.cleanup, isCurrentOwner: isCurrent, label: 'command secret', cleanup: () => remove(folder) });
      if (!release) return targetUnavailable;
      write = execute({ kind: 'session_secret_file', operation: 'write', path, value }, signal);
      let failure: ActionExecuteFailure;
      try {
        await write;
        if (!signal?.aborted && isCurrent()) return { ok: true, result: { kind: 'delivered', locator: path, variable } };
        failure = signal?.aborted ? cancelled : targetUnavailable;
      } catch {
        failure = signal?.aborted ? cancelled : projectUnexpectedActionFailureV1(true);
      }
      try { await remove(path); release(); }
      catch { logger.warnLocalFile('[SESSION SECRET] Session file cleanup was unconfirmed'); }
      return failure;
    } };
  };
}

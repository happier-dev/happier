import { randomUUID } from 'node:crypto';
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
    return { kind: 'local', accountId, stateRoot: join(configuration.activeServerDir, 'session-command-secrets') };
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

      const path = join(custody.stateRoot, `session-secret-${randomUUID()}`);
      const execute = async (operation: SessionSecretFileOperation, operationSignal = new AbortController().signal) => {
        if (custody.kind === 'member' && prepareNativeOperation) {
          await executeMemberSecretFileOperation({ prepareNativeOperation, custody, operation, signal: operationSignal });
        } else {
          await executeSessionSecretFileOperation(operation);
        }
      };
      let write: Promise<void> | undefined;
      let removal: Promise<void> | undefined;
      const remove = () => removal ??= (async () => {
        if (!write) return;
        await write.catch(() => undefined);
        await execute({ kind: 'session_secret_file', operation: 'remove', path });
      })().catch(error => { removal = undefined; throw error; });
      const release = registerSessionSpawnResourceCleanup({ trackingKey: tracked.trackingKey,
        spawnResourceCleanupByKey: input.cleanup, isCurrentOwner: isCurrent, label: 'command secret', cleanup: remove });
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
      try { await remove(); release(); }
      catch { logger.warnLocalFile('[SESSION SECRET] Session file cleanup was unconfirmed'); }
      return failure;
    } };
  };
}

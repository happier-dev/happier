import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionHandoffPrepareTargetResumeResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { registerMachineSessionHandoffRpcHandlers } from './handlers';

it.each(['unavailable', 'cancelled', 'unexpected'] as const)(
  'settles a restarted managed Prepare before a worker can start (%s)', async mode => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-resume-placement-'));
    const handoffId = 'interrupted-handoff';
    const jobId = `prepare_${handoffId}`;
    const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const placementEntered = Promise.withResolvers<void>();
    const finishPlacement = Promise.withResolvers<void>();
    const acquirePayloadTransport = vi.fn(async () => { throw new Error('Prepare worker must not reach peer transport'); });
    try {
      // The persisted record is the last write of the previous daemon before it stopped.
      await store.write({ jobId, handoffId, createdAtMs: 1, updatedAtMs: 1,
        status: { handoffId, jobId, status: 'pending', phase: 'staging_target', recoveryActions: [] },
        prepareTargetRequest: { handoffId, operationId: 'original-operation', sessionId: 'moving-session',
          sourceMachineId: 'source', targetMachineId: 'target', targetPath: join(activeServerDir, 'old-root'),
          targetDirectory: { kind: 'managed' }, sourceSessionStorageMode: 'persisted',
          negotiatedTransportStrategy: 'direct_peer', endpointCandidates: [] } });
      const interrupted = await store.hydrateInterrupted(jobId, 2);
      if (interrupted?.schemaVersion !== 2) throw new Error('Prepare job did not recover');

      const rpc = new RpcHandlerManager({ scopePrefix: 'target', localMachineId: 'target', encryptionMode: 'plain', logger: () => {} });
      registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: rpc, localMachineId: 'target',
        runtimeConfig: { activeServerDir }, acquirePayloadTransport,
        // The native placement system boundary is no longer available on this daemon.
        prepareManagedDirectoryPlacement: async () => {
          placementEntered.resolve();
          await finishPlacement.promise;
          if (mode === 'unexpected') throw new Error('Native setup interrupted');
          throw Object.assign(new Error('Workspace placement unavailable'), { code: 'agent_isolation_unavailable' });
        } });
      const accepted = SessionHandoffPrepareTargetResumeResponseSchema.parse(await rpc.invokeLocal(
        RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3,
        { handoffId, jobId, expectedRevision: interrupted.transitionRevision, attemptId: 'resume-once' },
      ));
      expect(accepted).toMatchObject({ ok: true, handoffId, jobId, status: { status: 'pending' } });
      if (!accepted.ok) throw new Error('Resume did not accept the recovered job');
      await placementEntered.promise;
      if (mode === 'cancelled') {
        await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3, { handoffId, reason: 'Close this move' }))
          .resolves.toMatchObject({ status: { status: 'aborted' } });
      }
      const observe = rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3,
        { handoffId, observe: { after: accepted.status } }, { signal: AbortSignal.timeout(1000) });
      finishPlacement.resolve();
      const errorCode = mode === 'cancelled' ? 'aborted' : mode === 'unexpected' ? 'failed' : 'agent_isolation_unavailable';
      await expect(observe).resolves.toMatchObject({ ok: false, errorCode });
      expect(await store.read(jobId)).toMatchObject({ jobId, prepareRecovery: { status: 'attempted', attemptId: 'resume-once' },
        status: { status: mode === 'cancelled' ? 'aborted' : 'failed' } });
      expect(acquirePayloadTransport).not.toHaveBeenCalled();
    } finally {
      finishPlacement.resolve();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  },
);

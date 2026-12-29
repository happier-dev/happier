import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePrepareTargetJobPath } from '@/session/handoff/prepare/jobMutation';
import { createSessionHandoffPrepareTargetJobStore, recoverSessionHandoffPrepareTargetJobsAfterRestart } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { buildPrepareJobId, buildSourceExportOnlyPrepareJobId, readPersistedPrepareJob, isTerminalHandoffStatus } from './prepareTargetState';
import { describe, expect, it, vi } from 'vitest';

import { SessionHandoffPrepareTargetResultGetResponseSchema } from '@happier-dev/protocol';

import { createSessionHandoffPrepareTargetResultGetActionHandler } from './prepareTargetResultGet';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

describe('prepareTargetResultGet typed native-import failures', () => {
  it.each([
    { publicationKey: 'providerBundleTransferPublication', storedStatus: 'in_progress',
      expected: { ok: false, errorCode: 'handoff_transfer_started_before_update' } },
    { publicationKey: 'providerBundleTransferPublication', storedStatus: 'awaiting_recovery',
      expected: { ok: false, errorCode: 'handoff_transfer_started_before_update' } },
    { publicationKey: 'agentBundleTransferPublication', storedStatus: 'in_progress',
      expected: { status: { status: 'awaiting_user_resume' } } },
    { publicationKey: 'agentBundleTransferPublication', storedStatus: 'awaiting_recovery',
      expected: { ok: false, errorCode: 'awaiting_recovery' } },
  ] as const)('projects a stored $publicationKey ($storedStatus) after restart', async ({ publicationKey, storedStatus, expected }) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-result-upgrade-'));
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    try {
      const handoffId = 'handoff-interrupted';
      const jobId = buildPrepareJobId(handoffId);
      const jobPath = resolvePrepareTargetJobPath(activeServerDir, jobId);
      await mkdir(join(activeServerDir, 'session-handoff', 'prepare-target-jobs'), { recursive: true });
      // Released cli-v0.2.28 V1 prepare journal, with the current publication key as the control.
      await writeFile(jobPath, JSON.stringify({
        schemaVersion: 1, handoffId, jobId, createdAtMs: 1, updatedAtMs: 1,
        ...(storedStatus === 'awaiting_recovery' ? { failedAtMs: 1, lastErrorMessage: 'Transfer interrupted' } : {}),
        status: {
          handoffId, jobId, status: storedStatus, phase: 'staging_target', recoveryActions: [],
          transportStrategy: 'server_routed_stream',
          progress: {
            updatedAtMs: 1, checkpoint: 'import_session',
            planned: { totalBytes: 4 }, transferred: { bytes: 0 }, applied: {}, remaining: {},
            current: { phaseDetail: 'transferring_session' }, resumable: false,
          },
        },
        prepareTargetRequest: {
          handoffId, sourceMachineId: 'source', targetMachineId: 'target',
          negotiatedTransportStrategy: 'server_routed_stream', sourceSessionStorageMode: 'persisted',
          targetPath: '/target', endpointCandidates: [],
          handoffMetadataV2: { [publicationKey]: {
            transferId: `session-handoff:${handoffId}:provider-bundle-file`, sizeBytes: 4, manifestHash: `sha256:${'1'.repeat(64)}`,
          } },
        },
      }));
      await recoverSessionHandoffPrepareTargetJobsAfterRestart({ activeServerDir, nowMs: 2 });
      const handler = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore, readPersistedPrepareJob,
        isTerminalHandoffStatus, invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }) });
      const result = await handler({ handoffId, observe: {} }, { signal: new AbortController().signal });
      expect(result).toMatchObject(expected);
      if (publicationKey === 'providerBundleTransferPublication') {
        expect(result).toMatchObject({ error: expect.stringContaining('Start it again from the original Session') });
      }
      expect(SessionHandoffPrepareTargetResultGetResponseSchema.safeParse(result).success).toBe(true);
    } finally { await rm(activeServerDir, { recursive: true, force: true }); }
  });

  it('delivers the next target change and terminal refusal from the prepare job writer', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-result-observation-'));
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const controller = new AbortController();
    try {
      const handoffId = 'handoff-observation';
      const jobId = buildPrepareJobId(handoffId);
      const status = { handoffId, jobId, status: 'in_progress' as const,
        phase: 'preparing' as const, recoveryActions: [] };
      const record = { jobId, handoffId, createdAtMs: 1, updatedAtMs: 1, status };
      await prepareJobStore.write(record);
      const sourceJobId = buildSourceExportOnlyPrepareJobId(handoffId);
      await prepareJobStore.write({ ...record, jobId: sourceJobId, updatedAtMs: 4, status: { ...status, jobId: sourceJobId } });
      for (const otherHandoffId of ['other-handoff', 'another-handoff']) {
        const otherJobId = buildPrepareJobId(otherHandoffId);
        await prepareJobStore.write({
          ...record, handoffId: otherHandoffId, jobId: otherJobId,
          status: { ...status, handoffId: otherHandoffId, jobId: otherJobId },
        });
      }
      vi.mocked(readFile).mockClear();
      const handler = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore, readPersistedPrepareJob,
        isTerminalHandoffStatus, invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }) });
      const observe = (after: unknown) => handler({ handoffId, observe: { after } }, { signal: controller.signal });
      const firstChange = observe(status);
      const staging = { ...status, phase: 'staging_target' as const };
      await prepareJobStore.write({ ...record, updatedAtMs: 2, status: staging });
      expect(await firstChange).toEqual({ handoffId, status: staging });
      const unrelatedReads = vi.mocked(readFile).mock.calls.filter(([path]) =>
        /prepare-target-jobs[/\\][^/\\]+\.json$/.test(String(path))
        && !String(path).endsWith(`/${jobId}.json`)
        && !String(path).endsWith(`\\${jobId}.json`));
      expect(unrelatedReads).toHaveLength(0);
      const completion = observe(staging);
      await prepareJobStore.write({ ...record, updatedAtMs: 3,
        status: { ...staging, status: 'failed', failure: { code: 'target_identity_conflict' } },
        lastErrorCode: 'target_identity_conflict', lastErrorMessage: 'Target identity changed' });
      expect(await completion).toMatchObject({ ok: false, errorCode: 'target_identity_conflict', error: 'Target identity changed' });
    } finally {
      controller.abort();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('keeps waiting for a user-resumable job and withdraws the observation on cancellation', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-result-observation-'));
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const controller = new AbortController();
    try {
      const handoffId = 'handoff-resumable';
      const status = { handoffId, jobId: 'prepare_handoff_resumable', status: 'awaiting_user_resume' as const,
        phase: 'preparing' as const, recoveryActions: [] };
      await prepareJobStore.write({ jobId: status.jobId, handoffId, createdAtMs: 1, updatedAtMs: 1, status });
      const handler = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore, readPersistedPrepareJob,
        isTerminalHandoffStatus, invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }) });
      await expect(handler({ handoffId, observe: {} }, { signal: controller.signal })).resolves.toEqual({ handoffId, status });
      const observation = handler({ handoffId, observe: { after: status } }, { signal: controller.signal });
      const reason = new Error('Requester withdrew the handoff');
      controller.abort(reason);
      await expect(observation).rejects.toBe(reason);
    } finally {
      controller.abort();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('returns closed diagnostics from the durable target job (lastErrorCode=%s)', async (lastErrorCode) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'handoff-result-diagnostics-'));
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const diagnostics = [{ code: 'not_directory' as const, details: { pathKind: 'session_dir' as const } }];
    try {
      await prepareJobStore.write({ jobId: 'prepare_handoff', handoffId: 'handoff', createdAtMs: 1, updatedAtMs: 2,
        ...(lastErrorCode ? { lastErrorCode: 'target_identity_conflict' } : {}), diagnostics,
        status: { jobId: 'prepare_handoff', handoffId: 'handoff', status: 'reconciliation_required',
          phase: 'staging_target', recoveryActions: [], failure: { code: 'target_identity_conflict' } } });
      const handler = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore, readPersistedPrepareJob,
        isTerminalHandoffStatus, invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }) });
      const result = await handler({ handoffId: 'handoff' });
      expect(result).toMatchObject({ ok: false, errorCode: 'target_identity_conflict', details: { diagnostics } });
      expect(SessionHandoffPrepareTargetResultGetResponseSchema.parse(result)).toHaveProperty('details', { diagnostics });
    } finally { await rm(activeServerDir, { recursive: true, force: true }); }
  });

  it.each([
    ['target_identity_conflict', 'reconciliation_required'],
    ['agent_version_unsupported', 'failed'],
  ] as const)('returns durable failure %s without continuing native work', async (code, statusCode) => {
    const persistedJob = {
      schemaVersion: 1 as const,
      jobId: `prepare_${code}`,
      handoffId: `handoff_${code}`,
      createdAtMs: 1,
      updatedAtMs: 2,
      failedAtMs: 2,
      lastErrorMessage: 'Safe native import failure',
      status: {
        handoffId: `handoff_${code}`,
        jobId: `prepare_${code}`,
        status: statusCode,
        phase: 'staging_target' as const,
        recoveryActions: [],
        failure: { code },
      },
    };
    const handler = createSessionHandoffPrepareTargetResultGetActionHandler({
      prepareJobStore: {} as never,
      readPersistedPrepareJob: vi.fn(async () => persistedJob),
      isTerminalHandoffStatus: () => true,
      invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }),
    });

    await expect(handler({ handoffId: persistedJob.handoffId })).resolves.toEqual({
      ok: false,
      errorCode: code,
      error: 'Safe native import failure',
    });
  });

  it.each([
    ['not_found', null, false],
    ['awaiting_recovery', {
      schemaVersion: 1 as const,
      jobId: 'prepare_awaiting_recovery',
      handoffId: 'handoff_awaiting_recovery',
      createdAtMs: 1,
      updatedAtMs: 2,
      lastErrorMessage: 'Prepare-target job is awaiting_recovery',
      status: {
        handoffId: 'handoff_awaiting_recovery',
        jobId: 'prepare_awaiting_recovery',
        status: 'awaiting_recovery' as const,
        phase: 'staging_target' as const,
        recoveryActions: [],
      },
    }, true],
  ] as const)('keeps handler output %s inside the shared result-get schema', async (
    errorCode,
    persistedJob,
    isTerminal,
  ) => {
    const handler = createSessionHandoffPrepareTargetResultGetActionHandler({
      prepareJobStore: {} as never,
      readPersistedPrepareJob: vi.fn(async () => persistedJob),
      isTerminalHandoffStatus: () => isTerminal,
      invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }),
    });

    const raw = await handler({
      handoffId: persistedJob?.handoffId ?? 'handoff_not_found',
    });

    expect(raw).toMatchObject({ ok: false, errorCode });
    expect(SessionHandoffPrepareTargetResultGetResponseSchema.safeParse(raw).success).toBe(true);
  });

  it('returns the exact deferred source failure code persisted by the start job', async () => {
    const persistedJob = {
      schemaVersion: 1 as const,
      jobId: 'start_handoff_late',
      handoffId: 'handoff_late',
      createdAtMs: 1,
      updatedAtMs: 2,
      failedAtMs: 2,
      lastErrorMessage: 'Failed to stop the active source session before handoff cutover',
      lastErrorCode: 'source_stop_failed',
      status: {
        handoffId: 'handoff_late',
        jobId: 'start_handoff_late',
        status: 'awaiting_recovery' as const,
        phase: 'preparing' as const,
        recoveryActions: ['restart_on_source', 'keep_stopped'] as const,
      },
    };
    const handler = createSessionHandoffPrepareTargetResultGetActionHandler({
      prepareJobStore: {} as never,
      readPersistedPrepareJob: vi.fn(async () => persistedJob),
      isTerminalHandoffStatus: () => true,
      invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }),
    });

    await expect(handler({ handoffId: 'handoff_late' })).resolves.toMatchObject({
      ok: false,
      errorCode: 'source_stop_failed',
    });
  });
});

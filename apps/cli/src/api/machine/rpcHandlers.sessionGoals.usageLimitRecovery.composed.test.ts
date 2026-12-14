import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema, type SessionRuntimeIssueV1, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { applyRegisteredSessionStateFieldMutationToMetadata } from '@/api/session/client/transport/mutations/applyRegisteredSessionStateFieldMutation';
import { reloadConfiguration } from '@/configuration';
import { createRecoveryIntentFileStore } from '@/daemon/connectedServices/recoveryScheduler/recoveryIntentFileStore';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { createInactiveUsageLimitRecoveryCheckOwner } from '@/daemon/connectedServices/usageLimitRecovery/inactiveUsageLimitRecoveryCheckOwner';
import { resolveInactiveUsageLimitRecoverySchedulerResult } from '@/daemon/connectedServices/usageLimitRecovery/resolveInactiveUsageLimitRecoverySchedulerResult';
import { UsageLimitRecoveryScheduler } from '@/daemon/connectedServices/usageLimitRecovery/UsageLimitRecoveryScheduler';
import { buildRecoveryIntentFromUsageLimitIssue } from '@/session/usageLimitRecoveryControls/buildUsageLimitRecoveryIntent';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionMetadataViews, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';

import { registerMachineSessionGoalRpcHandlers } from './rpcHandlers.sessionGoals';

vi.mock('node:timers', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers')>(),
  setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
  clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
}));

it.each(['deadline', 'no_cancel', 'check_now', 'enable', 'late_cancel', 'later_limit'] as const)('honors stopped wait custody for %s while Home has not committed', async operation => {
  const cancel = operation !== 'no_cancel';
  const sessionId = 'c123456789012345678901239';
  const machineId = 'machine-1';
  const credentials = { token: 'fixture-token', encryption: null } as const;
  const nowMs = 1_000;
  const dueAtMs = 2_000;
  const issue = {
    v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
    agentId: 'claude', agentTurnId: 'interrupted-turn', occurredAt: 100,
    usageLimit: { v: 1, resetAtMs: dueAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
  } satisfies SessionRuntimeIssueV1;
  const intent = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode: 'standard' });
  if (!intent) throw new Error('Expected a wait');
  const metadata = { ...createTestMetadata({ machineId, flavor: 'claude' }), sessionUsageLimitRecoveryV1: intent };
  const fields = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain',
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    storedContentMode: 'plain', metadata, agentState: null });
  if (!fields.displayProjectionV1) throw new Error('Expected the owner display projection');
  let home = createSessionRecordFixture({
    id: sessionId, active: false, machineId, encryptionMode: 'plain', latestTurnId: issue.agentTurnId,
    latestTurnStatus: 'failed', lastRuntimeIssue: issue, metadataLayoutVersion: fields.metadataLayoutVersion,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    metadataVersion: fields.displayProjectionV1.sourceMetadataVersion,
    displayProjectionV1: fields.displayProjectionV1, share: null,
  });
  const directory = await mkdtemp(join(tmpdir(), 'happier-inactive-wait-commit-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(nowMs);
  const custody = createDaemonSessionMutationCustody({ credentials });
  const writeStarted = Promise.withResolvers<void>();
  const allowCommit = Promise.withResolvers<void>();
  const owner = createInactiveUsageLimitRecoveryCheckOwner();
  const runAtReset = vi.spyOn(owner, 'run');
  const scheduler = owner.createScheduler({ nowMs: () => Date.now(),
    store: createRecoveryIntentFileStore<SessionUsageLimitRecoveryV1>(join(directory, 'recovery.json')) });
  onTestFinished(async () => {
    allowCommit.resolve();
    scheduler.dispose();
    vi.useRealTimers();
    await custody.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(directory, { recursive: true, force: true });
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    }
    if (path !== `/v2/sessions/${sessionId}`) throw new Error(`Unexpected Home read: ${path}`);
    return { status: 200, data: { session: home } };
  });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe(`/v2/sessions/${sessionId}`);
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode !== 'owner') throw new Error('Expected an owner patch');
    writeStarted.resolve();
    await allowCommit.promise;
    home = { ...home, ownerMetadata: patch.ownerMetadata, metadata: patch.sharedMetadata.ciphertext,
      displayProjectionV1: patch.displayProjectionV1 ?? undefined,
      metadataVersion: home.metadataVersion + 1 };
    return { status: 200, data: { success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: home.metadataVersion }, agentState: { version: home.agentStateVersion } } };
  });
  installAxiosRequestMethodAdapter();
  const launch = vi.fn(async () => true);
  const machine = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
  const { probeInactiveUsageLimitRecovery } = registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: machine, deps: {
    currentMachineId: machineId, readStoredCredentials: async () => credentials, isUsageLimitRecoveryEnabled: () => true,
    stageUsageLimitRecoveryMutation: input => custody.stage(input),
    readInactiveSessionUsageLimitRecovery: ({ sessionId: target }) => scheduler.read(target),
    scheduleInactiveSessionUsageLimitRecoveryCheck: input => owner.schedule({ ...input, scheduler }),
    resumeInactiveSessionWhenUsageLimitReady: launch,
    cancelInactiveSessionUsageLimitRecoveryCheck: async input => { await owner.cancelExact({ ...input, scheduler }); },
  } });
  const readHomeWait = () => readSessionMetadataViews({ credentials, accountEncryptionMode: 'plain', rawSession: home })
    .presentation.metadata?.sessionUsageLimitRecoveryV1;
  expect(readHomeWait()).toMatchObject({ status: 'waiting' });
  const watch = { sessionId, status: 'armed', intentRevision: 7, dueAtMs } as const;
  const features = FeaturesResponseSchema.parse({
    features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } } }, capabilities: {},
  });
  let resetWakeRead: Promise<unknown> | undefined;
  let resetProbe: ReturnType<typeof probeInactiveUsageLimitRecovery> | undefined;
  const readWait = vi.fn(async () => watch);
  const runInAccount = <T>(run: () => T): T => {
    const result = run();
    resetWakeRead = Promise.resolve(result);
    return result;
  };
  await owner.observeProjectedWait({
    credentials, machineId, scheduler, watch, signal: new AbortController().signal, readWait, runInAccount,
    currentMachineHost: metadata.host, currentMachineHomeDir: metadata.homeDir ?? tmpdir(), isCurrent: () => true,
    getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    runCheckNow: target => resetProbe = probeInactiveUsageLimitRecovery(target),
  });
  try {
    if (cancel) {
      await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
        sessionId, issueFingerprint: intent.issueFingerprint, armedAtMs: intent.armedAtMs,
      })).resolves.toMatchObject({ ok: true, status: 'cancelled' });
      await writeStarted.promise;
    }
    expect(readHomeWait()).toMatchObject({ status: 'waiting' });
    const reenabled = operation === 'enable' || operation === 'late_cancel';
    if (reenabled) {
      await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, {
        sessionId, issueFingerprint: intent.issueFingerprint, resumePromptMode: 'standard',
      })).resolves.toMatchObject({ ok: true, status: 'waiting' });
      const newWait = scheduler.read(sessionId);
      expect(newWait?.armedAtMs).toBeGreaterThan(intent.armedAtMs);
      if (operation === 'late_cancel') {
        await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
          sessionId, issueFingerprint: intent.issueFingerprint, armedAtMs: intent.armedAtMs,
        })).resolves.toMatchObject({ ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch' });
        expect(scheduler.read(sessionId)).toEqual(newWait);
      }
      expect(newWait).toMatchObject({ status: 'waiting', nextCheckAtMs: dueAtMs });
    }
    if (operation === 'later_limit') {
      const laterIssue = {
        ...issue, agentTurnId: 'later-interrupted-turn', occurredAt: nowMs,
        usageLimit: { ...issue.usageLimit, resetAtMs: dueAtMs + 1_000 },
      };
      home = { ...home, latestTurnId: laterIssue.agentTurnId, lastRuntimeIssue: laterIssue };
      vi.setSystemTime(laterIssue.usageLimit.resetAtMs);
      await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, {
        sessionId, resumePromptMode: 'standard',
      })).resolves.toMatchObject({ ok: true, status: 'resumed' });
      expect(launch).toHaveBeenCalledTimes(1);
      return;
    }
    if (operation === 'check_now') {
      vi.setSystemTime(dueAtMs);
      await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, {
        sessionId,
      })).resolves.toMatchObject({ ok: false, errorCode: 'session_usage_limit_recovery_control_inactive' });
      expect(launch).not.toHaveBeenCalled();
      return;
    }
    await vi.advanceTimersByTimeAsync(dueAtMs - nowMs);
    await resetWakeRead;
    // A due projection restores the Session and schedules an immediate wake.
    // Let that timer reach the real runner before joining its settlement.
    const scheduled = scheduler.read(sessionId);
    if (scheduled && (scheduled.status === 'waiting' || scheduled.status === 'checking')) {
      await vi.waitFor(() => expect(runAtReset).toHaveBeenCalledWith(sessionId));
      await scheduler.checkNow({ sessionId });
    }
    const result = await resetProbe;
    if (!cancel) {
      expect(readWait).toHaveBeenCalledWith(sessionId);
      expect(result).toMatchObject({ ok: true, status: 'resumed' });
    }
    expect(launch, `scheduler result ${JSON.stringify(result)}`).toHaveBeenCalledTimes(!cancel || reenabled ? 1 : 0);
  } finally {
    allowCommit.resolve();
  }
});

it.each(['freshly armed', 'restored'])('settles %s inactive Machine checks through a public timing update and exact cancellation', async (entry) => {
  const sessionId = 'c123456789012345678901234';
  const machineId = 'machine-1';
  const credentials = { token: 'fixture-token', encryption: null } as const;
  const nowMs = 1_000;
  const resetAtMs = 60_000;
  const issue = {
    v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
    agentId: 'claude', agentTurnId: 'interrupted-turn', occurredAt: 100,
    usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
  } satisfies SessionRuntimeIssueV1;
  const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
  const directory = await mkdtemp(join(tmpdir(), 'happier-inactive-usage-check-'));
  const store = createRecoveryIntentFileStore<SessionUsageLimitRecoveryV1>(join(directory, 'recovery.json'));
  const owner = createInactiveUsageLimitRecoveryCheckOwner();
  const scheduler = new UsageLimitRecoveryScheduler({
    nowMs: () => nowMs,
    store,
    recover: async (_intent, context) => resolveInactiveUsageLimitRecoverySchedulerResult({
      result: await owner.run(context.sessionId),
    }),
  });
  const holdBoundary = () => {
    const read = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    onTestFinished(() => { read.release.resolve(); });
    return read;
  };
  onTestFinished(async () => {
    scheduler.dispose();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });
  vi.spyOn(Date, 'now').mockReturnValue(nowMs);

  let holdNextCredentials: ReturnType<typeof holdBoundary> | null = null;
  let holdNextWrite: ReturnType<typeof holdBoundary> | null = null;
  let metadata = createTestMetadata({ machineId, flavor: 'claude' });
  const createSessionRow = () => createSessionRecordFixture({
    id: sessionId, encryptionMode: 'plain', latestTurnId: 'interrupted-turn', latestTurnStatus: 'failed',
    lastRuntimeIssue: issue, metadata: JSON.stringify(metadata),
  });
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    }
    if (path !== `/v2/sessions/${sessionId}`) throw new Error(`Unexpected Home read: ${path}`);
    return { status: 200, data: { session: createSessionRow() } };
  });
  installAxiosRequestMethodAdapter();

  const machine = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
  const { probeInactiveUsageLimitRecovery } = registerMachineSessionGoalRpcHandlers({
    rpcHandlerManager: machine,
    deps: {
      currentMachineId: machineId,
      readStoredCredentials: async () => {
        const read = holdNextCredentials;
        holdNextCredentials = null;
        if (read) {
          read.started.resolve();
          await read.release.promise;
        }
        return credentials;
      },
      isUsageLimitRecoveryEnabled: () => true,
      stageUsageLimitRecoveryMutation: async ({ mutation, rawSession }) => {
        const write = holdNextWrite;
        holdNextWrite = null;
        if (write) {
          write.started.resolve();
          await write.release.promise;
        }
        const base = tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: 'plain', rawSession });
        metadata = applyRegisteredSessionStateFieldMutationToMetadata(metadata, mutation, base ?? undefined);
      },
      scheduleInactiveSessionUsageLimitRecoveryCheck: (input) => owner.schedule({ ...input, scheduler }),
      readInactiveSessionUsageLimitRecovery: ({ sessionId }) => scheduler.read(sessionId),
      cancelInactiveSessionUsageLimitRecoveryCheck: async (input) => {
        await owner.cancelExact({ ...input, scheduler });
      },
    },
  });

  if (entry === 'restored') {
    const recovery = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode: 'off' });
    if (!recovery) throw new Error('Expected an observed usage-limit issue');
    metadata = { ...metadata, sessionUsageLimitRecoveryV1: recovery };
    const features = FeaturesResponseSchema.parse({
      features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } } }, capabilities: {},
    });
    await owner.observeProjectedWait({
      credentials, machineId, scheduler, signal: new AbortController().signal,
      watch: { sessionId, intentRevision: 7, status: 'armed', dueAtMs: null },
      runInAccount: run => run(), readWait: async () => undefined,
      currentMachineHost: metadata.host, currentMachineHomeDir: metadata.homeDir ?? tmpdir(),
      isCurrent: () => true, getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
      runCheckNow: probeInactiveUsageLimitRecovery,
    });
  } else {
    await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, {
      sessionId, issueFingerprint, resumePromptMode: 'off',
    })).resolves.toMatchObject({ ok: true, status: 'waiting' });
  }
  const armed = scheduler.read(sessionId);
  expect(armed).toMatchObject({ status: 'waiting', issueFingerprint, resetAtMs: null });
  if (!armed) throw new Error('Expected an armed recovery');
  await expect(scheduler.checkNow({ sessionId })).resolves.toEqual({ status: 'waiting' });

  // Home can observe more precise reset timing while the earlier daemon check is held at custody.
  metadata = { ...metadata, sessionUsageLimitRecoveryV1: { ...armed, status: 'armed' } };
  const oldWrite = holdNextWrite = holdBoundary();
  const olderCheck = scheduler.checkNow({ sessionId });
  try {
    await expect(Promise.race([
      oldWrite.started.promise.then(() => ({ status: 'persisting' })), olderCheck,
    ])).resolves.toEqual({ status: 'persisting' });
    metadata = { ...metadata, sessionUsageLimitRecoveryV1: { ...armed, resetAtMs, nextCheckAtMs: resetAtMs } };
    await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, { sessionId })).resolves.toMatchObject({
      ok: true, status: 'waiting',
    });
  } finally {
    oldWrite.release.resolve();
    await olderCheck;
  }
  await expect(olderCheck).resolves.toEqual({ status: 'inactive' });
  expect(store.readAuthoritative(sessionId)).toMatchObject({ status: 'waiting', resetAtMs, nextCheckAtMs: resetAtMs });
  expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', resetAtMs, nextCheckAtMs: resetAtMs });

  const nextRead = holdNextCredentials = holdBoundary();
  const nextCheck = scheduler.checkNow({ sessionId });
  try {
    await expect(Promise.race([
      nextRead.started.promise.then(() => ({ status: 'probing' })), nextCheck,
    ])).resolves.toEqual({ status: 'probing' });
    expect(store.readAuthoritative(sessionId)).toMatchObject({ status: 'checking' });
    await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
      sessionId, issueFingerprint, armedAtMs: armed.armedAtMs,
    })).resolves.toMatchObject({ ok: true, status: 'cancelled' });
  } finally {
    nextRead.release.resolve();
    await nextCheck;
  }
  await expect(nextCheck).resolves.toEqual({ status: 'inactive' });
  expect(store.readAuthoritative(sessionId)).toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
  expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'cancelled', armedAtMs: armed.armedAtMs });
  expect(owner.hasRunner(sessionId)).toBe(false);
});

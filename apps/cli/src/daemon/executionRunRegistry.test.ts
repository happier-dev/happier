import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { DaemonExecutionRunMarkerSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { normalizePluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { reloadConfiguration } from '@/configuration';
import * as executionRunRegistry from './executionRunRegistry';
import { createManagedActivityInventory } from './lifecycle/managedActivity';
import { projectMachineWorkSummary } from './machines/machineWorkSummary';
import { logger } from '@/ui/logger';
import { createDeferred } from '@/testkit/async/deferred';

const markerEntry = (runId: string) => `run-${createHash('sha256').update(JSON.stringify([runId])).digest('hex')}.json`;

const filesystemBoundary = vi.hoisted(() => ({
  afterRead: null as null | ((path: unknown) => Promise<void>),
  afterProtectedRead: null as null | ((path: unknown) => Promise<void>),
  beforeOpen: null as null | ((path: unknown) => void),
  beforeLstat: null as null | ((path: unknown) => Promise<void> | undefined),
  writeFileSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['writeFile']>) => void>(),
  openSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['open']>) => void>(),
  readdirSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['readdir']>) => void>(),
  readFileSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['readFile']>) => void>(),
  lstatSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['lstat']>) => void>(),
  mkdirSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['mkdir']>) => void>(),
  rmSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['rm']>) => void>(),
  watchers: new Set<import('node:fs').FSWatcher>(),
  watchRefusal: null as null | string,
  watchAttempts: 0,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: (...args: Parameters<typeof actual.watch>) => {
    filesystemBoundary.watchAttempts++;
    if (filesystemBoundary.watchRefusal) {
      throw Object.assign(new Error('The operating system refused the watch'), { code: filesystemBoundary.watchRefusal });
    }
    const watcher = actual.watch(...args);
    filesystemBoundary.watchers.add(watcher);
    watcher.on('close', () => filesystemBoundary.watchers.delete(watcher));
    return watcher;
  } };
});

// Keep the real filesystem and owner modules loaded; individual tests control only OS interleavings.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      filesystemBoundary.readdirSpy(...args);
      return actual.readdir(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      filesystemBoundary.lstatSpy(...args);
      const pending = filesystemBoundary.beforeLstat?.(args[0]);
      if (pending) await pending;
      return actual.lstat(...args);
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      filesystemBoundary.mkdirSpy(...args);
      return actual.mkdir(...args);
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      filesystemBoundary.rmSpy(...args);
      return actual.rm(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      filesystemBoundary.openSpy(...args);
      filesystemBoundary.beforeOpen?.(args[0]);
      const handle = await actual.open(...args);
      const close = handle.close.bind(handle);
      vi.spyOn(handle, 'close').mockImplementation(async () => {
        await close();
        await filesystemBoundary.afterProtectedRead?.(args[0]);
      });
      return handle;
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      filesystemBoundary.readFileSpy(...args);
      const contents = await actual.readFile(...args);
      await filesystemBoundary.afterRead?.(args[0]);
      return contents;
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      filesystemBoundary.writeFileSpy(...args);
      return actual.writeFile(...args);
    },
  };
});

// The Windows programs that read access rules; every path has the expected ones.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => {
    const command = String(args[0]);
    if (!command.endsWith('.exe')) return Reflect.apply(actual.execFile, undefined, args);
    (args.at(-1) as (error: null, stdout: string, stderr: string) => void)(null, command.endsWith('whoami.exe') ? '"USER","S-1-5-21-123"' : JSON.stringify({
      ownerSid: 'S-1-5-21-123', protected: true, reparsePoint: false, rules: ['S-1-5-21-123', 'S-1-5-18'].map(sid => ({
        sid, type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' })) }), '');
  } };
});

describe('executionRunRegistry', () => {
  it('retries saved work within the admitted Project and Profile custody and removes it with Run history', async () => {
    const requester = { serverId: 'home', accountId: 'reviewer', machineId: 'machine', installationId: 'installation' };
    const custody = (packageName: string) => normalizePluginSourceCustodyV1({
      kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName },
    });
    const previous = {
      runId: 'prior-review', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      profileId: 'acme.review/finite', profileSourceCustody: custody('@acme/review'),
      instructions: 'Review the repository', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', status: 'failed', startedAtMs: 1, finishedAtMs: 2,
      launch: { cwd: happyHomeDir, projectSourceRef: { serverId: 'home', sourceId: 'review-project' } },
      intentInput: { scope: 'repository', reviewRound: { reviewId: 'review', roundOrdinal: 1 }, reviewReviewerId: 'reviewer-slot' },
      requesterWorkAttributionV1: requester,
    } as const;
    const registryDir = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    if (process.platform !== 'win32') {
      // The Run marker writer and watcher can create this directory before Review starts.
      mkdirSync(registryDir, { recursive: true });
      chmodSync(registryDir, 0o755);
    }
    const original = await executionRunRegistry.openFiniteReviewWork(previous, happyHomeDir,
      () => executionRunRegistry.retainExecutionRunState({ ...previous, reviewWorkPreparedCwd: happyHomeDir }, undefined, requester));
    if (process.platform !== 'win32') expect(statSync(registryDir).mode & 0o777).toBe(0o700);
    writeFileSync(join(original.directory, 'progress.json'), 'saved progress');
    await original.markPrepared();
    const expire = () => executionRunRegistry.gcExecutionRunMarkers({ nowMs: 100, terminalTtlMs: 10,
      expiredEphemeralRunsOnly: true, isPidAlive: () => false, isPidSafeHappyProcess: () => false });
    await expire();

    const next = {
      ...previous, runId: 'retry-review',
      intentInput: { ...previous.intentInput, reviewRound: { reviewId: 'review', roundOrdinal: 2 }, reviewRetryFromRunId: previous.runId },
    };
    const memberHome = join(happyHomeDir, 'member');
    const member = { requester, homeServerIdentityId: 'home', digest: 'binding', username: 'reviewer',
      primaryGroup: 'reviewer', home: memberHome, workspaceRoot: memberHome, ownershipMarker: 'member',
      agentUid: 1001, agentGid: 1001 };
    const memberPrevious = { ...previous, runId: 'prior-member-review', reviewWorkPreparedCwd: happyHomeDir, reviewWorkMember: member };
    await executionRunRegistry.retainExecutionRunState(memberPrevious, undefined, requester);
    const prepareMember = (state: import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState,
      checkpoint: () => Promise<void>) =>
      executionRunRegistry.prepareMemberFiniteReviewWork(state, happyHomeDir, member, checkpoint);
    const saved = await prepareMember(memberPrevious, async () => {});
    expect(saved.work.phase).toBe('prepare');
    expect(saved.work.directory.startsWith(memberHome + '/')).toBe(true);
    expect(existsSync(saved.work.directory)).toBe(false);
    await saved.close();
    const mustContinue = { ...next, intentInput: { ...next.intentInput, reviewRoundSettlement: 'execution', reviewRetryFromRunId: memberPrevious.runId } };
    await expect(prepareMember({
      ...mustContinue, requesterWorkAttributionV1: { ...requester, accountId: 'other' },
    }, async () => {})).rejects.toMatchObject({ code: 'review_work_unavailable' });
    const retryWithoutCheckpoint = await prepareMember(mustContinue, async () => {
      throw new Error('Review checkpoint could not be written');
    });
    expect(retryWithoutCheckpoint.work).toMatchObject({ phase: 'continue', source: saved.work.directory });
    expect(existsSync(retryWithoutCheckpoint.work.directory)).toBe(false);
    await expect(retryWithoutCheckpoint.markPrepared()).rejects.toMatchObject({ code: 'review_work_unavailable' });
    await retryWithoutCheckpoint.close();
    expect((await executionRunRegistry.readRetainedExecutionRunRecord(memberPrevious.runId))?.state.reviewWorkPreparedCwd)
      .toBe(happyHomeDir);
    const crossAccount = await executionRunRegistry.openFiniteReviewWork({
      ...next, runId: 'cross-account-review', requesterWorkAttributionV1: { ...requester, accountId: 'other' },
    }, happyHomeDir, async () => {});
    expect(crossAccount.phase).toBe('prepare');
    expect(existsSync(join(crossAccount.directory, 'progress.json'))).toBe(false);

    await expect(executionRunRegistry.openFiniteReviewWork({ ...next, runId: 'refused-retry',
      intentInput: { ...next.intentInput, reviewRoundSettlement: 'execution' },
      requesterWorkAttributionV1: { ...requester, accountId: 'other' },
    }, happyHomeDir, async () => {})).rejects.toMatchObject({ code: 'review_work_unavailable' });

    await expect(executionRunRegistry.openFiniteReviewWork({ ...next, runId: 'other-profile-source',
      intentInput: { ...next.intentInput, reviewRoundSettlement: 'execution' },
      profileSourceCustody: custody('@acme/other-review'),
    }, happyHomeDir, async () => {})).rejects.toMatchObject({ code: 'review_work_unavailable' });

    await expect(executionRunRegistry.openFiniteReviewWork({ ...next, runId: 'other-project-source',
      intentInput: { ...next.intentInput, reviewRoundSettlement: 'execution' },
      launch: { ...next.launch, projectSourceRef: { ...next.launch.projectSourceRef, sourceId: 'other-project' } },
    }, happyHomeDir, async () => {})).rejects.toMatchObject({ code: 'review_work_unavailable' });

    await expect(executionRunRegistry.openFiniteReviewWork({ ...next, runId: 'uncommitted-review-copy' },
      happyHomeDir, async () => { throw new Error('Review checkpoint could not be written'); }))
      .rejects.toMatchObject({ code: 'review_work_unavailable' });
    await expire();
    expect(readFileSync(join(original.directory, 'progress.json'), 'utf8')).toBe('saved progress');

    const retry = await executionRunRegistry.openFiniteReviewWork(next, happyHomeDir,
      () => executionRunRegistry.retainExecutionRunState({ ...next, reviewWorkPreparedCwd: happyHomeDir }, undefined, requester));
    expect(retry.phase).toBe('continue');
    expect(readFileSync(join(retry.directory, 'progress.json'), 'utf8')).toBe('saved progress');
    writeFileSync(join(retry.directory, 'progress.json'), 'new progress');
    expect(readFileSync(join(original.directory, 'progress.json'), 'utf8')).toBe('saved progress');

    const sibling = { ...previous, runId: 'independent-expired-review' };
    const siblingWork = await executionRunRegistry.openFiniteReviewWork(sibling, happyHomeDir,
      () => executionRunRegistry.retainExecutionRunState(sibling, undefined, requester));
    await siblingWork.markPrepared();
    filesystemBoundary.rmSpy.mockImplementation(path => {
      if (path === join(original.directory, '..')) {
        throw Object.assign(new Error('Review work directory is busy'), { code: 'EBUSY' });
      }
    });
    try {
      await expect(expire()).resolves.toEqual({ removedRunIds: [] });
      expect(await executionRunRegistry.readRetainedExecutionRunRecord(previous.runId)).not.toBeNull();
      expect(existsSync(original.directory)).toBe(true);
      expect(await executionRunRegistry.readRetainedExecutionRunRecord(sibling.runId)).toBeNull();
      expect(existsSync(siblingWork.directory)).toBe(false);
    } finally {
      filesystemBoundary.rmSpy.mockReset();
    }

    await expire();
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(previous.runId)).toBeNull();
    expect(existsSync(original.directory)).toBe(false);
    expect(readFileSync(join(retry.directory, 'progress.json'), 'utf8')).toBe('new progress');

    await executionRunRegistry.deleteRetainedExecutionRunHistory(next.runId);
    expect(existsSync(retry.directory)).toBe(false);

    const expiredMember = { ...sibling, runId: 'expired-member-review' };
    const privateWork = await prepareMember(expiredMember, async () => {});
    mkdirSync(privateWork.work.directory, { recursive: true });
    const checkpoint = { ...expiredMember, reviewWorkMember: member };
    await executionRunRegistry.retainExecutionRunState(checkpoint, undefined, requester);
    const removeMemberReviewWork = vi.fn<NonNullable<Parameters<typeof executionRunRegistry.gcExecutionRunMarkers>[0]['removeMemberReviewWork']>>()
      .mockRejectedValueOnce(new Error('member unavailable')).mockResolvedValue(undefined);
    const collect = () => executionRunRegistry.gcExecutionRunMarkers({ nowMs: 100, terminalTtlMs: 10,
      expiredEphemeralRunsOnly: true, isPidAlive: () => false, isPidSafeHappyProcess: () => false,
      removeMemberReviewWork });
    await collect();
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(expiredMember.runId)).not.toBeNull();
    await collect();
    expect(removeMemberReviewWork.mock.calls).toEqual([
      [basename(dirname(privateWork.work.directory)), member],
      [basename(dirname(privateWork.work.directory)), member],
    ]);
    expect(existsSync(privateWork.work.directory)).toBe(true);
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(expiredMember.runId)).toBeNull();

    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const attached = { ...checkpoint, runId: 'attached-member-review', sessionId: 'session', retentionPolicy: 'resumable' as const,
      executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
        serverIdentityId: 'home', accountId: requester.accountId, custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: requester.machineId, installationId: requester.installationId,
        actionId: 'review.start', requestId: 'fixture-request', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: requester.machineId },
      } }),
    };
    await executionRunRegistry.retainExecutionRunState(attached, undefined, requester);
    const removeAttachedWork = vi.fn<(key: string, identity: typeof member) => Promise<void>>()
      .mockRejectedValueOnce(new Error('member unavailable')).mockResolvedValue(undefined);
    const deleteAttached = () => executionRunRegistry.deleteAttachedExecutionRunHistory(
      { sessionId: attached.sessionId, homeId: 'home' }, removeAttachedWork,
    );
    await expect(deleteAttached()).rejects.toThrow('member unavailable');
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(attached.runId)).not.toBeNull();
    await deleteAttached();
    expect(removeAttachedWork).toHaveBeenLastCalledWith(createHash('sha256').update(JSON.stringify([attached.runId])).digest('hex'), member);
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(attached.runId)).toBeNull();
  });

  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  const originalPublicReleaseChannel = process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
  const originalReleaseRing = process.env.HAPPIER_RELEASE_RING;
  const originalReleaseChannel = process.env.HAPPIER_RELEASE_CHANNEL;
  let happyHomeDir: string;

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-cli-exec-run-registry-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    delete process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
    delete process.env.HAPPIER_RELEASE_RING;
    delete process.env.HAPPIER_RELEASE_CHANNEL;
    filesystemBoundary.afterRead = null;
    filesystemBoundary.afterProtectedRead = null;
    filesystemBoundary.beforeLstat = null;
    filesystemBoundary.writeFileSpy.mockClear();
    filesystemBoundary.openSpy.mockClear();
    filesystemBoundary.readdirSpy.mockClear();
    filesystemBoundary.readFileSpy.mockClear();
    filesystemBoundary.lstatSpy.mockClear();
    filesystemBoundary.mkdirSpy.mockClear();
    // Reload the real live configuration instead of rebuilding the entire Protocol/CLI graph.
    reloadConfiguration();
  });

  afterEach(() => {
    for (const watcher of filesystemBoundary.watchers) watcher.close();
    filesystemBoundary.watchers.clear();
    filesystemBoundary.watchRefusal = null;
    if (existsSync(happyHomeDir)) {
      rmSync(happyHomeDir, { recursive: true, force: true });
    }
    if (originalHappyHomeDir === undefined) {
      delete process.env.HAPPIER_HOME_DIR;
    } else {
      process.env.HAPPIER_HOME_DIR = originalHappyHomeDir;
    }
    if (originalPublicReleaseChannel === undefined) {
      delete process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL;
    } else {
      process.env.HAPPIER_PUBLIC_RELEASE_CHANNEL = originalPublicReleaseChannel;
    }
    if (originalReleaseRing === undefined) {
      delete process.env.HAPPIER_RELEASE_RING;
    } else {
      process.env.HAPPIER_RELEASE_RING = originalReleaseRing;
    }
    if (originalReleaseChannel === undefined) {
      delete process.env.HAPPIER_RELEASE_CHANNEL;
    } else {
      process.env.HAPPIER_RELEASE_CHANNEL = originalReleaseChannel;
    }
    filesystemBoundary.afterRead = null;
    filesystemBoundary.afterProtectedRead = null;
    reloadConfiguration();
  });

  it('writes and lists execution run markers', async () => {
    const { configuration } = await import('@/configuration');
    const { listExecutionRunMarkers, writeExecutionRunMarker } = executionRunRegistry;

    const marker = {
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend' as const, backendId: 'claude' },
      permissionMode: 'read_only',
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'ephemeral',
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 1,
    } satisfies Parameters<typeof writeExecutionRunMarker>[0];
    await writeExecutionRunMarker(marker);

    const markers = await listExecutionRunMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0].pid).toBe(123);
    expect(markers[0].happySessionId).toBe('sess-1');
    expect(markers[0].runId).toBe('run_1');
    expect(markers[0].intent).toBe('review');
    expect(markers[0].backendTarget).toEqual({ kind: 'backend', backendId: 'claude' });
    expect(markers[0]).not.toHaveProperty('backendId');

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('run_1'));
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed).toEqual({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      permissionMode: 'read_only',
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'ephemeral',
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 1,
    });
    expect(raw).not.toContain(configuration.happyHomeDir);
  });

  it('retains long worker identities with immutable publication and exact acceptance', async () => {
    const registry = executionRunRegistry;
    const pending: import('./executionRunRegistry').RetainedExecutionRunWorkerUpdate = {
      sessionId: 'session', localId: `execution-run-worker-update:${'identity/雪:'.repeat(100)}`, update: {
        v: 1, workerKind: 'execution_run', workerId: 'run_long_delivery',
        ownerState: 'failed', wake: 'finished', headline: 'Host lost', result: 'Partial output', canInspect: true,
      },
    };
    await Promise.all([registry.retainExecutionRunWorkerUpdate(pending), registry.retainExecutionRunWorkerUpdate(pending)]);
    await expect(registry.retainExecutionRunWorkerUpdate({ ...pending, update: { ...pending.update, result: 'Conflicting output' } }))
      .rejects.toThrow('custody conflicts');
    const neighbor = { ...pending, localId: `${pending.localId}:next` };
    await registry.retainExecutionRunWorkerUpdate(neighbor);
    expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual(expect.arrayContaining([pending, neighbor]));
    expect(await registry.acknowledgeExecutionRunWorkerUpdate({ ...pending, sessionId: 'foreign-session' })).toBe(false);
    expect(await registry.acknowledgeExecutionRunWorkerUpdate(pending)).toBe(true);
    expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([neighbor]);
  });

  it('commits an admitted input once across appenders and preserves its order relative to the answer', async () => {
    const registry = executionRunRegistry;
    const runId = 'retained-input-replayed';
    await registry.retainExecutionRunState({
      runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      backendId: 'codex', instructions: 'Original request', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    });
    const first = registry.createRetainedExecutionRunTranscriptAppender(runId);
    const input = {
      id: 'input:original', localId: 'original', createdAt: 1, messageRole: 'user',
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Original request' } } },
    } as const;
    expect(await first(input)).toBe(true);
    expect(await first({ id: 'answer:input:original', createdAt: 2, messageRole: 'agent',
      content: { t: 'plain', v: { type: 'text', text: 'Answer' } } })).toBe(true);
    const reopened = registry.createRetainedExecutionRunTranscriptAppender(runId);
    expect(await reopened({ ...input, createdAt: 3, content: { t: 'plain', v: { text: 'Replay' } } })).toBe(false);
    expect((await registry.readRetainedExecutionRunTranscript(runId))?.messages).toEqual([
      { ...input, seq: 1 },
      expect.objectContaining({ id: 'answer:input:original', messageRole: 'agent', seq: 2 }),
    ]);
  });

  it('lets a Run append while a retained steps page is paused and excludes an incomplete row', async () => {
    const registry = executionRunRegistry;
    const runId = 'running-steps';
    await registry.retainExecutionRunState({
      runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      backendId: 'codex', instructions: 'Review', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    });
    const append = registry.createRetainedExecutionRunTranscriptAppender(runId);
    const step = (id: string, createdAt: number) => append({
      id, createdAt, messageRole: 'agent',
      content: { t: 'plain', v: { type: 'text', text: id } },
    });
    await step('first', 1);
    await step('incomplete', 2);
    const journal = join(happyHomeDir, 'tmp', 'daemon-execution-runs',
      `transcript-${createHash('sha256').update(JSON.stringify([runId])).digest('hex')}.sealed.jsonl`);
    const bytes = readFileSync(journal);
    writeFileSync(journal, bytes.subarray(0, -1));

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    filesystemBoundary.afterProtectedRead = async (path) => {
      if (path !== journal) return;
      filesystemBoundary.afterProtectedRead = null;
      entered.resolve();
      await release.promise;
    };
    const pendingPage = registry.readRetainedExecutionRunTranscript(runId);
    let pendingAppend: Promise<void> | undefined;
    try {
      await Promise.race([
        entered.promise,
        pendingPage.then(() => { throw new Error('The retained journal read did not pause'); }),
      ]);
      let appended = false;
      pendingAppend = step('new', 3).then(() => { appended = true; });
      await vi.waitFor(() => expect(appended).toBe(true));
      release.resolve();
      expect((await pendingPage)?.messages.map((row) => row.id)).toEqual(['first']);
      expect((await registry.readRetainedExecutionRunTranscript(runId))?.messages.map((row) => row.id))
        .toEqual(['first', 'new']);
    } finally {
      filesystemBoundary.afterProtectedRead = null;
      release.resolve();
      await Promise.allSettled([pendingPage, pendingAppend]);
    }
  });

  it('retains and lists state and visibility markers for long Run identities', async () => {
    const registry = executionRunRegistry;
    const runId = `run_${'x'.repeat(220)}`;
    // An exact absent identity has no discovery consumer, even when its former
    // basename would exceed the filesystem's per-component limit.
    expect(await registry.readRetainedExecutionRunRecord(runId)).toBeNull();
    expect(filesystemBoundary.readdirSpy).not.toHaveBeenCalled();
    await registry.retainExecutionRunState({ runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    });
    expect((await registry.readRetainedExecutionRunRecord(runId))?.state.runId).toBe(runId);
    expect((await registry.readRetainedExecutionRunRecords()).map(record => record.state.runId)).toEqual([runId]);
    await registry.writeExecutionRunMarker({ runId, pid: process.pid, happySessionId: null, callId: 'call', sidechainId: 'side',
      intent: 'review', backendTarget: { kind: 'backend', backendId: 'codex' }, status: 'succeeded',
      startedAtMs: 1, finishedAtMs: 2, updatedAtMs: 2,
    });
    expect((await registry.listExecutionRunMarkers()).map(marker => marker.runId)).toEqual([runId]);
    await registry.removeExecutionRunMarker(runId);
    expect(await registry.listExecutionRunMarkers()).toEqual([]);
  });

  it('reopens the typed terminal issue from sealed Run custody', async () => {
    const registry = executionRunRegistry;
    const { classifyPrimarySessionRuntimeIssue } = await import('@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue');
    const runtimeIssueV1 = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', occurredAt: 20,
      error: { code: 'provider_usage_exhausted', severity: 'error', details: { runtimeAuthClassification: {
        kind: 'usage_limit', serviceId: 'openai-codex', source: 'structured_provider_error', resetsAtMs: 42_000,
      } } },
    });
    const error = { code: 'provider_usage_exhausted', runtimeIssueV1 };
    await registry.retainExecutionRunState({ runId: 'run-limit', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Work',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'failed', startedAtMs: 1, finishedAtMs: 20, error, terminalOccurrenceId: 'terminal-limit',
    });
    expect((await registry.readRetainedExecutionRunRecord('run-limit'))?.state.error).toEqual(error);
    expect(await registry.readRetainedExecutionRunRecords()).toMatchObject([{ state: { terminalOccurrenceId: 'terminal-limit', error } }]);
  });

  it('invalidates a detached Run once per retained output revision and permission identity change', async () => {
    const registry = executionRunRegistry;
    const { createScmDiffSummaryResultStore } = await import('@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore');
    const { ScmDiffSummaryGenerateOutputSchema } = await import('@happier-dev/protocol/scm/diffSummary');
    const transport = await import('./controlHttp');
    const post = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const state = { runId: 'detached-output-source', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'scm_diff_summary', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    } as const;
    const store = createScmDiffSummaryResultStore({ directory: join(happyHomeDir, 'saved-results') });
    const saved = await store.create({ cwd: happyHomeDir, output: ScmDiffSummaryGenerateOutputSchema.parse({
      success: true, sourceKey: 'comparison', metadata: { sourceKey: 'comparison', source: { kind: 'workingTree' } },
      comparison: { id: 'comparison', source: { kind: 'workingTree' }, repository: { rootPath: happyHomeDir },
        endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } },
      analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
      requestedOutputs: ['summary'], outputs: { summary: { state: 'pending' } },
    }) });
    const output = (payload: typeof saved.output) => ({ kind: 'scm_diff_summary.v1', payload });
    try {
      await registry.retainExecutionRunState(state);
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(saved.output) });
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(saved.output), summary: 'Unrelated checkpoint' });
      const published = await store.publishProgress({ cwd: happyHomeDir, resultId: saved.resultId, expectedRevision: saved.revision,
        output: { ...saved.output, outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Ready output' } } } } });
      expect(published.success).toBe(true);
      if (!published.success) throw new Error(published.error);
      expect(published.result.revision).toBeGreaterThan(saved.revision);
      expect(published.result.output.revision).toBe(published.result.revision);
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(published.result.output) });
      const attention = { kind: 'permission_required' as const, requestIds: ['permission'], requests: [{ requestId: 'permission', createdAt: 1 }] };
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(published.result.output), attention });
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(published.result.output), attention });
      await registry.retainExecutionRunState({ ...state, structuredMeta: output(published.result.output) });
      expect(post.mock.calls.filter(([path]) => path === '/session-activity-changed').map(([, body]) => body))
        .toEqual(Array.from({ length: 4 }, () => ({ sessionId: null, executionRunId: state.runId })));
    } finally { post.mockRestore(); }
  });

  it('publishes the retained text reply settlement of a still-running detached Run', async () => {
    const registry = executionRunRegistry;
    const transport = await import('./controlHttp');
    const state = { runId: 'detached-text-reply', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Reply',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    } as const;
    const previous = { turnId: 'turn-one', inputIds: ['input-one'], state: 'completed' as const,
      result: { kind: 'text' as const, value: 'Previous reply' } };
    const active = { turnId: 'turn-two', inputIds: ['input-two'], state: 'active' as const };
    const settled = { ...active, state: 'completed' as const, result: { kind: 'text' as const, value: 'New reply' } };
    const previousState = { ...state, latestToolResult: previous.result.value,
      inputTurns: { occurrenceId: 'occurrence-one', last: previous } };
    const nextState = { ...state, latestToolResult: settled.result.value,
      inputTurns: { occurrenceId: 'occurrence-one', last: settled } };
    const observed: Promise<unknown>[] = [];
    const post = vi.spyOn(transport, 'daemonPost').mockImplementation(async (path, body) => {
      if (path === '/session-activity-changed') {
        observed.push(registry.readRetainedExecutionRunRecord(state.runId).then(record => ({
          body, result: record?.state.latestToolResult,
        })));
      }
      return { ok: true };
    });
    try {
      await registry.retainExecutionRunState(previousState);
      observed.length = 0;
      await registry.retainExecutionRunState({ ...previousState, inputTurns: { ...previousState.inputTurns, current: active } });
      await registry.retainExecutionRunState({ ...nextState, latestToolResult: previous.result.value });
      expect(observed).toHaveLength(0);
      await registry.retainExecutionRunState(nextState);
      await registry.retainExecutionRunState({ ...nextState, summary: 'Unrelated checkpoint' });
      expect(await Promise.all(observed)).toEqual([
        { body: { sessionId: null, executionRunId: state.runId }, result: 'New reply' },
      ]);
    } finally { post.mockRestore(); }
  });

  it('notifies open detached Run readers when an active turn adds a retained tool result', async () => {
    const registry = executionRunRegistry;
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { createDetachedExecutionRunTranscriptPublisher } = await import('@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher');
    const runId = 'detached-active-steps';
    const sidechainId = 'run-sidechain';
    const inputTurns = { occurrenceId: 'occurrence-one', current: { turnId: 'turn-one', inputIds: ['input-one'], state: 'active' as const } };
    const guestAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-step-reader-admission', binding: {
      serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'owner', accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine', installationId: 'installation',
      actionId: 'execution.run.start', requestId: 'original-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const ownerAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...guestAuthorization, binding: {
      ...guestAuthorization.binding, accountId: 'owner', custodianAccountId: 'owner',
    } });
    await registry.retainExecutionRunState({
      runId, callId: 'run-call', sidechainId, sessionId: null, depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Read the journal',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1, inputTurns, admittedAccountId: 'owner',
    });
    const readStepIds = async () => (await registry.readRetainedExecutionRunTranscript(runId))?.messages.map(row => row.id);

    const observed: Promise<{ runId: string; steps: string[] | undefined }>[] = [];
    const onTranscriptChanged = (runId: string) => {
      observed.push(readStepIds().then(steps => ({ runId, steps })));
    };
    const publish = createDetachedExecutionRunTranscriptPublisher(runId, sidechainId, {
      run: { admittedAccountId: 'owner', executionAuthorization: ownerAuthorization }, installedAccountId: 'owner', onTranscriptChanged,
    });
    await publish('codex', { type: 'tool-call', id: 'tool-started', callId: 'read-journal', name: 'Read', input: { file_path: 'journal.txt' } });
    expect(await readStepIds()).toEqual(['tool-started']);
    expect(await Promise.all(observed)).toEqual([{ runId, steps: ['tool-started'] }]);
    observed.length = 0;
    await publish('codex', { type: 'tool-result', id: 'tool-finished', callId: 'read-journal', output: 'The journal is ready.' });
    expect(await readStepIds()).toEqual(['tool-started', 'tool-finished']);
    expect((await registry.readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'running', inputTurns });
    expect(await Promise.all(observed)).toEqual([{ runId, steps: ['tool-started', 'tool-finished'] }]);
    observed.length = 0;

    const firstPublication = createDeferred<void>();
    const publications: { id: string; token?: string }[] = [];
    const publishGuest = createDetachedExecutionRunTranscriptPublisher(runId, sidechainId, {
      run: { executionAuthorization: guestAuthorization }, installedAccountId: 'owner',
      onTranscriptChanged: (id: string, token?: string) => {
        publications.push({ id, token });
        return publications.length === 1 ? firstPublication.promise : Promise.resolve();
      },
    });
    const guestRow = (id: string) => publishGuest('codex', { type: 'tool-call', id, callId: id, name: 'Read', input: { file_path: 'log.txt' } });
    const expectedPublication = { id: runId, token: guestAuthorization.token };
    try {
      await guestRow('guest-first');
      expect(publications).toEqual([expectedPublication]);
      await Promise.all(Array.from({ length: 10 }, (_, index) => guestRow(`guest-${index}`)));
      expect(await readStepIds()).toContain('guest-9');
      expect(publications).toEqual([expectedPublication]);
      firstPublication.resolve();
      await vi.waitFor(() => expect(publications).toEqual([expectedPublication, expectedPublication]));
    } finally { firstPublication.resolve(); }

    const nonOwner: NonNullable<Parameters<typeof createDetachedExecutionRunTranscriptPublisher>[2]>['run'][] = [
      { admittedAccountId: 'other' },
      {},
    ];
    for (const [index, run] of nonOwner.entries()) {
      const publishStorageOnly = createDetachedExecutionRunTranscriptPublisher(runId, sidechainId, { run, installedAccountId: 'owner', onTranscriptChanged });
      await publishStorageOnly('codex', { type: 'tool-call', id: `tool-local-${index}`, callId: 'inspect-log', name: 'Read', input: { file_path: 'log.txt' } });
    }
    expect(await readStepIds()).toEqual(['tool-started', 'tool-finished', 'guest-first',
      ...Array.from({ length: 10 }, (_, index) => `guest-${index}`), ...nonOwner.map((_, index) => `tool-local-${index}`)]);
    expect(observed).toEqual([]);
  });

  it('writes retained Run state only when its stored content changes', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'equal-retained-state', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    } as const;
    const stateWrites = () => filesystemBoundary.openSpy.mock.calls
      .filter(([path]) => String(path).includes('state-') && String(path).endsWith('.tmp')).length;
    await registry.retainExecutionRunState(state);
    const ownerProcessStartTimeMs = (await registry.readRetainedExecutionRunRecord(state.runId))?.ownerProcessStartTimeMs;
    const procReads = () => filesystemBoundary.openSpy.mock.calls
      .filter(([path]) => path === `/proc/${process.pid}/stat`).length;
    const before = procReads();
    for (let index = 0; index < 3; index += 1) await registry.retainExecutionRunState(state);
    expect(stateWrites()).toBe(1);
    await registry.retainExecutionRunState({ ...state, summary: 'Changed checkpoint' });
    expect(stateWrites()).toBe(2);
    if (process.platform === 'linux') {
      expect(ownerProcessStartTimeMs).toEqual(expect.any(Number));
      expect(procReads() - before).toBe(0);
      expect((await registry.readRetainedExecutionRunRecord(state.runId))?.ownerProcessStartTimeMs).toBe(ownerProcessStartTimeMs);
    }
  });

  it('keeps the host checkpoint in memory when a reader overlaps its publication', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'overlapping-retained-read', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    } as const;
    await registry.retainExecutionRunState(state);
    const observing = Promise.withResolvers<void>();
    const resumeObservation = Promise.withResolvers<void>();
    filesystemBoundary.beforeLstat = path => {
      if (!basename(String(path)).startsWith('state-')) return;
      filesystemBoundary.beforeLstat = null;
      observing.resolve();
      return resumeObservation.promise;
    };
    const observer = registry.readRetainedExecutionRunRecord(state.runId);
    try {
      await observing.promise;
      await registry.retainExecutionRunState({ ...state, summary: 'Published checkpoint' });
    } finally {
      resumeObservation.resolve();
    }
    expect((await observer)?.state.summary).toBe('Published checkpoint');

    filesystemBoundary.openSpy.mockClear();
    await registry.retainExecutionRunState({ ...state, summary: 'Next checkpoint' });
    expect(filesystemBoundary.openSpy.mock.calls.filter(([path]) => String(path).endsWith('.sealed'))).toHaveLength(0);
    expect((await registry.readRetainedExecutionRunRecord(state.runId))?.state.summary).toBe('Next checkpoint');
  });

  it('reads a working Run again after another process wrote its state', async () => {
    const state = { runId: 'written-elsewhere', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1,
    } as const;
    const path = join(happyHomeDir, 'tmp', 'daemon-execution-runs',
      `state-${createHash('sha256').update(JSON.stringify([state.runId])).digest('hex')}.sealed`);
    await executionRunRegistry.retainExecutionRunState({ ...state, ownedVendorSessionId: 'vendor-elsewhere' });
    const writtenElsewhere = readFileSync(path);
    await executionRunRegistry.deleteRetainedExecutionRunHistory(state.runId);
    await executionRunRegistry.retainExecutionRunState(state);
    // Another process publishes its state the way every writer does: by rename.
    writeFileSync(`${path}.elsewhere`, writtenElsewhere, { mode: 0o600 });
    renameSync(`${path}.elsewhere`, path);

    // A later checkpoint keeps what the other process added.
    await executionRunRegistry.retainExecutionRunState({ ...state, summary: 'Next checkpoint' });
    expect((await executionRunRegistry.readRetainedExecutionRunRecord(state.runId))?.state)
      .toMatchObject({ ownedVendorSessionId: 'vendor-elsewhere', summary: 'Next checkpoint' });
    unlinkSync(path);
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(state.runId)).toBeNull();
  });

  it('retains the completed answer with a connected service warning', async () => {
    const state = {
      runId: 'completed-with-warning', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Summarize the result', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
      summary: 'The result', latestToolResult: { answer: 'Completed' },
    } as const;
    const warning = {
      v: 1, source: 'account_default', reason: 'connected_account_purpose_catalog_unavailable', phase: 'purpose_binding',
    } as const;

    await executionRunRegistry.retainExecutionRunState(state);
    expect((await executionRunRegistry.readRetainedExecutionRunRecord(state.runId))?.state).toEqual(state);
    await executionRunRegistry.retainExecutionRunState({ ...state, connectedServicesDefaultWarning: warning });
    expect((await executionRunRegistry.readRetainedExecutionRunRecord(state.runId))?.state)
      .toEqual({ ...state, connectedServicesDefaultWarning: warning });
  });

  it.each([
    { kind: 'resting kept', runClass: 'long_lived', working: false, nativeActivity: undefined, expected: 'running' },
    { kind: 'answered kept with background work', runClass: 'long_lived', working: false, nativeActivity: 'active', expected: 'running' },
    { kind: 'working kept', runClass: 'long_lived', working: true, nativeActivity: undefined, expected: 'failed' },
    { kind: 'working finite', runClass: 'bounded', working: true, nativeActivity: undefined, expected: 'failed' },
    { kind: 'answered finite', runClass: 'bounded', working: false, nativeActivity: undefined, expected: 'succeeded' },
  ] as const)('reconciles an absent host for a $kind Run', async ({ runClass, working, nativeActivity, expected }) => {
    const registry = executionRunRegistry;
    const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
    const last = { turnId: 'answered', inputIds: ['first-input'], state: 'completed',
      result: { kind: 'text', value: 'Previous reply' } } as const;
    const state = {
      runId: 'host-loss', callId: 'call', sidechainId: 'side', sessionId: 'parent-session', depth: 1,
      intent: 'agent', backendId: 'codex', backendTarget, instructions: 'Reply',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass, ioMode: 'streaming',
      status: 'running', startedAtMs: 1, turnInFlight: working, notifyParentOnCompletion: true,
      ...(nativeActivity ? { nativeRuntimeActivity: nativeActivity } : {}),
      latestToolResult: last.result.value,
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'install' },
      resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: 'conversation' },
      inputTurns: { occurrenceId: 'occurrence', last: { ...last, inputIds: [...last.inputIds] },
        ...(working ? { current: { turnId: 'working', inputIds: ['second-input'], state: 'active' } } : {}) },
      publishedTurn: { turnId: last.turnId, occurrenceId: 'occurrence', status: 'succeeded' },
    } satisfies Parameters<typeof registry.retainExecutionRunState>[0];
    await registry.retainExecutionRunState(state);
    await registry.writeExecutionRunMarker({
      pid: process.pid, runId: state.runId, happySessionId: state.sessionId, callId: state.callId,
      sidechainId: state.sidechainId, intent: state.intent, backendTarget: state.resumeHandle.backendTarget,
      retentionPolicy: state.retentionPolicy, runClass, ioMode: state.ioMode, status: state.status,
      startedAtMs: state.startedAtMs, updatedAtMs: 2, requesterWorkAttributionV1: state.requesterWorkAttributionV1,
    });
    const before = await registry.readRetainedExecutionRunRecord(state.runId);
    const inventory = createManagedActivityInventory({ producers: [registry.createExecutionRunLiveWorkProducer()] });
    onTestFinished(() => inventory.dispose());
    const readComputer = async () => { await inventory.read(); return (await inventory.readDecision()).kind; };
    const busy = working || runClass === 'bounded' || nativeActivity === 'active';
    await vi.waitFor(async () => expect(await readComputer()).toBe(busy ? 'busy' : 'idle'));
    await registry.gcExecutionRunMarkers({ nowMs: 3, terminalTtlMs: 1_000,
      isPidAlive: () => false, isPidSafeHappyProcess: () => false });
    if (expected === 'running') {
      await vi.waitFor(async () => expect(await readComputer()).toBe('idle'));
      await registry.gcExecutionRunMarkers({ nowMs: 90 * 86_400_000, terminalTtlMs: 1_000,
        isPidAlive: () => false, isPidSafeHappyProcess: () => false });
      await vi.waitFor(async () => expect(await readComputer()).toBe('idle'));
    }
    const recovered = await registry.readRetainedExecutionRunRecord(state.runId);
    expect(recovered?.state.status).toBe(expected);
    if (expected === 'running') {
      expect(recovered).toEqual({ ...before, state: { ...before?.state, nativeRuntimeActivity: undefined } });
      expect(recovered?.state).not.toHaveProperty('nativeRuntimeActivity');
      const rows = await registry.listExecutionRunEntries({ requesterAccountId: 'guest' });
      expect(rows).toEqual([expect.objectContaining({ runId: state.runId, status: 'running', turnInFlight: false })]);
      expect(await registry.listExecutionRunEntries({ requesterAccountId: 'other' })).toEqual([]);
    } else if (expected === 'failed') {
      expect(recovered?.state).toMatchObject({
        error: { code: 'execution_run_host_lost' }, inputTurns: { current: { state: 'failed' } },
      });
    } else {
      expect(recovered?.state.latestToolResult).toBe(last.result.value);
    }
  });

  it('keeps the computer busy in a pause of a voice call until its host is gone', async () => {
    const registry = executionRunRegistry;
    const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
    const call = { runId: 'voice-pause', callId: 'call', sidechainId: 'side', intent: 'voice_agent',
      retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1 } as const;
    await registry.retainExecutionRunState({ ...call, sessionId: null, depth: 0, backendId: 'codex', backendTarget,
      instructions: '', permissionMode: 'read_only', turnInFlight: false });
    await registry.writeExecutionRunMarker({ ...call, pid: process.pid, happySessionId: null,
      backendTarget: readBackendTargetRefV2(backendTarget), updatedAtMs: 2 });
    const inventory = createManagedActivityInventory({ producers: [registry.createExecutionRunLiveWorkProducer()] });
    onTestFinished(() => inventory.dispose());
    const readComputer = async () => { await inventory.read(); return (await inventory.readDecision()).kind; };
    await vi.waitFor(async () => expect(await readComputer()).toBe('busy'));
    await registry.gcExecutionRunMarkers({ nowMs: 3, terminalTtlMs: 1_000,
      isPidAlive: () => false, isPidSafeHappyProcess: () => false });
    await vi.waitFor(async () => expect(await readComputer()).toBe('idle'));
  });

  it('notifies Follow from the retained terminal original and from recovered host loss', async () => {
    const registry = executionRunRegistry;
    const { SessionFollowOccurrenceNotificationSchema } = await import('./sessions/sessionActivityChangedContract');
    const transport = await import('./controlHttp');
    const post = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const state = { runId: 'follow-source', callId: 'call', sidechainId: 'side', sessionId: 'c111111111111111111111111', depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, terminalOccurrenceId: 'terminal-source',
    } as const;
    try {
      await registry.retainExecutionRunState(state);
      const terminal = post.mock.calls.find(([path]) => path === '/session-activity-changed')?.[1];
      expect(terminal).toMatchObject({ sessionId: state.sessionId, followOccurrence: {
        original: { source: { kind: 'execution_run', sessionId: state.sessionId, runId: state.runId }, terminalEventId: 'terminal-source' },
        event: { kind: 'finished' },
      } });
      if (!terminal || typeof terminal !== 'object' || !('followOccurrence' in terminal)) throw new Error('Missing original notification');
      expect(SessionFollowOccurrenceNotificationSchema.safeParse(terminal.followOccurrence).success).toBe(true);
      post.mockClear();
      await registry.retainExecutionRunState({ ...state, runId: 'lost-follow-source', status: 'running',
        terminalOccurrenceId: undefined, finishedAtMs: undefined });
      await registry.reconcileRetainedExecutionRunRecords({ nowMs: 3, isPidAlive: () => false });
      const recovered = await registry.readRetainedExecutionRunRecord('lost-follow-source');
      expect(post.mock.calls.filter(([path]) => path === '/session-activity-changed').map(([, body]) => body)).toContainEqual({
        sessionId: state.sessionId, executionRunId: 'lost-follow-source', followOccurrence: {
          original: { source: { kind: 'execution_run', sessionId: state.sessionId, runId: 'lost-follow-source' },
            terminalEventId: recovered?.state.terminalOccurrenceId }, event: { kind: 'failed_or_stopped' },
        },
      });
    } finally { post.mockRestore(); }
  });

  it('keeps requester hint admission through sealed reload and recovered host loss', async () => {
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-requester-admission', binding: {
      serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine', installationId: 'installation',
      actionId: 'execution.run.start', requestId: 'original-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const transport = await import('./controlHttp');
    const post = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const state = { runId: 'requester-host-loss', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'scm_diff_summary', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      status: 'running', startedAtMs: 1, executionAuthorization,
    } as const;
    try {
      await executionRunRegistry.retainExecutionRunState(state);
      // A later checkpoint without the live launch context must keep the original admission.
      await executionRunRegistry.retainExecutionRunState({ ...state, executionAuthorization: undefined, summary: 'Checkpoint' });
      const reloaded = await executionRunRegistry.readRetainedExecutionRunRecord(state.runId);
      expect(reloaded).toMatchObject({ executionAuthorizationToken: executionAuthorization.token });
      expect(reloaded?.state).not.toHaveProperty('executionAuthorization');
      post.mockClear();
      await executionRunRegistry.reconcileRetainedExecutionRunRecords({ nowMs: 3, isPidAlive: () => false });
      expect((await executionRunRegistry.readRetainedExecutionRunRecord(state.runId))?.state.status).toBe('failed');
      expect(post.mock.calls.filter(([path]) => path === '/session-activity-changed').map(([, body]) => body))
        .toContainEqual({ sessionId: null, executionRunId: state.runId, executionAuthorizationToken: executionAuthorization.token });
    } finally { post.mockRestore(); }
  });

  it('projects running and settled execution markers while retaining material delivery custody', async () => {
    const { createExecutionRunLiveWorkProducer, writeExecutionRunMarker, removeExecutionRunMarker } = executionRunRegistry;
    mkdirSync(join(happyHomeDir, 'tmp', 'daemon-execution-runs'), { recursive: true });
    const producer = createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    try {
      const marker = { pid: 123, runId: 'live-run', happySessionId: 'session', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'backend' as const, backendId: 'codex' }, status: 'running', startedAtMs: 1, updatedAtMs: 1 } satisfies Parameters<typeof writeExecutionRunMarker>[0];
      await writeExecutionRunMarker(marker);
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [
        { category: 'execution_run', ownerRef: 'live-run', attribution: { kind: 'unknown' }, state: 'active' },
      ] });
      await writeExecutionRunMarker({ ...marker, status: 'succeeded', finishedAtMs: 2, updatedAtMs: 2 });
      expect(await producer.read()).toMatchObject({ coverage: 'complete', items: [{ ownerRef: 'live-run', state: 'settled' }] });
      const { retainExecutionRunWorkerUpdate, acknowledgeExecutionRunWorkerUpdate } = executionRunRegistry;
      const pending: import('./executionRunRegistry').RetainedExecutionRunWorkerUpdate = {
        sessionId: 'session', localId: 'completion', update: {
          v: 1, workerKind: 'execution_run', workerId: marker.runId, ownerState: 'succeeded', wake: 'finished',
          headline: 'Run completed', result: 'Result', canInspect: true,
        },
      };
      await retainExecutionRunWorkerUpdate(pending);
      expect(await producer.read()).toMatchObject({ items: [{ ownerRef: 'live-run', state: 'active' }] });
      expect(await acknowledgeExecutionRunWorkerUpdate(pending)).toBe(true);
      expect(await producer.read()).toMatchObject({ items: [{ ownerRef: 'live-run', state: 'settled' }] });
      await removeExecutionRunMarker('live-run');
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [] });
    } finally { unsubscribe(); }
  });

  it('retains admitted marker attribution for the sole inventory but strips it from public Run listings', async () => {
    const { createExecutionRunLiveWorkProducer, writeExecutionRunMarker, listExecutionRunMarkers,
      listExecutionRunMarkersForRehydration, removeExecutionRunMarker } = executionRunRegistry;
    const target = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
    const requesterWorkAttributionV1 = { ...target, accountId: 'bob' };
    mkdirSync(join(happyHomeDir, 'tmp', 'daemon-execution-runs'), { recursive: true });
    const marker = { pid: 123, runId: 'attributed-run', happySessionId: null, callId: 'call', sidechainId: 'side',
      intent: 'review' as const, backendTarget: { kind: 'backend' as const, backendId: 'codex' },
      status: 'running' as const, startedAtMs: 1, updatedAtMs: 1, requesterWorkAttributionV1 };
    const inventory = createManagedActivityInventory({ producers: [createExecutionRunLiveWorkProducer()] });
    try {
      await writeExecutionRunMarker(marker);
      expect(await listExecutionRunMarkersForRehydration()).toEqual([expect.objectContaining({ requesterWorkAttributionV1 })]);
      const observed = await inventory.read();
      expect(observed).toEqual({ coverage: 'complete', items: [
        { category: 'execution_run', ownerRef: marker.runId, attribution: requesterWorkAttributionV1, state: 'active' },
      ] });
      expect(await inventory.readDecision()).toEqual({ kind: 'busy', reasons: ['execution_run'] });
      const project = async () => projectMachineWorkSummary({ inventory: await inventory.read(), target,
        custodianAccountId: 'alice', requesterIdentities: new Map([['bob', { accountId: 'bob', displayName: 'Bob' }]]) });
      expect(await project()).toEqual({ kind: 'current', requesters: [
        { accountId: 'bob', displayName: 'Bob', sessions: 0, tasks: 1, terminals: 0 },
      ] });
      expect((await listExecutionRunMarkers())[0]).not.toHaveProperty('requesterWorkAttributionV1');
      await writeExecutionRunMarker({ ...marker, status: 'succeeded', updatedAtMs: 2, finishedAtMs: 2 });
      // A native watcher edge during an inventory read is deliberately unknown;
      // observe the owner's next coherent settled read rather than bypassing it.
      await vi.waitFor(async () => expect(await project()).toEqual({ kind: 'current', requesters: [] }));
      await removeExecutionRunMarker(marker.runId);
    } finally { inventory.dispose(); }
  });

  it('preserves admitted attribution through private retained Run state and pending delivery after its marker is absent', async () => {
    const { createExecutionRunLiveWorkProducer, retainExecutionRunState, retainExecutionRunWorkerUpdate,
      acknowledgeExecutionRunWorkerUpdate, readRetainedExecutionRunRecords } = executionRunRegistry;
    const target = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
    const attribution = { ...target, accountId: 'bob' };
    mkdirSync(join(happyHomeDir, 'tmp', 'daemon-execution-runs'), { recursive: true });
    const state = { runId: 'private-retained-run', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Private instructions',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    const inventory = createManagedActivityInventory({ producers: [createExecutionRunLiveWorkProducer()] });
    const project = async () => projectMachineWorkSummary({ inventory: await inventory.read(), target,
      custodianAccountId: 'alice', requesterIdentities: new Map([['bob', { accountId: 'bob', displayName: 'Bob' }]]) });
    try {
      await retainExecutionRunState(state, undefined, attribution);
      expect(await readRetainedExecutionRunRecords()).toEqual([expect.objectContaining({ requesterWorkAttributionV1: attribution })]);
      expect((await inventory.read()).items).toEqual([
        { category: 'execution_run', ownerRef: state.runId, attribution, state: 'active' },
      ]);
      expect(await project()).toEqual({ kind: 'current', requesters: [
        { accountId: 'bob', displayName: 'Bob', sessions: 0, tasks: 1, terminals: 0 },
      ] });
      await retainExecutionRunState({ ...state, status: 'succeeded', finishedAtMs: 2 });
      expect(await project()).toEqual({ kind: 'current', requesters: [] });
      const delivery = { sessionId: 'origin-session', localId: 'completion', requesterWorkAttributionV1: attribution,
        update: { v: 1 as const, workerKind: 'execution_run' as const, workerId: state.runId,
          ownerState: 'succeeded' as const, wake: 'finished' as const,
          headline: 'Private headline', result: 'Private result', canInspect: true } };
      await retainExecutionRunWorkerUpdate(delivery);
      expect((await inventory.read()).items).toEqual([
        { category: 'execution_run', ownerRef: state.runId, attribution, state: 'active' },
      ]);
      expect(await project()).toEqual({ kind: 'current', requesters: [
        { accountId: 'bob', displayName: 'Bob', sessions: 0, tasks: 1, terminals: 0 },
      ] });
      expect(JSON.stringify(await project())).not.toMatch(/Private|origin-session|private-retained-run|completion/);
      expect(await acknowledgeExecutionRunWorkerUpdate(delivery)).toBe(true);
      expect(await project()).toEqual({ kind: 'current', requesters: [] });
    } finally { inventory.dispose(); }
  });

  it.each(['legacy', 'conflicting'] as const)('does not hide %s active custody behind an attributed duplicate Run', async (duplicate) => {
    const { createExecutionRunLiveWorkProducer, retainExecutionRunState, writeExecutionRunMarker } = executionRunRegistry;
    const target = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
    const attribution = { ...target, accountId: 'bob' };
    const state = { runId: 'duplicated-run', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    mkdirSync(join(happyHomeDir, 'tmp', 'daemon-execution-runs'), { recursive: true });
    const inventory = createManagedActivityInventory({ producers: [createExecutionRunLiveWorkProducer()] });
    try {
      await retainExecutionRunState(state, undefined, attribution);
      await writeExecutionRunMarker({ pid: process.pid, runId: state.runId, callId: state.callId, sidechainId: state.sidechainId,
        happySessionId: null, intent: 'review', backendTarget: { kind: 'backend', backendId: 'codex' },
        status: 'running', startedAtMs: 1, updatedAtMs: 1,
        ...(duplicate === 'conflicting' ? { requesterWorkAttributionV1: { ...attribution, accountId: 'alice' } } : {}),
      });
      const observed = await inventory.read();
      expect(observed).toEqual({ coverage: 'complete', items: [
        { category: 'execution_run', ownerRef: state.runId, attribution: { kind: 'unknown' }, state: 'active' },
      ] });
      expect(projectMachineWorkSummary({ inventory: observed, target, custodianAccountId: 'alice',
        requesterIdentities: new Map([['bob', { accountId: 'bob', displayName: 'Bob' }]]) }))
        .toEqual({ kind: 'unavailable' });
      expect(await inventory.readDecision()).toEqual({ kind: 'busy', reasons: ['execution_run'] });
    } finally { inventory.dispose(); }
  });

  it('observes external marker writes and fails coverage closed after native watcher failure or corrupt markers', async () => {
    const { createExecutionRunLiveWorkProducer } = executionRunRegistry;
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(directory, { recursive: true });
    const producer = createExecutionRunLiveWorkProducer();
    let changed!: () => void;
    const externalChange = new Promise<void>(resolve => { changed = resolve; });
    const unsubscribe = producer.subscribe(changed);
    try {
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [] });
      const marker = { pid: 123, happySessionId: 'session', runId: 'external-run', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'backend', backendId: 'codex' }, status: 'running', startedAtMs: 1, updatedAtMs: 1 };
      writeFileSync(join(directory, 'run-external-run.json'), JSON.stringify(marker));
      await externalChange;
      expect(await producer.read()).toMatchObject({ coverage: 'complete', items: [{ ownerRef: marker.runId, state: 'active' }] });
      writeFileSync(join(directory, 'run-corrupt.json'), '{invalid');
      expect(await producer.read()).toMatchObject({ coverage: 'unknown', items: [{ ownerRef: marker.runId, state: 'active' }] });
      unlinkSync(join(directory, 'run-corrupt.json'));
      expect(await producer.read()).toMatchObject({ coverage: 'complete' });
      filesystemBoundary.watchers.values().next().value!.emit('error', new Error('Native watcher unavailable'));
      expect(await producer.read('changed')).toMatchObject({ coverage: 'unknown' });
    } finally { unsubscribe(); }
    expect(await producer.read()).toMatchObject({ coverage: 'unknown' });
  });

  it('watches the Run directory again on the next full read after the operating system refused it once', async () => {
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    const marker = { pid: 123, happySessionId: 'session', runId: 'after-refusal', callId: 'call', sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'codex' }, status: 'running', startedAtMs: 1, updatedAtMs: 1 };
    const inventory = createManagedActivityInventory({ producers: [executionRunRegistry.createExecutionRunLiveWorkProducer()], now: () => 10 });
    filesystemBoundary.watchRefusal = 'ENOSPC';
    try {
      expect(await inventory.readDecision()).toEqual({ kind: 'unknown', reasons: ['coverage_unknown'] });
      filesystemBoundary.watchRefusal = null;
      expect(await inventory.readDecision()).toEqual({ kind: 'idle', since: 10 });
      const pushed = new Promise<unknown>(resolve => { inventory.subscribe(resolve); });
      writeFileSync(join(directory, 'run-after-refusal.json'), JSON.stringify(marker));
      expect(await pushed).toEqual({ kind: 'busy', reasons: ['execution_run'] });
    } finally { inventory.dispose(); }
  });

  it('stays unknown while the operating system keeps refusing the watch, and reports the refusal once', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const inventory = createManagedActivityInventory({ producers: [executionRunRegistry.createExecutionRunLiveWorkProducer()] });
    filesystemBoundary.watchRefusal = 'ENOSPC';
    filesystemBoundary.watchAttempts = 0;
    try {
      for (let read = 0; read < 3; read++) {
        expect(await inventory.readDecision()).toEqual({ kind: 'unknown', reasons: ['coverage_unknown'] });
      }
      // The subscription and each full read try once. A passive refresh never does.
      await inventory.read('changed');
      expect(filesystemBoundary.watchAttempts).toBe(4);
      expect(warn.mock.calls).toEqual([[expect.any(String), { code: 'ENOSPC' }]]);
    } finally { inventory.dispose(); warn.mockRestore(); }
  });

  it('covers a fresh empty Run directory on the first read and exposes retained work without a visibility marker', async () => {
    const { createExecutionRunLiveWorkProducer, retainExecutionRunState } = executionRunRegistry;
    const producer = createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    try {
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [] });
      const state = { runId: 'retained-only', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Private input', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
      } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
      await retainExecutionRunState(state);
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [
        { category: 'execution_run', ownerRef: state.runId, attribution: { kind: 'unknown' }, state: 'active' },
      ] });
      await retainExecutionRunState({ ...state, status: 'succeeded', finishedAtMs: 2 });
      expect(await producer.read()).toMatchObject({ items: [{ ownerRef: state.runId, state: 'settled' }] });
    } finally { unsubscribe(); }
  });

  it('shares one pending retained-state read for concurrent live-work observations of unchanged files', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'large-live-work', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'evidence'.repeat(128 * 1024), permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    const producer = registry.createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const firstRead = new Promise<void>(resolve => { entered = resolve; });
    let bodyReads = 0;
    filesystemBoundary.afterProtectedRead = async path => {
      if (String(path).endsWith('.sealed')) { bodyReads++; entered(); await held; }
    };
    const inventory = createManagedActivityInventory({ producers: [producer] });
    const observations = [inventory.read()];
    try {
      await firstRead;
      // Native filesystem invalidations are the system boundary. A burst can
      // arrive while a protected body read is outstanding; inventory and Run
      // projection remain real, including their normal subscription wiring.
      const entry = `state-${createHash('sha256').update(JSON.stringify([state.runId])).digest('hex')}.sealed`;
      for (let event = 0; event < 32; event++) {
        for (const watcher of filesystemBoundary.watchers) watcher.emit('change', 'change', entry);
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      release();
      const results = await Promise.all(observations);
      expect(results.every(result => result.items[0]?.ownerRef === state.runId)).toBe(true);
      await inventory.read();
      expect(bodyReads).toBe(1);
    } finally { release(); await Promise.allSettled(observations); filesystemBoundary.afterProtectedRead = null; inventory.dispose(); unsubscribe(); }
  });

  it.each(['settled', 'removed'] as const)('catches a retained Run becoming %s during an outstanding body read', async outcome => {
    const registry = executionRunRegistry;
    const state = { runId: 'changed-during-read', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    const producer = registry.createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const firstRead = new Promise<void>(resolve => { entered = resolve; });
    filesystemBoundary.afterProtectedRead = async path => {
      if (String(path).endsWith('.sealed')) { entered(); await held; }
    };
    const reading = producer.read();
    try {
      await firstRead;
      filesystemBoundary.afterProtectedRead = null;
      if (outcome === 'settled') await registry.retainExecutionRunState({ ...state, status: 'succeeded', finishedAtMs: 2 });
      else {
        const file = join(happyHomeDir, 'tmp', 'daemon-execution-runs',
          `state-${createHash('sha256').update(JSON.stringify([state.runId])).digest('hex')}.sealed`);
        unlinkSync(file);
        for (const watcher of filesystemBoundary.watchers) watcher.emit('change', 'rename', basename(file));
      }
      release();
      const observed = await reading;
      expect(observed.coverage).toBe('complete');
      expect(observed.items).toEqual(outcome === 'removed' ? [] : [expect.objectContaining({ ownerRef: state.runId, state: 'settled' })]);
    } finally { release(); await reading; filesystemBoundary.afterProtectedRead = null; unsubscribe(); }
  });

  it('opens only changed retained Runs on passive edges and fresh confirmations', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'projected-0', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'evidence'.repeat(1024), permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    for (let index = 0; index < 85; index++) await registry.retainExecutionRunState({ ...state, runId: `projected-${index}` });
    const producer = registry.createExecutionRunLiveWorkProducer();
    const inventory = createManagedActivityInventory({ producers: [producer] });
    let notifications = 0;
    const unsubscribe = inventory.subscribeFacts(() => { notifications++; });
    try {
      expect((await inventory.read()).items).toHaveLength(85);
      let bodyReads = 0;
      filesystemBoundary.afterProtectedRead = async path => { if (String(path).endsWith('.sealed')) bodyReads++; };
      const beforeIgnored = notifications;
      for (const watcher of filesystemBoundary.watchers) watcher.emit('change', 'rename', 'state-unpublished.sealed.tmp-fixture');
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(notifications).toBe(beforeIgnored);
      expect(bodyReads).toBe(0);
      await registry.retainExecutionRunState({ ...state, status: 'succeeded', finishedAtMs: 2 });
      await vi.waitFor(() => expect(notifications).toBeGreaterThan(beforeIgnored));
      // One changed-body admission by the observer; the writer knows its own last
      // write. Unchanged files retain only compact lifecycle facts.
      expect(bodyReads).toBe(1);
      bodyReads = 0;
      const confirmed = await inventory.read();
      expect(confirmed.items.find(item => item.ownerRef === state.runId)?.state).toBe('settled');
      expect(bodyReads).toBe(0);

      // An immediate confirmation must detect out-of-process corruption even
      // before a native watcher has delivered the change.
      const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
      const key = createHash('sha256').update(JSON.stringify([state.runId])).digest('hex');
      writeFileSync(join(directory, `state-${key}.sealed`), 'invalid ciphertext');
      const corrupted = await inventory.read();
      expect(corrupted.coverage).toBe('unknown');
      expect(corrupted.items).toHaveLength(84);
      expect(bodyReads).toBe(1);
    } finally { filesystemBoundary.afterProtectedRead = null; unsubscribe(); inventory.dispose(); }
  });

  it('does not reopen retained Run bodies on each allocator heartbeat', async () => {
    const registry = executionRunRegistry;
    const { startDaemonHeartbeatLoop } = await import('./lifecycle/heartbeat');
    const { configuration } = await import('@/configuration');
    const state = { runId: 'running', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'history'.repeat(16 * 1024), permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    await registry.retainExecutionRunState({ ...state, runId: 'settled', status: 'succeeded', finishedAtMs: 2 });

    const activity = createManagedActivityInventory({ producers: [registry.createExecutionRunLiveWorkProducer()] });
    const trim = vi.fn(async () => true);
    const intervals = vi.spyOn(globalThis, 'setInterval');
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const timer = startDaemonHeartbeatLoop({
      trackedSessionsByKey: new Map(), spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null, currentCliVersion: configuration.currentCliVersion,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: now,
        startedWithCliVersion: configuration.currentCliVersion, daemonLogPath: join(happyHomeDir, 'daemon.log') },
      allocatorMaintenance: { activity, trim },
    });
    clearInterval(timer);
    let bodyReads = 0;
    filesystemBoundary.afterProtectedRead = async path => { if (String(path).endsWith('.sealed')) bodyReads++; };
    try {
      const onHeartbeat = intervals.mock.calls.at(-1)?.[0];
      if (typeof onHeartbeat !== 'function') throw new Error('heartbeat timer missing');
      for (let tick = 0; tick < 10; tick++) {
        now += 30_000;
        await onHeartbeat();
      }
      expect(activity.getCurrentDecision()).toEqual({ kind: 'busy', reasons: ['execution_run'] });
      expect(trim).not.toHaveBeenCalled();
      expect(bodyReads).toBe(2);
    } finally { filesystemBoundary.afterProtectedRead = null; activity.dispose(); intervals.mockRestore(); clock.mockRestore(); }
  });

  it('does not certify a replaced canonical directory through the watcher still attached to its former inode', async () => {
    const { createExecutionRunLiveWorkProducer } = executionRunRegistry;
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(directory, { recursive: true });
    const producer = createExecutionRunLiveWorkProducer();
    const invalidated = vi.fn();
    const unsubscribe = producer.subscribe(invalidated);
    try {
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [] });
      renameSync(directory, `${directory}-moved`);
      mkdirSync(directory);
      await vi.waitFor(() => expect(invalidated).toHaveBeenCalled());
      expect(await producer.read()).toEqual({ coverage: 'unknown', items: [] });
      expect(await producer.read()).toEqual({ coverage: 'complete', items: [] });
    } finally { unsubscribe(); }
  });

  it('opens additive persisted marker fields but refuses corrupt known facts', async () => {
    const { configuration } = await import('@/configuration');
    const { listExecutionRunMarkers, listExecutionRunMarkersForRehydration } = executionRunRegistry;
    const directory = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(directory, { recursive: true });
    const file = join(directory, 'run-run_stored.json');
    const marker = { pid: 123, happySessionId: 'session', runId: 'run_stored', callId: 'call', sidechainId: 'side',
      intent: 'review', backendTarget: { kind: 'backend', backendId: 'codex' }, status: 'running',
      startedAtMs: 1, updatedAtMs: 2, future: true,
      executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence', turnState: 'active_turn', future: true } };
    writeFileSync(file, JSON.stringify(marker));
    expect(await listExecutionRunMarkersForRehydration()).toEqual([expect.objectContaining({ runId: 'run_stored',
      executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence', turnState: 'active_turn' } })]);
    const publicMarker = (await listExecutionRunMarkers())[0];
    expect(publicMarker).toHaveProperty('runId', 'run_stored');
    expect(publicMarker).not.toHaveProperty('future');
    expect(publicMarker).not.toHaveProperty('executionRunBrokerAuthorityV1');
    writeFileSync(file, JSON.stringify({ ...marker, executionRunBrokerAuthorityV1: { ...marker.executionRunBrokerAuthorityV1, turnState: 'invalid' } }));
    expect(await listExecutionRunMarkers()).toEqual([]);
  });

  it('opens additive stored fields and isolates mismatched or corrupt retained records without discarding custody', async () => {
    const { configuration } = await import('@/configuration');
    const { readRetainedExecutionRunRecords, readRetainedExecutionRunHomeKeys, createExecutionRunLiveWorkProducer,
      gcExecutionRunMarkers } = executionRunRegistry;
    const { readOrCreateDeviceLocalSecretStorage } = await import('./deviceLocalSecretStorage');
    const { RetainedExecutionRunRecordSchema } = await import('@/agent/runtime/bridges/executionRun/retainedState');
    const { writeProtectedLocalStateFileAtomic } = await import('@/utils/fs/protectedLocalState');
    const directory = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    const runId = 'run_stored_binding';
    const file = join(directory, `state-${createHash('sha256').update(JSON.stringify([runId])).digest('hex')}.sealed`);
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
    const record = {
      ownerPid: 123, future: true,
      state: {
        runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
        intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Review',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        status: 'failed', startedAtMs: 1, finishedAtMs: 2,
        launch: { secretReferenceOverlay: { v: 1, future: true, bindings: {
          API_KEY: { ref: 'happier:shared-secret:v1:resource', revision: 7, future: { value: true } },
        } } },
      },
    };
    await writeProtectedLocalStateFileAtomic(file, storage.sealJson({ purpose: 'execution_run_state', value: record }));
    const [opened] = await readRetainedExecutionRunRecords();
    expect(opened.state.launch?.secretReferenceOverlay).toEqual({ v: 1, bindings: {
      API_KEY: { ref: 'happier:shared-secret:v1:resource', revision: 7 },
    } });
    expect(opened).not.toHaveProperty('future');
    expect(RetainedExecutionRunRecordSchema.safeParse(record).success).toBe(false);
    const mismatchedEntry = `state-${createHash('sha256').update(JSON.stringify(['another-run'])).digest('hex')}.sealed`;
    const oldFile = join(directory, mismatchedEntry);
    const oldBytes = storage.sealJson({ purpose: 'execution_run_state', value: record });
    await writeProtectedLocalStateFileAtomic(oldFile, oldBytes);
    const diagnostic = vi.spyOn(logger, 'warn');
    try {
      await expect(readRetainedExecutionRunRecords()).resolves.toEqual([opened]);
      expect(diagnostic).toHaveBeenCalledWith(expect.any(String), {
        code: 'execution_run_state_unavailable', entry: mismatchedEntry,
        reason: 'identity_mismatch',
      });
    } finally { diagnostic.mockRestore(); }
    await expect(readRetainedExecutionRunHomeKeys()).rejects.toMatchObject({ code: 'execution_run_home_retention_unavailable' });
    const producer = createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    try { expect((await producer.read()).coverage).toBe('unknown'); } finally { unsubscribe(); }
    expect(readFileSync(oldFile, 'utf8')).toBe(oldBytes);
    record.state.launch.secretReferenceOverlay.bindings.API_KEY.revision = 0;
    await writeProtectedLocalStateFileAtomic(file, storage.sealJson({ purpose: 'execution_run_state', value: record }));
    await expect(readRetainedExecutionRunRecords()).resolves.toEqual([]);
    await expect(gcExecutionRunMarkers({ nowMs: 100, terminalTtlMs: 1,
      isPidAlive: () => false, isPidSafeHappyProcess: () => false })).resolves.toEqual({ removedRunIds: [] });
    expect(readFileSync(oldFile, 'utf8')).toBe(oldBytes);
    expect(existsSync(file)).toBe(true);
  });

  it('reports an unchanged unavailable retained entry once while keeping inventory fail-closed and recovering repaired state', async () => {
    const registry = executionRunRegistry;
    const { configuration } = await import('@/configuration');
    const { readdir } = await import('node:fs/promises');
    const state = { runId: 'unavailable-entry', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    const directory = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    const entry = (await readdir(directory)).find(name => name.startsWith('state-'))!;
    const path = join(directory, entry);
    const goodBytes = readFileSync(path, 'utf8');
    writeFileSync(path, 'unreadable retained state');
    const diagnostic = vi.spyOn(logger, 'warn');
    filesystemBoundary.openSpy.mockClear();
    const inventory = createManagedActivityInventory({ producers: [registry.createExecutionRunLiveWorkProducer()] });
    try {
      for (let read = 0; read < 3; read += 1) {
        expect(await inventory.readDecision()).toEqual({ kind: 'unknown', reasons: ['coverage_unknown'] });
        await expect(registry.readRetainedExecutionRunHomeKeys()).rejects.toMatchObject({ code: 'execution_run_home_retention_unavailable' });
      }
      const unavailableReports = diagnostic.mock.calls.filter(([, detail]) =>
        typeof detail === 'object' && detail !== null && 'code' in detail && detail.code === 'execution_run_state_unavailable');
      expect(unavailableReports).toHaveLength(1);
      expect(filesystemBoundary.openSpy.mock.calls.filter(([openedPath]) => openedPath === path)).toHaveLength(1);
      expect(readFileSync(path, 'utf8')).toBe('unreadable retained state');
      unlinkSync(path);
      expect(await registry.readRetainedExecutionRunRecords()).toEqual([]);
      writeFileSync(path, 'unreadable retained state', { mode: 0o600 });
      const unavailable = vi.fn();
      expect(await registry.readRetainedExecutionRunRecords(unavailable)).toEqual([]);
      expect(unavailable).toHaveBeenCalled();
      expect(diagnostic.mock.calls.filter(([, detail]) => typeof detail === 'object' && detail !== null
        && 'code' in detail && detail.code === 'execution_run_state_unavailable')).toHaveLength(2);
      const active = new Promise<void>(resolve => {
        inventory.subscribe(decision => { if (decision.kind === 'busy') resolve(); });
      });
      writeFileSync(path, goodBytes);
      await active;
      expect(await inventory.readDecision()).toEqual({ kind: 'busy', reasons: ['execution_run'] });
      expect(await registry.readRetainedExecutionRunHomeKeys()).toEqual([state.runId]);
    } finally { inventory.dispose(); diagnostic.mockRestore(); }
  });

  it('shows a Run again after Windows let another program hold its file during one read', async () => {
    const registry = executionRunRegistry;
    await registry.retainExecutionRunState({ runId: 'held-file', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1 });
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    try {
      filesystemBoundary.beforeOpen = path => {
        if (!basename(String(path)).startsWith('state-')) return;
        filesystemBoundary.beforeOpen = null;
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      };
      const unavailable = vi.fn();
      expect(await registry.readRetainedExecutionRunRecords(unavailable)).toEqual([]);
      expect(unavailable).toHaveBeenCalledTimes(1);
      expect((await registry.readRetainedExecutionRunRecords()).map(record => record.state.runId)).toEqual(['held-file']);
    } finally {
      filesystemBoundary.beforeOpen = null;
      platform.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('delivers a worker update after Windows let another program hold its file during one read', async () => {
    const registry = executionRunRegistry;
    const pending: import('./executionRunRegistry').RetainedExecutionRunWorkerUpdate = {
      sessionId: 'parent', localId: 'execution-run-worker-update:held-file', update: {
        v: 1, workerKind: 'execution_run', workerId: 'held-worker-run', ownerState: 'failed',
        wake: 'finished', headline: 'Failed run', result: 'Retained output', canInspect: true,
      },
    };
    await registry.retainExecutionRunWorkerUpdate(pending);
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    try {
      filesystemBoundary.beforeOpen = path => {
        if (!basename(String(path)).startsWith('worker-update-')) return;
        filesystemBoundary.beforeOpen = null;
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      };
      const unavailable = vi.fn();
      expect(await registry.readPendingExecutionRunWorkerUpdates(unavailable)).toEqual([]);
      expect(unavailable).toHaveBeenCalledTimes(1);
      expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([pending]);
    } finally {
      filesystemBoundary.beforeOpen = null;
      platform.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('deletes history after queued checkpoints, including the released marker filename', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'deleted-history', callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'cancelled', startedAtMs: 1, finishedAtMs: 2,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    const currentPath = join(directory, `state-${createHash('sha256').update(JSON.stringify([state.runId])).digest('hex')}.sealed`);
    await registry.writeExecutionRunMarker({ runId: state.runId, pid: process.pid, happySessionId: null,
      callId: state.callId, sidechainId: state.sidechainId, intent: state.intent,
      backendTarget: readBackendTargetRefV2(state.backendTarget), permissionMode: state.permissionMode,
      retentionPolicy: state.retentionPolicy, runClass: state.runClass, ioMode: state.ioMode,
      status: state.status, startedAtMs: state.startedAtMs, finishedAtMs: state.finishedAtMs, updatedAtMs: 2 });
    const priorMarker = join(directory, `run-${state.runId}.json`);
    writeFileSync(priorMarker, readFileSync(join(directory, markerEntry(state.runId))));
    const checkpoint = registry.retainExecutionRunState({ ...state, finishedAtMs: 3 });
    await registry.deleteRetainedExecutionRunHistory(state.runId);
    await checkpoint;
    expect(await registry.readRetainedExecutionRunRecord(state.runId)).toBeNull();
    expect(await registry.listExecutionRunMarkers()).toEqual([]);
    expect(existsSync(currentPath)).toBe(false);
    expect(existsSync(priorMarker)).toBe(false);
  });

  it('ignores the 0.3 development Run state basename without treating the inventory as incomplete', async () => {
    const registry = executionRunRegistry;
    const state = { runId: 'prior-retained-entry', callId: 'call', sidechainId: 'side', sessionId: 'parent-session', depth: 0,
      intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'failed', startedAtMs: 1, finishedAtMs: 2, notifyParentOnCompletion: true,
    } satisfies import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunState;
    await registry.retainExecutionRunState(state);
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    const currentPath = join(directory, `state-${createHash('sha256').update(JSON.stringify([state.runId])).digest('hex')}.sealed`);
    const priorPath = join(directory, `state-${Buffer.from(state.runId).toString('base64url')}.sealed`);
    renameSync(currentPath, priorPath);

    const onUnavailable = vi.fn();
    await expect(registry.readRetainedExecutionRunRecord(state.runId)).resolves.toBeNull();
    await expect(registry.reconcileRetainedExecutionRunRecords({ nowMs: 3 }, onUnavailable)).resolves.toEqual([]);
    await expect(registry.readPendingExecutionRunWorkerUpdates()).resolves.toEqual([]);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('publishes and acknowledges only the current terminal observation without scanning the directory', async () => {
    const registry = executionRunRegistry;
    const pending: import('./executionRunRegistry').RetainedExecutionRunWorkerUpdate = {
      sessionId: 'parent', localId: 'execution-run-worker-update:prior-worker-terminal', update: {
        v: 1, workerKind: 'execution_run', workerId: 'prior-worker-run', ownerState: 'failed',
        wake: 'finished', headline: 'Failed run', result: 'Retained output', canInspect: true,
      },
    };
    await registry.retainExecutionRunWorkerUpdate(pending);
    const directory = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
    const identity = JSON.stringify([pending.update.workerId, pending.localId]);
    const currentPath = join(directory, `worker-update-${createHash('sha256').update(identity).digest('hex')}.sealed`);
    const priorPath = join(directory, `worker-update-${Buffer.from(identity).toString('base64url')}.sealed`);
    renameSync(currentPath, priorPath);

    filesystemBoundary.readdirSpy.mockClear();
    await registry.retainExecutionRunWorkerUpdate(pending);
    expect(filesystemBoundary.readdirSpy).not.toHaveBeenCalledWith(directory);
    expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([pending]);
    filesystemBoundary.readdirSpy.mockClear();
    expect(await registry.acknowledgeExecutionRunWorkerUpdate(pending)).toBe(true);
    expect(filesystemBoundary.readdirSpy).not.toHaveBeenCalledWith(directory);
    expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([]);
  });

  it('strips raw output summaries and diagnostics before marker persistence', async () => {
    const { configuration } = await import('@/configuration');
    const { listExecutionRunMarkers, writeExecutionRunMarker } = executionRunRegistry;
    const marker = DaemonExecutionRunMarkerSchema.parse({
      pid: 123,
      happySessionId: null,
      runId: 'run_bounded_marker',
      callId: 'call_bounded_marker',
      sidechainId: 'side_bounded_marker',
      intent: 'memory_hints' as const,
      backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' as const },
      permissionMode: 'full_access',
      runClass: 'bounded' as const,
      ioMode: 'request_response' as const,
      retentionPolicy: 'ephemeral' as const,
      status: 'failed' as const,
      startedAtMs: 1,
      updatedAtMs: 2,
      finishedAtMs: 2,
      errorCode: 'execution_run_output_limit_exceeded',
      resultSizeBytes: 1024,
      summary: 'raw task output must not persist',
      diagnostics: { rawOutput: 'must-not-persist' },
    });

    await writeExecutionRunMarker(marker);

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('run_bounded_marker'));
    const persisted = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(persisted).toMatchObject({
      permissionMode: 'full_access',
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'ephemeral',
      status: 'failed',
      errorCode: 'execution_run_output_limit_exceeded',
      resultSizeBytes: 1024,
    });
    expect(persisted).not.toHaveProperty('summary');
    expect(persisted).not.toHaveProperty('diagnostics');
    expect(persisted).not.toHaveProperty('happyHomeDir');
    expect(persisted).not.toHaveProperty('resumeHandle');

    const outward = await listExecutionRunMarkers();
    expect(outward[0]).toMatchObject({
      runId: 'run_bounded_marker',
      resultSizeBytes: 1024,
    });
    expect(outward[0]).not.toHaveProperty('summary');
    expect(outward[0]).not.toHaveProperty('diagnostics');
  });

  it('keeps predecessor launch evidence owner-local and omits it from outward marker lists', async () => {
    const { configuration } = await import('@/configuration');
    const {
      listExecutionRunMarkers,
      listExecutionRunMarkersForRehydration,
    } = executionRunRegistry;
    const runId = 'run_22222222-2222-4222-8222-222222222222';
    const markerDir = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(join(markerDir, `run-${runId}.json`), JSON.stringify({
      happyHomeDir: configuration.happyHomeDir,
      pid: 123,
      happySessionId: 'session-1',
      runId,
      callId: 'call-1',
      sidechainId: 'side-1',
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 1,
      executionRunConnectedServicesLaunchV1: {
        v: 1,
        runKey: 'execution_run:11111111-1111-4111-8111-111111111111',
        agentId: 'codex',
        connectedServicesBindings: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'profile',
              profileId: 'team',
            },
          },
        },
        brokerSelectionIdentity: 'sk-must-not-leave-owner',
        runtimeAccountIdentitySelections: [{
          serviceId: 'openai-codex',
          profileId: 'team',
          groupId: null,
          groupGeneration: null,
          providerAccountId: 'ghp_must_not_leave_owner',
          accountLabel: 'Bearer must-not-leave-owner',
          source: 'spawn_selection',
        }],
        connectedServiceSelectionsJson: JSON.stringify([{
          kind: 'profile',
          serviceId: 'openai-codex',
          profileId: 'team',
        }]),
        sessionDirectory: '/workspace',
        materializedRoot: null,
      },
    }));

    const ownerLocal = await listExecutionRunMarkersForRehydration();
    expect(ownerLocal[0]?.executionRunConnectedServicesLaunchV1).toMatchObject({
      brokerSelectionIdentity: 'sk-must-not-leave-owner',
      runtimeAccountIdentitySelections: [{
        providerAccountId: 'ghp_must_not_leave_owner',
        accountLabel: 'Bearer must-not-leave-owner',
      }],
    });

    const outward = await listExecutionRunMarkers();
    expect(outward).toHaveLength(1);
    expect(outward[0]).not.toHaveProperty('executionRunConnectedServicesLaunchV1');
    expect(JSON.stringify(outward)).not.toContain('must-not-leave-owner');
  });

  it('persists terminal cleanup custody owner-locally and omits it from outward marker lists', async () => {
    const {
      listExecutionRunMarkers,
      listExecutionRunMarkersForRehydration,
      writeExecutionRunMarker,
      clearExecutionRunConnectedServicesCleanupReceipt,
    } = executionRunRegistry;
    const runId = 'run_terminal_cleanup_receipt';
    const receipt = {
      v: 1 as const,
      activationId: '55555555-5555-4555-8555-555555555555',
      runKey: runId,
      agentId: 'codex',
    };

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'session-1',
      runId,
      callId: 'call-1',
      sidechainId: 'side-1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 1,
      updatedAtMs: 2,
      finishedAtMs: 2,
      executionRunConnectedServicesCleanupReceiptV1: receipt,
    });

    expect((await listExecutionRunMarkersForRehydration())[0])
      .toHaveProperty('executionRunConnectedServicesCleanupReceiptV1', receipt);
    expect((await listExecutionRunMarkers())[0])
      .not.toHaveProperty('executionRunConnectedServicesCleanupReceiptV1');
    await clearExecutionRunConnectedServicesCleanupReceipt(runId);
    expect((await listExecutionRunMarkersForRehydration())[0])
      .not.toHaveProperty('executionRunConnectedServicesCleanupReceiptV1');
  });

  it('writes markers into a channel-scoped tmp dir for the dev public ring', async () => {
    process.env.HAPPIER_RELEASE_RING = 'dev';
    reloadConfiguration();

    const { configuration } = await import('@/configuration');
    const { writeExecutionRunMarker } = executionRunRegistry;

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_dev_scoped',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 1,
    });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs.dev', markerEntry('run_dev_scoped'));
    expect(existsSync(filePath)).toBe(true);
  });

  it('does not resurrect accepted completion custody when cleanup publishes a stale marker', async () => {
    let pauseCleanupRead = false;
    let cleanupReadReached!: () => void;
    let releaseCleanupRead!: () => void;
    const reached = new Promise<void>((resolve) => { cleanupReadReached = resolve; });
    const released = new Promise<void>((resolve) => { releaseCleanupRead = resolve; });
    const markerPath = join(happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('run_ack_cleanup'));
    // The filesystem is the competing daemon/process boundary; registry logic stays real.
    filesystemBoundary.afterRead = async (path) => {
      if (pauseCleanupRead && path === markerPath) {
        pauseCleanupRead = false;
        cleanupReadReached();
        await released;
      }
    };
    try {
      const registry = executionRunRegistry;
      const pending: import('./executionRunRegistry').RetainedExecutionRunWorkerUpdate = {
        sessionId: 'session-1', localId: 'completion-1', update: {
          v: 1, workerKind: 'execution_run', workerId: 'run_ack_cleanup',
          ownerState: 'succeeded', wake: 'finished', headline: 'Run completed', result: 'First result', canInspect: true,
        },
      };
      await registry.retainExecutionRunWorkerUpdate(pending);
      await registry.writeExecutionRunMarker({
        pid: 123, happySessionId: pending.sessionId, runId: pending.update.workerId,
        callId: 'call-1', sidechainId: 'side-1', intent: 'agent',
        backendTarget: { kind: 'backend', backendId: 'codex' },
        status: 'succeeded', startedAtMs: 1, updatedAtMs: 2, finishedAtMs: 2,
        executionRunConnectedServicesCleanupReceiptV1: {
          v: 1, activationId: '55555555-5555-4555-8555-555555555555', runKey: pending.update.workerId, agentId: 'codex',
        },
      });
      pauseCleanupRead = true;
      const cleanup = registry.clearExecutionRunConnectedServicesCleanupReceipt(pending.update.workerId);
      await reached;
      expect(await registry.acknowledgeExecutionRunWorkerUpdate({ ...pending, sessionId: 'different-session' })).toBe(false);
      expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([pending]);
      expect(await registry.acknowledgeExecutionRunWorkerUpdate(pending)).toBe(true);
      releaseCleanupRead();
      await cleanup;
      expect(await registry.readPendingExecutionRunWorkerUpdates()).toEqual([]);
      expect(await registry.gcExecutionRunMarkers({
        nowMs: 100, terminalTtlMs: 0, isPidAlive: () => false, isPidSafeHappyProcess: () => false,
      })).toEqual({ removedRunIds: [pending.update.workerId] });
    } finally {
      releaseCleanupRead();
      filesystemBoundary.afterRead = null;
    }
  });

  it('uses a unique temp file per marker write to avoid cross-write corruption', async () => {
    const writeFileSpy = filesystemBoundary.writeFileSpy;

    const { writeExecutionRunMarker } = executionRunRegistry;

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_unique_tmp',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 1,
    });

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_unique_tmp',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'succeeded',
      startedAtMs: 1,
      updatedAtMs: 2,
      finishedAtMs: 2,
    });

    const tmpPaths = writeFileSpy.mock.calls.map((call) => call[0]).filter((p) => typeof p === 'string') as string[];
    expect(tmpPaths.length).toBeGreaterThanOrEqual(2);
    expect(tmpPaths[tmpPaths.length - 1]).not.toEqual(tmpPaths[tmpPaths.length - 2]);
  });

  it('allows an admitted successful resume marker to replace the prior terminal marker without clock inference', async () => {
    const { configuration } = await import('@/configuration');
    const { writeExecutionRunMarker } = executionRunRegistry;

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_terminal_wins',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'succeeded',
      startedAtMs: 1,
      updatedAtMs: 2,
      finishedAtMs: 2,
    });

    await writeExecutionRunMarker({
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_terminal_wins',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'running',
      startedAtMs: 1,
      updatedAtMs: 2,
    }, { allowTerminalToRunning: true });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('run_terminal_wins'));
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(parsed.status).toBe('running');
    expect(parsed.updatedAtMs).toBe(2);
  });

  it('does not allow ordinary late running markers to overwrite a terminal marker even with a newer clock', async () => {
    const { configuration } = await import('@/configuration');
    const { writeExecutionRunMarker } = executionRunRegistry;

    const base = {
      pid: 123,
      happySessionId: 'sess-1',
      runId: 'run_terminal_stays_current',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'review' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude' },
      startedAtMs: 1,
    };
    await writeExecutionRunMarker({
      ...base,
      status: 'succeeded',
      updatedAtMs: 3,
      finishedAtMs: 3,
    });
    await writeExecutionRunMarker({ ...base, status: 'running', updatedAtMs: 2 });
    await writeExecutionRunMarker({ ...base, status: 'running', updatedAtMs: 4 });

    const filePath = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('run_terminal_stays_current'));
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(parsed.status).toBe('succeeded');
    expect(parsed.updatedAtMs).toBe(3);
  });

  it('removeExecutionRunMarker should not throw if the marker does not exist', async () => {
    const { removeExecutionRunMarker } = executionRunRegistry;
    await expect(removeExecutionRunMarker('run_missing')).resolves.toBeUndefined();
  });

  it('ignores markers with wrong happyHomeDir and tolerates invalid JSON', async () => {
    const { configuration } = await import('@/configuration');
    const { listExecutionRunMarkers } = executionRunRegistry;

    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'run-wrong.json'),
      JSON.stringify({ happyHomeDir: '/other', runId: 'x', pid: 1 }, null, 2),
      'utf-8',
    );
    writeFileSync(join(dir, 'run-bad.json'), '{', 'utf-8');

    const markers = await listExecutionRunMarkers();
    expect(markers).toEqual([]);
  });

  it('recovers a valid orphan temp marker when the final marker file is missing', async () => {
    const { configuration } = await import('@/configuration');
    const { listExecutionRunMarkers } = executionRunRegistry;

    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'run-run_tmp_only.json.tmp-123'),
      JSON.stringify({
        happyHomeDir: configuration.happyHomeDir,
        pid: 123,
        happySessionId: 'sess-1',
        runId: 'run_tmp_only',
        callId: 'call_1',
        sidechainId: 'side_1',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        permissionMode: 'workspace_write',
        runClass: 'long_lived',
        ioMode: 'request_response',
        retentionPolicy: 'resumable',
        status: 'running',
        startedAtMs: 1,
        updatedAtMs: 2,
      }),
      'utf-8',
    );

    const markers = await listExecutionRunMarkers();
    expect(markers.map((marker) => marker.runId)).toEqual(['run_tmp_only']);
  });

  it('removeExecutionRunMarker also removes orphan temp marker files for the run', async () => {
    const { configuration } = await import('@/configuration');
    const { removeExecutionRunMarker } = executionRunRegistry;

    const dir = join(configuration.happyHomeDir, 'tmp', 'daemon-execution-runs');
    mkdirSync(dir, { recursive: true });
    const tempPath = join(dir, `${markerEntry('run_tmp_cleanup')}.tmp-123`);
    writeFileSync(
      tempPath,
      JSON.stringify({
        happyHomeDir: configuration.happyHomeDir,
        pid: 123,
        happySessionId: 'sess-1',
        runId: 'run_tmp_cleanup',
        callId: 'call_1',
        sidechainId: 'side_1',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        permissionMode: 'workspace_write',
        runClass: 'long_lived',
        ioMode: 'request_response',
        retentionPolicy: 'resumable',
        status: 'running',
        startedAtMs: 1,
        updatedAtMs: 2,
      }),
      'utf-8',
    );

    const predecessorPath = join(dir, 'run-run_tmp_cleanup.json.tmp-predecessor');
    writeFileSync(predecessorPath, readFileSync(tempPath));
    const incompletePath = join(dir, `${markerEntry('run_tmp_cleanup')}.tmp-incomplete`);
    writeFileSync(incompletePath, '{');
    await removeExecutionRunMarker('run_tmp_cleanup');
    expect(existsSync(tempPath)).toBe(false);
    expect(existsSync(predecessorPath)).toBe(false);
    expect(existsSync(incompletePath)).toBe(false);
  });

  it('gcExecutionRunMarkers removes stale terminal markers and markers for dead pids', async () => {
    const {
      clearExecutionRunConnectedServicesCleanupReceipt,
      gcExecutionRunMarkers,
      listExecutionRunMarkers,
      writeExecutionRunMarker,
    } = executionRunRegistry;

    const nowMs = Date.now();
    await writeExecutionRunMarker({
      pid: 111,
      happySessionId: 'sess-1',
      runId: 'run_keep_running',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'running',
      startedAtMs: nowMs - 10_000,
      updatedAtMs: nowMs - 5_000,
    });

    await writeExecutionRunMarker({
      pid: 222,
      happySessionId: 'sess-2',
      runId: 'run_remove_terminal',
      callId: 'call_2',
      sidechainId: 'side_2',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'succeeded',
      startedAtMs: nowMs - 50_000,
      updatedAtMs: nowMs - 40_000,
      finishedAtMs: nowMs - 30_000,
    });

    await writeExecutionRunMarker({
      pid: 333,
      happySessionId: 'sess-3',
      runId: 'run_remove_dead_pid',
      callId: 'call_3',
      sidechainId: 'side_3',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'running',
      startedAtMs: nowMs - 10_000,
      updatedAtMs: nowMs - 9_000,
    });

    await writeExecutionRunMarker({
      pid: 444,
      happySessionId: 'sess-4',
      runId: 'run_keep_cleanup_receipt',
      callId: 'call_4',
      sidechainId: 'side_4',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'codex' },
      status: 'succeeded',
      startedAtMs: nowMs - 50_000,
      updatedAtMs: nowMs - 40_000,
      finishedAtMs: nowMs - 30_000,
      executionRunConnectedServicesCleanupReceiptV1: {
        v: 1,
        activationId: '77777777-7777-4777-8777-777777777777',
        runKey: 'run_keep_cleanup_receipt',
        agentId: 'codex',
      },
    });

    await gcExecutionRunMarkers({
      nowMs,
      terminalTtlMs: 10_000,
      isPidAlive: (pid: number) => pid !== 333,
      isPidSafeHappyProcess: (pid: number) => pid === 111 || pid === 222 || pid === 333 || pid === 444,
    });

    const markers = await listExecutionRunMarkers();
    const ids = markers.map((m) => m.runId).sort();
    expect(ids).toEqual(['run_keep_cleanup_receipt', 'run_keep_running']);

    await clearExecutionRunConnectedServicesCleanupReceipt(
      'run_keep_cleanup_receipt',
    );
    await gcExecutionRunMarkers({
      nowMs,
      terminalTtlMs: 10_000,
      isPidAlive: () => true,
      isPidSafeHappyProcess: () => true,
    });
    expect((await listExecutionRunMarkers()).map((marker) => marker.runId))
      .toEqual(['run_keep_running']);
  });

  it('keeps the ended ephemeral starter until its child Session return is settled', async () => {
    const registry = executionRunRegistry;
    const runId = 'ended-ephemeral-starter';
    const childId = 'accepted-child-session';
    await registry.retainExecutionRunState({
      runId, callId: 'original-call', sidechainId: 'original-call', sessionId: 'host-session',
      depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      backendId: 'codex', instructions: 'Start a Session', permissionMode: 'default',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    });
    await registry.retainExecutionRunStartedSession(runId, { sessionId: childId });
    const sweep = () => registry.gcExecutionRunMarkers({
      nowMs: 10_000, terminalTtlMs: 10, isPidAlive: () => false, isPidSafeHappyProcess: () => false,
      expiredEphemeralRunsOnly: true,
    });

    await sweep();
    expect((await registry.readRetainedExecutionRunRecord(runId))?.startedSessions).toEqual([{ sessionId: childId }]);
    await registry.updateRetainedExecutionRunStartedSession(runId, childId, { delivered: true });
    await sweep();
    expect(await registry.readRetainedExecutionRunRecord(runId)).toBeNull();
  });

  it('bounds steady-state live-work observation I/O to 1 readdir, 0 unchanged marker reads, 0 key opens, and hoisted dir/key lstats', async () => {
    const registry = executionRunRegistry;
    const runCount = 25;
    for (let index = 0; index < runCount; index++) {
      const runId = `steady-run-${index}`;
      await registry.writeExecutionRunMarker({
        pid: process.pid,
        happySessionId: `sess-${index}`,
        runId,
        callId: `call-${index}`,
        sidechainId: `call-${index}`,
        intent: 'review',
        backendTarget: { kind: 'backend', backendId: 'codex' },
        permissionMode: 'read_only',
        runClass: 'bounded',
        ioMode: 'request_response',
        retentionPolicy: 'resumable',
        status: 'running',
        startedAtMs: 1000 + index,
        updatedAtMs: 1000 + index,
      });
      await registry.retainExecutionRunState({
        runId,
        callId: `call-${index}`,
        sidechainId: `call-${index}`,
        sessionId: `sess-${index}`,
        depth: 0,
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        backendId: 'codex',
        instructions: 'steady-state-test',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'bounded',
        ioMode: 'request_response',
        status: 'running',
        startedAtMs: 1000 + index,
      });
    }

    const producer = registry.createExecutionRunLiveWorkProducer();
    const unsubscribe = producer.subscribe(() => {});
    try {
      const initial = await producer.read();
      expect(initial.coverage).toBe('complete');
      expect(initial.items).toHaveLength(runCount);

      // 1. Steady-state unchanged confirmation read:
      //    - 1 readdir (shared across markers, retained states, and worker updates; not 3)
      //    - 0 mkdir calls during read
      //    - 0 marker readFile calls (all 25 markers verified by stat identity)
      //    - 0 protected file / key file opens (all 25 sealed states verified by stat identity)
      //    - hoisted dir/key lstat: <= 1 dir + 1 key + 25 markers + 25 states = 52 (not 76+)
      filesystemBoundary.readdirSpy.mockClear();
      filesystemBoundary.readFileSpy.mockClear();
      filesystemBoundary.openSpy.mockClear();
      filesystemBoundary.lstatSpy.mockClear();
      filesystemBoundary.mkdirSpy.mockClear();

      const confirmed = await producer.read();
      expect(confirmed.coverage).toBe('complete');
      expect(confirmed.items).toHaveLength(runCount);
      expect(filesystemBoundary.readdirSpy).toHaveBeenCalledTimes(1);
      expect(filesystemBoundary.mkdirSpy).toHaveBeenCalledTimes(0);
      expect(filesystemBoundary.readFileSpy).toHaveBeenCalledTimes(0);
      expect(filesystemBoundary.openSpy).toHaveBeenCalledTimes(0);
      expect(filesystemBoundary.lstatSpy.mock.calls.length).toBeLessThanOrEqual(runCount * 2 + 2);

      // 2. Mutating only 1 marker re-reads only that 1 marker (not all 25) and 0 sealed/key opens.
      await registry.writeExecutionRunMarker({
        pid: process.pid,
        happySessionId: 'sess-0',
        runId: 'steady-run-0',
        callId: 'call-0',
        sidechainId: 'call-0',
        intent: 'review',
        backendTarget: { kind: 'backend', backendId: 'codex' },
        permissionMode: 'read_only',
        runClass: 'bounded',
        ioMode: 'request_response',
        retentionPolicy: 'resumable',
        status: 'succeeded',
        startedAtMs: 1000,
        updatedAtMs: 2000,
        finishedAtMs: 2000,
      });

      filesystemBoundary.readdirSpy.mockClear();
      filesystemBoundary.readFileSpy.mockClear();
      filesystemBoundary.openSpy.mockClear();
      filesystemBoundary.lstatSpy.mockClear();

      const afterOneMarkerChange = await producer.read();
      expect(afterOneMarkerChange.coverage).toBe('complete');
      expect(afterOneMarkerChange.items).toHaveLength(runCount);
      expect(filesystemBoundary.readdirSpy).toHaveBeenCalledTimes(1);
      expect(filesystemBoundary.readFileSpy).toHaveBeenCalledTimes(1);
      expect(filesystemBoundary.openSpy).toHaveBeenCalledTimes(0);

      // 3. Out-of-process corruption of a marker file is detected immediately on confirmation read.
      const corruptPath = join(happyHomeDir, 'tmp', 'daemon-execution-runs', markerEntry('steady-run-1'));
      writeFileSync(corruptPath, '{corrupt json');
      filesystemBoundary.readFileSpy.mockClear();
      const afterCorrupt = await producer.read();
      expect(afterCorrupt.coverage).toBe('unknown');
      expect(filesystemBoundary.readFileSpy).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});

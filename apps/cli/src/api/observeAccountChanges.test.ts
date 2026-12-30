import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows';

// Boundary fixture: Socket.IO delivery and HTTP storage are the two external
// carriers; the connection supervisor, Account observer and Run owner stay real.
const wire = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
  };
  const socket = {
    connected: false,
    deferConnect: false,
    io: { opts: {}, timeout() {}, on() {}, off() {} },
    on(event: string, listener: (...args: unknown[]) => void) {
      const group = listeners.get(event) ?? new Set(); group.add(listener); listeners.set(event, group);
    },
    off(event: string, listener: (...args: unknown[]) => void) { listeners.get(event)?.delete(listener); },
    connect() { if (!socket.deferConnect) finishConnect(); },
    disconnect() { socket.connected = false; emit('disconnect', 'client disconnect'); },
    removeAllListeners() { listeners.clear(); },
    offAny() {},
  };
  const finishConnect = () => { socket.connected = true; emit('connect'); };
  return { socket, emit, finishConnect, post: vi.fn(), io: vi.fn(() => socket) };
});
vi.mock('socket.io-client', () => ({ io: wire.io }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, post: wire.post } };
});

import { createWorkflowRunStorageClient, type WorkflowRunStorageOperation } from '@/daemon/workflows/workflowRunStorageClient';
import { observeAccountChanges } from './observeAccountChanges';
import credentialAxios from './client/credentialAxios';
import { runGrowthSeoCrawl } from '@/plugins/runtime/invocation/services/growthSeoCrawl';

it('waits for the admitted SEO crawl without repeating requester checks or polling the Run', async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  const siteId = 'site-one';
  const runId = 'run-one';
  const accountId = 'requester-account';
  const automationId = `seo-crawl-${createHash('sha256').update(JSON.stringify([accountId, siteId])).digest('hex')}`;
  const serverHttpBaseUrl = 'https://crawl-home.test';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const request = vi.spyOn(credentialAxios, 'request').mockResolvedValue({ status: 200, data: {
    id: automationId, name: 'Crawl', description: null, enabled: true, targetType: null, existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
  } });
  const post = vi.spyOn(credentialAxios, 'post').mockResolvedValue({ status: 202, data: { ok: true, automationId, runId } });
  const isCurrent = vi.fn(async () => true);
  let state: 'running' | 'failed' = 'running';
  const runPath = `${serverHttpBaseUrl}/v3/automations/${automationId}/runs/${runId}`;
  const get = vi.spyOn(credentialAxios, 'get').mockImplementation(async (url) => ({ status: 200, data: url === runPath ? {
    id: runId, automationId, revision: 1, triggerId: null, triggerRetired: false, state,
    cause: { kind: 'manual', invokedAt: 1 }, dueAt: 1, claimedAt: 1, startedAt: 1,
    finishedAt: state === 'failed' ? 2 : null, claimedByMachineId: null, leaseExpiresAt: null, attempt: 1,
    errorCode: state === 'failed' ? 'crawl_usage_limited' : null, producedSessionId: null,
    executionDispatchState: null, executionAttempt: 0, replyHandoffState: 'none', replyHandoffAttempt: 0,
    replyHandoffDueAt: null, createdAt: 1, updatedAt: 2, triggerEvidenceEnvelope: null,
    executionInputEnvelope: null, resultEnvelope: null, legacySummaryCiphertext: null,
    executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [],
  } : { rows: [] } }));
  const result = runGrowthSeoCrawl({ credentials: { token, encryption: null }, serverHttpBaseUrl, isCurrent },
    siteId, { baseUrl: 'https://example.test', displayName: 'Example', maxPages: 1 }, 'fixture', caller.signal);
  const settled = result.then(value => ({ value }), error => ({ error }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect.soft(get).toHaveBeenCalledTimes(1);
    expect.soft(isCurrent).toHaveBeenCalledTimes(1);
    state = 'failed';
    wire.emit('update', { id: 'terminal', seq: 2, createdAt: 2, body: {
      t: 'automation-run-updated', runId, automationId, state, scheduledAt: 1, startedAt: 1, finishedAt: 2,
      updatedAt: 2, machineId: null, attempt: 1,
    } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled).toEqual({ value: { ok: false, error: 'crawl_usage_limited' } });
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      runPath, runPath, `${serverHttpBaseUrl}/v1/growth/sites/${siteId}/rows?kind=crawl&take=1&idPrefix=${runId}`,
    ]);
    expect(isCurrent).toHaveBeenCalledTimes(1);
  } finally {
    caller.abort();
    await settled;
    request.mockRestore(); post.mockRestore(); get.mockRestore(); vi.useRealTimers();
  }
});

it('saves the Automation of a site with a very long name under a name that fits', async () => {
  const created: unknown[] = [];
  const get = vi.spyOn(credentialAxios, 'get').mockImplementation(async url => {
    if (String(url).includes('/account/encryption')) return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    throw new Error(`Unexpected read ${url}`);
  });
  const request = vi.spyOn(credentialAxios, 'request').mockImplementation(async config => {
    if (config.method !== 'POST') return { status: 404, data: {} };
    created.push(config.data);
    return { status: 200, data: { id: z.object({ automationId: z.string() }).parse(config.data).automationId, name: 'Crawl', description: null, enabled: true, targetType: null,
      existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
      observationOnly: { kind: 'observationOnly', templateVersion: 1 } } };
  });
  const post = vi.spyOn(credentialAxios, 'post').mockResolvedValue({ status: 409, data: { ok: false, error: 'crawl_usage_limited' } });
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'requester-account' })).toString('base64url')}.fixture`;
  try {
    expect(await runGrowthSeoCrawl({ credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://crawl-home.test', isCurrent: async () => true },
      'site-one', { baseUrl: 'https://example.test', displayName: 'Garden '.repeat(40).trim(), maxPages: 1 }, 'fixture',
      new AbortController().signal)).toEqual({ ok: false, error: 'crawl_usage_limited' });
    const { name } = z.object({ executionRecipe: z.object({ template: z.object({ v: z.object({ display: z.object({ name: z.string() }) }) }) }) })
      .parse(created[0]).executionRecipe.template.v.display;
    expect(name).toBe(`Crawl · ${'Garden '.repeat(17).trim()}`);
    expect(name.length).toBeLessThanOrEqual(128);
  } finally { get.mockRestore(); request.mockRestore(); post.mockRestore(); }
});

describe('Entity-scoped Account observation cost', () => {
  it('only wakes for an exact Artifact row on the requesting Account socket', async () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    const { observeAccountChangeRows } = await import('./observeAccountChanges');
    const subscription = observeAccountChangeRows({ token: 'requester-token', serverUrl: 'https://exact-home.test',
      kinds: ['artifact'] }, {
      onRows: rows => { if (rows.some(row => row.kind === 'artifact' && row.entityId === 'view')) wake(); },
      onReconnected: wake,
      onError: error => { throw error; },
    });
    const emit = (kind: string, entityId: string, cursor: number) => wire.emit('update', {
      id: `wake-${cursor}`, seq: cursor, createdAt: cursor,
      body: { t: 'account-change', rows: { v: 1, after: cursor - 1,
        page: { full: false, nextCursor: cursor, changes: [{ kind, entityId, cursor, changedAt: cursor }] } } },
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(wire.io).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
        auth: expect.objectContaining({ token: 'requester-token' }),
      }));
      expect(wake).toHaveBeenCalledTimes(0);
      emit('artifact', 'other-view', 1);
      emit('account', 'view', 2);
      wire.emit('update', { id: 'legacy', seq: 3, createdAt: 3, body: { t: 'update-artifact', artifactId: 'view' } });
      expect(wake).toHaveBeenCalledTimes(0);
      emit('artifact', 'view', 4);
      expect(wake).toHaveBeenCalledTimes(1);
      await subscription.dispose();
      emit('artifact', 'view', 5);
      expect(wake).toHaveBeenCalledTimes(1);
    } finally {
      await subscription.dispose();
      vi.useRealTimers();
    }
  });

  it('wakes only addressed readers and preserves coarse and reconnect recovery', async () => {
    vi.useFakeTimers();
    const scopes = Array.from({ length: 64 }, (_, index) => index < 32 ? `approval-${index}` : `workflow-run:${index}`);
    const reads = scopes.map(() => vi.fn());
    const coarseRead = vi.fn();
    const onError = vi.fn();
    const observers = scopes.map((entityId, index) => observeAccountChanges({
      token: 'account-token', serverUrl: 'https://exact-home.test', entityId,
    }, { onChange: reads[index]!, onError }));
    observers.push(observeAccountChanges({ token: 'account-token', serverUrl: 'https://exact-home.test' },
      { onChange: coarseRead, onError }));
    const emitChange = (body: unknown) => wire.emit('update', { id: 'wake', seq: 1, createdAt: 1, body });
    const readCount = () => reads.reduce((sum, read) => sum + read.mock.calls.length, 0);
    const clearReads = () => { for (const read of reads) read.mockClear(); coarseRead.mockClear(); };
    try {
      await vi.advanceTimersByTimeAsync(0);
      clearReads();
      for (let index = 0; index < 100; index++) {
        emitChange({ t: 'account-change', changeKinds: ['machine'], entityIds: [`machine-${index}`] });
      }
      expect(readCount()).toBe(0);
      expect(coarseRead).toHaveBeenCalledTimes(100);
      for (const index of [0, 32]) {
        emitChange({ t: 'account-change', changeKinds: [index === 0 ? 'artifact' : 'account'], entityIds: [scopes[index]] });
      }
      expect(readCount()).toBe(2);
      expect(reads[0]).toHaveBeenCalledTimes(1);
      expect(reads[32]).toHaveBeenCalledTimes(1);
      clearReads();
      emitChange({ t: 'update-artifact', artifactId: 'other' });
      emitChange({ t: 'delete-artifact', artifactId: 'other' });
      expect(readCount()).toBe(0);
      emitChange({ t: 'update-artifact', artifactId: scopes[0] });
      emitChange({ t: 'delete-artifact', artifactId: scopes[1] });
      expect(readCount()).toBe(2);
      expect(reads[0]).toHaveBeenCalledTimes(1);
      expect(reads[1]).toHaveBeenCalledTimes(1);
      for (const body of [
        { t: 'account-change' },
        { t: 'account-change', entityIds: ['other'] },
        { t: 'account-change', changeKinds: ['artifact'] },
        { t: 'account-change', changeKinds: ['future-kind'], entityIds: ['other'] },
      ]) {
        clearReads();
        emitChange(body);
        expect(readCount()).toBe(scopes.length);
        expect(coarseRead).toHaveBeenCalledTimes(1);
      }
      clearReads();
      wire.emit('connect');
      expect(readCount()).toBe(scopes.length);
      expect(coarseRead).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      await Promise.all(observers.map(observer => observer.dispose()));
      vi.useRealTimers();
    }
  });
});

describe('Account-fed Workflow wait through the existing CLI transport', () => {
  afterEach(() => { wire.socket.deferConnect = false; vi.useRealTimers(); vi.clearAllMocks(); });
  it.each(['terminal push', 'reconnect', 'failed initial connection', 'no feed'] as const)('reads only the baseline and any required outcome via %s', async (source) => {
    vi.useFakeTimers();
    const runId = '11111111-1111-4111-8111-111111111111';
    const run = WorkflowRunSummaryV1Schema.parse({
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, ownerAccountId: 'account-a', sourceArtifactId: null, visibleTeamId: null,
      origin: { kind: 'direct' }, state: 'running', revision: 1, machineId: 'offline-machine',
      workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    wire.io.mockClear();
    let completed = source === 'no feed' || source === 'failed initial connection';
    const operations: string[] = [];
    wire.post.mockImplementation(async (_url: string, body: Readonly<{ operation: string }>) => {
      operations.push(body.operation);
      return { status: 200, data: { observation: completed ? 'terminal' : 'waiting', ...(completed ? { matchedCondition: 'terminal' } : {}),
        run: { ...run, state: completed ? 'succeeded' : 'running' } } };
    });
    let authorize = () => {};
    // The push can attach while the existing request is still preparing its
    // credentials. A later push, after dispatch, can still require catch-up.
    const headersReady = new Promise<void>(resolve => { authorize = resolve; });
    const storage = createWorkflowRunStorageClient({
      token: 'account-token', serverHttpBaseUrl: 'https://exact-home.test',
      resolveAuthorizationHeaders: async () => {
        await headersReady;
        return { Authorization: 'Bearer account-token' };
      },
    });
    const owner = createWorkflowAccountRunActionOwner({
      storage: {
        ...(source === 'no feed' ? {} : { observeChanges: storage.observeChanges }),
        // The same opaque storage adapter used by createCliActionDeps.
        execute: (operation, options) => storage.execute(operation as WorkflowRunStorageOperation, options),
      },
      definitions: { get: async () => { throw new Error('wait_does_not_read_definitions'); } },
      resolveEncryption: async () => { throw new Error('structural_wait_does_not_need_keys'); },
      resolveAccountId: async () => 'account-a', normalizeAbsolutePath: () => null, randomBytes: (length) => new Uint8Array(length),
    });
    const caller = new AbortController();
    wire.socket.deferConnect = true;
    const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId, conditions: ['terminal'] }, context: { signal: caller.signal } });
    try {
      await vi.advanceTimersByTimeAsync(0);
      if (source === 'failed initial connection') {
        wire.emit('connect_error', new Error('test transport unavailable'));
      } else if (source !== 'no feed') {
        wire.finishConnect();
      }
      authorize();
      if (source === 'terminal push' || source === 'reconnect') {
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(10_000);
        const entityId = `workflow-run:${runId}`;
        const push = (cursor: number, terminal: boolean) => wire.emit('update', {
          id: `wake-${cursor}`, seq: cursor, createdAt: cursor,
          body: { t: 'account-change', changeKinds: ['account'], entityIds: [entityId], rows: {
            v: 1, after: cursor - 1, page: { full: false, nextCursor: cursor, changes: [
              { kind: 'account', entityId, cursor, changedAt: cursor, hint: { workflowRun: {
                summary: terminal ? { sourceArtifactId: null, automationId: null } : null,
                attentionChanged: terminal, previousCursor: cursor > 1 ? cursor - 1 : null,
              } } },
            ] },
          } },
        });
        for (let cursor = 1; cursor < 4; cursor += 1) {
          push(cursor, false);
          await vi.advanceTimersByTimeAsync(0);
        }
        completed = true;
        if (source === 'terminal push') push(4, true);
        else wire.emit('connect'); // Terminal was missed offline.
      }
      await expect(pending).resolves.toMatchObject({ observation: 'terminal', run: { state: 'succeeded', machineId: 'offline-machine' } });
      expect(operations).toEqual(source === 'terminal push' || source === 'reconnect' ? ['wait', 'wait'] : ['wait']);
    } finally { authorize(); caller.abort(); }
    expect(wire.socket.connected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(wire.io).toHaveBeenCalledTimes(source === 'no feed' ? 0 : 1);
    expect(wire.post.mock.calls.every(([url]) => url === 'https://exact-home.test/v3/automations/runs/workflow-storage')).toBe(true);
    if (source !== 'no feed') {
      expect(wire.io).toHaveBeenCalledWith('https://exact-home.test/', expect.objectContaining({
        auth: expect.objectContaining({ clientType: 'user-scoped', token: 'account-token' }),
      }));
    }
  });

  it('streams terminal catch-up over the Account socket until this observer is cancelled', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    try {
      const runId = '11111111-1111-4111-8111-111111111111';
      let run = WorkflowRunSummaryV1Schema.parse({
        failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: runId, ownerAccountId: 'account-a', sourceArtifactId: null, visibleTeamId: null,
        origin: { kind: 'direct' }, state: 'running', revision: 1, machineId: 'offline-machine',
        attentionRequired: false, workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      });
      wire.post.mockImplementation(async () => ({ status: 200, data: {
        observation: run.state === 'succeeded' ? 'terminal' : 'waiting',
        ...(run.state === 'succeeded' ? { matchedCondition: 'terminal' } : {}), run,
      } }));
      const storage = createWorkflowRunStorageClient({ token: 'account-token', serverHttpBaseUrl: 'https://exact-home.test' });
      const owner = createWorkflowAccountRunActionOwner({
        storage: { ...storage, execute: (operation, options) => storage.execute(operation as WorkflowRunStorageOperation, options) },
        definitions: { get: async () => { throw new Error('watch_does_not_read_definitions'); } },
        resolveEncryption: async () => { throw new Error('summary_watch_does_not_need_keys'); },
        resolveAccountId: async () => 'account-a', normalizeAbsolutePath: () => null,
        randomBytes: (length) => new Uint8Array(length),
      });
      const snapshots: unknown[] = [];
      const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId }, context: {
        signal: controller.signal, onWaitSnapshot: snapshot => { snapshots.push(snapshot); },
      } });
      const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots).toEqual([{ run }]);
      const initialReads = wire.post.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(wire.post.mock.calls).toHaveLength(initialReads);
      run = { ...run, state: 'succeeded', revision: 2 };
      wire.emit('connect'); // Re-read terminal facts missed while disconnected.
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots).toEqual([expect.objectContaining({ run: expect.objectContaining({ state: 'running' }) }), { run }]);
      expect(wire.socket.connected).toBe(true);
      controller.abort();
      await cancelled;
      expect(wire.socket.connected).toBe(false);
      const finalReads = wire.post.mock.calls.length;
      wire.emit('update', { id: 'late', seq: 2, createdAt: 2, body: { t: 'account-change' } });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(wire.post.mock.calls).toHaveLength(finalReads);
      expect(wire.post.mock.calls.every(([, body]) => body.operation === 'wait')).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { controller.abort(); }
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { encodeBase64 } from '@happier-dev/protocol';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, PluginInstallationManifestPublisherHeaderV1Schema } from '@happier-dev/protocol/plugins/installations/manifests';
import * as currentMachineInstallation from '@/daemon/identity/currentMachineInstallation';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const { default: axios } = await importOriginal<typeof import('axios')>();
  return { default: { defaults: {}, getUri: axios.getUri.bind(axios), isAxiosError: axios.isAxiosError, interceptors: { request: { use: vi.fn() } }, get, post } };
});

import type { CreatePluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol';
import { WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { captureServerHttpBaseUrl, publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';

describe('workflow Run storage client', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); });

  it('reads the same invocation again after an HTTP timeout with the managed connection online', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const state = { phase: 'online', lastConnectedAt: 1 } as const;
    const client = createWorkflowRunStorageClient({ token: 'requester', serverHttpBaseUrl: 'https://home.test',
      homeReadConnection: { read: () => state, subscribe(listener) { listener(state); return () => {}; } },
    });
    const operation = { operation: 'invocations.get', runId: 'test-run', invocationId: 'peer-input' } as const;
    const saved = { index: { id: 'peer-input', lifecycle: 'completed' }, contentEnvelope: 'saved-answer' };
    post.mockRejectedValueOnce(Object.assign(new Error('HTTP request timed out'), { code: 'ETIMEDOUT' }))
      .mockResolvedValueOnce({ data: saved });
    const result = client.execute(operation, { signal: controller.signal });
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs);
      expect(post.mock.calls.map(([, body]) => body)).toEqual([operation, operation]);
      await expect(result).resolves.toEqual(saved);
    } finally {
      controller.abort();
      await result.catch(() => {});
      vi.useRealTimers();
    }
  });

  it('only sends the film format to a Home advertising it', async () => {
    const client = createWorkflowRunStorageClient({
      token: 'requester', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    const target = { runId: 'test-run', invocationId: 'test-invocation' };
    const receipt = { parentAttempt: 1, filmEnvelope: 'receipt' };
    get.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(client.writeFilm(target, receipt)).resolves.toEqual('unsupported');
    expect(post).not.toHaveBeenCalled();

    get.mockResolvedValueOnce({ data: { workflowRunFilm: 1 } });
    post.mockResolvedValueOnce({ data: { saved: true } });
    await expect(client.writeFilm(target, receipt)).resolves.toEqual('saved');
    expect(post.mock.calls[0]?.[0]).toBe('https://home.test/v3/workflow-runs/test-run/invocations/test-invocation/film');
    expect(post.mock.calls[0]?.[2].headers).toMatchObject({
      Authorization: 'Bearer requester',
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: 'signed-publisher',
    });
  });

  it('never starts a visitor test without its Stop address when the Home cannot be asked what it knows', async () => {
    const client = createWorkflowRunStorageClient({ token: 'requester', machineId: 'machine-1',
      serverHttpBaseUrl: 'https://home.test', createPublisherHeader: async () => 'signed-publisher' });
    const onStop = { actionId: 'deployment.version.stop', input: { allocationRevision: 7 } };
    get.mockRejectedValueOnce(new Error('connection lost'));
    post.mockResolvedValue({ data: {} });
    await client.execute({ operation: 'invocations.fact', runId: 'test-run', onStop });
    expect(post.mock.calls[0]?.[1]).toMatchObject({ onStop });
  });

  it('asks a cancelled Run what became of its visitors, and nothing else for that', async () => {
    const client = createWorkflowRunStorageClient({ token: 'requester', serverHttpBaseUrl: 'https://home.test' });
    post.mockResolvedValue({ data: {} });
    await client.execute({ operation: 'cancel', runId: 'test-run', expectedRevision: 3 });
    await client.execute({ operation: 'pause', runId: 'test-run', expectedRevision: 3 });
    expect(post.mock.calls[0]?.[2].headers).toHaveProperty('Accept', WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1);
    expect(post.mock.calls[1]?.[2].headers).not.toHaveProperty('Accept');
  });

  it('sends a cleared Stop address only to a Home that knows it', async () => {
    const client = createWorkflowRunStorageClient({ token: 'requester', machineId: 'machine-1',
      serverHttpBaseUrl: 'https://home.test', createPublisherHeader: async () => 'signed-publisher' });
    const operation = { operation: 'invocations.fact', runId: 'test-run', onStop: null } as const;
    get.mockResolvedValueOnce({ data: { workflowRunFilm: 1 } });
    get.mockResolvedValueOnce({ data: { workflowRunFilm: 1, workflowRunOnStop: 1 } });
    post.mockResolvedValue({ data: {} });
    await client.execute(operation);
    await client.execute(operation);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty('onStop');
    expect(post.mock.calls[1]?.[1]).toHaveProperty('onStop', null);
  });

  it('follows an explicit live Home binding when its carrier is replaced', async () => {
    let release = publishServerHttpRuntimeOrigin('https://first-home.test', 'https');
    const readHome = captureServerHttpBaseUrl();
    const client = createWorkflowRunStorageClient({ token: 'token', get serverHttpBaseUrl() { return readHome(); } });
    post.mockResolvedValue({ data: null });
    try {
      await client.execute({ operation: 'get', runId: 'run-1' });
      release();
      release = publishServerHttpRuntimeOrigin('https://next-home.test', 'https');
      await client.execute({ operation: 'get', runId: 'run-1' });
      expect(post.mock.calls.map(call => new URL(call[0]).origin)).toEqual(['https://first-home.test', 'https://next-home.test']);
    } finally { release(); }
  });

  it('notifies Follow after storage commits a terminal, attention or progress Workflow revision', async () => {
    const transport = await import('../controlHttp');
    const hint = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const boundary = createWorkflowRunStorageTestkit({ runId: 'workflow-follow', machineId: 'machine-1',
      origin: { kind: 'direct', originSessionId: 'c111111111111111111111111' }, state: 'succeeded' });
    const committed = { ...boundary.run(), revision: 4 };
    post.mockResolvedValueOnce({ data: committed });
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher' });
    try {
      await client.execute({ operation: 'transition', runId: committed.id });
      expect(hint.mock.calls.map(([path, body]) => [path, body])).toContainEqual(['/session-activity-changed', { sessionId: committed.origin.originSessionId,
        followOccurrence: { original: { source: { kind: 'workflow_run', runId: committed.id }, revision: 4 }, event: { kind: 'finished' } },
      }]);
      hint.mockClear();
      post.mockResolvedValueOnce({ data: { ...committed, state: 'running' } });
      await client.execute({ operation: 'transition', runId: committed.id });
      expect(hint.mock.calls.map(([path, body]) => [path, body])).toContainEqual(['/session-activity-changed', { sessionId: committed.origin.originSessionId,
        followOccurrence: { original: { source: { kind: 'workflow_run', runId: committed.id }, revision: 4 }, event: { kind: 'update_posted' } },
      }]);
      hint.mockClear();
      post.mockResolvedValueOnce({ data: { ...committed, state: 'running', attentionRequired: true } });
      await client.execute({ operation: 'transition', runId: committed.id });
      expect(hint.mock.calls.map(([path, body]) => [path, body])).toContainEqual(['/session-activity-changed', { sessionId: committed.origin.originSessionId,
        followOccurrence: { original: { source: { kind: 'workflow_run', runId: committed.id }, revision: 4 },
          event: { kind: 'needs_you', type: 'decision' } },
      }]);
      expect(post).toHaveBeenCalledTimes(3);
      expect(hint).toHaveBeenCalledTimes(1);
    } finally { hint.mockRestore(); }
  });

  it('notifies Follow for an acknowledged terminal frontier using its exact Run revision', async () => {
    const transport = await import('../controlHttp');
    const hint = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1',
      serverHttpBaseUrl: 'https://home.test', createPublisherHeader: async () => 'signed-publisher' });
    const operation = { operation: 'invocations.fact', runId: 'workflow-follow',
      frontier: { expectedParentRevision: 4, checkpointEnvelope: 'checkpoint' } } as const;
    const date = '2026-11-28T00:00:00.000Z';
    const fact = { id: 'leaf', runId: operation.runId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0',
      attempt: '0', contentRevision: '2', lifecycle: 'completed', createdAt: date, updatedAt: date, parentRevision: 5 };
    const originSessionId = 'c111111111111111111111111';
    try {
      post.mockResolvedValueOnce({ data: fact });
      await client.execute(operation);
      expect(hint).not.toHaveBeenCalled();
      post.mockResolvedValueOnce({ data: { ...fact, frontierCommitted: { originSessionId, attentionRequired: false } } });
      await client.execute(operation);
      expect(hint.mock.calls.map(([path, body]) => [path, body])).toEqual([['/session-activity-changed', { sessionId: originSessionId,
        followOccurrence: { original: { source: { kind: 'workflow_run', runId: operation.runId }, revision: 5 },
          event: { kind: 'update_posted' } },
      }]]);
    } finally { hint.mockRestore(); }
  });

  it('reads batched workflow summaries with Account credentials and no worker publication', async () => {
    const result = { summaries: [], remainingSourceArtifactIds: [] };
    post.mockResolvedValue({ data: result });
    const client = createWorkflowRunStorageClient({
      token: 'token', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => { throw new Error('must_not_publish_worker_facts'); },
    });
    await expect(client.execute({ operation: 'summaries', request: {
      sourceArtifactIds: ['11111111-1111-4111-8111-111111111111'], recent: 3,
    }, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES })).resolves.toEqual(result);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty('publisherMachineId');
    expect(post.mock.calls[0]?.[2].headers).not.toHaveProperty('x-happier-plugin-installation-manifest-publisher');
  });

  it('leaves absent transition attention to Account-change delivery without a repair read or a guessed Follow hint', async () => {
    const transport = await import('../controlHttp');
    const hint = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const boundary = createWorkflowRunStorageTestkit({ runId: 'workflow-follow', machineId: 'machine-1',
      origin: { kind: 'direct' }, state: 'running' });
    const { attentionRequired: _attention, ...mutation } = { ...boundary.run(), revision: 4 };
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher' });
    try {
      post.mockResolvedValue({ data: mutation });
      await expect(client.execute({ operation: 'transition', runId: mutation.id })).resolves.toEqual(mutation);
      expect(post).toHaveBeenCalledTimes(1);
      expect(hint).not.toHaveBeenCalled();
    } finally { hint.mockRestore(); }
  });

  it('validates transition workflowCustodyState against the canonical schema before notifying Follow', async () => {
    const transport = await import('../controlHttp');
    const hint = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const boundary = createWorkflowRunStorageTestkit({ runId: 'workflow-follow', machineId: 'machine-1',
      origin: { kind: 'direct', originSessionId: 'c111111111111111111111111' }, state: 'succeeded' });
    const invalidCustody = { ...boundary.run(), revision: 4, workflowCustodyState: 'active' };
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher' });
    try {
      post.mockResolvedValueOnce({ data: invalidCustody });
      await expect(client.execute({ operation: 'transition', runId: invalidCustody.id })).resolves.toEqual(invalidCustody);
      expect(hint).not.toHaveBeenCalled();
    } finally { hint.mockRestore(); }
  });

  it('uses the incumbent signed Automation-worker HTTP corridor', async () => {
    post.mockResolvedValue({ data: { run: { id: 'run-1' } } });
    const createPublisherHeader = vi.fn(async () => 'signed-publisher');
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test', createPublisherHeader,
    });
    await expect(client.execute({ operation: 'initialize', runId: 'run-1' })).resolves.toEqual({ run: { id: 'run-1' } });
    const body = { operation: 'initialize', publisherMachineId: 'machine-1', runId: 'run-1' };
    expect(createPublisherHeader).toHaveBeenCalledWith({ method: 'POST', path: '/v3/automations/runs/workflow-storage', body });
    expect(post).toHaveBeenCalledWith('https://home.test/v3/automations/runs/workflow-storage', body, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer token', 'x-happier-plugin-installation-manifest-publisher': 'signed-publisher' }),
    }));
  });

  it('signs pressed Run reads with the installation that holds the Run', async () => {
    post.mockResolvedValue({ data: { observed: true } });
    const createPublisherHeader = vi.fn(async () => 'signed-publisher');
    const client = createWorkflowRunStorageClient({
      token: 'full-owner-token', machineId: 'machine-1', pressedRunId: 'guest-run', serverHttpBaseUrl: 'https://home.test', createPublisherHeader,
    });
    for (const operation of ['get', 'run-key.census', 'invocations.list', 'invocations.recover'] as const) {
      await expect(client.execute({ operation, runId: 'guest-run' })).resolves.toEqual({ observed: true });
      const body = { operation, runId: 'guest-run', publisherMachineId: 'machine-1' };
      expect(createPublisherHeader).toHaveBeenLastCalledWith({
        method: 'POST', path: '/v3/automations/runs/workflow-storage', body,
      });
      expect(post.mock.lastCall?.[1]).toEqual(body);
      expect(post.mock.lastCall?.[2].headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]).toBe('signed-publisher');
    }
    await client.execute({ operation: 'get', runId: 'own-run' });
    expect(post.mock.lastCall?.[1]).toEqual({ operation: 'get', runId: 'own-run' });
  });

  it('mints fresh publisher proofs for signed observation reads after a long idle', async () => {
    const keyPair = tweetnacl.sign.keyPair();
    // Installation files are the boundary; keep the default signer and storage
    // client real so caching an encoded proof cannot satisfy this contract.
    const installation = vi.spyOn(currentMachineInstallation, 'readCurrentMachineInstallation').mockResolvedValue({
      machineId: 'machine-1', identity: { version: 1, installationId: 'installation-1', createdAt: 1,
        publicKey: encodeBase64(keyPair.publicKey, 'base64url'),
        privateKey: encodeBase64(keyPair.secretKey, 'base64url') },
    });
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test' });
    const startedAt = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    post.mockResolvedValue({ data: { observed: true } });
    try {
      for (const elapsed of [0, 301_000, 602_000]) {
        vi.setSystemTime(startedAt + elapsed);
        for (const operation of ['get', 'wait', 'invocations.list'] as const) {
          await expect(client.execute({ operation, runId: 'run-1' }, { publisherMachineId: 'machine-1' }))
            .resolves.toEqual({ observed: true });
          const request = post.mock.lastCall;
          expect(request?.[1].publisherMachineId).toBe('machine-1');
          const header = PluginInstallationManifestPublisherHeaderV1Schema.parse(JSON.parse(Buffer.from(
            request?.[2].headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1], 'base64url').toString('utf8')));
          expect(header.proof.issuedAt).toBe(Date.now());
          expect(header.proof.path).toBe('/v3/automations/runs/workflow-storage');
        }
      }
    } finally {
      vi.useRealTimers();
      installation.mockRestore();
    }
  });

  it.each(['get', 'list', 'invocations.list', 'invocations.recover', 'pause', 'cancel', 'delete'] as const)(
    'executes Account %s without a machine or publisher authority', async (operation) => {
      post.mockResolvedValue({ data: { available: true } });
      const createPublisherHeader = vi.fn(async () => { throw new Error('publisher unavailable'); });
      const client = createWorkflowRunStorageClient({
        token: 'token', serverHttpBaseUrl: 'https://home.test', createPublisherHeader,
      });
      await expect(client.execute({ operation, runId: 'run-1' })).resolves.toEqual({ available: true });
      expect(createPublisherHeader).not.toHaveBeenCalled();
      expect(post.mock.calls[0]?.[1]).not.toHaveProperty('publisherMachineId');
      expect(post.mock.calls[0]?.[2].headers).not.toHaveProperty('x-happier-plugin-installation-manifest-publisher');
    },
  );

  it.each(['initialize', 'invocations.fact'] as const)('refuses executor %s without its exact publisher before sending', async (operation) => {
    const client = createWorkflowRunStorageClient({ token: 'token', serverHttpBaseUrl: 'https://home.test' });
    await expect(client.execute({ operation, runId: 'run-1' }))
      .rejects.toMatchObject({ code: 'target_unavailable' });
    expect(post).not.toHaveBeenCalled();
  });

  it('leaves workflow waits to the authored deadline and caller abort owner', async () => {
    post.mockResolvedValue({ data: { observation: 'timeout' } });
    const controller = new AbortController();
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });

    await client.execute({ operation: 'wait', runId: 'run-1', timeoutSeconds: 45 }, { signal: controller.signal });

    expect(post).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ timeout: 0, signal: controller.signal }),
    );
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty('publisherMachineId');
    expect(post.mock.calls[0]?.[2].headers).not.toHaveProperty('x-happier-plugin-installation-manifest-publisher');
  });

  it.each(['get', 'invocations.fact'] as const)('lets a valid slow %s request finish beyond thirty seconds', async operation => {
    vi.useFakeTimers();
    let entered!: () => void;
    const sending = new Promise<void>(resolve => { entered = resolve; });
    // HTTP is the boundary: model its response and configured transport deadline,
    // rather than asserting a particular Axios option without exercising it.
    post.mockImplementation((_url, _body, options: { timeout?: number }) => new Promise((resolve, reject) => {
      const response = setTimeout(() => { clearTimeout(deadline); resolve({ data: { saved: true } }); }, 30_001);
      const deadline = options.timeout ? setTimeout(() => {
        clearTimeout(response);
        reject(Object.assign(new Error('transport deadline'), { code: 'ECONNABORTED' }));
      }, options.timeout) : undefined;
      entered();
    }));
    try {
      const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
        createPublisherHeader: async () => 'signed-publisher' });
      const response = client.execute({ operation, runId: 'run-1' }).then(
        value => ({ outcome: 'resolved', value }),
        error => ({ outcome: 'rejected', error }),
      );
      await sending;
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await response).toEqual({ outcome: 'resolved', value: { saved: true } });
      expect(post).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it.each(['get', 'initialize'] as const)('cancels an in-flight %s without replaying the aborted request', async operation => {
    const controller = new AbortController();
    let entered!: () => void;
    const sending = new Promise<void>(resolve => { entered = resolve; });
    post.mockImplementation((_url, _body, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' })), { once: true });
      entered();
    }));
    const client = createWorkflowRunStorageClient({ token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher' });
    const response = expect(client.execute({ operation, runId: 'run-1' }, { signal: controller.signal }))
      .rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await sending;
    controller.abort();
    await response;
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('rejoins an ambiguous initialize with the byte-identical request only', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { initialization: 'existing' } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    await expect(client.execute({ operation: 'initialize', runId: 'run-1', expectedRevision: 1,
      checkpointEnvelope: 'checkpoint', rootInvocation: { id: 'root-1', contentEnvelope: 'root' } }))
      .resolves.toEqual({ initialization: 'existing' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('rejoins an ambiguous paid observation using the same provider event', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { eventId: 'usage-event-1' } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    const operation = { operation: 'usage.settle', runId: 'run-1', parentAttempt: 1,
      observation: { id: 'bigquery:job-1', observedAt: 1, reportedCostUsd: 0.1 } } as const;
    await expect(client.execute(operation)).resolves.toMatchObject({ eventId: 'usage-event-1' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('rejoins an ambiguous direct admission with the byte-identical frozen request', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { kind: 'existing', run: { id: 'run-1' } } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    await expect(client.execute({ operation: 'admit', runId: 'run-1', machineId: 'machine-1',
      origin: { kind: 'direct' }, acceptedEnvelope: 'frozen' }))
      .resolves.toMatchObject({ kind: 'existing' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('rejoins ambiguous Automation accepted-snapshot attachment with the byte-identical sealed candidate', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { disposition: 'existing', acceptedEnvelope: 'server-frozen' } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    await expect(client.execute({
      operation: 'accepted-snapshot.resolve', runId: 'run-1', automationId: 'automation-1',
      expectedAttempt: 1, expectedRevision: 4, definitionEnvelope: 'definition',
      acceptedEnvelope: 'randomized-e2ee-candidate',
    })).resolves.toEqual({ disposition: 'existing', acceptedEnvelope: 'server-frozen' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('rejoins an ambiguous caller-bound invocation admission with byte-identical ids and envelopes', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { disposition: 'existing', parentRevision: 3, invocations: [] } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    await expect(client.execute({
      operation: 'invocations.admit', runId: 'run-1', expectedRevision: 2,
      checkpointEnvelope: 'checkpoint-2',
      invocations: [{
        id: '7be4d65c-d3b7-4868-a416-b18d9ee29c1c', sequence: '1', parentRecordId: 'root-1',
        memberOrdinal: '0', contentEnvelope: 'bound-row',
      }],
    })).resolves.toMatchObject({ disposition: 'existing' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('rejoins an ambiguous caller-bound recovery with byte-identical ids and envelopes', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    post.mockResolvedValueOnce({ data: { disposition: 'existing', run: { id: 'run-1' }, invocations: [] } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });
    await expect(client.execute({
      operation: 'invocations.recover', runId: 'run-1', expectedRevision: 2,
      recoveries: [{
        invocationId: '11111111-1111-4111-8111-111111111111',
        newInvocationId: '22222222-2222-4222-8222-222222222222',
        contentEnvelope: 'bound-retry-row',
      }],
    })).resolves.toMatchObject({ disposition: 'existing' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]).toEqual(post.mock.calls[1]![1]);
  });

  it('resolves publisher proof and authorization headers concurrently', async () => {
    post.mockResolvedValueOnce({ data: { disposition: 'existing' } });
    let publisherInFlight = false;
    let authStartedWhilePublisherInFlight = false;
    let resolveAuthStarted!: () => void;
    const authStarted = new Promise<void>(resolve => { resolveAuthStarted = resolve; });

    const client = createWorkflowRunStorageClient({
      token: 'token',
      machineId: 'machine-1',
      serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => {
        publisherInFlight = true;
        try {
          await Promise.race([
            authStarted,
            new Promise<void>(resolve => setTimeout(resolve, 150)),
          ]);
        } finally {
          publisherInFlight = false;
        }
        return 'signed-publisher';
      },
      resolveAuthorizationHeaders: async () => {
        if (publisherInFlight) authStartedWhilePublisherInFlight = true;
        resolveAuthStarted();
        return { Authorization: 'Bearer concurrent-token' };
      },
    });

    await expect(client.execute({
      operation: 'initialize',
      runId: 'run-1',
      expectedRevision: 1,
      checkpointEnvelope: 'checkpoint-1',
    })).resolves.toEqual({ disposition: 'existing' });
    expect(authStartedWhilePublisherInFlight).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![2]?.headers).toMatchObject({
      Authorization: 'Bearer concurrent-token',
    });
  });

  it('retries exact get without includeUsage when an older Home returns 400 invalid-params and re-signs publisher proofs', async () => {
    const createPublisherHeader = vi.fn<CreatePluginInstallationPublisherHeader>(async ({ body }) =>
      !(body && typeof body === 'object' && 'includeUsage' in body) || body.includeUsage === undefined ? 'signed-legacy' : 'signed-with-usage');
    post.mockRejectedValueOnce({ response: { status: 400, data: { error: 'invalid-params' } } });
    post.mockResolvedValueOnce({ data: { run: { id: 'run-1' } } });
    const client = createWorkflowRunStorageClient({
      token: 'token', machineId: 'machine-1', serverHttpBaseUrl: 'https://home.test', createPublisherHeader,
    });
    await expect(client.execute({ operation: 'get', runId: 'run-1', includeUsage: true }, { publisherMachineId: 'machine-1' }))
      .resolves.toEqual({ run: { id: 'run-1' } });
    expect(post.mock.calls.map(call => call[1])).toEqual([
      { operation: 'get', runId: 'run-1', includeUsage: true, publisherMachineId: 'machine-1' },
      { operation: 'get', runId: 'run-1', publisherMachineId: 'machine-1' },
    ]);
    expect(post.mock.calls.map(call => call[2]?.headers?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1])).toEqual([
      'signed-with-usage',
      'signed-legacy',
    ]);

    post.mockClear();
    post.mockRejectedValueOnce(Object.assign(new Error('invalid-params'), { response: { status: 400, data: { error: 'invalid-params' } } }));
    await expect(client.execute({ operation: 'get', runId: 'run-1' }))
      .rejects.toMatchObject({ response: { status: 400 } });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('suppresses progress-only workflow-run account-change wakes when suppressProgressOnly is enabled while preserving reconnect, coalesced, attention, summary, and legacy wakes', async () => {
    const accountChanges = await import('@/api/observeAccountChanges');
    let capturedOpts: Parameters<typeof accountChanges.observeAccountChanges>[0] | undefined;
    let capturedHandlers: Parameters<typeof accountChanges.observeAccountChanges>[1] | undefined;
    const spy = vi.spyOn(accountChanges, 'observeAccountChanges').mockImplementation((opts, handlers) => {
      capturedOpts = opts;
      capturedHandlers = handlers;
      return { dispose: async () => {} };
    });
    try {
      const client = createWorkflowRunStorageClient({ token: 'token', serverHttpBaseUrl: 'https://home.test' });
      const wakes: number[] = [];
      const obs = client.observeChanges('run-1', () => { wakes.push(wakes.length + 1); }, () => {}, { suppressProgressOnly: true });
      expect(capturedOpts).toMatchObject({ accountChangeRows: ['account'] });

      // 1. Initial connect / reconnect -> always wakes (and resets cursor baseline).
      capturedHandlers?.onChange(undefined);
      expect(wakes).toHaveLength(1);

      // 2. Run-level initialize (summary !== null) -> wakes and records lastSeenCursor=10.
      capturedHandlers?.onChange({
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-1'],
        rows: {
          v: 1, after: 9, page: {
            nextCursor: 10,
            changes: [{ cursor: 10, kind: 'account', entityId: 'workflow-run:run-1', changedAt: 10,
              hint: { workflowRun: { summary: { sourceArtifactId: null, automationId: null }, attentionChanged: true, previousCursor: null } } }],
          },
        },
      });
      expect(wakes).toHaveLength(2);

      // 3. Intermediate step progress writes (summary: null, attentionChanged: false, previousCursor <= lastSeenCursor) -> 0 wakes!
      for (let cursor = 11; cursor <= 20; cursor += 1) {
        capturedHandlers?.onChange({
          t: 'account-change',
          changeKinds: ['account'],
          entityIds: ['workflow-run:run-1'],
          rows: {
            v: 1, after: cursor - 1, page: {
              nextCursor: cursor,
              changes: [{ cursor, kind: 'account', entityId: 'workflow-run:run-1', changedAt: cursor,
                hint: { workflowRun: { summary: null, attentionChanged: false, previousCursor: cursor - 1 } } }],
            },
          },
        });
      }
      expect(wakes).toHaveLength(2);

      // 4. Coalesced progress-only write whose previousCursor > lastSeenCursor -> must wake (fail open).
      capturedHandlers?.onChange({
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-1'],
        rows: {
          v: 1, after: 24, page: {
            nextCursor: 25,
            changes: [{ cursor: 25, kind: 'account', entityId: 'workflow-run:run-1', changedAt: 25,
              hint: { workflowRun: { summary: null, attentionChanged: false, previousCursor: 23 } } }],
          },
        },
      });
      expect(wakes).toHaveLength(3);

      // 5. Attention entered -> wakes immediately.
      capturedHandlers?.onChange({
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-1'],
        rows: {
          v: 1, after: 25, page: {
            nextCursor: 26,
            changes: [{ cursor: 26, kind: 'account', entityId: 'workflow-run:run-1', changedAt: 26,
              hint: { workflowRun: { summary: null, attentionChanged: true, previousCursor: 25 } } }],
          },
        },
      });
      expect(wakes).toHaveLength(4);

      // 6. Legacy server wake without pushed rows -> wakes (fail open).
      capturedHandlers?.onChange({
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-1'],
      });
      expect(wakes).toHaveLength(5);

      // 7. Terminal transition (summary !== null) -> wakes immediately.
      capturedHandlers?.onChange({
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-1'],
        rows: {
          v: 1, after: 26, page: {
            nextCursor: 27,
            changes: [{ cursor: 27, kind: 'account', entityId: 'workflow-run:run-1', changedAt: 27,
              hint: { workflowRun: { summary: { sourceArtifactId: null, automationId: null }, attentionChanged: true, previousCursor: 26 } } }],
          },
        },
      });
      expect(wakes).toHaveLength(6);

      await obs.dispose();
    } finally { spy.mockRestore(); }
  });
});

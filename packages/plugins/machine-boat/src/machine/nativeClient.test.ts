import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBoatNativeClient } from './nativeClient.js';
import { BoatAcquireOperationV1Schema } from './schemas.js';

const json = (value: unknown, status = 200, headers?: HeadersInit) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers).entries()) },
});

// Paid-account preflight has its own HTTP fixture; sandbox tests retain their
// response queues. Trial/no-spend coverage enters through Account activation.
function withPaidAccount(fetch: typeof globalThis.fetch) {
  return createBoatNativeClient({ fetch: (url, init) => String(url).endsWith('/limits')
    ? Promise.resolve(json({ ok: true, type: 'limits.info', sandboxPlanKey: 'box_20', sandboxPlanDollars: 20,
      activeSandboxes: 0, maxActiveSandboxes: 100, canStart: true, billingStatus: 'active' }))
    : fetch(url, init) });
}

describe('Boat native HTTP boundary', () => {
  it.each([
    [408, 'invalid_request'],
    [503, 'unauthorized'],
    [307, 'unauthorized'],
    [409, 'idempotency_in_progress'],
  ] as const)('retains acquisition correlation for an uncertain HTTP %i %s reply', async (status, code) => {
    const client = withPaidAccount(async () => json({ ok: false, code,
      error: { code, message: 'private vendor content', status } }, status));
    expect(await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'uncertain-create' }))
      .toEqual({ kind: 'pending', operation: { kind: 'acquire', idempotencyKey: 'uncertain-create' },
        nativeCause: { httpStatusClass: status >= 500 ? '5xx' : status >= 400 ? '4xx' : '3xx' } });
  });

  it('does not report access when the limits endpoint returns an unrelated object', async () => {
    const client = createBoatNativeClient({ fetch: async () => json({}) });
    await expect(client.check()).rejects.toMatchObject({ code: 'native_response_invalid' });
    const valid = createBoatNativeClient({ fetch: async () => json({ ok: true, type: 'limits.info' }) });
    expect(await valid.check()).toEqual({ available: true });
  });

  it.each(['trial', 'box_20'])('keeps the auto-stop backstop renewable on %s across create, renewal and resume', async (plan) => {
    let state = 'ready';
    let ttlSeconds: number | null = null;
    let archiveAfter = new Date(Date.now() + 7200_000).toISOString();
    const mutations: Array<{ method: string; body: unknown }> = [];
    const client = createBoatNativeClient({ fetch: async (url, init) => {
      if (String(url).endsWith('/limits')) return json({ ok: true, type: 'limits.info', sandboxPlanKey: plan });
      if (init?.body) {
        const body = JSON.parse(String(init.body));
        mutations.push({ method: init.method!, body });
        if ('ttlSeconds' in body) ttlSeconds = body.ttlSeconds;
        archiveAfter = new Date(Date.now() + Number(ttlSeconds) * 1000).toISOString();
      }
      return json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state, ttlSeconds, archiveAfter, dataExpiredAt: null } });
    } });
    expect(await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'trial-managed' }))
      .toMatchObject({ kind: 'bound', resource: { sandboxId: 'bx_23456789' } });
    expect(mutations[0].body).toMatchObject({ ttlSeconds: 7200 });
    expect(await client.renew({ sandboxId: 'bx_23456789' })).toEqual({ kind: 'renewed', nativeExpiry: Date.parse(archiveAfter), renewAt: Date.parse(archiveAfter) - 3600_000 });
    expect(mutations.at(-1)).toEqual({ method: 'PATCH', body: { ttlSeconds: 7200 } });
    await client.renew({ sandboxId: 'bx_23456789' }, Date.now() + 60_000);
    expect(mutations.at(-1)).toEqual({ method: 'PATCH', body: { ttlSeconds: 60 } });
    expect(await client.power({ sandboxId: 'bx_23456789' }, 'resume', async () => {})).toEqual({ kind: 'confirmed' });
    expect(mutations.at(-1)).toEqual({ method: 'POST', body: { ttlSeconds: 7200 } });
    state = 'archived';
    expect(await client.inspect({ sandboxId: 'bx_23456789' })).toMatchObject({ kind: 'present', power: 'stopped', storage: 'retained' });
    expect(await client.renew({ sandboxId: 'bx_23456789' })).toEqual({ kind: 'unnecessary' });
  });
  it.each([
    { state: 'archiving', kind: 'present', power: 'unknown' },
    { state: 'archived', kind: 'present', power: 'stopped' },
    { state: 'unrecognized-state', kind: 'unknown', power: 'unknown' },
    { state: 'deleting', kind: 'unknown', power: 'unknown' },
  ])('settles the wait for a guest that is not starting when native state is $state', async ({ state, kind, power }) => {
    const network = vi.fn<typeof globalThis.fetch>(async () => json({ ok: true, type: 'sandbox.info',
      sandbox: { id: 'bx_23456789', state } }));
    const client = withPaidAccount(network);
    expect(await client.inspect({ sandboxId: 'bx_23456789' })).toMatchObject({ kind, power,
      ...(kind === 'present' ? { storage: state === 'archived' ? 'unknown' : 'retained' } : {}),
    });
    await expect(client.waitUntilRunning({ sandboxId: 'bx_23456789' }, async () => {}))
      .rejects.toMatchObject({ code: 'native_resource_unavailable' });
    const operation = BoatAcquireOperationV1Schema.parse({ kind: 'acquire', idempotencyKey: 'managed-retained',
      sandboxId: 'bx_23456789' });
    expect(await client.reconcileAcquire(operation)).toEqual({ kind: 'unknown', code: 'native_resource_unavailable' });
    expect(network.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });

  it('enumerates truthful choices and offers xlarge only from the current limits entitlement', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 'limits.info', sandboxPlanDollars: 20, canStart: true, activeSandboxes: 0, maxActiveSandboxes: 100, billingStatus: 'active' }))
      .mockResolvedValueOnce(json({ ok: true, type: 'snapshot.saved.list', snapshots: [{ name: 'ready-one', status: 'ready', sourceSandboxId: 'bx_23456789', createdAt: '2026-10-12T00:00:00Z' }, { name: 'busy-one', status: 'saving', sourceSandboxId: 'bx_23456789', createdAt: '2026-10-12T00:00:00Z' }] }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.list', sandboxes: [{ id: 'bx_23456789', name: 'Source', state: 'ready' }] }));
    const options = await createBoatNativeClient({ fetch }).options();
    expect(options.sizes.map(value => value.id)).toEqual(['small', 'default', 'large']);
    expect(options.snapshots).toEqual([{ name: 'ready-one', status: 'ready' }]);
    expect(options.sandboxes).toEqual([{ id: 'bx_23456789', name: 'Source', state: 'ready' }]);

    fetch.mockReset()
      .mockResolvedValueOnce(json({ ok: true, type: 'limits.info', sandboxPlanDollars: 100, canStart: true, activeSandboxes: 0, maxActiveSandboxes: 100, billingStatus: 'active' }))
      .mockResolvedValueOnce(json({ ok: true, type: 'snapshot.saved.list', snapshots: [] }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.list', sandboxes: [] }));
    expect((await createBoatNativeClient({ fetch }).options()).sizes.map(value => value.id)).toContain('xlarge');
  });

  it('revalidates a named snapshot and binds the exact host-derived idempotency request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 'snapshot.saved.list', snapshots: [{ name: 'base-one', status: 'ready', sourceSandboxId: 'bx_23456789', createdAt: '2026-10-12T00:00:00Z' }] }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.created', status: 'provisioning', ttlSeconds: null, sandbox: { id: 'bx_abcdefgh', state: 'provisioning' } }, 202));
    const result = await withPaidAccount(fetch).acquire({
      launch: { size: 'large', source: { kind: 'named-snapshot', name: 'base-one' } },
      idempotencyKey: 'managed-1',
    });
    expect(result).toEqual({ kind: 'bound', resource: { sandboxId: 'bx_abcdefgh' }, ready: false });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [, request] = fetch.mock.calls[1];
    expect(new Headers(request?.headers).get('idempotency-key')).toBe('managed-1');
    const body = JSON.parse(String(request?.body));
    expect(body).toEqual({ type: 'large', from: 'base-one', snapshots: true, noEnv: true, failFast: true, ttlSeconds: 7200, labels: { 'happier-managed-id': 'managed-1' } });
  });

  it.each([
    { id: 'bx_abcdefgh' },
    { id: 'bx_abcdefgh', name: 42, state: ['ready'] },
    { id: 'bx_abcdefgh', state: 'ready' },
  ])('binds exact create identity without trusting ancillary readiness: %j', async sandbox => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 42, sandbox }, 202))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_abcdefgh', state: ['ready'] } }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state: 'ready' } }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_abcdefgh', state: 'ready' } }));
    const client = withPaidAccount(fetch);
    const result = await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-identity' });
    expect(result).toEqual({ kind: 'bound', resource: { sandboxId: 'bx_abcdefgh' }, ready: false });
    if (result.kind !== 'bound') throw new Error('Expected retained identity');
    await expect(client.inspect(result.resource)).rejects.toMatchObject({ code: 'native_response_invalid' });
    await expect(client.inspect(result.resource)).rejects.toMatchObject({ code: 'native_identity_mismatch' });
    expect(await client.inspect(result.resource)).toMatchObject({ kind: 'present', power: 'running', storage: 'retained' });
    expect(fetch.mock.calls.slice(1).map(([url, init]) => ({ url: String(url), method: init?.method ?? 'GET' })))
      .toEqual(Array.from({ length: 3 }, () => ({ url: 'https://boat.dev/api/v1/sandboxes/bx_abcdefgh', method: 'GET' })));
  });

  it('recovers a retained sandbox operation only through an exact readiness read', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_abcdefgh', state: 'provisioning' } }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_abcdefgh', state: 'ready' } }));
    const client = withPaidAccount(fetch);
    // Existing persisted operation shape, emitted before identity-first create.
    const operation = BoatAcquireOperationV1Schema.parse({ kind: 'acquire', idempotencyKey: 'managed-retained',
      sandboxId: 'bx_abcdefgh' });
    expect(await client.reconcileAcquire(operation)).toEqual({ kind: 'pending', operation });
    expect(await client.reconcileAcquire(operation)).toEqual({ kind: 'bound', resource: { sandboxId: 'bx_abcdefgh' }, ready: true });
    expect(fetch.mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method ?? 'GET' })))
      .toEqual(Array.from({ length: 2 }, () => ({ url: 'https://boat.dev/api/v1/sandboxes/bx_abcdefgh', method: 'GET' })));
  });

  it.each([undefined, '', 'bx_invalid!', 42])('does not bind invalid create identity %j or replay its submission', async id => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ ok: true, type: 'sandbox.created', sandbox: { id, state: 'ready' } }, 202));
    const client = withPaidAccount(fetch);
    const result = await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-invalid-id' });
    expect(result).toMatchObject({ kind: 'pending' });
    if (result.kind !== 'pending') throw new Error('Expected retained submission');
    expect(result.operation.sandboxId).toBeUndefined();
    fetch.mockResolvedValueOnce(json({ ok: true, type: 'sandbox.list', sandboxes: [] }));
    expect(await client.reconcileAcquire(result.operation)).toEqual({ kind: 'unknown', code: 'native_no_match' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('preserves one uncertain request and distinguishes in-progress from body mismatch', async () => {
    const pendingFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new Error('lost reply'));
    const client = withPaidAccount(pendingFetch);
    const first = await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-2' });
    expect(first).toMatchObject({ kind: 'pending', operation: { idempotencyKey: 'managed-2' } });

    const inProgress = withPaidAccount(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ ok: false, type: 'sandbox.error', status: 409, code: 'idempotency_in_progress', message: 'busy', error: { code: 'idempotency_in_progress', message: 'busy', status: 409 }, requestId: 'req_1' }, 409)));
    expect(await inProgress.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-2' }))
      .toMatchObject({ kind: 'pending' });
    const mismatch = withPaidAccount(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ ok: false, type: 'sandbox.error', status: 409, code: 'idempotency_key_reused', message: 'mismatch', error: { code: 'idempotency_key_reused', message: 'mismatch', status: 409 }, requestId: 'req_2' }, 409)));
    expect(await mismatch.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-2' }))
      .toEqual({ kind: 'refused', code: 'native_idempotency_mismatch', nativeCause: { httpStatusClass: '4xx' } });
  });

  it('never resubmits a lost allocation response during recovery', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('lost reply'));
    const client = withPaidAccount(fetch);
    const result = await client.acquire({ launch: { size: 'small', source: { kind: 'blank' } }, idempotencyKey: 'managed-lost' });
    expect(result.kind).toBe('pending');
    if (result.kind !== 'pending') throw new Error('Expected retained submission');
    const submitted = structuredClone(result.operation);
    fetch.mockClear().mockResolvedValue(json({ ok: true, type: 'sandbox.list', sandboxes: [] }));
    expect(await client.reconcileAcquire(submitted)).toMatchObject({ kind: 'unknown' });
    expect(fetch.mock.calls.map(([url, init]) => ({ path: new URL(String(url)).pathname, method: init?.method ?? 'GET' })))
      .toEqual([{ path: '/api/v1/sandboxes', method: 'GET' }]);
    expect(submitted).toEqual(result.operation);
  });

  it('retains the original submission when the allocation reply cannot be decoded', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ ok: true, sandbox: {} }, 202));
    const result = await withPaidAccount(fetch).acquire({
      launch: { size: 'large', source: { kind: 'fork', sandboxId: 'bx_23456789' } }, idempotencyKey: 'managed-malformed',
    });
    expect(result).toMatchObject({ kind: 'pending', operation: { idempotencyKey: 'managed-malformed' } });
    expect(new URL(String(fetch.mock.calls[0][0])).pathname).toBe('/api/v1/sandboxes/bx_23456789/fork');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ type: 'large', snapshots: true, noEnv: true, failFast: true, ttlSeconds: 7200, labels: { 'happier-managed-id': 'managed-malformed' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ exitCode: null, signal: 'SIGKILL', timedOut: true }, { observed: { kind: 'signal', signal: 'SIGKILL' }, requestedBy: { kind: 'timeout' } }],
    [{ exitCode: 3, signal: null, stdoutTruncated: true }, { observed: { kind: 'exit', exitCode: 3 }, requestedBy: { kind: 'none' } }],
    [{ exitCode: null }, { observed: { kind: 'failed' }, requestedBy: { kind: 'none' } }],
  ])('passes on how a guest command ended: %j', async (ended, termination) => {
    const client = withPaidAccount(async () => json({ ok: true, type: 'command.finished', success: false, stdout: 'out', stderr: '', ...ended }));
    expect(await client.exec({ resource: { sandboxId: 'bx_23456789' }, argv: ['true'] }))
      .toMatchObject({ termination, stdoutTruncated: ended.stdoutTruncated === true });
  });

  it('settles deletion only from the retained operation and sends the exact confirmation header', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.deleting', operation: { id: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sandbox', targetId: 'bx_23456789', reason: 'explicit', status: 'pending', attemptCount: 0, requestedAt: '2026-10-12T00:00:00Z', completedAt: null } }, 202))
      .mockResolvedValueOnce(json({ ok: true, type: 'deletion.operation', operation: { id: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sandbox', targetId: 'bx_23456789', reason: 'explicit', status: 'processing', attemptCount: 1, requestedAt: '2026-10-12T00:00:00Z', completedAt: null } }))
      .mockResolvedValueOnce(json({ ok: true, type: 'deletion.operation', operation: { id: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sandbox', targetId: 'bx_23456789', reason: 'explicit', status: 'completed', attemptCount: 1, requestedAt: '2026-10-12T00:00:00Z', completedAt: '2026-10-12T00:01:00Z' } }));
    const client = withPaidAccount(fetch);
    const operation = { kind: 'delete' as const, operationId: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sandboxId: 'bx_23456789' };
    expect(await client.destroy({ resource: { sandboxId: 'bx_23456789' } })).toEqual({ kind: 'pending', operation });
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('x-ascii-confirm-delete')).toBe('bx_23456789');
    expect(await client.reconcileDestroy(operation)).toEqual({ kind: 'pending' });
    expect(await client.reconcileDestroy(operation)).toEqual({ kind: 'confirmed' });
  });

  it('falls back to sandbox inspection when org API key receives 403 api_key_org_forbidden on deletion-operations', async () => {
    const operation = { kind: 'delete' as const, operationId: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sandboxId: 'bx_23456789' };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: false, code: 'api_key_org_forbidden', message: 'An organization API key cannot read or change account settings.' }, 403))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state: 'ready' } }))
      .mockResolvedValueOnce(json({ ok: false, code: 'api_key_org_forbidden', message: 'An organization API key cannot read or change account settings.' }, 403))
      .mockResolvedValueOnce(json({ ok: false, code: 'not_found' }, 404))
      .mockResolvedValueOnce(json({ ok: false, code: 'api_key_action_forbidden' }, 403));
    const client = withPaidAccount(fetch);
    expect(await client.reconcileDestroy(operation)).toEqual({ kind: 'pending' });
    expect(await client.reconcileDestroy(operation)).toEqual({ kind: 'confirmed' });
    await expect(client.reconcileDestroy(operation)).rejects.toMatchObject({ code: 'native_api_key_action_forbidden' });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/v1/deletion-operations/bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '/api/v1/sandboxes/bx_23456789',
      '/api/v1/deletion-operations/bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '/api/v1/sandboxes/bx_23456789',
      '/api/v1/deletion-operations/bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });

  it('stops and resumes the same sandbox without a plugin-owned daemon relaunch', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.stopping', status: 'archiving', sandbox: { id: 'bx_23456789', state: 'archiving' } }, 202))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state: 'archived' } }))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.resuming', status: 'provisioning', sandbox: { id: 'bx_23456789', state: 'provisioning' } }, 202))
      .mockResolvedValueOnce(json({ ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state: 'ready' } }));
    const client = withPaidAccount(fetch);
    expect(await client.power({ sandboxId: 'bx_23456789' }, 'stop', async () => {})).toEqual({ kind: 'confirmed' });
    expect(await client.power({ sandboxId: 'bx_23456789' }, 'resume', async () => {})).toEqual({ kind: 'confirmed' });
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ ttlSeconds: 7200 });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/v1/sandboxes/bx_23456789/stop', '/api/v1/sandboxes/bx_23456789',
      '/api/v1/sandboxes/bx_23456789/resume', '/api/v1/sandboxes/bx_23456789',
    ]);
  });

  it('surfaces rate and entitlement refusals without an internal retry loop', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ ok: false, type: 'sandbox.error', status: 429, code: 'limit_reached', message: 'limit', error: { code: 'limit_reached', message: 'limit', status: 429 }, requestId: 'req_3' }, 429));
    await expect(withPaidAccount(fetch).inspect({ sandboxId: 'bx_23456789' })).rejects.toMatchObject({ code: 'native_limit_reached' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['machine_class_plan_required', 'trial_machine_class_not_allowed', 'trial_auto_stop_required'])(
    'settles explicit %s refusal without retaining an uncertain allocation', async code => {
      const network = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ ok: false, code }, 403));
      const result = await withPaidAccount(network).acquire({
        launch: { size: 'xlarge', source: { kind: 'blank' } }, idempotencyKey: 'managed-entitlement',
      });
      expect(result).toEqual({ kind: 'refused', code: `native_${code}`, nativeCause: { httpStatusClass: '4xx' } });
      expect(network).toHaveBeenCalledTimes(1);
    },
  );

  it('writes a file larger than one Boat command may carry', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'boat-put-file-'));
    try {
      const client = createBoatNativeClient({ fetch: async (_url, init) => {
        const { command, stdin = '' } = JSON.parse(String(init!.body)) as { command: string; stdin?: string };
        // Boat's answer to a real 8,000,000 byte stdin on 2026-12-24.
        if (stdin.length > 5_242_880) return json({ ok: false, type: 'sandbox.error', status: 400, code: 'invalid_request',
          message: `stdin is too large (${stdin.length} bytes > 5242880). Write a file and read it from the command.` }, 400);
        const ran = spawnSync('sh', ['-c', command], { input: stdin, encoding: 'utf8' });
        return json({ ok: true, exitCode: ran.status, signal: null, stdout: ran.stdout, stderr: ran.stderr, timedOut: false });
      } });
      const guestPath = join(directory, 'new folder', 'archive');
      const put = (bytes: Buffer) => client.putFile({ resource: { sandboxId: 'bx_23456789' }, guestPath, bytesBase64: bytes.toString('base64'), mode: 0o640 });
      const large = Buffer.alloc(9_000_001, Buffer.from(Array.from({ length: 251 }, (_, index) => index)));
      expect(await put(large)).toEqual({ kind: 'confirmed' });
      expect(large.equals(await readFile(guestPath))).toBe(true);
      expect((await stat(guestPath)).mode & 0o777).toBe(0o640);
      expect(await put(Buffer.alloc(0))).toEqual({ kind: 'confirmed' });
      expect((await readFile(guestPath)).byteLength).toBe(0);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});

import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN } from '../manifest.js';
import { describe, expect, it } from 'vitest';
import { readFileSync, statSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { railwayVendor } from '../../testkit/vendor.js';
import { createRailwayNativeClient } from './nativeClient.js';
import { RECONCILIATION } from './schemas.js';
const launch = { environmentId: 'environment-one' };
async function bound(client: ReturnType<typeof createRailwayNativeClient>) {
  const acquired = await client.acquire(launch, 'managed-one');
  if (acquired.kind !== 'bound') throw new Error('Expected bound sandbox');
  return acquired.resource.value;
}

function createAcquisitionKit(fetcher: typeof fetch) {
  const services = {
    connectedAccounts: { async materialize() {
      return { kind: 'httpHeaders', headers: { Authorization: 'Bearer fixture-token' } };
    } },
    http: { async request({ url, method, headers, body }, options) {
      const response = await fetcher(url, { method, headers, signal: options?.signal,
        body: body === undefined ? undefined : new TextDecoder().decode(body) });
      return { status: response.status, finalUrl: url, headers: Object.fromEntries(response.headers),
        body: new Uint8Array(await response.arrayBuffer()) };
    } },
  } satisfies PluginTestServicesFixture;
  return createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services });
}

describe('Railway documented network contracts', () => {
  it('preserves a typed HTTP refusal during a native read', async () => {
    const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Interceptor activation failed',
      details: { phase: 'activation' } });
    const request: typeof fetch = async () => { throw refusal; };
    const client = createRailwayNativeClient(request, new AbortController().signal);
    await expect(client.check()).rejects.toBe(refusal);
  });
  it('enrolls the paid native identity through the portable guest carrier', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); const resource = await bound(client);
      expect(await client.bootstrap(resource)).toMatchObject({ kind: 'native', daemonStartup: 'native-process' });
      expect(resource).toMatchObject({ sandboxId: 'sandbox-one', environmentId: 'environment-one', managedId: 'managed-one' });
    } finally { v.cleanup(); }
  });
  it('transfers binary files and file-backed stdin, with separate binary outputs and nonzero exit', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); const resource = await bound(client);
      const file = join(v.home, "private '雪"); const bytes = Buffer.alloc(130000, 255); bytes[0] = 0;
      expect(await client.putFile({ resource, guestPath: file, bytesBase64: bytes.toString('base64'), mode: 0o600 })).toEqual({ kind: 'confirmed' });
      expect(readFileSync(file)).toEqual(bytes); expect(statSync(file).mode & 0o777).toBe(0o600);
      const inputBase64 = Buffer.from('\uFEFF秘密\n').toString('base64');
      expect(await client.exec({ resource, argv: ['sh', '-c', 'cat; printf "\\377\\000" >&2; exit 17'], inputBase64 })).toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 17 } }, stdoutBase64: inputBase64, stderrBase64: '/wA=', stdoutTruncated: false });
      expect(JSON.stringify(v.calls)).not.toContain(inputBase64); expect(JSON.stringify(v.calls)).not.toContain('秘密');
      expect(v.sockets.every(s => s.url === 'wss://ssh.railway.com:2226/ws/files' && s.protocols.join(',') === 'railway-shell,scoped-files-token' && s.closed)).toBe(true);
      v.badFile(true); expect(await client.putFile({ resource, guestPath: file, bytesBase64: 'AA==' })).toMatchObject({ kind: 'unknown' });
    } finally { v.cleanup(); }
  });
  it.each([[undefined, 600], [899509, 600], [1234, 2]])('sends the supported exec deadline for %s ms', async (timeoutMs, expected) => {
    const v = railwayVendor();
    try {
      const client = createRailwayNativeClient(v.request);
      const resource = await bound(client);
      await client.exec({ resource, argv: ['printf', 'deadline-probe'], ...(timeoutMs === undefined ? {} : { timeoutMs }) });
      expect(v.calls.find(call => call.query.includes('sandboxExec(') && String(call.variables.command).includes('deadline-probe'))
        ?.variables.timeoutSec).toBe(expected);
    } finally { v.cleanup(); }
  });
  it('gives commands EOF without opening an empty stdin upload', async () => {
    const v = railwayVendor();
    try {
      const client = createRailwayNativeClient(v.request);
      const resource = await bound(client);
      const before = { requests: v.calls.length, sockets: v.sockets.length };
      expect(await client.exec({ resource, argv: ['sh', '-c', 'cat; printf output; printf error >&2'] }))
        .toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } },
          stdoutBase64: 'b3V0cHV0', stderrBase64: 'ZXJyb3I=' });
      expect({ requests: v.calls.length - before.requests, sockets: v.sockets.length - before.sockets })
        .toEqual({ requests: 4, sockets: 2 });
    } finally { v.cleanup(); }
  });
  it('retains the filesystem without idle deletion, starts the daemon from a private file and destroys exactly that identity', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); const resource = await bound(client);
      expect(v.calls[0]?.variables.input).toEqual({ environmentId: 'environment-one', idleTimeoutMinutes: 5, name: 'managed-one' });
      expect(await client.inspect(resource)).toMatchObject({ availability: 'present', power: 'running', storage: 'retained' });
      mkdirSync(join(v.home, '.happier')); chmodSync(join(v.home, '.happier'), 0o755);
      const privateWrites = v.writes.length;
      expect(await client.exec({ resource, argv: ['unused'], processConfig: { environment: { HOME: v.home, HAPPIER_HOME_DIR: join(v.home, '.happier') }, detachedDaemonStartArgv: ['sh', '-c', 'printf started > "$HOME/daemon-started"'] } })).toEqual({ kind: 'process-configured' });
      expect(readFileSync(join(v.home, 'daemon-started'), 'utf8')).toBe('started');
      expect(v.writes.slice(privateWrites).every(write => (write.parentMode & 0o077) === 0)).toBe(true);
      v.setFailure(true); expect(await client.inspect(resource)).toMatchObject({ availability: 'unavailable' });
      expect(await client.destroy({ resource })).toMatchObject({ kind: 'unknown' });
      v.setFailure(false); expect(await client.destroy({ resource })).toEqual({ kind: 'confirmed' });
      expect(await client.inspect(resource)).toMatchObject({ availability: 'absent' });
    } finally { v.cleanup(); }
  });
  it.each(['RUNNING', 'FAILED', 'CREATING'])('finds the %s sandbox of a lost create answer by its own name and deletes only that one', async status => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); v.loseCreate(); v.setStatus(status);
      v.neighbours.push({ id: 'sandbox-unnamed', name: null }, { id: 'sandbox-near', name: 'managed-one-more' }, { id: 'sandbox-other', name: 'managed-two' });
      expect(await client.acquire(launch, 'managed-one')).toMatchObject({ kind: 'unknown', recovery: { reference: 'managed-one', consoleUrl: 'https://railway.com/dashboard' } });
      const found = await client.recoverCorrelation(launch.environmentId, 'managed-one');
      if (status === 'CREATING') {
        expect(found).toMatchObject({ kind: 'pending', nativeOperationRef: { value: { kind: 'acquire', sandboxId: 'sandbox-one' } } });
        if (found.kind !== 'pending') throw new Error('Expected the lost sandbox');
        expect(await client.destroy({ nativeOperation: found.nativeOperationRef.value })).toEqual({ kind: 'confirmed' });
      } else {
        expect(found).toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one', environmentId: 'environment-one', managedId: 'managed-one' }, origin: 'created' } });
        if (found.kind !== 'bound') throw new Error('Expected the lost sandbox');
        expect(await client.destroy({ resource: found.resource.value })).toEqual({ kind: 'confirmed' });
      }
      expect(v.present).toBe(false);
      expect(v.calls.filter(call => call.query.includes('sandboxDestroy(')).map(call => call.variables.id)).toEqual(['sandbox-one']);
      expect(v.calls.filter(call => call.query.includes('sandboxCreate('))).toHaveLength(1);
    } finally { v.cleanup(); }
  });
  it('keeps a lost create unknown when no sandbox has the name or the list cannot be read', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); v.neighbours.push({ id: 'sandbox-unnamed', name: null });
      const unconfirmed = { kind: 'unknown', recovery: { reference: 'managed-one', reason: 'railway_acquisition_unconfirmed', consoleUrl: 'https://railway.com/dashboard' } };
      expect(await client.recoverCorrelation(launch.environmentId, 'managed-one')).toEqual(unconfirmed);
      v.setFailure(true);
      expect(await client.recoverCorrelation(launch.environmentId, 'managed-one')).toEqual(unconfirmed);
    } finally { v.cleanup(); }
  });
  it('creates without a name when Railway would refuse the id as one', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request);
      expect((await client.acquire(launch, 'prepare:one/two')).kind).toBe('bound');
      expect(v.calls[0]?.variables.input).toEqual({ environmentId: 'environment-one', idleTimeoutMinutes: 5 });
    } finally { v.cleanup(); }
  });
  it.each(['lost response', 429])('does not replay an ambiguous paid create (%s)', async failure => {
    const v = railwayVendor();
    try {
      if (failure === 'lost response') v.loseCreate();
      const request: typeof fetch = async (input, init) => {
        const response = await v.request(input, init);
        return String(init?.body).includes('sandboxCreate(') ? new Response(null, { status: 429 }) : response;
      };
      const kit = await createAcquisitionKit(request);
      try {
        expect(await kit.invokeAction('acquire', { launch, managedId: 'managed-one' }, { surface: 'plugin' }))
          .toMatchObject({ kind: 'unknown' });
        expect(await kit.invokeAction('reconcile', { correlation: { launch, managedId: 'managed-one', requestId: 'request-one' } }, { surface: 'plugin' }))
          .toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one' } } });
      } finally { await kit.dispose(); }
      expect(v.calls.filter(c => c.query.includes('sandboxCreate('))).toHaveLength(1);
    } finally { v.cleanup(); }
  });
  it.each([429, 'missing', 'DESTROYED'])('settles the returned CREATING identity after a %s read', async failure => {
    const v = railwayVendor();
    let failRead = true;
    const request: typeof fetch = async (input, init) => {
      const response = await v.request(input, init);
      if (!String(init?.body).includes('sandbox(') || failure === 'DESTROYED') return response;
      if (failRead) {
        return failure === 429 ? new Response(null, { status: 429 }) : Response.json({ data: { sandbox: null } });
      }
      return response;
    };
    const kit = await createAcquisitionKit(request);
    try {
      v.setStatus('CREATING');
      const acquired = RECONCILIATION.result.parse(
        await kit.invokeAction('acquire', { launch, managedId: 'managed-one' }, { surface: 'plugin' }));
      expect(acquired.kind).toBe('pending');
      if (acquired.kind !== 'pending') throw new Error('Expected retained native ID');
      expect(acquired.nativeOperationRef.value).toMatchObject({ sandboxId: 'sandbox-one', environmentId: 'environment-one' });
      if (failure === 'DESTROYED') v.setStatus(failure);
      const reread = await kit.invokeAction('reconcile', { nativeOperation: acquired.nativeOperationRef.value }, { surface: 'plugin' });
      if (failure === 'DESTROYED') {
        expect(reread).toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one' } } });
        expect(v.calls.filter(call => call.query.includes('sandboxCreate('))).toHaveLength(1);
        return;
      }
      if (failure === 'missing') {
        // Railway's own answer for the exact id: nothing is left to wait for.
        expect(reread).toEqual({ kind: 'rejected', code: 'managed_not_found' });
        return;
      }
      expect(reread).toEqual(acquired);
      failRead = false;
      v.setStatus('RUNNING');
      expect(await kit.invokeAction('reconcile', { nativeOperation: acquired.nativeOperationRef.value }, { surface: 'plugin' })).toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one' } } });
      expect(v.calls.filter(call => call.query.includes('sandboxCreate('))).toHaveLength(1);
    } finally { await kit.dispose(); v.cleanup(); }
  });
  it('represents timeout and transport cancellation without claiming the remote command stopped', async () => {
    const v = railwayVendor();
    try { const client = createRailwayNativeClient(v.request); const resource = await bound(client); v.timeout(true);
      expect(await client.exec({ resource, argv: ['true'], timeoutMs: 1000 })).toMatchObject({ termination: { requestedBy: { kind: 'timeout' }, observed: { kind: 'exit', exitCode: -1 } } });
      const c = new AbortController(); c.abort(); const cancelled = createRailwayNativeClient(v.request, c.signal);
      expect(await cancelled.check()).toMatchObject({ available: false });
      expect(await cancelled.putFile({ resource, guestPath: join(v.home, 'cancelled'), bytesBase64: 'AA==' })).toMatchObject({ kind: 'unknown' });
      const during = new AbortController(); v.abortFiles(() => during.abort());
      expect(await createRailwayNativeClient(v.request, during.signal).putFile({ resource, guestPath: join(v.home, 'aborted-write'), bytesBase64: 'AA==' })).toMatchObject({ kind: 'unknown' });
      expect(v.sockets.every(socket => socket.closed)).toBe(true);
    } finally { v.cleanup(); }
  });
  it('uses a positive default idleTimeoutMinutes, respects configured idleTimeoutMinutes, and reports RUNNING sandboxes as retained', async () => {
    const v = railwayVendor();
    try {
      const client = createRailwayNativeClient(v.request);
      const resource = await bound(client);
      expect(v.calls[0]?.variables.input).toEqual({ environmentId: 'environment-one', idleTimeoutMinutes: 5, name: 'managed-one' });
      expect(await client.inspect(resource)).toMatchObject({ availability: 'present', power: 'running', storage: 'retained' });
      const custom = await client.acquire({ environmentId: 'environment-one', idleTimeoutMinutes: 0 }, 'managed-two');
      expect(custom.kind).toBe('bound');
      const creates = v.calls.filter(call => call.query.includes('sandboxCreate('));
      expect(creates[1]?.variables.input).toEqual({ environmentId: 'environment-one', idleTimeoutMinutes: 0, name: 'managed-two' });
    } finally { v.cleanup(); }
  });
  it('classifies HTTP 200 GraphQL BAD_USER_INPUT on sandboxCreate as a rejected invalid_request instead of unknown', async () => {
    const request: typeof fetch = async () => Response.json({
      errors: [{ message: 'idleTimeoutMinutes <= 0 is not available on your plan', extensions: { code: 'BAD_USER_INPUT' } }],
      data: null,
    });
    const client = createRailwayNativeClient(request);
    const result = await client.acquire(launch, 'managed-bad-input');
    expect(result).toEqual({ kind: 'rejected', code: 'invalid_request' });
    expect(JSON.stringify(result)).not.toContain('not available on your plan');
  });
  it('accepts a valid Railway workspace token in check() using the shared account/workspace probe', async () => {
    const queries: string[] = [];
    const request: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      queries.push(body.query);
      if (body.query.includes('me{')) {
        return Response.json({ errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null });
      }
      if (body.query.includes('apiToken')) {
        return Response.json({ data: { apiToken: { workspaces: [{ id: 'ws-one', name: 'QA Workspace' }] } } });
      }
      throw new Error('Unexpected query: ' + body.query);
    };
    const client = createRailwayNativeClient(request);
    expect(await client.check()).toEqual({ available: true });
    expect(queries).toHaveLength(2);
  });
  it('treats post-destroy sandbox readback with null or omitted idleTimeoutMinutes as absent so cleanup confirms', async () => {
    let phase: 'destroying' | 'destroyed-null' | 'destroyed-omitted' = 'destroying';
    const resource = { sandboxId: 'sandbox-one', environmentId: 'environment-one', managedId: 'managed-one' };
    const request: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (body.query.includes('sandboxDestroy(')) {
        return Response.json({ data: { sandboxDestroy: { id: resource.sandboxId, environmentId: resource.environmentId, status: 'DESTROYING', idleTimeoutMinutes: 5 } } });
      }
      if (body.query.includes('sandbox(')) {
        if (phase === 'destroyed-null') {
          return Response.json({ data: { sandbox: { id: resource.sandboxId, environmentId: resource.environmentId, status: 'DESTROYED', idleTimeoutMinutes: null } } });
        }
        return Response.json({ data: { sandbox: { id: resource.sandboxId, environmentId: resource.environmentId, status: 'DESTROYED' } } });
      }
      throw new Error('Unexpected query: ' + body.query);
    };
    const client = createRailwayNativeClient(request);
    const destroyed = await client.destroy({ resource });
    expect(destroyed.kind).toBe('accepted');
    if (destroyed.kind !== 'accepted') throw new Error('Expected accepted');
    phase = 'destroyed-null';
    expect(await client.inspect(resource)).toMatchObject({ availability: 'absent' });
    expect(await client.cleanup(destroyed.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
    phase = 'destroyed-omitted';
    expect(await client.inspect(resource)).toMatchObject({ availability: 'absent' });
    expect(await client.cleanup(destroyed.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
  });
});

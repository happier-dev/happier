import { PluginError } from '@happier-dev/plugin-sdk';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDaytonaNativeClient } from './nativeClient.js';

function vendor(options: { toolboxProxyUrl?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'daytona-guest-'));
  const calls: { origin: string; path: string; method: string; body?: unknown }[] = [];
  let present = false, state = 'started', loseCreate = false, failure = false, pendingDelete = false, execFailure = false;
  let toolboxProxyUrl = options.toolboxProxyUrl ?? 'https://proxy.app.daytona.io/toolbox';
  const dto = () => ({ id: 'sandbox-owned', name: 'happier-managed', state,
    organizationId: 'org-one', toolboxProxyUrl,
    labels: { 'happier-managed-id': 'managed' }, autoStopInterval: 0, autoPauseInterval: 0, autoDeleteInterval: -1 });
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ origin: url.origin, path: url.pathname, method, body });
    if (init?.signal?.aborted) throw init.signal.reason;
    if (failure) return Response.json({ message: 'private-vendor-secret' }, { status: 503 });
    if (url.pathname === '/api/api-keys/current') return Response.json({ name: 'test', organizationId: 'org-one', permissions: ['write:sandboxes', 'delete:sandboxes'] });
    if (url.pathname === '/api/sandbox' && method === 'POST') {
      present = true;
      if (loseCreate) throw new Error('response lost');
      return Response.json(dto());
    }
    if (url.pathname.endsWith('/last-activity') && method === 'POST') return new Response(null, { status: 204 });
    if (url.pathname.endsWith('/start')) { state = 'started'; return Response.json(dto()); }
    if (url.pathname.endsWith('/stop')) { state = 'stopped'; return Response.json(dto()); }
    if (method === 'DELETE') {
      if (pendingDelete) { state = 'destroying'; return Response.json(dto()); }
      present = false; return Response.json({ ...dto(), state: 'destroyed' });
    }
    if (url.pathname.endsWith('/files/upload-v2')) {
      writeFileSync(url.searchParams.get('path')!, new Uint8Array(await new Response(init?.body).arrayBuffer()));
      return Response.json({ path: url.searchParams.get('path') });
    }
    if (url.pathname.endsWith('/process/execute')) {
      if (execFailure) return Response.json({}, { status: 503 });
      const output = spawnSync('sh', ['-c', body.command], { env: { ...process.env, HOME: home } });
      return Response.json({ exitCode: output.status, result: output.stdout.toString() + output.stderr.toString() });
    }
    return present ? Response.json(dto()) : Response.json({ message: 'not found' }, { status: 404 });
  };
  return { home, calls, request, dto, setState(value: string) { state = value; }, loseCreate() { loseCreate = true; }, deferDelete() { pendingDelete = true; }, failExec() { execFailure = true; }, fail() { failure = true; }, cleanup() { rmSync(home, { recursive: true, force: true }); } };
}
const launch = { snapshot: 'daytona-small' };
describe('Daytona HTTP leaf qualification', () => {
  it('uses a renewable stop-only inactivity ceiling for finite Runs while preserving persistent Machines', async () => {
    const v = vendor();
    const observedAt = Date.now();
    try {
      const client = createDaytonaNativeClient(v.request, undefined, observedAt);
      const acquired = await client.acquire(launch, 'managed', true);
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const create = v.calls.find(call => call.method === 'POST' && call.path === '/api/sandbox');
      expect(create?.body).toMatchObject({ autoStopInterval: 60, autoPauseInterval: 0, autoDeleteInterval: -1 });
      expect(create?.body).not.toHaveProperty('ttlMinutes');
      const renewedAt = Date.now();
      const renewal = await client.renew(acquired.resource.value);
      expect(renewal).toMatchObject({ kind: 'renewed',
        nativeExpiry: expect.any(Number), renewAt: expect.any(Number) });
      if (renewal.kind !== 'renewed') throw new Error('Missing native renewal');
      expect(renewal.nativeExpiry).toBeGreaterThanOrEqual(renewedAt + 3_600_000);
      expect(renewal.renewAt).toBeLessThanOrEqual(renewedAt + 900_000 + 10_000);
      expect(v.calls).toContainEqual({ origin: 'https://app.daytona.io', path: '/api/sandbox/sandbox-owned/last-activity', method: 'POST', body: undefined });
    } finally { v.cleanup(); }
  });
  it('preserves a typed HTTP refusal during a native read', async () => {
    const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Interceptor activation failed',
      details: { phase: 'activation' } });
    const request: typeof fetch = async () => { throw refusal; };
    const client = createDaytonaNativeClient(request, new AbortController().signal);
    await expect(client.check()).rejects.toBe(refusal);
  });
  it('retains an interrupted create identity and forwards cancellation without retrying', async () => {
    const controller = new AbortController();
    let calls = 0;
    const request: typeof fetch = async (_url, init) => {
      calls++;
      expect(init?.signal).toBe(controller.signal);
      controller.abort();
      throw controller.signal.reason;
    };
    const result = await createDaytonaNativeClient(request, controller.signal).acquire(launch, 'managed');
    expect(result).toMatchObject({ kind: 'pending', nativeOperationRef: { value: { name: 'happier-managed', managedId: 'managed' } } });
    expect(calls).toBe(1);
  });
  it('enrolls an existing paid identity through the portable native guest carrier and recovers a lost create without repurchase', async () => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      v.loseCreate();
      const acquired = await client.acquire(launch, 'managed');
      expect(acquired.kind).toBe('pending');
      if (acquired.kind !== 'pending') throw new Error('Missing retained operation');
      const recovered = await client.recover(acquired.nativeOperationRef.value);
      expect(recovered.kind).toBe('bound');
      if (recovered.kind !== 'bound') throw new Error('Missing native resource');
      expect(await client.bootstrap(recovered.resource.value)).toMatchObject({ kind: 'native', daemonStartup: 'native-process' });
      expect(v.calls.filter(call => call.path === '/api/sandbox' && call.method === 'POST')).toHaveLength(1);
    } finally { v.cleanup(); }
  });
  it('runs arbitrary guest bytes, stdin, separate output channels and nonzero status through real shell execution', async () => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const resource = acquired.resource.value;
      const path = join(v.home, "private '雪");
      expect(await client.putFile({ resource, guestPath: path, bytesBase64: 'AP+A', mode: 0o600 })).toEqual({ kind: 'confirmed' });
      expect(readFileSync(path)).toEqual(Buffer.from([0, 255, 128]));
      const output = await client.exec({ resource, argv: ['sh', '-c', 'cat; printf err >&2; exit 17'], inputBase64: Buffer.from('\uFEFF秘密\n').toString('base64') });
      expect(output).toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 17 } }, stdoutBase64: Buffer.from('\uFEFF秘密\n').toString('base64'), stderrBase64: Buffer.from('err').toString('base64') });
      expect(v.calls.filter(call => call.path.endsWith('/process/execute')).every(call => (call.body as { timeout: number }).timeout === 0)).toBe(true);
    } finally { v.cleanup(); }
  });
  it('uploads stdin privately and keeps it out of every command, also when the command fails', async () => {
    const v = vendor(), uploads: { path: string; file: number; directory: number }[] = [];
    const request: typeof fetch = async (input, init) => {
      const response = await v.request(input, init);
      const url = new URL(String(input));
      if (url.pathname.endsWith('/files/upload-v2')) {
        const path = url.searchParams.get('path')!;
        uploads.push({ path, file: statSync(path).mode & 0o777, directory: statSync(dirname(path)).mode & 0o777 });
      }
      return response;
    };
    try {
      const client = createDaytonaNativeClient(request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const resource = acquired.resource.value;
      const secret = 'guest sign-in secret', inputBase64 = Buffer.from(secret).toString('base64');
      for (const exitCode of [0, 9]) {
        expect(await client.exec({ resource, argv: ['sh', '-c', 'cat; exit ' + exitCode], inputBase64 }))
          .toMatchObject({ termination: { observed: { kind: 'exit', exitCode } }, stdoutBase64: inputBase64 });
      }
      const commands = JSON.stringify(v.calls.filter(call => call.path.endsWith('/process/execute')).map(call => call.body));
      expect(commands).not.toContain(secret);
      expect(commands).not.toContain(inputBase64);
      expect(uploads).toMatchObject([{ file: 0o600, directory: 0o700 }, { file: 0o600, directory: 0o700 }]);
      for (const upload of uploads) expect(existsSync(dirname(upload.path))).toBe(false);
      const before = v.calls.length;
      await client.exec({ resource, argv: ['cat'], inputBase64: '' });
      expect(v.calls.length - before).toBe(1);
    } finally { v.cleanup(); }
  });
  it('preserves stopped storage and confirms power/deletion only from native state; failures stay unavailable', async () => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const resource = acquired.resource.value;
      expect(v.calls.find(call => call.method === 'POST' && call.path === '/api/sandbox')?.body).toMatchObject({ autoStopInterval: 0, autoPauseInterval: 0, autoDeleteInterval: -1 });
      const retained = join(v.home, 'retained');
      expect(await client.putFile({ resource, guestPath: retained, bytesBase64: 'AP+A' })).toEqual({ kind: 'confirmed' });
      const daemonHome = join(v.home, '.happier');
      await client.exec({ resource, argv: ['mkdir', '-p', daemonHome] });
      expect(await client.exec({ resource, argv: ['true'], processConfig: {
        environment: { HOME: v.home, HAPPIER_HOME_DIR: daemonHome },
        detachedDaemonStartArgv: ['sh', '-c', 'printf started >> "$HAPPIER_HOME_DIR/starts"'],
      } })).toEqual({ kind: 'process-configured' });
      expect(await client.power(resource, 'stop')).toEqual({ kind: 'confirmed' });
      expect(await client.inspect(resource)).toMatchObject({ availability: 'present', power: 'stopped', storage: 'retained' });
      expect(await client.power(resource, 'start')).toEqual({ kind: 'confirmed' });
      expect(readFileSync(retained)).toEqual(Buffer.from([0, 255, 128]));
      // FIX73: shared managed power owns enrolled guest startup after vendor Running.
      expect(readFileSync(join(daemonHome, 'starts'), 'utf8')).toBe('started');
      expect(v.calls.filter(call => call.method === 'POST' && call.path === '/api/sandbox')).toHaveLength(1);
      v.setState('destroying');
      expect(await client.inspect(resource)).not.toMatchObject({ availability: 'absent' });
      v.fail();
      expect(await client.inspect(resource)).toMatchObject({ availability: 'unavailable' });
      expect(await client.destroy({ resource })).not.toMatchObject({ kind: 'confirmed' });
      expect(JSON.stringify(await client.inspect(resource))).not.toContain('private-vendor-secret');
    } finally { v.cleanup(); }
  });
  it.each(['start', 'resume'])('confirms native %s without relying on guest execution', async intent => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      v.setState('stopped');
      v.failExec();
      const before = v.calls.length;
      expect(await client.power(acquired.resource.value, intent)).toEqual({ kind: 'confirmed' });
      expect(await client.inspect(acquired.resource.value)).toMatchObject({ power: 'running', storage: 'retained' });
      expect(v.calls.slice(before).some(call => call.path.endsWith('/process/execute'))).toBe(false);
    } finally { v.cleanup(); }
  });
  it('retains accepted deletion until a demanded read confirms absence, without resubmitting deletion', async () => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      v.deferDelete();
      const result = await client.destroy({ resource: acquired.resource.value });
      expect(result.kind).toBe('accepted');
      if (result.kind !== 'accepted') throw new Error('Missing retained cleanup identity');
      expect(await client.cleanup(result.nativeOperationRef.value)).toEqual({ kind: 'retryable' });
      v.setState('destroyed');
      expect(await client.cleanup(result.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
      expect(v.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
    } finally { v.cleanup(); }
  });
  it('says that the key was refused while a deletion continues', async () => {
    const v = vendor();
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const refused = createDaytonaNativeClient(async () => Response.json({}, { status: 401 }));
      expect(await refused.destroy({ nativeOperation: { kind: 'delete', resource: acquired.resource.value } }))
        .toEqual({ kind: 'unknown', code: 'credential_unavailable' });
    } finally { v.cleanup(); }
  });
  it.each(['destroying', 'gone', 'started'] as const)('checks the exact sandbox after a DELETE conflict (%s)', async state => {
    const v = vendor();
    const request: typeof fetch = async (input, init) => {
      if (new URL(String(input)).pathname !== '/api/sandbox/sandbox-owned') return v.request(input, init);
      if (init?.method === 'DELETE') return Response.json({}, { status: 409 });
      if (state === 'gone') return Response.json({}, { status: 404 });
      return Response.json({ ...v.dto(), state });
    };
    try {
      const client = createDaytonaNativeClient(request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Missing native resource');
      const result = await client.destroy({ resource: acquired.resource.value });
      if (state === 'destroying') {
        expect(result).toMatchObject({ kind: 'accepted', nativeOperationRef: { value: { resource: acquired.resource.value } } });
      } else if (state === 'gone') {
        expect(result).toEqual({ kind: 'confirmed' });
      } else {
        expect(result).toEqual({ kind: 'unknown', code: 'daytona_http_409' });
      }
    } finally { v.cleanup(); }
  });
  it('accepts Daytona DESTROYED_<name>_<timestamp> rename during destroying and destroyed states while rejecting unrelated names', async () => {
    const v = vendor({ toolboxProxyUrl: 'https://proxy.app-eu.daytona.io/toolbox' });
    let phase: 'started' | 'destroying' | 'destroyed' | 'gone' | 'tampered' = 'started';
    const baseDto = v.dto;
    const request: typeof fetch = async (input, init) => {
      const url = new URL(String(input)), method = init?.method ?? 'GET';
      if (method === 'DELETE') {
        phase = 'destroying';
        return Response.json({ ...baseDto(), name: 'DESTROYED_happier-managed_1796653302299', state: 'destroying' });
      }
      if (url.pathname === '/api/sandbox/sandbox-owned' && method === 'GET') {
        if (phase === 'destroying') return Response.json({ ...baseDto(), name: 'DESTROYED_happier-managed_1796653302299', state: 'destroying' });
        if (phase === 'destroyed') return Response.json({ ...baseDto(), name: 'DESTROYED_happier-managed_1796653302299', state: 'destroyed' });
        if (phase === 'gone') return Response.json({}, { status: 404 });
        if (phase === 'tampered') return Response.json({ ...baseDto(), name: 'DESTROYED_other-sandbox_1796653302299', state: 'destroyed' });
      }
      return v.request(input, init);
    };
    try {
      const client = createDaytonaNativeClient(request);
      const acquired = await client.acquire(launch, 'managed');
      if (acquired.kind !== 'bound') throw new Error('Expected bound');
      const resource = acquired.resource.value;
      const deleted = await client.destroy({ resource });
      expect(deleted.kind).toBe('accepted');
      if (deleted.kind !== 'accepted') throw new Error('Expected accepted delete');
      expect(await client.inspect(resource)).toMatchObject({ availability: 'present', power: 'unknown' });
      expect(await client.destroy({ nativeOperation: deleted.nativeOperationRef.value })).toEqual(deleted);
      expect(await client.cleanup(deleted.nativeOperationRef.value)).toEqual({ kind: 'retryable' });
      phase = 'destroyed';
      expect(await client.cleanup(deleted.nativeOperationRef.value)).toEqual({ kind: 'confirmed' });
      expect(await client.inspect(resource)).toMatchObject({ availability: 'absent' });
      phase = 'tampered';
      expect(await client.inspect(resource)).toMatchObject({ availability: 'unavailable', reason: 'daytona_identity_mismatch' });
      phase = 'gone';
      expect(await client.destroy({ nativeOperation: deleted.nativeOperationRef.value })).toEqual({ kind: 'confirmed' });
    } finally { v.cleanup(); }
  });
  it('binds, inspects, executes, and destroys an EU sandbox through its regional toolboxProxyUrl', async () => {
    const euProxy = 'https://proxy.app-eu.daytona.io/toolbox';
    const v = vendor({ toolboxProxyUrl: euProxy });
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      expect(acquired.kind).toBe('bound');
      if (acquired.kind !== 'bound') throw new Error('Expected EU sandbox to bind');
      const resource = acquired.resource.value;
      expect(resource.toolboxProxyUrl).toBe(euProxy);
      expect(await client.inspect(resource)).toMatchObject({ availability: 'present', power: 'running', storage: 'retained' });
      const output = await client.exec({ resource, argv: ['sh', '-c', 'printf eu-ok'] });
      expect(output).toMatchObject({
        termination: { observed: { kind: 'exit', exitCode: 0 } },
        stdoutBase64: Buffer.from('eu-ok').toString('base64'),
      });
      expect(v.calls.find(call => call.path.endsWith('/process/execute'))?.origin).toBe('https://proxy.app-eu.daytona.io');
      expect(await client.destroy({ resource })).toEqual({ kind: 'confirmed' });
    } finally { v.cleanup(); }
  });
  it.each([
    'https://evil.example/toolbox',
    'https://proxy.app.daytona.io.evil.example/toolbox',
    'http://proxy.app-eu.daytona.io/toolbox',
    'https://proxy.app-eu.daytona.io/other',
    'https://proxy.app-eu.daytona.io:8443/toolbox',
    'https://proxy.app-eu.daytona.io/toolbox?foo=bar',
  ])('rejects untrusted toolboxProxyUrl %s during acquire, inspect, and exec', async untrustedUrl => {
    const v = vendor({ toolboxProxyUrl: untrustedUrl });
    try {
      const client = createDaytonaNativeClient(v.request);
      const acquired = await client.acquire(launch, 'managed');
      expect(acquired.kind).toBe('pending');
      const forged = { sandboxId: 'sandbox-owned', name: 'happier-managed', managedId: 'managed', organizationId: 'org-one', toolboxProxyUrl: untrustedUrl };
      expect(await client.inspect(forged)).toMatchObject({ availability: 'unavailable', reason: 'daytona_toolbox_unavailable' });
      const beforeExec = v.calls.length;
      await expect(client.exec({ resource: forged, argv: ['true'] })).rejects.toMatchObject({ code: 'daytona_toolbox_unavailable' });
      expect(v.calls.slice(beforeExec)).toHaveLength(0);
    } finally { v.cleanup(); }
  });
});

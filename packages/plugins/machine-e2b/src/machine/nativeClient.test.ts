import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';
import { createE2bNativeClient } from './nativeClient.js';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

const launch = { templateId: 'base' };
const resource = { sandboxId: 'sandbox-one', managedId: 'managed-one' };
const token = 'private-envd-token';
const largeInputBase64 = Buffer.alloc(48 * 1024 + 1, 0x61).toString('base64');
const native = { sandboxID: resource.sandboxId, templateID: 'base', clientID: 'team', envdVersion: '0.5.3', envdAccessToken: token,
  state: 'running', endAt: '2026-11-03T12:00:00Z', metadata: { 'happier-managed-id': resource.managedId }, lifecycle: { onTimeout: 'pause', autoResume: false } };
function frame(value: unknown, flag = 0) {
  const json = new TextEncoder().encode(JSON.stringify(value)); const bytes = new Uint8Array(5 + json.length);
  bytes[0] = flag; new DataView(bytes.buffer).setUint32(1, json.length); bytes.set(json, 5); return bytes;
}
function output(stdout: string, exitCode = 0, stderr = '') {
  return new Uint8Array(Buffer.concat([frame({ event: { start: { pid: 42 } } }), frame({ event: { data: { stdout, stderr } } }), frame({ event: { end: { exited: true, exitCode } } }), frame({}, 2)]));
}
function vendor(options: { failCreate?: boolean; duplicate?: boolean; processBytes?: Uint8Array } = {}) {
  const requests: Request[] = [];
  let state = 'running', present = true;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init); requests.push(request); const url = new URL(request.url);
    if (request.signal.aborted) throw request.signal.reason;
    if (url.pathname === '/process.Process/Start') return new Response(new Uint8Array(options.processBytes ?? output(Buffer.from('Linux\nx86_64\n/root\n').toString('base64'))), { headers: { 'content-type': 'application/connect+json' } });
    if (url.pathname === '/files') return new Response('[]');
    if (url.pathname.endsWith('/pause')) { state = 'paused'; return new Response(null, { status: 204 }); }
    if (url.pathname.endsWith('/connect')) { state = 'running'; return Response.json(native, { status: 201 }); }
    if (request.method === 'DELETE') { present = false; return new Response(null, { status: 204 }); }
    if (url.pathname === '/v2/sandboxes' && request.method === 'POST') {
      if (options.failCreate) throw new TypeError('lost reply');
      return Response.json(native, { status: 201 });
    }
    if (url.pathname === '/v2/sandboxes') return Response.json(!present ? [] : options.duplicate ? [native, { ...native, sandboxID: 'second' }] : [native]);
    return Response.json({ ...native, state }, { status: present ? 200 : 404 });
  };
  return { requests, client: createE2bNativeClient(fetch, new AbortController().signal, 1000) };
}

describe('E2B native REST leaf', () => {
  it('classifies a failed guest stdin prerequisite as a command failure', async () => {
    const h = vendor({ processBytes: output('', 28, Buffer.from('Bearer private-token; mktemp: No space left on device').toString('base64')) });
    const operation = h.client.exec({ resource, argv: ['cat'], inputBase64: largeInputBase64 });
    const failure: unknown = await operation.catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'e2b_guest_command_failed', details: { exitCode: 28,
      nativeCause: { localCause: 'native_command_failed', command: 'run', exitCode: 28, stderr: expect.stringContaining('No space left on device') } } });
    expect(JSON.stringify(failure)).not.toContain('private-token');
  });
  it('keeps malformed successful guest stdin output distinct from command failure', async () => {
    const h = vendor({ processBytes: output('') });
    const operation = h.client.exec({ resource, argv: ['cat'], inputBase64: largeInputBase64 });
    await expect(operation).rejects.toMatchObject({ code: 'e2b_invalid_response' });
  });
  it('returns the output of a command that runs past the vendor keepalive interval', async () => {
    const keepalive = frame({ event: { keepalive: {} } });
    const h = vendor({ processBytes: new Uint8Array(Buffer.concat([
      frame({ event: { start: { pid: 42 } } }), keepalive,
      frame({ event: { data: { stdout: Buffer.from('installed').toString('base64') } } }), keepalive,
      frame({ event: { end: { exited: true } } }), frame({}, 2),
    ])) });
    expect(await h.client.exec({ resource, argv: ['sh', '-c', 'sleep 120; printf installed'] }))
      .toMatchObject({ stdoutBase64: Buffer.from('installed').toString('base64'), termination: { observed: { kind: 'exit', exitCode: 0 } } });
  });
  it.each(['headers', 'body'] as const)('retains completed native execution output after late cancellation at %s', async phase => {
    const abort = new AbortController();
    const bytes = output(Buffer.from('completed').toString('base64'), 17);
    const request: typeof fetch = async input => {
      if (!String(input).includes('/process.Process/Start')) return Response.json(native);
      if (phase === 'headers') { abort.abort(); return new Response(bytes); }
      return new Response(new ReadableStream({ pull(body) { body.enqueue(bytes); body.close(); abort.abort(); } }));
    };
    expect(await createE2bNativeClient(request, abort.signal, 1000).exec({ resource, argv: ['true'] }))
      .toMatchObject({ stdoutBase64: Buffer.from('completed').toString('base64'), termination: { observed: { kind: 'exit', exitCode: 17 } } });
  });

  it('rejects cancellation while a native execution body is still incomplete', async () => {
    const abort = new AbortController(); const reason = new Error('body cancelled');
    const request: typeof fetch = async input => {
      if (!String(input).includes('/process.Process/Start')) return Response.json(native);
      return new Response(new ReadableStream({ start(body) {
        body.enqueue(frame({ event: { start: { pid: 42 } } }));
        abort.signal.addEventListener('abort', () => body.error(reason), { once: true });
      }, pull() { abort.abort(reason); } }));
    };
    await expect(createE2bNativeClient(request, abort.signal, 1000).exec({ resource, argv: ['true'] })).rejects.toBe(reason);
  });
  it('keeps delete unconfirmed when cancellation prevents native readback', async () => {
    const abort = new AbortController();
    const request: typeof fetch = async (_input, init) => {
      if (init?.method === 'DELETE') { abort.abort(); return new Response(null, { status: 204 }); }
      return Response.json(native);
    };
    expect(await createE2bNativeClient(request, abort.signal, 1000).destroy({ resource })).toEqual({ kind: 'unknown', code: 'e2b_delete_unconfirmed' });
  });
  it('preserves completed upload failures instead of replacing them with late cancellation', async () => {
    const abort = new AbortController();
    const request: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/files') { abort.abort(); return new Response(null, { status: 503 }); }
      if (path === '/process.Process/Start') return new Response(output(Buffer.from('/tmp/input\n').toString('base64')));
      return Response.json(native);
    };
    await expect(createE2bNativeClient(request, abort.signal, 1000).exec({ resource, argv: ['cat'], inputBase64: largeInputBase64 }))
      .rejects.toMatchObject({ code: 'e2b_http_503' });
  });
  it('cancels before dispatch and keeps incomplete allocation bodies unconfirmed', async () => {
    const abort = new AbortController(); const reason = new Error('cancelled'); abort.abort(reason);
    let calls = 0;
    const request: typeof fetch = async () => { calls++; return Response.json(native); };
    await expect(createE2bNativeClient(request, abort.signal, 1000).destroy({ resource })).rejects.toBe(reason);
    expect(calls).toBe(0);
    const incomplete: typeof fetch = async () => new Response(new ReadableStream({ start(body) { body.error(new Error('body disconnected')); } }));
    expect(await createE2bNativeClient(incomplete, new AbortController().signal, 1000).acquire(launch, resource.managedId)).toMatchObject({ kind: 'pending' });
  });

  it('preserves a typed HTTP refusal during a native read', async () => {
    const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Interceptor activation failed',
      details: { phase: 'activation' } });
    const request: typeof fetch = async () => { throw refusal; };
    const client = createE2bNativeClient(request, new AbortController().signal);
    await expect(client.check()).rejects.toBe(refusal);
  });
  it('reports an unavailable Check as a typed contract result', async () => {
    const client = createE2bNativeClient(async () => { throw new TypeError('offline'); }, new AbortController().signal, 1000);
    expect(await client.check()).toMatchObject({ available: false, code: 'provider_unavailable' });
  });
  it('enrollment binds the allocated sandbox without persisting its guest credential', async () => {
    const h = vendor(); const result = await h.client.acquire(launch, resource.managedId);
    expect(result).toMatchObject({ kind: 'bound', resource: { value: resource } });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(await h.requests[0]!.json()).toMatchObject({ templateID: 'base', timeout: 3600, autoPause: true, autoPauseMemory: true, autoResume: { enabled: false } });
    expect(h.requests[0]!.headers.get('idempotency-key')).toBe(resource.managedId);
    expect(await h.client.bootstrap(resource)).toMatchObject({ kind: 'native', daemonStartup: 'native-process' });
  });
  it('pauses a retained broker-funded computer at the paid deadline', async () => {
    const h = vendor();
    const choices = { ...launch, onTimeout: 'kill' as const };
    const duration = { deadlineAt: 301_000 };
    await expect(h.client.acquire(choices, resource.managedId, launch.templateId, duration)).resolves.toHaveProperty('resource.value', resource);
    await expect(h.client.recover({ kind: 'acquire', managedId: resource.managedId, launch: choices }, duration))
      .resolves.toHaveProperty('resource.value', resource);
    expect(await h.requests[0]!.json()).toMatchObject({
      timeout: 300, autoPause: true, autoPauseMemory: true, autoResume: { enabled: false },
    });
  });
  it('uses provider kill-on-timeout for a finite broker-funded allocation', async () => {
    const h = vendor();
    const duration = { deadlineAt: 301_000, finiteRun: true } as const;
    const finiteResource = { ...resource, timeoutSeconds: 300 };
    await expect(h.client.acquire(launch, resource.managedId, launch.templateId, duration))
      .resolves.toHaveProperty('resource.value', finiteResource);
    await expect(h.client.recover({ kind: 'acquire', managedId: resource.managedId, launch }, duration))
      .resolves.toHaveProperty('resource.value', finiteResource);
    const body = await h.requests[0]!.json() as Record<string, unknown>;
    expect(body).toMatchObject({ templateID: 'base', timeout: 300, autoPause: false, autoResume: { enabled: false } });
    expect(body).not.toHaveProperty('autoPauseMemory');
  });
  it('gives a computer that pauses the longest time every plan allows, whatever an older preset stored', async () => {
    const h = vendor();
    await h.client.acquire({ templateId: 'base', timeoutSeconds: 300, onTimeout: 'pause' }, resource.managedId);
    expect(await h.requests[0]!.json()).toMatchObject({ timeout: 3600, autoPause: true });
    await h.client.power(resource, 'suspend');
    await h.client.power(resource, 'resume');
    expect(await h.requests.find(r => r.url.endsWith('/connect'))!.json()).toEqual({ timeout: 3600 });
  });
  it('resumes a finite allocation with its own time, never the longer one', async () => {
    const h = vendor();
    const acquired = await h.client.acquire({ templateId: 'base', timeoutSeconds: 300, onTimeout: 'kill' }, resource.managedId);
    if (acquired.kind !== 'bound') throw new Error('Expected a bound sandbox');
    await h.client.power(acquired.resource.value, 'suspend');
    await h.client.power(acquired.resource.value, 'resume');
    expect(await h.requests.find(r => r.url.endsWith('/connect'))!.json()).toEqual({ timeout: 300 });
  });
  it('guest runtime decodes Connect frames as bytes including BOM, nonzero exit and sliced binary uploads', async () => {
    const bytes = Buffer.from('\uFEFF秘密\n'); const h = vendor({ processBytes: output(bytes.toString('base64'), 17) });
    const result = await h.client.exec({ resource, argv: ['sh', '-c', 'exit 17'] });
    if (!('stdoutBase64' in result)) throw new Error('Missing command result');
    expect(decodeBase64(result.stdoutBase64)).toEqual(new Uint8Array(bytes));
    expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 17 });
    expect(h.requests.find(r => r.url.includes('/process.'))?.headers.get('x-access-token')).toBe(token);
    const upload = vendor({ processBytes: output('') });
    const largeBytes = Uint8Array.from({ length: 49 * 1024 }, (_, i) => i % 256);
    expect(await upload.client.putFile({ resource, guestPath: '/tmp/private file', bytesBase64: Buffer.from(largeBytes).toString('base64'), mode: 0o600 })).toEqual({ kind: 'confirmed' });
    expect(new Uint8Array(await upload.requests.find(r => r.url.includes('/files'))!.arrayBuffer())).toEqual(largeBytes);
  });
  it('retention pauses memory and disk, passively observes the native expiry, resumes and deletes the same sandbox', async () => {
    const h = vendor();
    expect(await h.client.power(resource, 'suspend')).toEqual({ kind: 'confirmed' });
    expect(await h.client.inspect(resource)).toMatchObject({ availability: 'present', power: 'suspended', storage: 'retained', nativeExpiry: Date.parse(native.endAt) });
    expect(await h.client.power(resource, 'resume')).toEqual({ kind: 'confirmed' });
    expect(await h.client.destroy({ resource })).toEqual({ kind: 'confirmed' });
    expect(await h.client.inspect(resource)).toMatchObject({ availability: 'absent', storage: 'lost' });
    expect(h.requests.filter(r => r.method === 'POST').map(r => new URL(r.url).pathname)).toEqual(['/sandboxes/sandbox-one/pause', '/v2/sandboxes/sandbox-one/connect']);
  });
  it('starts a computer E2B paused when something is to run in it, unless the caller may not wake it', async () => {
    const h = vendor();
    await h.client.power(resource, 'suspend');
    await expect(h.client.exec({ resource, argv: ['true'], allowWake: false })).rejects.toMatchObject({ code: 'e2b_guest_unavailable' });
    expect(h.requests.filter(r => r.url.endsWith('/connect'))).toHaveLength(0);
    expect(await h.client.exec({ resource, argv: ['true'] })).toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
    expect(h.requests.filter(r => r.url.endsWith('/connect'))).toHaveLength(1);
  });
  it('recovers an uncertain create from metadata without another allocation; ambiguity stays unknown', async () => {
    const h = vendor({ failCreate: true }); const result = await h.client.acquire(launch, resource.managedId);
    expect(result.kind).toBe('pending');
    expect(await h.client.recover({ kind: 'acquire', launch, managedId: resource.managedId })).toMatchObject({ kind: 'bound', resource: { value: resource } });
    expect(h.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    expect(await vendor({ duplicate: true }).client.recover({ kind: 'acquire', launch, managedId: resource.managedId })).toMatchObject({ kind: 'unknown' });
  });
  describe('renew', () => {
    const minute = 60_000;
    /** E2B counts the timeout from the call and silently shortens it to the plan's longest run since the start or the last connect. */
    function running(input: { nowMinute: number; planMinutes: number; state?: 'running' | 'paused'; present?: boolean; refuses?: 'pause' | 'connect' | 'timeout' }) {
      const timeouts: number[] = [], power: string[] = [];
      const now = input.nowMinute * minute;
      const vendorState = { state: input.state ?? 'running', refuses: input.refuses };
      let startedAt = 0;
      let endAt = Math.min(60, input.planMinutes) * minute;
      const setEnd = (init: RequestInit | undefined) => {
        const { timeout } = JSON.parse(String(init?.body)) as { timeout: number };
        endAt = Math.min(now + timeout * 1000, startedAt + input.planMinutes * minute);
        return timeout;
      };
      const request: typeof fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (input.present === false) return path === '/v2/sandboxes' ? Response.json([]) : new Response(null, { status: 404 });
        const change = /\/(pause|connect)$/u.exec(path)?.[1] as 'pause' | 'connect' | undefined;
        if (change) {
          power.push(change);
          if (vendorState.refuses === change) return new Response(null, { status: 500 });
          if (change === 'pause') { vendorState.state = 'paused'; return new Response(null, { status: 204 }); }
          vendorState.state = 'running';
          if (vendorState.refuses === 'timeout') vendorState.refuses = undefined;
          startedAt = now;
          setEnd(init);
          return Response.json(native, { status: 201 });
        }
        if (path === '/sandboxes/sandbox-one/timeout' && init?.method === 'POST' && vendorState.refuses === 'timeout') return new Response(null, { status: 409 });
        if (path === '/sandboxes/sandbox-one/timeout' && init?.method === 'POST') { timeouts.push(setEnd(init)); return new Response(null, { status: 204 }); }
        return Response.json({ ...native, state: vendorState.state, endAt: new Date(endAt).toISOString() });
      };
      return { timeouts, power, vendorState, client: createE2bNativeClient(request, new AbortController().signal, now) };
    }
    it('keeps a running computer on and asks again halfway', async () => {
      const h = running({ nowMinute: 30, planMinutes: 24 * 60 });
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 90 * minute, renewAt: 60 * minute });
      expect(h.timeouts).toEqual([3600]);
      expect(h.power).toEqual([]);
    });
    it('lets the computer work until shortly before the end when the plan allows no more', async () => {
      const h = running({ nowMinute: 40, planMinutes: 60 });
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 60 * minute, renewAt: 55 * minute });
      expect(h.power).toEqual([]);
    });
    it('pauses and connects once shortly before the end the plan sets, so that the time starts again', async () => {
      const h = running({ nowMinute: 55, planMinutes: 60 });
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 115 * minute, renewAt: 85 * minute });
      expect(h.power).toEqual(['pause', 'connect']);
    });
    it('never pauses the computer that asks for itself: it could not connect again', async () => {
      const atPlanEnd = running({ nowMinute: 55, planMinutes: 60 });
      expect(await atPlanEnd.client.renew(resource, undefined, true)).toEqual({ kind: 'renewed', nativeExpiry: 60 * minute, renewAt: 65 * minute });
      expect(atPlanEnd.power).toEqual([]);
      const earlier = running({ nowMinute: 40, planMinutes: 60 });
      expect(await earlier.client.renew(resource, undefined, true)).toEqual({ kind: 'renewed', nativeExpiry: 60 * minute, renewAt: 65 * minute });
    });
    it('connects at the next try when connecting failed after the pause', async () => {
      const h = running({ nowMinute: 55, planMinutes: 60, refuses: 'connect' });
      await expect(h.client.renew(resource)).rejects.toMatchObject({ code: 'e2b_http_500' });
      h.vendorState.refuses = undefined;
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 115 * minute, renewAt: 85 * minute });
      expect(h.power).toEqual(['pause', 'connect', 'connect']);
    });
    it('connects a computer that E2B paused while the Home was away', async () => {
      const h = running({ nowMinute: 90, planMinutes: 24 * 60, state: 'paused' });
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 150 * minute, renewAt: 120 * minute });
      expect(h.power).toEqual(['connect']);
    });
    it('leaves a paused computer asleep when nobody wants to work there, and still extends one that runs', async () => {
      const asleep = running({ nowMinute: 30, planMinutes: 24 * 60, state: 'paused' });
      expect(await asleep.client.renew(resource, undefined, undefined, false)).toEqual({ kind: 'unnecessary' });
      expect(await asleep.client.renew(resource, 30 * minute, undefined, false)).toEqual({ kind: 'unnecessary' });
      expect(asleep).toMatchObject({ power: [], timeouts: [] });
      const on = running({ nowMinute: 30, planMinutes: 24 * 60 });
      expect(await on.client.renew(resource, undefined, undefined, false)).toMatchObject({ kind: 'renewed', nativeExpiry: 90 * minute });
      const atPlanEnd = running({ nowMinute: 55, planMinutes: 60 });
      expect(await atPlanEnd.client.renew(resource, undefined, undefined, false)).toMatchObject({ kind: 'renewed', nativeExpiry: 60 * minute });
      expect(atPlanEnd.power).toEqual([]);
    });
    it('does not fight a pause that E2B has begun', async () => {
      const h = running({ nowMinute: 30, planMinutes: 24 * 60, refuses: 'timeout' });
      expect(await h.client.renew(resource, undefined, undefined, false)).toEqual({ kind: 'unnecessary' });
      expect(h.power).toEqual([]);
    });
    it('connects a computer that E2B has begun to pause when somebody works there', async () => {
      const h = running({ nowMinute: 30, planMinutes: 24 * 60, refuses: 'timeout' });
      expect(await h.client.renew(resource)).toEqual({ kind: 'renewed', nativeExpiry: 90 * minute, renewAt: 60 * minute });
      expect(h.power).toEqual(['connect']);
    });
    it('gives a computer about to be paused its full time again when somebody wakes it', async () => {
      const h = running({ nowMinute: 30, planMinutes: 24 * 60 });
      await h.client.renew(resource, 30 * minute);
      expect(await h.client.power(resource, 'resume')).toEqual({ kind: 'confirmed' });
      expect(h.timeouts).toEqual([1, 3600]);
      const pausing = running({ nowMinute: 30, planMinutes: 24 * 60, refuses: 'timeout' });
      expect(await pausing.client.power(resource, 'resume')).toEqual({ kind: 'confirmed' });
      expect(pausing.power).toEqual(['connect']);
    });
    it('leaves the computer on when it cannot be paused', async () => {
      const h = running({ nowMinute: 55, planMinutes: 60, refuses: 'pause' });
      await expect(h.client.renew(resource)).rejects.toMatchObject({ code: 'e2b_http_500' });
      expect(h.vendorState.state).toBe('running');
      expect(h.power).toEqual(['pause']);
    });
    it('ends at the deadline a device chose for an unused computer', async () => {
      const h = running({ nowMinute: 30, planMinutes: 24 * 60 });
      expect(await h.client.renew(resource, 45 * minute)).toEqual({ kind: 'renewed', nativeExpiry: 45 * minute });
      expect(h.timeouts).toEqual([900]);
    });
    it('says that a computer which no longer exists is missing', async () => {
      const h = running({ nowMinute: 30, planMinutes: 60, present: false });
      await expect(h.client.renew(resource)).rejects.toMatchObject({ code: 'e2b_resource_absent' });
      expect(h.timeouts).toEqual([]);
    });
  });
  it('does not report a truncated process stream as a successful command', async () => {
    await expect(vendor({ processBytes: frame({ event: { start: { pid: 42 } } }) }).client.exec({ resource, argv: ['true'] })).rejects.toThrow('e2b_invalid_response');
  });
});

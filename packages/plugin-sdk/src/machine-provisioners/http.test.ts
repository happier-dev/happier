import { PluginError } from '../errors.js';
import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '../http.js';
import { createMachineProvisionerApiKeyAccount } from './apiKeyAccount.js';
import { createMachineProvisionerFetch, createMachineProvisionerMaterializedFetch } from './http.js';

const origin = 'https://api.example.test';
function boundary() {
  const request = vi.fn(async (input: HttpRequest, _options?: { signal?: AbortSignal }) => ({
    status: 200, finalUrl: input.url, headers: {}, body: new Uint8Array([0, 255, 128]),
  }));
  const role = new AbortController();
  return { request, role, context: { signal: role.signal, services: { http: { request } } } };
}

describe('machine provisioner host HTTP bridge', () => {
  it.each(['bound', 'materialized'] as const)('sends a GET when the platform has no AbortSignal.any (%s)', async mode => {
    const b = boundary();
    const materialize = async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'captured-api-key' } });
    const request = mode === 'bound'
      ? createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'authorization' })
      : createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
        purpose: 'cloud-api', origin, headerName: 'authorization', methods: ['GET'],
      });
    const signalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!;
    Reflect.deleteProperty(AbortSignal, 'any');
    try {
      await expect(request(origin, { signal: b.role.signal })).resolves.toMatchObject({ status: 200 });
      expect(b.request.mock.calls[0]?.[0]).toMatchObject({ method: 'GET' });
    } finally {
      Object.defineProperty(AbortSignal, 'any', signalAny);
    }
  });

  it.each(['bound', 'materialized'] as const)('preserves completed buffered HTTP receipts after late cancellation (%s)', async mode => {
    for (const status of [200, 503]) {
      const b = boundary();
      b.request.mockImplementationOnce(async input => {
        b.role.abort(new Error('role-ended'));
        return { status, finalUrl: input.url, headers: {}, body: new Uint8Array([0, 255, 128]) };
      });
      const materialize = async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'captured-api-key' } });
      const request = mode === 'bound'
        ? createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'authorization' })
        : createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
          purpose: 'cloud-api', origin, headerName: 'authorization', methods: ['POST'],
        });
      const response = await request(origin, { method: 'POST' });
      expect(response.status).toBe(status);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 255, 128]));
      await expect(request(origin, { method: 'POST' })).rejects.toThrow('role-ended');
      expect(b.request).toHaveBeenCalledTimes(1);
    }
  });

  it('preserves authored failures for reads and mutations while keeping untyped transport uncertain', async () => {
    const b = boundary();
    const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Interceptor activation failed' });
    const materialize = vi.fn(async () => { throw refusal; });
    const request = createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
      purpose: 'cloud-api', origin, headerName: 'authorization', methods: ['GET', 'POST'], isGuestUrl: () => true,
    });
    await expect(request(origin)).rejects.toBe(refusal);
    expect(b.request).not.toHaveBeenCalled();
    b.request.mockRejectedValueOnce(refusal);
    await expect(request('https://guest.example.test')).rejects.toBe(refusal);
    b.request.mockRejectedValueOnce(refusal);
    await expect(request('https://guest.example.test', { method: 'POST' })).rejects.toBe(refusal);
    b.request.mockRejectedValueOnce(new Error('private-transport-detail'));
    await expect(request('https://guest.example.test', { method: 'POST' })).rejects.toMatchObject({ code: 'provider_unavailable' });
  });
  it('preserves Request bytes and binds the purpose without forwarding the native client sentinel', async () => {
    const b = boundary();
    const request = createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'authorization' });
    const bytes = new Uint8Array([9, 0, 255, 128, 9]).subarray(1, 4);
    const response = await request(new Request(origin + '/file', { method: 'POST', body: bytes, headers: { authorization: 'host-bound' } }));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(b.request.mock.calls[0]?.[0]).toMatchObject({ body: bytes, headers: {}, redirect: 'error',
      credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'cloud-api', origin, method: 'POST', headerNames: ['authorization'] } });
  });

  it('normalizes an API-key account request once before applying the selected origin binding', async () => {
    const b = boundary();
    const account = createMachineProvisionerApiKeyAccount({
      name: 'Example', keyDescription: 'an Example key', codePrefix: 'example', purpose: 'cloud-api',
      methods: ['POST'], headers: [{ origin, headerName: 'x-api-key', scheme: 'raw' }],
      probe: { request: { url: origin, method: 'GET' }, read: () => undefined },
    });
    const request = account.nativeFetch(b.context);
    const bytes = new Uint8Array([0, 255, 128]);
    const input = new Request(origin + '/file', { method: 'POST', body: bytes, headers: { 'x-api-key': 'host-bound' } });
    const normalize = vi.fn((target: typeof Request, args: unknown[], newTarget: typeof Request) => Reflect.construct(target, args, newTarget));
    vi.stubGlobal('Request', new Proxy(Request, { construct: normalize }));
    try {
      const response = await request(input);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect(b.request.mock.calls[0]?.[0]).toMatchObject({ body: bytes, headers: {}, redirect: 'error',
        credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'cloud-api', origin, method: 'POST', headerNames: ['x-api-key'] } });
      expect(normalize).toHaveBeenCalledTimes(1);
      await expect(request('https://other.example.test', { method: 'POST' })).rejects.toBeInstanceOf(PluginError);
      expect(b.request).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses explicit authentication-attempt headers without adding a bound credential', async () => {
    const b = boundary();
    const request = createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'x-api-key',
      credential: { 'x-api-key': 'attempt-key' } });
    await request(origin);
    expect(b.request.mock.calls[0]?.[0].headers).toEqual({ 'x-api-key': 'attempt-key' });
    expect(b.request.mock.calls[0]?.[0].credentialBinding).toBeUndefined();
  });

  it('retains role cancellation while a separate request signal is active', async () => {
    const b = boundary();
    const request = createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'authorization' });
    b.request.mockImplementationOnce(async (input, options) => {
      b.role.abort(new Error('role-ended'));
      expect(options?.signal?.aborted).toBe(true);
      throw options?.signal?.reason;
    });
    await expect(request(origin, { signal: new AbortController().signal })).rejects.toThrow('role-ended');
  });

  it('refuses credential forwarding to another origin or a redirect response', async () => {
    const b = boundary();
    const request = createMachineProvisionerFetch(b.context, { purpose: 'cloud-api', origins: [origin], headerName: 'authorization' });
    await expect(request('https://other.example.test')).rejects.toMatchObject({ code: 'credential_unavailable' });
    expect(b.request).not.toHaveBeenCalled();
    b.request.mockResolvedValueOnce({ status: 302, finalUrl: origin + '/', headers: {}, body: new Uint8Array() });
    await expect(request(origin)).rejects.toMatchObject({ code: 'provider_unavailable' });
  });

  it('materializes once per role and keeps API credentials out of guest requests', async () => {
    const b = boundary();
    const materialize = vi.fn(async () => ({ kind: 'httpHeaders' as const, headers: { 'x-api-key': 'captured-api-key' } }));
    const request = createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
      purpose: 'cloud-api', origin, headerName: 'x-api-key', methods: ['GET', 'POST'],
      isGuestUrl: url => url.origin === 'https://guest.example.test',
    });
    await request('https://guest.example.test/file', { headers: { 'x-api-key': 'client-sentinel', 'x-access-token': 'guest-key' } });
    expect(materialize).not.toHaveBeenCalled();
    expect(b.request.mock.calls[0]?.[0].headers).toEqual({ 'x-access-token': 'guest-key' });
    await Promise.all([request(origin + '/one'), request(origin + '/two')]);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(b.request.mock.calls.slice(1).map(([input]) => input.headers)).toEqual([
      { 'x-api-key': 'captured-api-key' }, { 'x-api-key': 'captured-api-key' },
    ]);
  });

  it('redacts materialization and transport failures without retrying', async () => {
    const b = boundary();
    const materialize = vi.fn(async () => { throw new Error('private-materialization-detail'); });
    const request = createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
      purpose: 'cloud-api', origin, headerName: 'authorization', methods: ['GET'],
    });
    await expect(request(origin)).rejects.toMatchObject({ message: 'credential_unavailable', code: 'credential_unavailable' });
    await expect(request(origin)).rejects.toMatchObject({ code: 'credential_unavailable' });
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(b.request).not.toHaveBeenCalled();
    const guestRequest = createMachineProvisionerMaterializedFetch({ ...b.context, services: { ...b.context.services, connectedAccounts: { materialize } } }, {
      purpose: 'cloud-api', origin, headerName: 'authorization', methods: ['GET'], isGuestUrl: () => true,
    });
    b.request.mockRejectedValueOnce(new Error('private-transport-detail'));
    await expect(guestRequest('https://guest.example.test')).rejects.toMatchObject({ message: 'provider_unavailable', code: 'provider_unavailable' });
    expect(b.request).toHaveBeenCalledTimes(1);
  });
});

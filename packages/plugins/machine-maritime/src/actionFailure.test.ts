import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';
import { RECONCILIATION } from './machine/schemas.js';

const launch = {"kind": "linux-computer", "memMb": 4096, "diskGb": 5, "alwaysOn": false, "templateId": "zeroclaw"};
const resource = {"machineId": "computer-one", "managedId": "managed-one", "kind": "linux-computer"};

it.each(["acquire", "power", "destroy", "put-file"])('preserves an authored native refusal through the public %s Action', async role => {
  const refusal = new PluginError({ code: 'plugin_fetch_interceptor_failed', message: 'Reconnect the provider account',
    failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null },
    retryable: true, details: { phase: 'activation', requiredFact: 'connected account' }, remediation: { kind: 'retry' } });
  // Substitute only credential materialization and the host HTTP boundary.
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async () => { throw refusal; } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const input = role === 'acquire' ? { launch, managedId: 'managed-one' }
      : role === 'power' ? { resource, intent: "suspend" }
      : role === 'put-file' ? { resource, guestPath: '/tmp/file', bytesBase64: 'aGk=' } : { resource };
    await expect(kit.invokeAction(role, input, { surface: 'plugin' })).rejects.toMatchObject({ data: refusal.data });
  } finally { await kit.dispose(); }
});


it.each(['acquire', 'power', 'destroy', 'put-file'])('keeps an observed vendor HTTP failure as the typed %s result', async role => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string }) => ({ finalUrl: request.url, status: 503, headers: {}, body: new Uint8Array() }) },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const input = role === 'acquire' ? { launch, managedId: 'managed-one' }
      : role === 'power' ? { resource, intent: 'suspend' }
      : role === 'put-file' ? { resource, guestPath: '/tmp/file', bytesBase64: 'aGk=' } : { resource };
    expect(await kit.invokeAction(role, input, { surface: 'plugin' })).toMatchObject({ kind: role === 'acquire' ? 'pending' : 'unknown' });
  } finally { await kit.dispose(); }
});


it.each(['exec', 'bootstrap'])('retains the native HTTP code through the public %s failure', async role => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string }) => ({ finalUrl: request.url, status: 503, headers: {}, body: new Uint8Array() }) },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const input = role === 'exec' ? { resource, argv: ['true'] } : { resource };
    await expect(kit.invokeAction(role, input, { surface: 'plugin' })).rejects.toMatchObject({ code: 'maritime_http_503' });
  } finally { await kit.dispose(); }
});

it.each([202, 429, 403])('recovers a Maritime create response of %i through the admitted roles', async status => {
  const calls: { method: string; path: string }[] = [];
  let rateLimitedRead = true;
  const computer = { id: resource.machineId, externalUserId: resource.managedId, os: 'linux' };
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string; method: string }) => {
      const url = new URL(request.url);
      const isCreate = request.method === 'POST';
      calls.push({ method: request.method, path: url.pathname });
      const body = isCreate ? status === 202 ? { ...computer, status: 'creating' } : {}
        : url.pathname.endsWith('/computers') ? { computers: [{ ...computer, status: 'ready' }] } : { ...computer, status: 'ready' };
      const responseStatus = isCreate ? status : rateLimitedRead ? 429 : 200;
      if (!isCreate) rateLimitedRead = false;
      return { finalUrl: request.url, status: responseStatus, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const invoke = (role: string, input: Parameters<typeof kit.invokeAction>[1]) => kit.invokeAction(role, input, { surface: 'plugin' });
    const acquired = RECONCILIATION.result.parse(await invoke('acquire', { launch, managedId: resource.managedId }));
    if (status === 403) {
      expect(acquired).toMatchObject({ kind: 'rejected', code: 'credential_unavailable' });
      expect(calls).toEqual([{ method: 'POST', path: '/api/v1/computers' }]);
      return;
    }
    const operation = { managedId: resource.managedId, ...(status === 202 ? { machineId: resource.machineId } : {}) };
    expect(acquired).toMatchObject({ kind: 'pending', nativeOperationRef: { value: operation } });
    if (acquired.kind !== 'pending') throw new Error('Expected a recoverable acquisition');
    const input = { nativeOperation: acquired.nativeOperationRef.value };
    expect(await invoke('reconcile', input)).toMatchObject(status === 202
      ? { kind: 'pending', nativeOperationRef: { value: operation } } : { kind: 'unknown' });
    expect(await invoke('reconcile', input)).toMatchObject({ kind: 'bound', resource: { value: resource } });
    const readPath = status === 202 ? '/api/v1/computers/' + resource.machineId : '/api/v1/computers';
    expect(calls).toEqual([{ method: 'POST', path: '/api/v1/computers' }, { method: 'GET', path: readPath }, { method: 'GET', path: readPath }]);
  } finally { await kit.dispose(); }
});

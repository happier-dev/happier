import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';
import { RECONCILIATION } from './machine/schemas.js';

const launch = {"templateId": "base", "timeoutSeconds": 300};
const resource = {"sandboxId": "sandbox-one", "managedId": "managed-one", "timeoutSeconds": 300};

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
    // Its own template, so the failure is the sandbox create itself, whose outcome nobody knows.
    const input = role === 'acquire' ? { launch: { templateId: 'my-template' }, managedId: 'managed-one' }
      : role === 'power' ? { resource, intent: 'suspend' }
      : role === 'put-file' ? { resource, guestPath: '/tmp/file', bytesBase64: 'aGk=' } : { resource };
    expect(await kit.invokeAction(role, input, { surface: 'plugin' })).toMatchObject({ kind: role === 'acquire' ? 'pending' : 'unknown' });
  } finally { await kit.dispose(); }
});

it('keeps a malformed native guest response as an uncertain file result', async () => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string }) => ({ finalUrl: request.url, status: 200, headers: {}, body: new TextEncoder().encode('{}') }) },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    expect(await kit.invokeAction('put-file', { resource, guestPath: '/tmp/file', bytesBase64: 'aGk=' }, { surface: 'plugin' })).toMatchObject({ kind: 'unknown' });
  } finally { await kit.dispose(); }
});


it('retains the native HTTP code when executing in the guest through the public Action', async () => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string }) => ({ finalUrl: request.url, status: 503, headers: {}, body: new Uint8Array() }) },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    await expect(kit.invokeAction('exec', { resource, argv: ['true'] }, { surface: 'plugin' })).rejects.toMatchObject({ code: 'e2b_http_503' });
  } finally { await kit.dispose(); }
});

it.each([
  { status: 403, reason: 'credential_unavailable' },
  { status: 503, reason: 'e2b_acquisition_unconfirmed' },
])('keeps lost creation recoverable when E2B inventory returns $status', async ({ status, reason }) => {
  const calls: string[] = [];
  let inventoryAvailable = false;
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string; method: string }) => {
      const call = request.method + ' ' + new URL(request.url).pathname;
      calls.push(call);
      if (call === 'POST /v2/sandboxes') throw new TypeError('lost create reply');
      if (call !== 'GET /v2/sandboxes') throw new Error('Unexpected request ' + call);
      const body = [{ sandboxID: 'sandbox-one', metadata: { 'happier-managed-id': 'managed-one' } }];
      return { finalUrl: request.url, status: inventoryAvailable ? 200 : status, headers: {},
        body: new TextEncoder().encode(JSON.stringify(body)) };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const acquired = RECONCILIATION.result.parse(await kit.invokeAction('acquire',
      { launch: { templateId: 'my-template' }, managedId: 'managed-one' }, { surface: 'plugin' }));
    expect(acquired.kind).toBe('pending');
    if (acquired.kind !== 'pending') throw new Error('Expected the retained acquisition');
    const input = { nativeOperation: acquired.nativeOperationRef.value };
    expect.soft(await kit.invokeAction('reconcile', input, { surface: 'plugin' }))
      .toMatchObject({ kind: 'unknown', recovery: { reference: 'managed-one', reason } });
    expect.soft(await kit.invokeAction('destroy', input, { surface: 'plugin' })).toEqual({ kind: 'unknown', code: reason });
    inventoryAvailable = true;
    expect(await kit.invokeAction('reconcile', input, { surface: 'plugin' }))
      .toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one', managedId: 'managed-one' } } });
    expect(calls).toEqual(['POST /v2/sandboxes', 'GET /v2/sandboxes', 'GET /v2/sandboxes', 'GET /v2/sandboxes']);
  } finally { await kit.dispose(); }
});

it('retains the sandbox id when the accepted response has a malformed guest token', async () => {
  const accepted = { sandboxID: 'sandbox-one', envdAccessToken: 123 };
  const calls: string[] = [];
  let refuseCreate = false;
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string; method: string }) => {
      const path = new URL(request.url).pathname;
      const call = request.method + ' ' + path;
      calls.push(call);
      const isCreate = call === 'POST /v2/sandboxes';
      const status = isCreate ? (refuseCreate ? 403 : 201) : path === '/sandboxes/sandbox-one' ? 429 : 200;
      const body = isCreate ? (refuseCreate ? {} : accepted) : status === 429 ? {} : [{ sandboxID: 'sandbox-one', metadata: { 'happier-managed-id': 'managed-one' } }];
      return { finalUrl: request.url, status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const input = { launch: { templateId: 'my-template' }, managedId: 'managed-one' };
    const acquired = RECONCILIATION.result.parse(await kit.invokeAction('acquire', input, { surface: 'plugin' }));
    const identity = { sandboxId: 'sandbox-one', managedId: 'managed-one' };
    expect(acquired).toMatchObject({ kind: 'bound', resource: { value: identity } });
    if (acquired.kind !== 'bound') throw new Error('Expected the accepted identity');
    expect(await kit.invokeAction('inspect', { resource: acquired.resource.value }, { surface: 'plugin' }))
      .toMatchObject({ availability: 'unavailable' });
    expect(await kit.invokeAction('reconcile', { correlation: { ...input, requestId: 'request-one' } }, { surface: 'plugin' }))
      .toMatchObject({ kind: 'bound', resource: { value: identity } });
    expect(calls).toEqual(['POST /v2/sandboxes', 'GET /sandboxes/sandbox-one', 'GET /v2/sandboxes']);
    refuseCreate = true;
    expect(await kit.invokeAction('acquire', { ...input, managedId: 'refused-one' }, { surface: 'plugin' }))
      .toMatchObject({ kind: 'rejected', code: 'credential_unavailable' });
    expect(calls.slice(3)).toEqual(['POST /v2/sandboxes']);
  } finally { await kit.dispose(); }
});

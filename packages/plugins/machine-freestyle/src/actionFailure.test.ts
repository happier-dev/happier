import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';
import { RECONCILIATION } from './machine/schemas.js';

const launch = {"snapshotId": "snapshot-one"};
const resource = {"vmId": "vm-one", "name": "happier-managed-one", "managedId": "managed-one"};

it('preserves the vendor cause when the bootstrap exec does not confirm completion', async () => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token' } }) },
    http: { request: async ({ url }: { url: string }) => {
      expect(new URL(url).pathname).toBe('/v5/vms/vm-one/exec-await');
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode('{}') };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    await expect(kit.invokeAction('exec', { resource, argv: ['true'] }, { surface: 'plugin' }))
      .rejects.toMatchObject({ data: { code: 'freestyle_exec_unconfirmed' } });
  } finally { await kit.dispose(); }
});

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

it('retains the VM id when the accepted response has malformed readiness details', async () => {
  const accepted = { id: 'vm-one', slug: resource.name, metadata: { 'happier-managed-id': resource.managedId }, state: 'running', createdAt: 123 };
  const calls: string[] = [];
  let refuseCreate = false;
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer test-token', 'x-api-key': 'test-key' } }) },
    http: { request: async (request: { url: string; method: string }) => {
      const path = new URL(request.url).pathname;
      const call = request.method + ' ' + path;
      calls.push(call);
      const isCreate = call === 'POST /v5/vms';
      const status = isCreate ? (refuseCreate ? 403 : 201) : path === '/v5/vms/vm-one' ? 429 : 200;
      const body = isCreate ? (refuseCreate ? {} : accepted) : status === 429 ? {} : { ...accepted, createdAt: '2026-01-01T00:00:00.000Z' };
      return { finalUrl: request.url, status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    const input = { launch: launch, managedId: 'managed-one' };
    const acquired = RECONCILIATION.result.parse(await kit.invokeAction('acquire', input, { surface: 'plugin' }));
    const identity = resource;
    expect(acquired).toMatchObject({ kind: 'bound', resource: { value: identity } });
    if (acquired.kind !== 'bound') throw new Error('Expected the accepted identity');
    expect(await kit.invokeAction('inspect', { resource: acquired.resource.value }, { surface: 'plugin' }))
      .toMatchObject({ availability: 'unavailable' });
    expect(await kit.invokeAction('reconcile', { correlation: { ...input, requestId: 'request-one' } }, { surface: 'plugin' }))
      .toMatchObject({ kind: 'bound', resource: { value: identity } });
    expect(calls).toEqual(['POST /v5/vms', 'GET /v5/vms/vm-one', 'GET /v5/vms/happier-managed-one']);
    refuseCreate = true;
    expect(await kit.invokeAction('acquire', { ...input, managedId: 'refused-one' }, { surface: 'plugin' }))
      .toMatchObject({ kind: 'rejected', code: 'credential_unavailable' });
    expect(calls.slice(3)).toEqual(['POST /v5/vms']);
  } finally { await kit.dispose(); }
});

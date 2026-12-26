import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import * as entry from './index.js';

const launch = {"template": "template-one"};
const resource = {"sandboxId": "sandbox-one", "name": "happier-managed-one", "managedId": "managed-one"};

it('preserves the vendor cause when the bootstrap exec does not confirm completion', async () => {
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { 'x-api-key': 'test-key' } }) },
    http: { request: async ({ url }: { url: string }) => {
      const path = new URL(url).pathname;
      const value = path === '/sandboxes/sandbox-one/activate'
        ? { id: resource.sandboxId, name: resource.name, status: 'active', metadata: { 'happier-managed-id': resource.managedId }, access_token: 'fixture-guest-key' }
        : { exit_code: 1, stdout: '', stderr: '' };
      expect(['/sandboxes/sandbox-one/activate', '/exec']).toContain(path);
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) };
    } },
  } as unknown as PluginTestServicesFixture;
  const kit = await createPluginTestkit({ manifest: entry.PLUGIN.manifest, module: entry.PLUGIN, services });
  try {
    await expect(kit.invokeAction('exec', { resource, argv: ['true'] }, { surface: 'plugin' }))
      .rejects.toMatchObject({ data: { code: 'superserve_exec_unconfirmed' } });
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

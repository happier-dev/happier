import assert from 'node:assert/strict';
import test from 'node:test';

import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { activate, manifest } from '../index.ts';
import { createStandInSandboxVendor } from './standInVendor.mjs';

const RESOURCE = {
  contributionRef: { pluginId: 'examples.native-credential-delivery', localId: 'sandbox' },
  schemaVersion: 1,
  value: { id: 'sbx-1', name: 'team-sandbox' },
};
const KEYS = { alice: 'Bearer real-key-alice', bob: 'Bearer real-key-bob' };

function binding(bindingKey, overrides = {}) {
  return {
    bindingKey,
    destination: 'https://models.example.test/v1',
    requests: [{ path: '/v1/responses', methods: ['POST'] }],
    placeholder: { header: 'authorization', value: `Bearer placeholder-${bindingKey}` },
    attributionHeaders: [{ name: 'x-happier-attribution', value: bindingKey }],
    ...overrides,
  };
}

async function open(t, { keys = KEYS, sandbox = {} } = {}) {
  const vendor = createStandInSandboxVendor([{ id: 'sbx-1', name: 'team-sandbox', ...sandbox }]);
  const testkit = await createPluginTestkit({
    manifest,
    module: { activate },
    services: {
      http: createPluginHttpFixture({ request: (input) => vendor.request(input) }),
      machineProvisioners: {
        // The host's answer: headers for a binding of this invocation, or a refusal.
        materializeNativeCredentialHeaders: async ({ bindingKey }) => Object.hasOwn(keys, bindingKey)
          ? { ok: true, headers: { authorization: keys[bindingKey] } }
          : { ok: false, code: 'native_credential_binding_unavailable' },
      },
    },
  });
  t.after(() => testkit.dispose());
  return {
    vendor,
    // Action results are plain JSON without a prototype; copy them so they compare as objects.
    apply: async (bindings, resource = RESOURCE) => ({ ...await testkit.invokeAction('apply-native-credentials', {
      resource, baseline: { kind: 'allow-all' }, bindings, ownedBindings: bindings,
    }) }),
    inspect: async () => (await testkit.invokeAction('inspect', { resource: RESOURCE.value })).availability,
    // What the member's Agent does inside the sandbox. It only knows the placeholder.
    arrivesFor: (bindingKey) => vendor.sendFromSandbox('sbx-1', {
      url: 'https://models.example.test/v1/responses', method: 'POST',
      headers: { authorization: `Bearer placeholder-${bindingKey}` },
    }).authorization,
  };
}

test('declares delivery through its own daemon Action', () => {
  const provisioner = manifest.contributes.machineProvisioners.find(({ id }) => id === 'sandbox');
  assert.deepEqual(provisioner.nativeCredentialDelivery, {
    apply: 'apply-native-credentials', transports: ['https_headers'], preservesEndpoint: true, perBindingMatching: true,
  });
  assert.equal(manifest.contributes.actions.find(({ id }) => id === 'apply-native-credentials').execution.target, 'daemon');
});

test('adds each key outside the sandbox and returns none of it', async (t) => {
  const { apply, arrivesFor, vendor } = await open(t);
  assert.deepEqual(await apply([binding('alice'), binding('bob')]), { kind: 'confirmed' });
  assert.equal(arrivesFor('alice'), KEYS.alice);
  assert.equal(arrivesFor('bob'), KEYS.bob);
  assert.equal(arrivesFor('stranger'), 'Bearer placeholder-stranger');
  assert.deepEqual(vendor.writes().map(({ path }) => path), ['/v1/sandboxes/sbx-1/egress-rules']);
});

test('stops adding a key when its binding ends and keeps the other one', async (t) => {
  const { apply, arrivesFor } = await open(t);
  await apply([binding('alice'), binding('bob')]);
  assert.deepEqual(await apply([binding('bob')]), { kind: 'confirmed' });
  assert.equal(arrivesFor('alice'), 'Bearer placeholder-alice');
  assert.equal(arrivesFor('bob'), KEYS.bob);
  assert.deepEqual(await apply([]), { kind: 'confirmed' });
  assert.equal(arrivesFor('bob'), 'Bearer placeholder-bob');
});

test('refuses without changing the vendor', async (t) => {
  const cases = [
    ['a binding the host does not open', {}, [binding('alice'), binding('mallory')], RESOURCE, 'native_credential_binding_unavailable'],
    ['a destination without TLS', {}, [binding('alice', { destination: 'http://models.example.test/v1' })], RESOURCE, 'destination_unsupported'],
    ['a sandbox that is gone', {}, [binding('alice')], { ...RESOURCE, value: { id: 'sbx-9', name: 'team-sandbox' } }, 'sandbox_absent'],
    ['another sandbox behind the same id', { sandbox: { name: 'other' } }, [binding('alice')], RESOURCE, 'sandbox_mismatch'],
    ['rules written by someone else', { sandbox: { egressRules: [{ id: 'x', owner: 'someone-else' }] } }, [binding('alice')], RESOURCE, 'egress_rules_not_owned'],
  ];
  for (const [name, options, bindings, resource, code] of cases) {
    await t.test(name, async (st) => {
      const { apply, vendor } = await open(st, options);
      assert.deepEqual(await apply(bindings, resource), { kind: 'refused', code });
      assert.deepEqual(vendor.writes(), []);
    });
  }
});

test('reports an unconfirmed write without repeating the vendor answer', async (t) => {
  for (const mode of ['echo', 'throw']) {
    await t.test(mode, async (st) => {
      const { apply, vendor } = await open(st);
      vendor.failWrites(mode);
      // The vendor's error repeats the request, key included. The result must not.
      assert.deepEqual(await apply([binding('alice')]), { kind: 'unknown', code: 'egress_rules_unconfirmed' });
      assert.match(JSON.stringify(vendor.writes()), /real-key-alice/u);
    });
  }
});

test('tells a gone sandbox from a vendor that does not answer', async (t) => {
  const { inspect, vendor } = await open(t);
  assert.equal(await inspect(), 'present');
  vendor.failReads(true);
  assert.equal(await inspect(), 'unavailable');
  const { inspect: inspectGone } = await open(t, { sandbox: { id: 'sbx-2' } });
  assert.equal(await inspectGone(), 'absent');
});

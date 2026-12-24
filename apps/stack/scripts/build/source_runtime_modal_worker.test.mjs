import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PLUGIN_WORKER_LAYOUTS, runFromSplitCliLayout } from './source_runtime_plugin_worker.testkit.mjs';

const account = { service: { pluginId: 'happier.machine.modal', localId: 'modal-account' }, accountId: 'fixture' };

for (const layout of PLUGIN_WORKER_LAYOUTS) {
  test(`asks Modal from the ${layout} split layout`, () => runFromSplitCliLayout({
    layout, plugin: 'machine-modal', source: 'src/machine/scopedSdk.ts', exportName: 'invokeScopedModalRole',
  }, async ({ invokeScopedModalRole }) => {
    // Nothing listens there: only the worker with Modal's own SDK can answer with a lookup that failed.
    await assert.rejects(invokeScopedModalRole('bootstrap', { resource: { appId: 'ap-selected', sandboxId: 'sb-retained' } }, {
      invokedAtMs: 123, signal: AbortSignal.timeout(30_000), services: { connectedAccounts: {
        getBinding: async () => ({ account }),
        materialize: async () => ({ kind: 'environment', env: { MODAL_TOKEN_ID: 'fixture-id',
          MODAL_TOKEN_SECRET: 'fixture-secret', MODAL_SERVER_URL: 'http://127.0.0.1:1' } }),
      } },
    }), { code: 'modal_lookup_unavailable' });
  }));
}

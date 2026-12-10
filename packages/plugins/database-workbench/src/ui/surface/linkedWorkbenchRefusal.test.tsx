// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { computeSha256HexDigest, PluginError } from '@happier-dev/plugin-sdk';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { renderSurface as renderPage } from './WorkbenchPage.js';
import { WORKBENCH_PAGE_VIEW_ID } from './views.js';
import { encodeWorkbenchRootSubPath } from './subPath.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const target = { kind: 'connection', ownerAccountId: 'owner-account', connectionId: 'saved-sqlite' } as const;
const display = { engine: 'sqlite', label: 'Billing keeper', origin: 'Saved Secret' };
const connected = { ...createDatabaseDescriptorV1Fixture(), engine: 'sqlite' as const, label: display.label, target,
  access: { canRead: true, canWrite: false } };
const text = JSON.stringify({ descriptor: connected, ownWriteRevision: 0, relationRevisions: [] });
const digest = `sha256:${computeSha256HexDigest(text)}`;

/** Only a described database's rail offers its saved queries; the unreached rail and the loading line never do. */
const READY_ONLY = 'Saved queries';

async function settledReady(rounds = 40) {
  for (let index = 0; index < rounds; index += 1) {
    if (document.body.textContent?.includes(READY_ONLY)) return true;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  return false;
}

async function openSavedConnection(handlers: Record<string, unknown>) {
  return createPluginUiTestkit({
    identity: { instanceId: 'saved-connection', mountNonce: 'saved-connection' },
    authorPlugin: { id: 'happier.database', version: '0.0.0' },
    surface: renderPage,
    // The host hands the plugin the address after its `~run-on/<server>/<machine>/<installation>` qualifier.
    subPath: encodeWorkbenchRootSubPath(target, display),
    surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
      pluginId: 'happier.database', localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      deviceState: () => ({ status: 'ready' as const, value: null }),
      notify: () => {},
      setUnsavedChanges: async () => {},
      ...handlers,
    },
  });
}

// A saved connection whose daemon plugin service refuses its read leaves loading with that refusal, never an endless
// skeleton. A refused watch is covered beside the rail in workbenchSurfaces.test.tsx.
describe.each(['plugin_service_unavailable', 'plugin_account_census_failed'] as const)('a saved connection refused with %s', code => {
  it('presents the refusal when the watch is admitted and its read is refused', async () => {
    const page = await openSavedConnection({
      watchResource: async () => ({ digest }),
      readResource: async () => { throw new PluginError({ code, retryable: true }); },
      executeAction: async () => { throw new PluginError({ code, retryable: true }); },
    });
    try {
      expect(await page.findByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(document.body.textContent).toContain(display.label);
      // The unreached state beside the rail, not a described database whose later reads failed.
      expect(document.body.textContent).not.toContain(READY_ONLY);
    } finally { await page.dispose(); }
  });
});

// A Machine push while the database is being described keeps that one describe: the page reaches the database instead
// of restarting its read on every push.
it('keeps one describe across Machine pushes and reaches the database', async () => {
  let admit!: () => void;
  const admitted = new Promise<void>(resolve => { admit = resolve; });
  const watchResource = vi.fn(async () => { await admitted; return { digest }; });
  const readResource = vi.fn(async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode(text) }));
  const page = await openSavedConnection({ watchResource, readResource,
    executeAction: async () => { throw new Error('The admitted demand describes this database'); } });
  try {
    const surface = page.context.surface;
    for (const machineExecutionReady of [false, true, false, true]) {
      await page.updateSurface({ ...surface, machineConnectionPending: !machineExecutionReady, machineExecutionReady });
    }
    await page.updateSurface({ ...surface, machineConnectionPending: false, machineExecutionReady: true });
    admit();
    expect(await settledReady()).toBe(true);
    expect(watchResource).toHaveBeenCalledTimes(1);
  } finally { await page.dispose(); }
});

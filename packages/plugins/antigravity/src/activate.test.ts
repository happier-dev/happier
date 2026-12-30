import { describe, expect, it } from 'vitest';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { activate } from './activate.js';
import { antigravityExternalSessionsContribution } from './agent/cliPrint/externalSessions.js';
import { antigravityExternalSessionObservationContribution } from './agent/cliPrint/observation.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('Antigravity plugin activation', () => {
  it('reexports the activation compiled by its canonical public plugin definition', async () => {
    expect(Object.keys(PLUGIN_MANIFEST.contributes).sort()).toEqual([
      'agents',
      'connectedAccountDescriptors',
      'resources',
      'systemTools',
      'ui',
    ]);
    expect(await import('./manifest.js')).toEqual(expect.objectContaining({
      ANTIGRAVITY_PLUGIN: expect.objectContaining({ manifest: PLUGIN_MANIFEST, activate }),
    }));
  });

  it('registers provider leaves with the host ACP session runtime', async () => {
    const fixture = await createPluginTestkit({
      manifest: PLUGIN_MANIFEST,
      module: { activate },
    });
    try {
      expect(fixture.registrations()).toContainEqual({
        family: 'agents',
        localId: 'antigravity',
      });
      const registration = fixture.registration('agents', 'antigravity');

      // The provider factory composes host ACP over native `agy acp`; no spawn hook,
      // preflight control or CLI session command competes with it.
      expect(registration?.factory).toEqual(expect.any(Function));
      expect(registration?.daemonSpawnHooks).toBeUndefined();
      // Sessionless model discovery opens its own temporary `agy acp` Session.
      expect(registration?.preflightSessionControls?.catalogs).toMatchObject({ kind: 'acp', command: { toolId: 'antigravity-cli', args: ['acp'] } });
      expect(registration?.cliSessionCommand).toBeUndefined();
      expect(fixture.registration('hooks', 'resolve-prerequisites')).toBeUndefined();

      expect(Object.keys(registration?.externalSessions ?? {}).sort()).toEqual([
        'hydrateCandidates',
        'listCandidates',
        'localHistory',
        'pageTranscript',
        'readAfterTranscript',
        'resolveLinkIdentity',
        'resolveLinkedIdentity',
        'resolveSource',
      ]);
      expect(Object.keys(
        registration?.externalSessionObservation ?? {},
      ).sort()).toEqual([
        'describeResource',
        'observeResource',
        'reconcileResource',
      ]);
      expect(registration?.externalSessionHooks).toBeUndefined();
      expect(registration?.externalSessionTakeover).toBeUndefined();

      const cancelled = new AbortController();
      cancelled.abort();
      const cancelledRequest = {
        signal: cancelled.signal,
        deadlineAtMs: Date.now() + 30_000,
        maxSerializedBytes: 64 * 1024,
        source: {},
      } as never;
      expect(registration?.externalSessions?.resolveSource(cancelledRequest)).toEqual(
        antigravityExternalSessionsContribution.resolveSource(cancelledRequest),
      );
      expect(registration?.externalSessions).not.toBe(
        antigravityExternalSessionsContribution,
      );
      expect(registration?.externalSessionObservation).not.toBe(
        antigravityExternalSessionObservationContribution,
      );
    } finally {
      await fixture.dispose();
    }
  });
});

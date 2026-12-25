import { describe, expect, it } from 'vitest';

import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createDefaultPluginAccessScopeRegistry } from '@/plugins/store/install/accessScopeRegistry';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';

import { updateSelectedPluginOptionalAccess } from './optionalAccessSelections';

const pluginId = 'acme.optional-delta';

function manifest(sessionAccess: readonly string[] = ['read']) {
  const parsed = readCanonicalPluginManifest(createPluginManifestV2Fixture({
    id: pluginId,
    hostAccess: {
      required: [],
      optional: [{
        id: 'sessions',
        capability: 'sessions',
        reason: 'Read selected sessions',
        scope: { access: sessionAccess },
      }, {
        id: 'session-history',
        capability: 'sessions',
        reason: 'Read selected session history',
        scope: { access: ['read'] },
      }],
    },
  }));
  if (!parsed) throw new Error('Expected canonical manifest fixture');
  return parsed;
}

describe('updateSelectedPluginOptionalAccess', () => {
  it('preserves a valid incumbent grant when a delta-only decision does not mention it', () => {
    const existing = createDefaultPluginAccessScopeRegistry().createSelection({
      pluginId,
      accessId: 'sessions',
      capability: 'sessions',
      scope: { access: ['read'] },
      selectedAtMs: 7,
    });

    expect(updateSelectedPluginOptionalAccess({
      pluginId,
      manifest: manifest(),
      existing: [existing],
      decisions: [],
      selectedAtMs: 11,
    })).toEqual([existing]);
  });

  it('turns off a choice whose access the new version widens, and keeps the others', () => {
    const registry = createDefaultPluginAccessScopeRegistry();
    const choice = (accessId: string, access: string[]) => registry.createSelection({ pluginId, accessId, capability: 'sessions', scope: { access }, selectedAtMs: 7 });
    const kept = choice('session-history', ['read']);
    expect(updateSelectedPluginOptionalAccess({ pluginId, manifest: manifest(['read', 'write']),
      existing: [choice('sessions', ['read']), kept], decisions: [], selectedAtMs: 11 })).toEqual([kept]);
  });

  it('applies an explicit deselection without disturbing unrelated authority state', () => {
    const registry = createDefaultPluginAccessScopeRegistry();
    const existing = registry.createSelection({
      pluginId,
      accessId: 'sessions',
      capability: 'sessions',
      scope: { access: ['read'] },
      selectedAtMs: 7,
    });
    const unrelated = registry.createSelection({
      pluginId,
      accessId: 'session-history',
      capability: 'sessions',
      scope: { access: ['read'] },
      selectedAtMs: 5,
    });

    expect(updateSelectedPluginOptionalAccess({
      pluginId,
      manifest: manifest(),
      existing: [existing, unrelated],
      decisions: [{ accessId: 'sessions', selected: false }],
      selectedAtMs: 11,
    })).toEqual([unrelated]);
  });
});

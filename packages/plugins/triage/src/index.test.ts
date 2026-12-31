import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { describe, expect, it } from 'vitest';

import * as entry from './index.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('Triage plugin daemon entry', () => {
  it('exposes the callable activation the host resolves from the declared entrypoint', () => {
    // `PLUGIN_MANIFEST.entrypoints.daemon` points the host at the packaged
    // daemon runtime the canonical packager emits from this module, and the
    // host loader requires a callable `activate` export.
    expect(PLUGIN_MANIFEST.entrypoints.daemon).toBe('./.happier-plugin-build/daemon.js');
    expect(entry.activate).toBeTypeOf('function');
  });

  it('re-exports the one manifest the bundled registry imports', () => {
    expect(entry.PLUGIN_MANIFEST).toBe(PLUGIN_MANIFEST);
    expect(entry.manifest).toBe(PLUGIN_MANIFEST);
  });

  it('exports the executable Collection migration half the author-module guard requires', () => {
    // The host projects this exported namespace member against the parsed
    // manifest declarations before any candidate may be loaded or bundled, so
    // an author module that declares Collections without exporting their
    // migration projection is rejected outright rather than degraded.
    const parsed = parsePluginManifest(PLUGIN_MANIFEST);
    if (!parsed.ok) {
      throw new Error('The Triage manifest must parse before its migrations can be projected.');
    }

    const projection = entry.collectionMigrations;

    // The executable projection must cover each declared Collection.
    expect(Object.keys(projection).sort()).toEqual(
      parsed.manifest.contributes.accountCollections.map(({ id }) => id).sort(),
    );
    for (const declaration of parsed.manifest.contributes.accountCollections) {
      expect(projection[declaration.id]?.map((migration) => migration.id))
        .toEqual(declaration.migrations.map((migration) => migration.id));
      expect(projection[declaration.id]?.map(({ migrate: _migrate, ...metadata }) => metadata))
        .toEqual(declaration.migrations);
      for (const migration of projection[declaration.id] ?? []) expect(migration.migrate).toBeTypeOf('function');
    }
  });
});

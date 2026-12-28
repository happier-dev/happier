import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';
import { DEEPSEC_THINKING_LEVELS } from './agent/reviews/command.js';

describe('DeepSec strict plugin manifest', () => {
  it('declares reasoning effort, parallel batches and a folder only where the whole repository is read', () => {
    const ingestion = ingestPluginManifestV2(PLUGIN_MANIFEST);
    expect(ingestion.ok, JSON.stringify(ingestion)).toBe(true);
    for (const profile of PLUGIN_MANIFEST.contributes.executionRunProfiles) {
      expect(profile.optionsInputHints?.fields).toEqual([
        { path: 'concurrency', title: expect.objectContaining({ fallback: 'Parallel batches' }), widget: 'integer' },
        ...(profile.id === 'repository-security-audit'
          ? [
            expect.objectContaining({ path: 'limit', widget: 'integer', unsetLabel: expect.objectContaining({ fallback: 'All files' }) }),
            { path: 'folder', title: expect.objectContaining({ fallback: 'Folder' }), widget: 'text' },
          ] : []), {
        path: 'thinkingLevel', title: expect.objectContaining({ fallback: 'Reasoning effort' }), widget: 'select',
        options: DEEPSEC_THINKING_LEVELS.map(value => ({ value, label: expect.objectContaining({ fallback: value }) })),
      }]);
      expect(profile.optionsSchema?.properties?.thinkingLevel?.enum).toEqual([...DEEPSEC_THINKING_LEVELS]);
    }
  });

  it('owns both execution-run profiles and discloses its finite environment dependency', () => {
    const ingestion = ingestPluginManifestV2(PLUGIN_MANIFEST);
    expect(ingestion.ok, JSON.stringify(ingestion)).toBe(true);
    expect(PLUGIN_MANIFEST.contributes.agents[0]).toMatchObject({
      id: 'deepsec', runtime: { kind: 'custom' }, primary: 'executionRuns',
      cli: { install: { managed: { kind: 'managed_package', packageName: 'deepsec', binaryName: 'deepsec' } } },
    });
    expect(PLUGIN_MANIFEST.contributes.executionRunProfiles.map((profile) => profile.id)).toEqual([
      'review', 'repository-security-audit',
    ]);
    expect(PLUGIN_MANIFEST.contributes.actions ?? []).toEqual([]);
    expect(PLUGIN_MANIFEST.hostAccess.required).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'deepsec-workspace',
        capability: 'filesystem',
        scope: { locations: [{ root: 'workspace' }], access: ['read'] },
      }),
      expect.objectContaining({ id: 'ai-gateway-api-key', capability: 'environment' }),
      expect.objectContaining({ id: 'deepsec-process', capability: 'process' }),
    ]));
  });
});

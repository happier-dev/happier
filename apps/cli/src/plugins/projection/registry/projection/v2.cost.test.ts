import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PluginContributionIntrospectionProjectionV1Schema,
  PluginMachineExecutionOriginV1Schema,
  type PluginDiagnosticRecordV1,
  type PluginMachineExecutionOriginV1,
} from '@happier-dev/protocol';
import { PLUGIN_CONTRIBUTION_CATALOG_V2 } from '@happier-dev/protocol/plugins/contributions/catalog';
import { collectManifestContributionIntrospectionCandidates } from '@/plugins/projection/introspection/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { createPluginRuntimeOccurrenceId, type PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { projectPluginContributionIntrospection } from '@/plugins/projection/introspection/project';
import type { PluginContributionIntrospectionCandidate } from '@/plugins/projection/introspection/types';
import { renderBundledDeclarationAsset } from '../builtIn/declarationAssets';
import { readBundledPluginManifest } from '../builtIn/manifestFile';
import { buildPluginProjectionV2 } from './v2';
import type { ResolvedActionContribution } from '../types';

const tempDirs = new Set<string>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...tempDirs].map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.clear();
});

function createSyntheticRegistry(pluginCount: number, actionsPerPlugin: number) {
  const actions: ResolvedActionContribution[] = [];
  const introspectionContributions: PluginContributionIntrospectionCandidate[] = [];
  const occurrenceIdsByPluginId: Record<string, PluginRuntimeOccurrenceId> = {};
  const pluginExecutionOriginsByPluginId: Record<string, PluginMachineExecutionOriginV1> = {};

  for (let p = 0; p < pluginCount; p += 1) {
    const pluginId = `acme.perf-${p}`;
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    occurrenceIdsByPluginId[pluginId] = occurrenceId;
    pluginExecutionOriginsByPluginId[pluginId] = {
      serverIdentityId: 'server-1',
      materializationRef: {
        machineId: 'machine-1',
        materializationId: `mat-${p}`,
        pluginId,
      },
    };

    for (let a = 0; a < actionsPerPlugin; a += 1) {
      const localId = `action-${a}`;
      actions.push({
        provenance: 'first_party',
        source: { kind: 'bundled' },
        pluginId,
        pluginVersion: '1.0.0',
        manifestPath: `/plugins/${pluginId}/plugin.json`,
        definition: {
          kindVersion: 1,
          id: localId,
          title: `Action ${a}`,
          description: null,
          safety: 'safe',
          placements: [],
          slash: null,
          bindings: null,
          examples: null,
          scopes: ['global'],
          surfaces: { cli: true, ui: true, voice: false, agent: false, mcp: false, rpc: false, api: false, plugin: false },
          inputHints: null,
          inputSchema: {},
          dangerLevel: 'safe',
          execution: { target: 'daemon' },
        },
      });
      introspectionContributions.push({
        pluginId,
        pluginVersion: '1.0.0',
        source: 'bundled',
        family: 'actions',
        identity: { kind: 'localId', localId },
        registration: 'required',
        consumer: 'daemon',
        platforms: ['cli', 'desktop'],
      });
    }

    if (p < 2) {
      introspectionContributions.push({
        pluginId,
        pluginVersion: '1.0.0',
        source: 'bundled',
        family: 'composerReferences',
        identity: { kind: 'localId', localId: `ref-${p}` },
        registration: 'required',
        consumer: 'ui',
        platforms: ['web'],
      });
    }
  }

  const registry = createResolvedContributionRegistry({
    actions,
    introspectionContributions,
    occurrenceIdsByPluginId,
  });

  return { registry, pluginExecutionOriginsByPluginId };
}

describe('plugin projection v2 and built-in manifest cost contracts', () => {
  it('parses execution origins at most once per plugin and validates only client-read introspection families', () => {
    const pluginCount = 30;
    const actionsPerPlugin = 12;
    const { registry, pluginExecutionOriginsByPluginId } = createSyntheticRegistry(pluginCount, actionsPerPlugin);

    const originParseSpy = vi.spyOn(PluginMachineExecutionOriginV1Schema, 'safeParse');
    const introspectionParseSpy = vi.spyOn(PluginContributionIntrospectionProjectionV1Schema, 'parse');

    const projection = buildPluginProjectionV2({
      registry,
      generation: 1,
      pluginExecutionOriginsByPluginId,
    });

    expect(Object.keys(projection.actionsById)).toHaveLength(pluginCount * actionsPerPlugin);
    expect(projection.contributionIntrospection?.contributions).toHaveLength(2);

    // Must parse each plugin's executionOrigin at most once across installedPackages + actions + resources,
    // not once per action (30 * 12 + 30 = 390+ calls).
    expect(originParseSpy.mock.calls.length).toBeLessThanOrEqual(pluginCount);

    // Must NOT pass all 360+ discarded non-composerReferences contributions through Zod parse.
    expect(introspectionParseSpy).toHaveBeenCalledTimes(1);
    const parsedArg = introspectionParseSpy.mock.calls[0]?.[0] as Readonly<{ contributions: readonly unknown[] }>;
    expect(parsedArg.contributions).toHaveLength(2);
  });

  it('indexes diagnostics in O(C + D) instead of O(C * D) during contribution introspection projection', () => {
    const candidateCount = 400;
    const diagnosticCount = 150;
    const candidates: PluginContributionIntrospectionCandidate[] = Array.from({ length: candidateCount }, (_, index) => ({
      pluginId: `acme.p${index % 20}`,
      pluginVersion: '1.0.0',
      source: 'bundled',
      family: 'actions',
      identity: { kind: 'localId', localId: `act-${index}` },
      registration: 'required',
      consumer: 'daemon',
      platforms: ['cli'],
    }));

    let contributionReads = 0;
    const diagnostics: PluginDiagnosticRecordV1[] = Array.from({ length: diagnosticCount }, (_, index) => {
      const contribution = createPluginContributionIdentity({
        pluginId: `acme.p${index % 20}`,
        localId: `act-${index}`,
      });
      const base: PluginDiagnosticRecordV1 = {
        version: 1,
        id: `diag:${index}`,
        data: { code: 'test_warning', severity: 'warning', message: 'msg' },
        plugin: { id: `acme.p${index % 20}`, version: '1.0.0', source: 'bundled' },
        contribution,
        stage: 'normalization',
        host: 'daemon',
        platform: 'linux',
        occurredAtMs: 1,
        resolution: { state: 'current' },
      };
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'contribution') contributionReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const result = projectPluginContributionIntrospection({
      generation: 1,
      candidates,
      diagnostics,
    });

    expect(result.contributions).toHaveLength(candidateCount);
    const matchingDiagnostics = result.contributions.reduce((sum, entry) => sum + entry.diagnostics.length, 0);
    expect(matchingDiagnostics).toBe(diagnosticCount);
    // O(C + D): reading each diagnostic's contribution once (plus Zod parse passes), never C * D = 60,000 reads.
    expect(contributionReads).toBeLessThan(diagnosticCount * 10);
  });

  it('projects the admitted Voice platform list without parsing the Voice descriptor again', () => {
    const voice = PLUGIN_CONTRIBUTION_CATALOG_V2.find(entry => entry.manifestKey === 'voiceProviders')!;
    const provider = {
      id: 'browser-only', title: 'Browser only', kind: 'conversation',
      roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
      platforms: ['web'],
      capabilities: { turn: { cancelResponse: true, bargeIn: true } },
      client: { artifactId: 'voice-runtime-web', exportName: 'activate' },
    };
    const manifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
      id: 'happier.voice.fixture', contributes: { voiceProviders: [provider] },
    }));
    const parse = vi.spyOn(voice.schema, 'safeParse');
    const projected = collectManifestContributionIntrospectionCandidates({ manifest, source: 'bundled' });
    expect(projected.find(entry => entry.family === 'voiceProviders')?.platforms).toEqual(['web']);
    expect(parse).not.toHaveBeenCalled();
    expect(voice.projectIntrospection(provider).platforms).toEqual(['web']);
    expect(parse).toHaveBeenCalledOnce();
  });

  it('avoids per-property Object.getOwnPropertyDescriptor probing in shareRepeatedJsonSubtrees when reading bundled manifests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-manifest-cost-'));
    tempDirs.add(dir);

    const repeatedSchema = {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [
          `field:#,"${i}`,
          { type: 'object', properties: { id: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } } },
        ]),
      ),
    };
    const manifest = {
      manifestVersion: 2,
      id: 'happier.perf-fixture',
      name: 'Perf Fixture',
      version: '1.0.0',
      contributes: {
        actions: Array.from({ length: 25 }, (_, index) => ({
          id: `action-${index}`,
          title: `Action ${index}`,
          scopes: ['global'],
          surfaces: { cli: true },
          dangerLevel: 'safe',
          execution: { target: 'daemon' },
          inputSchema: repeatedSchema,
          resultSchema: repeatedSchema,
        })),
      },
    };

    const indexedBytes = renderBundledDeclarationAsset(JSON.stringify(manifest));
    const manifestPath = join(dir, 'fixture.json');
    await writeFile(manifestPath, indexedBytes, 'utf8');

    const descriptorSpy = vi.spyOn(Object, 'getOwnPropertyDescriptor');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const loaded = readBundledPluginManifest({ manifestRelativePath: 'fixture.json' }, dir) as {
      id: string;
      contributes: { actions: Array<{ inputSchema: unknown }> };
    };
    const summaryDescriptorCalls = descriptorSpy.mock.calls.length;

    // Trigger deferred schema load on first action (which runs shareRepeatedJsonSubtrees across all 25 action schemas).
    descriptorSpy.mockClear();
    const firstInputSchema = loaded.contributes.actions[0]!.inputSchema;
    const secondInputSchema = loaded.contributes.actions[1]!.inputSchema;
    const schemaDescriptorCalls = descriptorSpy.mock.calls.length;

    const encodedPropertyNames = stringifySpy.mock.calls.filter(([value]) => (
      typeof value === 'string' && value.startsWith('field')
    )).length;
    stringifySpy.mockRestore();
    expect(encodedPropertyNames).toBe(0);
    expect(loaded.id).toBe('happier.perf-fixture');
    // Structural subtree sharing must remain intact.
    expect(firstInputSchema).toBe(secondInputSchema);
    expect(Object.isFrozen(firstInputSchema)).toBe(true);
    // Deferred schema section has NO deferred getters at all, so getOwnPropertyDescriptor should be 0.
    expect(schemaDescriptorCalls).toBe(0);
    // Summary has 25 action objects with deferred getters; probing only those holders stays tiny (not thousands).
    expect(summaryDescriptorCalls).toBeLessThan(300);
  });
});

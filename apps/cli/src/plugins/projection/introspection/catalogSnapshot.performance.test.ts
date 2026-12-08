import { expect, it } from 'vitest';

import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { projectPluginCatalogEntryIntrospection } from './catalogEntry';
import {
  joinInstalledCatalogRuntimeIntrospection,
  joinPluginCatalogEntriesIntrospection,
  projectPluginCatalogEntriesSnapshot,
  resolveInstalledCatalogTargetActivationSnapshot,
} from './catalogSnapshot';
import { enrichPluginDiagnosticRecord } from './project';
import type { PluginTargetActivationFact } from './targetActivationFacts';

function catalogEntry(pluginId: string, contributionCount: number): PluginCatalogEntry {
  const manifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
    id: pluginId,
    contributes: { actions: Array.from({ length: contributionCount }, (_, index) => ({
      id: `action-${index}`, title: `Action ${index}`, scopes: ['session'], surfaces: ['cli'],
      execution: { target: 'daemon' }, placementBindings: ['primary'], dangerLevel: 'safe',
    })) },
  }));
  const manifestPath = `/plugins/${pluginId}/plugin.json`;
  const source = {
    kind: 'path', locator: `/plugins/${pluginId}`, trustPolicy: 'local_trusted',
    installPolicy: 'link', resolvedPath: `/plugins/${pluginId}`, manifestPath,
  } as const;
  return {
    pluginId, desiredGeneration: null, appliedGeneration: null, admittedIntegrity: null,
    title: pluginId, description: null, version: manifest.version, enabled: true,
    source, install: { mode: 'link', manifestVersion: manifest.version },
    compatibility: { status: 'compatible', diagnostics: [] }, manifestPath, manifest, diagnostics: [],
    contributionIntrospection: projectPluginCatalogEntryIntrospection({
      pluginId, pluginVersion: manifest.version, source, manifest, generation: 0,
      host: 'cli', platform: process.platform, occurredAtMs: 0, diagnostics: [],
    }),
  };
}

function activeFact(entry: PluginCatalogEntry, occurrenceId = 'current'): PluginTargetActivationFact {
  const registrations = entry.contributionIntrospection.contributions.map(({ contribution }) => {
    if (contribution.kind !== 'localId') throw new Error('Expected an Action contribution');
    return { family: contribution.family, localId: contribution.localId };
  });
  return {
    pluginId: entry.pluginId, pluginVersion: entry.version, source: 'localPath', occurrenceId,
    host: 'daemon', platform: process.platform, occurredAtMs: 1, status: 'active',
    required: registrations, bound: registrations, diagnostics: [],
  };
}

function countArrayReads<T>(items: readonly T[], onRead: () => void): readonly T[] {
  const counted = [...items];
  for (const [index, item] of items.entries()) {
    Object.defineProperty(counted, index, { get() { onRead(); return item; } });
  }
  return counted;
}

function countMapVisits<K, V>(items: ReadonlyMap<K, V>, onVisit: () => void): ReadonlyMap<K, V> {
  const counted = new Map(items);
  const iterate = counted[Symbol.iterator].bind(counted);
  Object.defineProperty(counted, Symbol.iterator, { value() {
    const iterator = iterate();
    const next = iterator.next.bind(iterator);
    iterator.next = () => {
      const step = next();
      if (!step.done) onVisit();
      return step;
    };
    return iterator;
  } });
  return counted;
}

it('enumerates declarations once per installed join and observes changed activation on the next join', () => {
  const entries = [
    catalogEntry('acme.catalog', 3),
    { ...catalogEntry('acme.catalog-disabled', 2), enabled: false },
    { ...catalogEntry('acme.catalog-runtime', 2), manifest: null },
    catalogEntry('acme.catalog-declared', 2),
  ];
  const [active, disabled, runtimeOnly, declarationOnly] = entries;
  const uninstalled = catalogEntry('acme.catalog-uninstalled', 1);
  const targetActivationFacts = [activeFact(active!), activeFact(disabled!), activeFact(runtimeOnly!), {
    ...activeFact(uninstalled),
    status: 'unavailable',
    bound: [],
    diagnostics: [{ code: 'plugin_activation_failed', message: 'Unlisted runtime target' }],
  }] satisfies PluginTargetActivationFact[];
  let declarationVisits = 0;
  const counted = entries.map(entry => ({
    ...entry,
    contributionIntrospection: {
      ...entry.contributionIntrospection,
      contributions: entry.contributionIntrospection.contributions.map(record => ({
        ...record,
        get consumer() { declarationVisits++; return record.consumer; },
      })),
    },
  }));
  const first = joinInstalledCatalogRuntimeIntrospection(counted, { generation: 4, targetActivationFacts });
  const firstVisits = declarationVisits;
  declarationVisits = 0;
  targetActivationFacts[0] = { ...targetActivationFacts[0]!, occurrenceId: 'next' };
  const next = joinInstalledCatalogRuntimeIntrospection(counted, { generation: 4, targetActivationFacts });

  expect(first.map(row => row.pluginId)).toEqual(entries.map(row => row.pluginId));
  expect(first.flatMap(row => row.contributionIntrospection.diagnostics)).toEqual([]);
  expect(first.map(row => row.contributionIntrospection.contributions[0]?.activation)).toEqual([
    { state: 'active', occurrenceId: 'current' },
    { state: 'unavailable', reason: 'Plugin disabled' },
    { state: 'active', occurrenceId: 'current' },
    { state: 'dormant' },
  ]);
  expect(next[0]?.contributionIntrospection.contributions.map(row => row.activation)).toEqual(
    active!.contributionIntrospection.contributions.map(() => ({ state: 'active', occurrenceId: 'next' })),
  );
  expect(next.slice(1)).toEqual(first.slice(1));
  expect(next[3]?.manifest).toBe(declarationOnly!.manifest);
  const declarationCount = entries.reduce((count, entry) => count + entry.contributionIntrospection.contributions.length, 0);
  expect([firstVisits, declarationVisits]).toEqual([declarationCount, declarationCount]);
});

it.each([
  { pluginCount: 12, factsPerActivePlugin: 3 },
  { pluginCount: 96, factsPerActivePlugin: 3 },
  { pluginCount: 96, factsPerActivePlugin: 18 },
])('visits each runtime fact and diagnostic once for $pluginCount Plugins with $factsPerActivePlugin facts each', ({
  pluginCount, factsPerActivePlugin,
}) => {
  const active = catalogEntry('acme.catalog', factsPerActivePlugin);
  const unavailable = { ...catalogEntry('acme.catalog-unavailable', factsPerActivePlugin),
    enabled: false, unavailableCode: 'plugin_account_execution_unavailable' } as const;
  const entries = [unavailable, active, ...Array.from({ length: pluginCount - 2 }, (_, index) => (
    catalogEntry(`acme.catalog-declared-${index}`, 1)
  ))];
  const runtimeSnapshot = resolveInstalledCatalogTargetActivationSnapshot({
    entries, generation: 17, runtimeState: 'current',
    targetActivationFacts: [activeFact(active), { ...activeFact(unavailable), diagnostics: [
      { code: 'plugin_activation_failed', message: 'Runtime failed' },
    ] }],
  });
  const extraDiagnostic = enrichPluginDiagnosticRecord({ code: 'point_absent', severity: 'error' }, {
    plugin: { id: active.pluginId, version: active.version, source: 'localPath' },
    contribution: { pluginId: active.pluginId, localId: 'action-0' },
    stage: 'normalization', host: 'daemon', platform: process.platform, occurredAtMs: 1, ordinal: 0,
  });
  let facts = 0;
  let runtimeDiagnostics = 0;
  let additionalDiagnostics = 0;
  const countedSnapshot = {
    ...runtimeSnapshot,
    runtimeFactsByQualifiedId: countMapVisits(runtimeSnapshot.runtimeFactsByQualifiedId, () => { facts++; }),
    diagnosticRecords: countArrayReads(runtimeSnapshot.diagnosticRecords, () => { runtimeDiagnostics++; }),
  };
  const joined = joinPluginCatalogEntriesIntrospection(entries, countedSnapshot,
    countArrayReads([extraDiagnostic], () => { additionalDiagnostics++; }));
  const visits = { facts, runtimeDiagnostics, additionalDiagnostics };

  expect(joined.map(({ pluginId }) => pluginId)).toEqual(entries.map(({ pluginId }) => pluginId));
  expect(joined[0]?.contributionIntrospection.contributions[0]?.projection).toEqual({
    state: 'unavailable', reason: 'Plugin unavailable',
  });
  expect(joined[0]?.contributionIntrospection.diagnostics.map(({ data }) => data.code))
    .toEqual(['plugin_activation_failed', 'plugin_runtime_capability_missing']);
  expect(joined[1]?.contributionIntrospection.contributions[0]?.diagnostics).toEqual([extraDiagnostic]);
  expect(joined[1]?.contributionIntrospection.contributions[0]?.activation).toEqual({
    state: 'active', occurrenceId: 'current',
  });
  expect(joined.slice(2).every(entry => entry.contributionIntrospection.diagnostics.length === 0)).toBe(true);
  expect(visits).toEqual({ facts: factsPerActivePlugin * 2, runtimeDiagnostics: 1, additionalDiagnostics: 1 });

  facts = 0;
  runtimeDiagnostics = 0;
  const snapshots = projectPluginCatalogEntriesSnapshot(entries, countedSnapshot);
  expect(snapshots[0]?.contributions).toEqual(joined[0]?.contributionIntrospection);
  expect({ facts, runtimeDiagnostics }).toEqual({ facts: factsPerActivePlugin * 2, runtimeDiagnostics: 1 });
});

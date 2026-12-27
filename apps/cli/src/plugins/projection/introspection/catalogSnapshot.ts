import type { PluginDiagnosticRecordV1 } from '@happier-dev/protocol';

import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import type { PluginFinalPolicyCurrentRuntime } from '@/plugins/runtime/policy/facts';
import { isWriterClaimLayoutRefusal, type PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { collectManifestContributionIntrospectionCandidates } from './manifest';
import {
  buildPluginContributionIntrospectionQualifiedId,
  projectPluginCompatibilityDiagnostics,
  projectPluginContributionIntrospection,
} from './project';
import { mapPluginSourceToDiagnosticSource } from './source';
import {
  adaptTargetActivationFacts,
  type PluginTargetActivationFact,
  type PluginTargetActivationIntrospectionSnapshot,
} from './targetActivationFacts';
import type { PluginContributionIntrospectionCandidate, PluginContributionRuntimeFacts } from './types';
import { isPluginAdmissionExclusion } from '../registry/normalize/admission';
import { displayPluginArchiveLocator } from '@/plugins/store/install/archiveUrl';

export type PluginCatalogEntryIntrospectionSnapshot = Readonly<{
  pluginId: PluginCatalogEntry['pluginId'];
  desiredGeneration: PluginCatalogEntry['desiredGeneration'];
  appliedGeneration: PluginCatalogEntry['appliedGeneration'];
  title: PluginCatalogEntry['title'];
  description: PluginCatalogEntry['description'];
  version: PluginCatalogEntry['version'];
  enabled: PluginCatalogEntry['enabled'];
  organizationPolicy?: PluginCatalogEntry['organizationPolicy'];
  source: PluginCatalogEntry['source'];
  install: PluginCatalogEntry['install'];
  compatibility: PluginCatalogEntry['compatibility'];
  manifestPath: PluginCatalogEntry['manifestPath'];
  contributions: PluginCatalogEntry['contributionIntrospection'];
  diagnostics: PluginCatalogEntry['contributionIntrospection']['diagnostics'];
}>;

type CatalogPluginRuntimeIntrospection = {
  factsByQualifiedId: Map<string, PluginContributionRuntimeFacts>;
  runtimeDiagnostics: PluginDiagnosticRecordV1[];
  additionalDiagnostics: PluginDiagnosticRecordV1[];
};

function indexCatalogRuntimeIntrospection(
  runtimeSnapshot: PluginTargetActivationIntrospectionSnapshot | undefined,
  additionalDiagnosticRecords: readonly PluginDiagnosticRecordV1[],
): ReadonlyMap<string, CatalogPluginRuntimeIntrospection> {
  const byPluginId = new Map<string, CatalogPluginRuntimeIntrospection>();
  function forPlugin(pluginId: string): CatalogPluginRuntimeIntrospection {
    const current = byPluginId.get(pluginId);
    if (current) return current;
    const slice: CatalogPluginRuntimeIntrospection = {
      factsByQualifiedId: new Map(), runtimeDiagnostics: [], additionalDiagnostics: [],
    };
    byPluginId.set(pluginId, slice);
    return slice;
  }

  for (const [qualifiedId, facts] of runtimeSnapshot?.runtimeFactsByQualifiedId ?? []) {
    // buildPluginContributionIntrospectionQualifiedId puts the Plugin ID before the first slash.
    const separator = qualifiedId.indexOf('/');
    if (separator >= 0) forPlugin(qualifiedId.slice(0, separator)).factsByQualifiedId.set(qualifiedId, facts);
  }
  for (const diagnostic of runtimeSnapshot?.diagnosticRecords ?? []) {
    forPlugin(diagnostic.plugin.id).runtimeDiagnostics.push(diagnostic);
  }
  for (const diagnostic of additionalDiagnosticRecords) {
    forPlugin(diagnostic.plugin.id).additionalDiagnostics.push(diagnostic);
  }
  return byPluginId;
}

function projectCatalogEntryContributions(
  entry: PluginCatalogEntry,
  runtimeGeneration: number | undefined,
  runtime: CatalogPluginRuntimeIntrospection | undefined,
  candidates?: readonly PluginContributionIntrospectionCandidate[],
): PluginCatalogEntry['contributionIntrospection'] {
  let contributionRuntimeFacts = runtime?.factsByQualifiedId;
  if (!entry.enabled) {
    const unavailableFacts = new Map(contributionRuntimeFacts);
    const reason = entry.unavailableCode || entry.compatibility.status === 'load_error'
      ? 'Plugin unavailable' : 'Plugin disabled';
    for (const contribution of entry.contributionIntrospection.contributions) {
      unavailableFacts.set(contribution.contribution.qualifiedId, {
        registration: contribution.registration.requirement === 'required'
          ? { requirement: 'required', state: 'unavailable', reason }
          : { requirement: 'notRequired', state: 'notRequired' },
        activation: contribution.registration.requirement === 'required'
          ? { state: 'unavailable', reason }
          : { state: 'notRequired' },
        projection: { state: 'unavailable', reason },
      });
    }
    contributionRuntimeFacts = unavailableFacts;
  }
  const runtimeDiagnostics = runtime?.runtimeDiagnostics ?? [];
  const entryAdditionalDiagnostics = runtime?.additionalDiagnostics ?? [];
  const unavailabilityDiagnostics = entry.unavailableCode && ![
    ...entry.contributionIntrospection.diagnostics, ...runtimeDiagnostics, ...entryAdditionalDiagnostics,
  ].some(({ data }) => (
    data.code === 'plugin_runtime_capability_missing'
    && typeof data.details === 'object' && data.details !== null && !Array.isArray(data.details)
    && data.details.reason === entry.unavailableCode
  ))
    ? projectPluginCompatibilityDiagnostics({
        diagnostics: [{
          code: 'plugin_runtime_capability_missing',
          message: 'Plugin unavailable',
          details: { reason: entry.unavailableCode,
            ...(entry.unavailableCause ? { failureCause: entry.unavailableCause } : {}),
            ...(entry.unavailableRequestId ? { requestId: entry.unavailableRequestId } : {}),
          },
        }],
        plugin: { id: entry.pluginId, version: entry.version, source: mapPluginSourceToDiagnosticSource(entry.source) },
        defaultStage: 'normalization', host: 'daemon', platform: process.platform, occurredAtMs: 0,
      })
    : [];
  return !entry.enabled || runtimeGeneration !== undefined || entryAdditionalDiagnostics.length > 0
    ? projectPluginContributionIntrospection({
        generation: runtimeGeneration ?? entry.contributionIntrospection.generation,
        candidates: candidates ?? collectCatalogEntryCandidates(entry),
        diagnostics: [
          ...entry.contributionIntrospection.diagnostics.filter((diagnostic) => (
            runtimeGeneration === undefined || diagnostic.stage !== 'activation'
          )),
          ...runtimeDiagnostics,
          ...entryAdditionalDiagnostics,
          ...unavailabilityDiagnostics,
        ],
        runtimeFactsByQualifiedId: contributionRuntimeFacts,
        progression: { merged: true },
      })
    : entry.contributionIntrospection;
}

function projectShownArchiveInstallation({ source, install }: PluginCatalogEntry): Pick<PluginCatalogEntry, 'source' | 'install'> {
  const distribution = install.trust?.distribution;
  return {
    source: source.kind === 'archive' ? { ...source, locator: displayPluginArchiveLocator(source.locator) } : source,
    install: install.trust && distribution?.kind === 'archive' && distribution.source.kind === 'remoteUrl'
      ? { ...install, trust: { ...install.trust, distribution: { ...distribution,
        source: { kind: 'remoteUrl', canonicalUrl: displayPluginArchiveLocator(distribution.source.canonicalUrl) } } } }
      : install,
  };
}

function projectCatalogEntrySnapshot(
  entry: PluginCatalogEntry,
  contributions: PluginCatalogEntry['contributionIntrospection'],
): PluginCatalogEntryIntrospectionSnapshot {
  return Object.freeze({
    pluginId: entry.pluginId,
    desiredGeneration: entry.desiredGeneration,
    appliedGeneration: entry.appliedGeneration,
    title: entry.title,
    description: entry.description,
    version: entry.version,
    enabled: entry.enabled,
    ...(entry.organizationPolicy ? { organizationPolicy: entry.organizationPolicy } : {}),
    ...projectShownArchiveInstallation(entry),
    compatibility: entry.compatibility,
    manifestPath: entry.manifestPath,
    contributions,
    diagnostics: contributions.diagnostics,
  });
}

export function projectPluginCatalogEntrySnapshot(
  entry: PluginCatalogEntry,
  runtimeSnapshot?: PluginTargetActivationIntrospectionSnapshot,
  additionalDiagnosticRecords: readonly PluginDiagnosticRecordV1[] = [],
): PluginCatalogEntryIntrospectionSnapshot {
  const runtime = runtimeSnapshot || additionalDiagnosticRecords.length > 0
    ? indexCatalogRuntimeIntrospection(runtimeSnapshot, additionalDiagnosticRecords).get(entry.pluginId)
    : undefined;
  const contributions = projectCatalogEntryContributions(entry, runtimeSnapshot?.generation, runtime);
  return projectCatalogEntrySnapshot(entry, contributions);
}

export type PluginCatalogEntrySummarySnapshot = Omit<PluginCatalogEntryIntrospectionSnapshot, 'contributions'>;

/** The listing projection: the same entry without per-contribution introspection, which a plugin list never shows. */
export function projectPluginCatalogEntrySummary(entry: PluginCatalogEntry): PluginCatalogEntrySummarySnapshot {
  const { contributions: _contributions, ...summary } = projectPluginCatalogEntrySnapshot(entry);
  return Object.freeze(summary);
}

export type PluginListDisplay = 'summary' | 'full';

export function projectPluginListDisplay(entries: readonly PluginCatalogEntry[], display: PluginListDisplay) {
  return display === 'summary' ? entries.map(projectPluginCatalogEntrySummary) : entries.map(entry => projectPluginCatalogEntrySnapshot(entry));
}

function projectAttributedCatalogDiagnostics(params: Readonly<{
  entries: readonly PluginCatalogEntry[];
  diagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
  occurredAtMs: number;
}>): readonly PluginDiagnosticRecordV1[] {
  const entriesByPluginId = new Map(params.entries.map((entry) => [entry.pluginId, entry]));
  const records: PluginDiagnosticRecordV1[] = [];
  for (const pluginId of Object.keys(params.diagnosticsByPluginId).sort()) {
    const diagnostics = (params.diagnosticsByPluginId[pluginId] ?? []).filter((diagnostic) => (
      diagnostic.contribution !== undefined
      || isPluginAdmissionExclusion(diagnostic)
      || isWriterClaimLayoutRefusal(diagnostic.code)
    ));
    if (diagnostics.length === 0) continue;
    const entry = entriesByPluginId.get(pluginId);
    if (!entry) {
      throw new Error(`Missing current catalog entry for attributed diagnostic '${pluginId}'`);
    }
    records.push(...projectPluginCompatibilityDiagnostics({
      diagnostics,
      plugin: {
        id: entry.pluginId,
        version: entry.version,
        source: mapPluginSourceToDiagnosticSource(entry.source),
      },
      defaultStage: 'normalization',
      host: 'daemon',
      platform: process.platform,
      occurredAtMs: params.occurredAtMs,
    }));
  }
  return Object.freeze(records);
}

function collectCatalogEntryCandidates(entry: PluginCatalogEntry): readonly PluginContributionIntrospectionCandidate[] {
  const source = mapPluginSourceToDiagnosticSource(entry.source);
  const retainedManifestCandidatesByQualifiedId = new Map(
    entry.manifest
      ? collectManifestContributionIntrospectionCandidates({ manifest: entry.manifest, source })
          .map((candidate) => [buildPluginContributionIntrospectionQualifiedId(candidate), candidate] as const)
      : [],
  );
  return entry.contributionIntrospection.contributions.map((record): PluginContributionIntrospectionCandidate => {
    const retained = retainedManifestCandidatesByQualifiedId
      .get(record.contribution.qualifiedId);
    const presentation = record.presentation ?? retained?.presentation;
    return {
      pluginId: entry.pluginId,
      pluginVersion: entry.version,
      source,
      family: record.contribution.family,
      runtimeRegistrationHost: retained?.runtimeRegistrationHost
        ?? (record.registration.requirement === 'required' ? 'daemon' : null),
      runtimeRegistrationFamily: retained?.runtimeRegistrationFamily
        ?? record.contribution.family,
      identity: record.contribution.kind === 'localId'
        ? { kind: 'localId', localId: record.contribution.localId }
        : record.contribution.kind === 'locale'
          ? { kind: 'locale', locale: record.contribution.locale }
          : { kind: 'delegatedDomain', domainId: record.contribution.domainId },
      registration: record.registration.requirement,
      consumer: record.consumer,
      platforms: record.platforms,
      ...(presentation === undefined ? {} : { presentation }),
    };
  });
}

type CatalogActivationInput = Readonly<{
  entries: readonly PluginCatalogEntry[];
  generation: number;
  targetActivationFacts: readonly PluginTargetActivationFact[];
  runtimeState: 'current' | 'disposed';
}>;

function adaptCatalogEntryActivationFacts(
  params: CatalogActivationInput,
  candidates: readonly PluginContributionIntrospectionCandidate[],
): PluginTargetActivationIntrospectionSnapshot {
  const plugins = params.entries.map((entry) => ({
    pluginId: entry.pluginId,
    pluginVersion: entry.version,
    source: mapPluginSourceToDiagnosticSource(entry.source),
  }));
  return adaptTargetActivationFacts({ ...params, candidates, plugins });
}

export function resolveInstalledCatalogTargetActivationSnapshot(
  params: CatalogActivationInput,
): PluginTargetActivationIntrospectionSnapshot {
  return adaptCatalogEntryActivationFacts(params, params.entries.flatMap(collectCatalogEntryCandidates));
}

export function joinPluginCatalogEntriesIntrospection(
  entries: readonly PluginCatalogEntry[],
  runtimeSnapshot?: PluginTargetActivationIntrospectionSnapshot,
  additionalDiagnosticRecords: readonly PluginDiagnosticRecordV1[] = [],
): readonly PluginCatalogEntry[] {
  return joinCatalogEntries(entries, runtimeSnapshot, additionalDiagnosticRecords);
}

function joinCatalogEntries(
  entries: readonly PluginCatalogEntry[],
  runtimeSnapshot: PluginTargetActivationIntrospectionSnapshot | undefined,
  additionalDiagnosticRecords: readonly PluginDiagnosticRecordV1[],
  candidatesByEntry?: readonly (readonly PluginContributionIntrospectionCandidate[])[],
): readonly PluginCatalogEntry[] {
  if (!runtimeSnapshot && additionalDiagnosticRecords.length === 0 && entries.every(entry => entry.enabled)) return entries;
  const runtimeByPluginId = indexCatalogRuntimeIntrospection(runtimeSnapshot, additionalDiagnosticRecords);
  return entries.map((entry, index) => ({
    ...entry,
    contributionIntrospection: projectCatalogEntryContributions(
      entry,
      runtimeSnapshot?.generation,
      runtimeByPluginId.get(entry.pluginId),
      candidatesByEntry?.[index],
    ),
  }));
}

export function joinInstalledCatalogRuntimeIntrospection(
  entries: readonly PluginCatalogEntry[],
  runtimeRegistry: Readonly<{
    generation?: number;
    targetActivationFacts?: readonly PluginTargetActivationFact[];
    pluginDiagnosticsByPluginId?: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    pluginFinalPolicyCurrentRuntimesById?: ReadonlyMap<string, PluginFinalPolicyCurrentRuntime>;
  }> | null | undefined,
): readonly PluginCatalogEntry[] {
  // A live registry derives this map on access. All rows in one synchronous
  // join consume the same fresh observation instead of rebuilding it per row.
  const currentRuntimes = runtimeRegistry?.pluginFinalPolicyCurrentRuntimesById;
  const diagnosticsByPluginId = runtimeRegistry?.pluginDiagnosticsByPluginId ?? {};
  const currentEntries = entries.map((entry) => {
    const admissionDiagnostics = (diagnosticsByPluginId[entry.pluginId] ?? [])
      .filter(isPluginAdmissionExclusion);
    if (admissionDiagnostics.length > 0) {
      return { ...entry, enabled: false, appliedGeneration: null,
        compatibility: { status: 'load_error', diagnostics: admissionDiagnostics } as const,
        diagnostics: [...entry.diagnostics, ...admissionDiagnostics] };
    }
    const current = currentRuntimes?.get(entry.pluginId);
    const currentCatalogGeneration = current
      ? current.sourceCustody.kind === 'managed'
        ? current.sourceCustody.immutableGenerationId
        : current.occurrenceId
      : null;
    const appliedGeneration = current?.applied === true
      && currentCatalogGeneration === entry.desiredGeneration
      ? currentCatalogGeneration
      : null;
    return appliedGeneration === entry.appliedGeneration
      ? entry
      : { ...entry, appliedGeneration };
  });
  const attributedDiagnostics = projectAttributedCatalogDiagnostics({
    entries: currentEntries,
    diagnosticsByPluginId,
    occurredAtMs: Date.now(),
  });
  const targetActivationFacts = runtimeRegistry?.targetActivationFacts;
  if (runtimeRegistry?.generation === undefined || !targetActivationFacts) {
    return joinCatalogEntries(currentEntries, undefined, attributedDiagnostics);
  }
  const candidatesByEntry = currentEntries.map(collectCatalogEntryCandidates);
  const runtimeSnapshot = adaptCatalogEntryActivationFacts({
    entries: currentEntries,
    generation: runtimeRegistry.generation,
    targetActivationFacts,
    runtimeState: 'current',
  }, candidatesByEntry.flat());
  return joinCatalogEntries(currentEntries, runtimeSnapshot, attributedDiagnostics, candidatesByEntry);
}

export function projectPluginCatalogEntriesSnapshot(
  entries: readonly PluginCatalogEntry[],
  runtimeSnapshot?: PluginTargetActivationIntrospectionSnapshot,
): readonly PluginCatalogEntryIntrospectionSnapshot[] {
  if (!runtimeSnapshot) return entries.map(entry => projectPluginCatalogEntrySnapshot(entry));
  const runtimeByPluginId = indexCatalogRuntimeIntrospection(runtimeSnapshot, []);
  return entries.map(entry => projectCatalogEntrySnapshot(entry, projectCatalogEntryContributions(
    entry, runtimeSnapshot.generation, runtimeByPluginId.get(entry.pluginId),
  )));
}

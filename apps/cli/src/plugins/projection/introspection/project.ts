import { PluginComposerReferenceProviderContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/composer-reference-providers';
import { PluginContributionIntrospectionProjectionV1Schema, PluginDiagnosticRecordV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import type { PluginContributionCatalogEntryV2, PluginContributionIntrospectionIdentityV1, PluginContributionIntrospectionProjectionV1, PluginContributionLifecycleRecordV1, PluginDiagnosticDataV1, PluginDiagnosticHostV1, PluginDiagnosticRecordV1, PluginDiagnosticStageV1 } from '@happier-dev/protocol';
import type {
  PluginContributionIntrospectionCandidate,
  PluginContributionRuntimeFacts,
} from './types';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { projectPluginFailureText } from '@/plugins/runtime/lifecycle/utils';
import { describePluginModuleFailure } from '@/plugins/runtime/moduleFailure';

export type {
  PluginContributionIntrospectionCandidate,
  PluginContributionRuntimeFacts,
} from './types';

/**
 * Extracts the bounded manifest display facts a lifecycle consumer may need.
 * This projection owner is shared by normalized runtime and catalog snapshots,
 * so neither producer can silently invent or drop a competing presentation.
 */
export function readPluginContributionIntrospectionPresentation(
  family: string,
  definition: Readonly<Record<string, unknown>> | null,
): PluginContributionIntrospectionCandidate['presentation'] | undefined {
  if (family !== 'composerReferences' || !definition) return undefined;
  const parsed = PluginComposerReferenceProviderContributionV1Schema.safeParse(definition);
  if (!parsed.success) return undefined;
  return {
    kind: 'composerReference',
    title: parsed.data.title,
    ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
    icon: parsed.data.icon,
    triggers: parsed.data.triggers,
  };
}

export type PluginDiagnosticEnrichmentContext = Readonly<{
  ordinal: number;
  plugin: PluginDiagnosticRecordV1['plugin'];
  contribution?: PluginDiagnosticRecordV1['contribution'];
  stage: PluginDiagnosticStageV1;
  occurrenceId?: string;
  host: PluginDiagnosticHostV1;
  platform: string;
  correlationId?: string;
  occurredAtMs: number;
}>;

/**
 * Reads the one canonical identity value of an introspection candidate. The
 * identity union only records how the catalog *presents* that value
 * (`identityKind`); every kind carries the same string the catalog derives from
 * the family's `identityField`, which is also the local id the daemon
 * registration rights are keyed by. Consumers must read the value through here
 * rather than treat one presentation kind as the only registrable identity.
 */
export function readPluginContributionIntrospectionIdentityValue(
  identity: PluginContributionIntrospectionCandidate['identity'],
): string {
  return identity.kind === 'localId'
    ? identity.localId
    : identity.kind === 'locale'
      ? identity.locale
      : identity.domainId;
}

/**
 * Builds the presentation of a contribution's one canonical identity value.
 * `PluginContributionCatalogEntryV2.identityKind` is the catalog's single
 * authority for how a family presents that value, so every introspection
 * producer derives the presentation here. A producer that instead hardcodes its
 * own family list projects a different `kind` than its sibling as soon as a
 * family's identity kind changes or a second delegated-domain/locale family
 * lands.
 */
export function buildPluginContributionIntrospectionIdentity(input: Readonly<{
  identityKind: PluginContributionCatalogEntryV2['identityKind'];
  identityValue: string;
}>): PluginContributionIntrospectionCandidate['identity'] {
  if (input.identityKind === 'locale') return { kind: 'locale', locale: input.identityValue };
  if (input.identityKind === 'delegatedDomain') return { kind: 'delegatedDomain', domainId: input.identityValue };
  return { kind: 'localId', localId: input.identityValue };
}

export function buildPluginContributionIntrospectionQualifiedId(input: Readonly<{
  pluginId: string;
  family: string;
  identity: PluginContributionIntrospectionCandidate['identity'];
}>): string {
  return `${input.pluginId}/${input.family}/${readPluginContributionIntrospectionIdentityValue(input.identity)}`;
}

export function enrichPluginDiagnosticRecord(
  data: PluginDiagnosticDataV1,
  context: PluginDiagnosticEnrichmentContext,
): PluginDiagnosticRecordV1 {
  const projectedData = data.message === undefined
    ? data
    : { ...data, message: projectPluginFailureText(new Error(data.message)) };
  const scope = context.contribution
    ? ('qualifiedId' in context.contribution
        ? context.contribution.qualifiedId
        : `${context.contribution.pluginId}/${context.contribution.localId}`)
    : 'plugin';
  return PluginDiagnosticRecordV1Schema.parse({
    version: 1,
    id: `${context.plugin.id}:${context.stage}:${scope}:${context.ordinal}`,
    data: projectedData,
    plugin: context.plugin,
    ...(context.contribution ? { contribution: context.contribution } : {}),
    stage: context.stage,
    ...(context.occurrenceId ? { occurrenceId: context.occurrenceId } : {}),
    host: context.host,
    platform: context.platform,
    ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    occurredAtMs: context.occurredAtMs,
    resolution: { state: 'current' },
  });
}

export function readPluginDiagnosticDisplayMessage(
  diagnostic: PluginDiagnosticRecordV1,
): string {
  const message = diagnostic.data.message ?? diagnostic.data.code;
  const details = diagnostic.data.details;
  const moduleCause = describePluginModuleFailure(message, details);
  if (moduleCause) return moduleCause;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return message;
  const target = details.target;
  const contributor = details.contributor;
  const protocol = details.protocol;
  if (
    !target || typeof target !== 'object' || Array.isArray(target)
    || !contributor || typeof contributor !== 'object' || Array.isArray(contributor)
    || !protocol || typeof protocol !== 'object' || Array.isArray(protocol)
    || typeof target.pluginId !== 'string'
    || typeof target.pointId !== 'string'
    || typeof contributor.pluginId !== 'string'
    || typeof contributor.contributionId !== 'string'
    || typeof protocol.id !== 'string'
    || typeof protocol.version !== 'number'
    || typeof details.reason !== 'string'
  ) return message;
  return `${message} [contributor ${contributor.pluginId}/${contributor.contributionId}; target ${target.pluginId}/${target.pointId}; protocol ${protocol.id}@${protocol.version}; reason ${details.reason}]`;
}

/**
 * Projects a compatibility diagnostic through the one record-enrichment
 * chokepoint. Callers supply the owning plugin metadata; this helper carries
 * the optional contribution identity and bounded detail facts without opening
 * a second diagnostics representation.
 */
export function projectPluginCompatibilityDiagnostics(params: Readonly<{
  diagnostics: readonly PluginCompatibilityDiagnostic[];
  plugin: PluginDiagnosticRecordV1['plugin'];
  defaultStage: PluginDiagnosticStageV1;
  occurrenceId?: string;
  host: PluginDiagnosticHostV1;
  platform: string;
  occurredAtMs: number;
  selection?: 'settings';
}>): readonly PluginDiagnosticRecordV1[] {
  const records: PluginDiagnosticRecordV1[] = [];
  for (const [ordinal, diagnostic] of params.diagnostics.entries()) {
    let code: string = diagnostic.code;
    let { details } = diagnostic;
    if (code === 'plugin_contribution_skipped' && diagnostic.contribution && details
      && typeof details === 'object' && !Array.isArray(details)
      && typeof details.code === 'string' && details.code.startsWith('PLUGIN_SETTINGS_')) {
      const { code: cause, ...facts } = details;
      code = cause;
      details = facts;
    } else if (params.selection === 'settings') {
      continue;
    }
    records.push(enrichPluginDiagnosticRecord({
      code,
      severity: 'error',
      message: diagnostic.message,
      ...(details === undefined ? {} : { details }),
    }, {
      ordinal,
      plugin: params.plugin,
      ...(diagnostic.contribution === undefined ? {} : { contribution: diagnostic.contribution }),
      stage: diagnostic.stage ?? params.defaultStage,
      ...(params.occurrenceId === undefined ? {} : { occurrenceId: params.occurrenceId }),
      host: params.host,
      platform: params.platform,
      occurredAtMs: params.occurredAtMs,
    }));
  }
  return Object.freeze(records);
}

function toIdentity(candidate: PluginContributionIntrospectionCandidate): PluginContributionIntrospectionIdentityV1 {
  const common = {
    pluginId: candidate.pluginId,
    family: candidate.family,
    qualifiedId: buildPluginContributionIntrospectionQualifiedId(candidate),
  };
  if (candidate.identity.kind === 'localId') {
    return { ...common, kind: 'localId', localId: candidate.identity.localId };
  }
  if (candidate.identity.kind === 'locale') {
    if (candidate.family !== 'ui.translations') {
      throw new Error(`Locale introspection identity is invalid for family '${candidate.family}'`);
    }
    return { ...common, kind: 'locale', family: 'ui.translations', locale: candidate.identity.locale };
  }
  if (candidate.family !== 'providers') {
    throw new Error(`Delegated-domain introspection identity is invalid for family '${candidate.family}'`);
  }
  return { ...common, kind: 'delegatedDomain', family: 'providers', domainId: candidate.identity.domainId };
}

function defaultRuntimeFacts(
  candidate: PluginContributionIntrospectionCandidate,
): PluginContributionRuntimeFacts {
  return candidate.registration === 'required'
    ? {
        registration: { requirement: 'required', state: 'unbound' },
        activation: { state: 'dormant' },
        projection: { state: 'projected' },
      }
    : {
        registration: { requirement: 'notRequired', state: 'notRequired' },
        activation: { state: 'notRequired' },
        projection: { state: 'projected' },
      };
}

export function projectPluginContributionIntrospection(params: Readonly<{
  generation: number;
  candidates: readonly PluginContributionIntrospectionCandidate[];
  diagnostics: readonly PluginDiagnosticRecordV1[];
  runtimeFactsByQualifiedId?: ReadonlyMap<string, PluginContributionRuntimeFacts>;
  occurrenceIdsByPluginId?: Readonly<Record<string, string>>;
  progression?: Readonly<{ merged: boolean }>;
  /** Optional family allowlist; still enforces duplicate and runtime-fact invariants across all candidates. */
  includeFamilies?: ReadonlySet<string>;
}>): PluginContributionIntrospectionProjectionV1 {
  const seenQualifiedIds = new Set<string>();
  const consumedRuntimeFactIds = new Set<string>();
  const includeFamilies = params.includeFamilies;
  const diagnosticsByContributionKey = new Map<string, PluginDiagnosticRecordV1[]>();
  for (const diagnostic of params.diagnostics) {
    const diagnosticContribution = diagnostic.contribution;
    if (!diagnosticContribution) continue;
    const key = `${diagnosticContribution.pluginId}\u0000${diagnosticContribution.localId}`;
    let bucket = diagnosticsByContributionKey.get(key);
    if (!bucket) {
      bucket = [];
      diagnosticsByContributionKey.set(key, bucket);
    }
    bucket.push(diagnostic);
  }
  const contributions: PluginContributionLifecycleRecordV1[] = [];
  for (const candidate of params.candidates) {
    const qualifiedId = buildPluginContributionIntrospectionQualifiedId(candidate);
    if (seenQualifiedIds.has(qualifiedId)) {
      throw new Error(`Duplicate contribution introspection identity '${qualifiedId}'`);
    }
    seenQualifiedIds.add(qualifiedId);

    const explicitRuntimeFacts = params.runtimeFactsByQualifiedId?.get(qualifiedId);
    if (explicitRuntimeFacts) {
      consumedRuntimeFactIds.add(qualifiedId);
      if (explicitRuntimeFacts.registration.requirement !== candidate.registration) {
        throw new Error(
          `Runtime registration requirement for '${qualifiedId}' contradicts its catalog declaration`,
        );
      }
    }
    const contribution = toIdentity(candidate);
    if (includeFamilies && !includeFamilies.has(contribution.family)) {
      continue;
    }
    const runtimeFacts = explicitRuntimeFacts ?? defaultRuntimeFacts(candidate);
    const diagnostics = contribution.kind === 'localId'
      ? diagnosticsByContributionKey.get(`${contribution.pluginId}\u0000${contribution.localId}`) ?? []
      : [];
    contributions.push({
      version: 1,
      contribution,
      ...(params.occurrenceIdsByPluginId?.[contribution.pluginId]
        ? { occurrenceId: params.occurrenceIdsByPluginId[contribution.pluginId] }
        : {}),
      progression: {
        declared: true,
        normalized: true,
        merged: params.progression?.merged ?? true,
      },
      registration: runtimeFacts.registration,
      activation: runtimeFacts.activation,
      projection: runtimeFacts.projection,
      ...(candidate.presentation === undefined ? {} : { presentation: candidate.presentation }),
      consumer: candidate.consumer,
      platforms: [...candidate.platforms],
      diagnostics,
    });
  }
  contributions.sort((left, right) => left.contribution.qualifiedId.localeCompare(right.contribution.qualifiedId));

  for (const qualifiedId of params.runtimeFactsByQualifiedId?.keys() ?? []) {
    if (!consumedRuntimeFactIds.has(qualifiedId)) {
      throw new Error(`Runtime facts reference unknown contribution introspection identity '${qualifiedId}'`);
    }
  }

  return PluginContributionIntrospectionProjectionV1Schema.parse({
    version: 1,
    generation: params.generation,
    contributions,
    diagnostics: includeFamilies
      ? contributions.flatMap((record) => record.diagnostics)
      : params.diagnostics,
  });
}

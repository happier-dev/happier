import { DEFAULT_PLUGIN_UPDATE_REVIEW_MODE_V1, PluginUpdateReviewModeV1Schema } from '@happier-dev/protocol/marketplace/pluginUpdatePolicyV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { PluginHostAccessRequestV2, PluginUpdateReviewModeV1 } from '@happier-dev/protocol';
import type {
  PluginInstallationReview,
} from '@happier-dev/protocol/marketplace/internal';

import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
  haveMatchingPluginHostAccessScopes,
  pluginAccessSelectionMatchesRequest,
} from '@/plugins/runtime/hostAccess/resourceSelection';
import {
  projectPluginInstallationReviewRequestInterceptor,
} from './changeContract';
import {
  connectedAccountPurposeRequestsByKey,
  projectConnectedAccountPurposeAccess,
  projectManagedDependencyTitles,
  projectPluginInstallationReviewRawCredentialAccess,
  projectPluginInstallSummary,
} from './installationReview';

import {
  createDefaultPluginAccessScopeRegistry,
  type PluginAccessSelection,
} from '@/plugins/store/install/accessScopeRegistry';

const accessScopeRegistry = createDefaultPluginAccessScopeRegistry();

type RawCredentialAccessFact = PluginInstallationReview['rawCredentialAccess'][number];

function readValidSelectionsByAccessId(
  pluginId: string,
  selections: readonly PluginAccessSelection[],
): ReadonlyMap<string, PluginAccessSelection> {
  const byAccessId = new Map<string, PluginAccessSelection>();
  for (const selection of selections) {
    if (selection.pluginId !== pluginId || !accessScopeRegistry.validateSelection(selection)) continue;
    byAccessId.set(selection.accessId, selection);
  }
  return byAccessId;
}

function listExpandedHostAccessIds(
  kind: 'required' | 'optional',
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): readonly string[] {
  const granted = new Map(previous.hostAccess[kind].map((request) => [request.id, request]));
  return candidate.hostAccess[kind].filter((rawRequest) => {
    const rawPrior = granted.get(rawRequest.id);
    return !rawPrior || !haveMatchingPluginHostAccessScopes(candidate.id, rawRequest, previous.id, rawPrior);
  }).map(({ id }) => id);
}

/** Optional HostAccess contributes authority only while it has a persisted selection. */
function hasSelectedOptionalHostAccessExpansion(
  candidate: CanonicalPluginManifest,
  selections: readonly PluginAccessSelection[],
): boolean {
  const selectionsByAccessId = readValidSelectionsByAccessId(candidate.id, selections);
  if (selectionsByAccessId.size === 0) return false;
  return candidate.hostAccess.optional.some((declaration) => {
    const selection = selectionsByAccessId.get(declaration.id);
    return selection !== undefined && !pluginAccessSelectionMatchesRequest(candidate.id, declaration, selection);
  });
}

function listExpandedConnectedAccountPurposes(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): readonly PluginHostAccessRequestV2[] {
  const granted = connectedAccountPurposeRequestsByKey(previous);
  return [...connectedAccountPurposeRequestsByKey(candidate)].filter(([key, request]) => {
    const prior = granted.get(key);
    return !prior || !haveMatchingPluginHostAccessScopes(candidate.id, request, previous.id, prior);
  }).map(([, request]) => request);
}

function listExpandedRequestInterceptors(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): CanonicalPluginManifest['contributes']['requestInterceptors'] {
  const granted = new Map(previous.contributes.requestInterceptors.map((contribution) => [
    contribution.id,
    projectPluginInstallationReviewRequestInterceptor(contribution),
  ]));
  return candidate.contributes.requestInterceptors.filter((contribution) => {
    const prior = granted.get(contribution.id);
    if (!prior) return true;
    const next = projectPluginInstallationReviewRequestInterceptor(contribution);
    return !pluginJsonValuesEqual(next.origins, prior.origins)
      || !pluginJsonValuesEqual(next.methods ?? null, prior.methods ?? null);
  });
}

/** Canonical disclosure identity. Titles are presentation copy. */
function rawCredentialAccessKey(fact: RawCredentialAccessFact): string {
  return JSON.stringify([
    fact.contribution.pluginId,
    fact.contribution.localId,
    fact.credentialSlot.id,
    fact.credentialSlot.purpose,
    fact.sourceClass.kind,
    fact.sourceClass.kind === 'connectedAccount'
      ? fact.sourceClass.service
      : [...new Set(fact.sourceClass.secretKinds)].sort(),
    fact.realm,
    fact.phase,
    fact.accessMode,
    fact.request.kind,
    fact.request.kind === 'httpHeaders' ? fact.request.origin : null,
    [...new Set(
      fact.request.kind === 'httpHeaders' ? fact.request.headerNames
        : fact.request.kind === 'environment' ? fact.request.keys
        : fact.request.fileIds,
    )].sort(),
  ]);
}

function listExpandedRawCredentialAccess(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): readonly RawCredentialAccessFact[] {
  const granted = new Set(projectPluginInstallationReviewRawCredentialAccess(previous).map(rawCredentialAccessKey));
  return projectPluginInstallationReviewRawCredentialAccess(candidate).filter((fact) => !granted.has(rawCredentialAccessKey(fact)));
}

/**
 * Review new or changed granted scopes. Removed declarations, unselected
 * optional requests and presentation copy require no decision.
 */
export type PluginAuthorityExpansionCategory =
  | 'requiredHostAccess'
  | 'selectedOptionalHostAccess'
  | 'connectedAccountPurpose'
  | 'requestInterceptor'
  | 'rawCredentialAccess';

/**
 * Projects authority requested by a first development admission whose code
 * trust was settled by the owning project/root decision. The empty baseline
 * grants no host, interception, or credential reach. Executable realms and
 * contribution identity are part of the code trust that the project decision
 * already settled; optional declarations remain requests until selected.
 */
export function listInitialPluginAuthorityExpansions(
  candidate: CanonicalPluginManifest,
): readonly PluginAuthorityExpansionCategory[] {
  return Object.freeze([
    ...(candidate.hostAccess.required.length > 0 ? ['requiredHostAccess' as const] : []),
    ...(connectedAccountPurposeRequestsByKey(candidate).size > 0
      ? ['connectedAccountPurpose' as const]
      : []),
    ...(candidate.contributes.requestInterceptors.length > 0 ? ['requestInterceptor' as const] : []),
    ...(projectPluginInstallationReviewRawCredentialAccess(candidate).length > 0
      ? ['rawCredentialAccess' as const]
      : []),
  ]);
}

export function listPluginAuthorityExpansions(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
  selectedOptionalAccess: readonly PluginAccessSelection[],
): readonly PluginAuthorityExpansionCategory[] {
  return Object.freeze([
    ...(listExpandedHostAccessIds('required', previous, candidate).length > 0 ? ['requiredHostAccess' as const] : []),
    ...(hasSelectedOptionalHostAccessExpansion(candidate, selectedOptionalAccess) ? ['selectedOptionalHostAccess' as const] : []),
    ...(listExpandedConnectedAccountPurposes(previous, candidate).length > 0 ? ['connectedAccountPurpose' as const] : []),
    ...(listExpandedRequestInterceptors(previous, candidate).length > 0 ? ['requestInterceptor' as const] : []),
    ...(listExpandedRawCredentialAccess(previous, candidate).length > 0 ? ['rawCredentialAccess' as const] : []),
  ]);
}

/** What a version asks for beyond the one before it, in the shape of the install summary. */
export function projectPluginInstallAdditions(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): Omit<ReturnType<typeof projectPluginInstallSummary>, 'contributions'> {
  const summary = projectPluginInstallSummary(candidate);
  const declared = new Set(candidate.hostAccess.required.map(({ id }) => id));
  const required = new Set(listExpandedHostAccessIds('required', previous, candidate));
  // A choice that the new version widens is off again, so it is named like a new one.
  const optional = new Set(listExpandedHostAccessIds('optional', previous, candidate));
  const programs = new Set(projectManagedDependencyTitles(previous));
  const interceptors = new Set(listExpandedRequestInterceptors(previous, candidate).map(({ id }) => id));
  return {
    requiredHostAccess: [...summary.requiredHostAccess.slice(0, declared.size).filter(({ id }) => required.has(id)),
      ...projectConnectedAccountPurposeAccess(candidate.id, listExpandedConnectedAccountPurposes(previous, candidate))],
    optionalHostAccess: summary.optionalHostAccess.filter(({ id }) => optional.has(id)),
    managedDependencies: summary.managedDependencies.filter((title) => !programs.has(title)),
    requestInterceptors: summary.requestInterceptors.filter(({ id }) => interceptors.has(id)),
    rawCredentialAccess: listExpandedRawCredentialAccess(previous, candidate),
  };
}

export function hasPluginAuthorityExpansion(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
  selectedOptionalAccess: readonly PluginAccessSelection[],
): boolean {
  return listPluginAuthorityExpansions(previous, candidate, selectedOptionalAccess).length > 0;
}

export type PluginAuthorityReviewEvaluation = Readonly<{
  requiresReview: boolean;
  authorityExpansion: readonly PluginAuthorityExpansionCategory[];
  preservedOptionalAccess: readonly PluginAccessSelection[] | null;
}>;

/**
 * One authority-delta decision for every update preparer. Invalid or stale
 * optional selections reopen review here rather than surfacing as a late
 * apply-time trust failure in only some source representations.
 */
export function evaluatePluginAuthorityReview(params: Readonly<{
  previous: CanonicalPluginManifest;
  candidate: CanonicalPluginManifest;
  selectedOptionalAccess: readonly PluginAccessSelection[];
  /** Test seam over the active Account settings snapshot. */
  readAccountSettings?: () => Readonly<{ pluginUpdateReviewModeV1?: unknown }> | null;
}>): PluginAuthorityReviewEvaluation {
  const projected = listPluginAuthorityExpansions(
    params.previous,
    params.candidate,
    params.selectedOptionalAccess,
  );
  const preservedOptionalAccess = preserveValidPluginOptionalSelections(
    params.candidate.id,
    params.candidate,
    params.selectedOptionalAccess,
  );
  if (readPluginUpdateReviewMode(params.readAccountSettings) === 'autoApply') {
    // Applying without review keeps every optional grant that still fits its
    // declaration; a grant the candidate widened beyond is dropped, not widened.
    return Object.freeze({
      requiresReview: false,
      authorityExpansion: Object.freeze([]),
      preservedOptionalAccess: preservedOptionalAccess
        ?? retainMatchingPluginOptionalSelections(params.candidate, params.selectedOptionalAccess),
    });
  }
  const authorityExpansion = preservedOptionalAccess === null
    && !projected.includes('selectedOptionalHostAccess')
    ? Object.freeze([...projected, 'selectedOptionalHostAccess' as const])
    : projected;
  return Object.freeze({
    requiresReview: authorityExpansion.length > 0,
    authorityExpansion,
    preservedOptionalAccess,
  });
}

/**
 * The user's Account-wide update review preference. A missing or malformed
 * value, or no active Account snapshot, means the safe default: confirm.
 */
function readPluginUpdateReviewMode(
  readAccountSettings: (() => Readonly<{ pluginUpdateReviewModeV1?: unknown }> | null) | undefined,
): PluginUpdateReviewModeV1 {
  const settings = readAccountSettings
    ? readAccountSettings()
    : getActiveAccountSettingsSnapshot()?.settings ?? null;
  const parsed = PluginUpdateReviewModeV1Schema.safeParse(settings?.pluginUpdateReviewModeV1);
  return parsed.success ? parsed.data : DEFAULT_PLUGIN_UPDATE_REVIEW_MODE_V1;
}

/** Keeps each selection individually carried forward; drops ones that cannot be. */
export function retainMatchingPluginOptionalSelections(
  candidate: CanonicalPluginManifest,
  selections: readonly PluginAccessSelection[],
): readonly PluginAccessSelection[] {
  const kept: PluginAccessSelection[] = [];
  for (const selection of selections) {
    const preserved = preserveValidPluginOptionalSelections(candidate.id, candidate, [selection]);
    if (preserved) kept.push(...preserved);
  }
  return Object.freeze(kept);
}

/** Carries unchanged grants forward and drops selections for removed declarations. */
export function preserveValidPluginOptionalSelections(
  pluginId: string,
  manifest: CanonicalPluginManifest,
  selections: readonly PluginAccessSelection[],
): readonly PluginAccessSelection[] | null {
  const declarations = new Map(manifest.hostAccess.optional.map((request) => [request.id, request]));
  const preserved: PluginAccessSelection[] = [];
  for (const selection of selections) {
    const declaration = declarations.get(selection.accessId);
    if (
      !accessScopeRegistry.validateSelection(selection)
      || selection.pluginId !== pluginId
    ) {
      return null;
    }
    if (!declaration) continue;
    if (!pluginAccessSelectionMatchesRequest(pluginId, declaration, selection)) return null;
    preserved.push(selection);
  }
  return Object.freeze(preserved);
}

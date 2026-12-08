import { DEFAULT_PLUGIN_UPDATE_REVIEW_MODE_V1, PluginUpdateReviewModeV1Schema } from '@happier-dev/protocol/marketplace/pluginUpdatePolicyV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { PluginHostAccessRequestV2, PluginUpdateReviewModeV1 } from '@happier-dev/protocol';
import type {
  PluginInstallationReview,
} from '@happier-dev/protocol/marketplace/internal';

import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { projectConnectedAccountPurposeDeclarationsToHostAccess } from '@/plugins/runtime/hostAccess/projectConnectedAccountPurpose';
import {
  haveMatchingPluginHostAccessScopes,
  pluginAccessSelectionMatchesRequest,
} from '@/plugins/runtime/hostAccess/resourceSelection';
import {
  projectPluginInstallationReviewRequestInterceptor,
} from './changeContract';
import {
  projectPluginInstallationReviewRawCredentialAccess,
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

function hasRequiredHostAccessExpansion(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): boolean {
  const granted = new Map(previous.hostAccess.required.map((request) => [request.id, request]));
  return candidate.hostAccess.required.some((rawRequest) => {
    const rawPrior = granted.get(rawRequest.id);
    return !rawPrior || !haveMatchingPluginHostAccessScopes(candidate.id, rawRequest, previous.id, rawPrior);
  });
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

/**
 * Agent Connected Account purposes are projected into required host access by
 * the canonical purpose projection, so they are compared through the same
 * scope registry, keyed by the Agent and purpose the user approved.
 */
function connectedAccountPurposeRequestsByKey(
  manifest: CanonicalPluginManifest,
): ReadonlyMap<string, PluginHostAccessRequestV2> {
  const byKey = new Map<string, PluginHostAccessRequestV2>();
  for (const agent of manifest.contributes.agents) {
    for (const { request } of projectConnectedAccountPurposeDeclarationsToHostAccess(
      agent.connectedAccounts ?? [],
    )) {
      byKey.set(
        JSON.stringify([agent.id, request.id]),
        request,
      );
    }
  }
  return byKey;
}

function hasConnectedAccountPurposeAccessExpansion(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): boolean {
  const granted = connectedAccountPurposeRequestsByKey(previous);
  for (const [key, request] of connectedAccountPurposeRequestsByKey(candidate)) {
    const prior = granted.get(key);
    if (!prior || !haveMatchingPluginHostAccessScopes(candidate.id, request, previous.id, prior)) return true;
  }
  return false;
}

function hasRequestInterceptorExpansion(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): boolean {
  const granted = new Map(previous.contributes.requestInterceptors.map((contribution) => [
    contribution.id,
    projectPluginInstallationReviewRequestInterceptor(contribution),
  ]));
  return candidate.contributes.requestInterceptors.some((contribution) => {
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

function hasRawCredentialAccessExpansion(
  previous: CanonicalPluginManifest,
  candidate: CanonicalPluginManifest,
): boolean {
  const granted = new Set(projectPluginInstallationReviewRawCredentialAccess(previous).map(rawCredentialAccessKey));
  return projectPluginInstallationReviewRawCredentialAccess(candidate).some((fact) => !granted.has(rawCredentialAccessKey(fact)));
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
    ...(hasRequiredHostAccessExpansion(previous, candidate) ? ['requiredHostAccess' as const] : []),
    ...(hasSelectedOptionalHostAccessExpansion(candidate, selectedOptionalAccess) ? ['selectedOptionalHostAccess' as const] : []),
    ...(hasConnectedAccountPurposeAccessExpansion(previous, candidate) ? ['connectedAccountPurpose' as const] : []),
    ...(hasRequestInterceptorExpansion(previous, candidate) ? ['requestInterceptor' as const] : []),
    ...(hasRawCredentialAccessExpansion(previous, candidate) ? ['rawCredentialAccess' as const] : []),
  ]);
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
function retainMatchingPluginOptionalSelections(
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

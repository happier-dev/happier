import { PluginManifestV2Schema, PluginRuntimeV2Schema, type ParsedPluginManifestV2 } from './v2.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { exactAnswerPart, projectAnswerReadSchema } from '../../json/storedReadSchema.js';
import { PLUGIN_CONTRIBUTION_CATALOG_V2, readTargetedContributionSurfaceRendererReferences } from '../contributions/catalog.js';
import { readPluginSettingSecretCustody } from '../contributions/settings.js';
import { isDynamicPluginResourceContributionV2 } from '../contributions/v2.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { PluginContributionLocalIdSchema, buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '../contributionIdentity.js';
import { pluginNetworkOriginPolicyAdmitsOrigin } from '../networkHostSuffix.js';
import {
  isPluginDeclarativeDocumentContentTypeV1,
  MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1,
} from '../contributions/ui/declarativeDocumentContentTypeV1.js';
import {
  isPluginTranscriptActivityContentTypeV1,
  MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1,
} from '../contributions/ui/transcriptActivities.js';
import {
  isComposerControlStateContentTypeV1,
  MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1,
} from '../ui/composer.js';
import {
  PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
  PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
} from '../../automations/automationEventHistoryGapResetActionV1.js';
import { embedProtocolJsonSchema } from '../actions/protocolComposableSchema.js';
import type { PluginJsonSchemaV2 } from '../contributions/publicTypes.js';
import { createPluginEventAutomationSetupResultV1JsonSchema } from '../../automations/automationEventSetupResultV1.js';
import { normalizeStrictJsonValue } from '../../json/strictJsonValue.js';
import { isPortableRelativePath } from '../../filesystem/portablePathSegment.js';
import type { core } from '../../zodRuntimePolicy.js';
import { isPluginUiOpenableContentViewerSlotV1 } from '../contributions/ui/surfaceRegistry.js';
import { normalizeStoredPluginContributionFamilies, skipInvalidPluginContributions } from './contributionAdmission.js';

/** An upstream source exclusion, safe to project without authored values or credentials. */
export type PluginUnavailableSourceDiagnostic = Readonly<{ pluginId: string; code: string }>;

export type PluginManifestIngestionDiagnostic = Readonly<{
  code:
    | 'plugin_manifest_invalid_json'
    | 'plugin_manifest_invalid'
    | 'plugin_contribution_skipped'
    | 'plugin_optional_reference_unavailable'
    | 'plugin_manifest_duplicate_contribution_id'
    | 'plugin_manifest_invalid_contribution_id'
    | 'plugin_manifest_dangling_reference'
    | 'plugin_manifest_wrong_family_reference'
    | 'plugin_manifest_missing_agent_setting_reference'
    | 'plugin_manifest_wrong_scope_agent_setting_reference';
  path?: readonly (string | number)[];
  message: string;
  pluginId?: string;
  contributionId?: string;
  reason?: PluginManifestIngestionDiagnostic['code'];
  unavailableSource?: PluginUnavailableSourceDiagnostic;
}>;

export type PluginManifestIngestionResult =
  | Readonly<{ ok: true; manifest: ParsedPluginManifestV2; diagnostics?: readonly PluginManifestIngestionDiagnostic[] }>
  | Readonly<{ ok: false; diagnostics: readonly PluginManifestIngestionDiagnostic[] }>;

/**
 * Canonical human-readable rendering of one ingestion diagnostic.
 *
 * `path` is the only field that tells an author which manifest node failed, so every
 * surface that turns a diagnostic into a message must go through here rather than
 * reading `message` alone.
 */
export function formatPluginManifestIngestionDiagnostic(
  diagnostic: Omit<PluginManifestIngestionDiagnostic, 'code'> & Readonly<{ code: string }>,
): string {
  const path = diagnostic.path && diagnostic.path.length > 0 ? `${diagnostic.path.join('.')}: ` : '';
  return `${path}${diagnostic.message}`;
}

export function formatPluginManifestIngestionDiagnostics(
  diagnostics: readonly (Omit<PluginManifestIngestionDiagnostic, 'code'> & Readonly<{ code: string }>)[],
): string {
  return diagnostics.map(formatPluginManifestIngestionDiagnostic).join('; ');
}

type PluginManifestSetReferenceDiagnostic = PluginManifestIngestionDiagnostic & Readonly<{ pluginId: string }>;
export type PluginManifestSetReferenceResolutionResult = (
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; diagnostics: readonly PluginManifestSetReferenceDiagnostic[] }>
) & Readonly<{
  unavailableReferences?: readonly PluginManifestSetReferenceDiagnostic[];
  unavailablePlugins?: readonly PluginUnavailableSourceDiagnostic[];
}>;

// Private parser-recursion fail-safe, not an author-visible manifest quota.
const PLUGIN_MANIFEST_SCHEMA_STACK_SAFETY_DEPTH = 1_024;

type PublicPluginManifestPolicyRequest = Readonly<{ capability: string }>;

const DEFERRED_PUBLIC_HOST_ACCESS_CAPABILITIES = new Set([
  'browser',
  'clipboard',
  'externalLinks',
]);

/**
 * Applies the public authoring policy after the broad Protocol manifest has
 * been parsed and its references have been resolved. Internal/bundled
 * consumers continue to use `ingestPluginManifestV2` directly; only the
 * public author boundary applies this deferred HostAccess rule.
 */
export function validatePublicPluginManifestPolicy(
  manifest: Readonly<{
    hostAccess: Readonly<{
      required: readonly PublicPluginManifestPolicyRequest[];
    }>;
  }>,
): readonly PluginManifestIngestionDiagnostic[] {
  return manifest.hostAccess.required.flatMap((request, index) => (
    DEFERRED_PUBLIC_HOST_ACCESS_CAPABILITIES.has(request.capability)
      ? [{
        code: 'plugin_manifest_invalid' as const,
        path: ['hostAccess', 'required', index, 'capability'] as const,
        message: `HostAccess capability '${request.capability}' is deferred from public plugin authoring: no host authority or service owner binds it yet.`,
      }]
      : []
  ));
}

/** Decodes the manifest's raw file bytes without silently replacing malformed UTF-8. */
export function decodePluginManifestUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

type DecodeResult =
  | Readonly<{ ok: true; value: unknown }>
  | Readonly<{ ok: false; result: PluginManifestIngestionResult }>;

function readJsonInput(input: unknown): DecodeResult {
  let bytes: Uint8Array;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    try {
      // The runtime strict-JSON normalizer is the one semantic owner for
      // object/prototype/accessor/cycle admission. It deliberately removes
      // non-enumerable symbol brands while rejecting data JSON would silently
      // reinterpret or discard.
      const serialized = JSON.stringify(normalizeStrictJsonValue(input));
      if (serialized === undefined) throw new TypeError('Value is not JSON serializable.');
      bytes = new TextEncoder().encode(serialized);
    } catch (error) {
      return {
        ok: false,
        result: { ok: false, diagnostics: [{
          code: 'plugin_manifest_invalid_json',
          message: `Plugin manifest must be JSON serializable.${error instanceof Error ? ` ${error.message}` : ''}`,
        }] },
      };
    }
  }
  try {
    return { ok: true, value: JSON.parse(decodePluginManifestUtf8(bytes)) as unknown };
  } catch {
    return {
      ok: false,
      result: { ok: false, diagnostics: [{ code: 'plugin_manifest_invalid_json', message: 'Plugin manifest is not valid UTF-8 JSON.' }] },
    };
  }
}

function isSafeForPluginManifestSchemaValidation(root: unknown): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > PLUGIN_MANIFEST_SCHEMA_STACK_SAFETY_DEPTH) return false;
    if (Array.isArray(current.value)) {
      for (const value of current.value) stack.push({ value, depth: current.depth + 1 });
    } else if (current.value !== null && typeof current.value === 'object') {
      for (const value of Object.values(current.value)) {
        stack.push({ value, depth: current.depth + 1 });
      }
    }
  }
  return true;
}

function isContributionLocalIdIssuePath(path: readonly PropertyKey[]): boolean {
  if (path[0] !== 'contributes') return false;
  return PLUGIN_CONTRIBUTION_CATALOG_V2.some((catalogEntry) => {
    if (catalogEntry.identityKind !== 'localId' || catalogEntry.identityField === null) return false;
    const familyPath = catalogEntry.manifestKey.split('.');
    if (path.length !== familyPath.length + 3) return false;
    if (!familyPath.every((segment, index) => path[index + 1] === segment)) return false;
    return typeof path[familyPath.length + 1] === 'number'
      && path[familyPath.length + 2] === catalogEntry.identityField;
  });
}

/** Keep union alternatives visible instead of discarding their field errors. */
function readSchemaDiagnostics(
  issues: readonly core.$ZodIssue[],
  parentPath: readonly (string | number)[] = [],
  alternatives: readonly number[] = [],
): PluginManifestIngestionDiagnostic[] {
  return issues.flatMap((issue) => {
    const path = [...parentPath, ...issue.path.filter((part): part is string | number => typeof part !== 'symbol')];
    if (issue.code === 'invalid_union' && issue.errors.length > 0) {
      return issue.errors.flatMap((branch, index) => readSchemaDiagnostics(branch, path, [...alternatives, index + 1]));
    }
    // Union arms can impose different field requirements. Label their errors
    // so an author does not read them as simultaneous requirements.
    const alternative = alternatives.length > 0 ? `Union alternative ${alternatives.join('.')}: ` : '';
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        code: 'plugin_manifest_invalid' as const,
        path: [...path, key],
        message: `${alternative}Unrecognized key: ${JSON.stringify(key)}`,
      }));
    }
    return [{
      code: isContributionLocalIdIssuePath(path)
        ? 'plugin_manifest_invalid_contribution_id' as const
        : 'plugin_manifest_invalid' as const,
      path,
      message: `${alternative}${issue.message}`,
    }];
  });
}

/**
 * The one plugin-wide contribution id owner. Every catalog `localId` family
 * shares one namespace; the per-family Protocol schemas deliberately carry no
 * duplicate checks of their own.
 */
function readContributionIds(contributes: Readonly<Record<string, unknown>>): PluginManifestIngestionDiagnostic[] {
  const seen = new Map<string, string>();
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  for (const catalogEntry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    if (catalogEntry.identityField === null || catalogEntry.identityKind !== 'localId') continue;
    const family = catalogEntry.manifestKey;
    const value = catalogEntry.readEntries(contributes);
    value.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object') return;
      const localId = (entry as Readonly<Record<string, unknown>>)[catalogEntry.identityField!];
      if (typeof localId !== 'string') return;
      if (!PluginContributionLocalIdSchema.safeParse(localId).success) {
        diagnostics.push({
          code: 'plugin_manifest_invalid_contribution_id',
          path: ['contributes', ...family.split('.'), index, catalogEntry.identityField!],
          message: `Contribution local id '${localId}' does not match the canonical local-id grammar.`,
        });
        return;
      }
      const prior = seen.get(localId);
      if (prior) {
        diagnostics.push({
          code: 'plugin_manifest_duplicate_contribution_id',
          path: ['contributes', ...family.split('.'), index, catalogEntry.identityField!],
          message: `Contribution local id '${localId}' is already declared by ${prior}.`,
        });
      } else {
        seen.set(localId, family);
      }
    });
  }
  return diagnostics;
}

/**
 * The one Settings field identity owner. Non-secret field ids are unique per
 * persistence scope, because Settings values, revisions and the SDK
 * `settings.forScope(scope)` service are partitioned by scope. Secret ids are
 * plugin-global: Settings secret fields and direct `secrets` share one secret
 * namespace, which a non-secret field id may not reuse either.
 */
function readSettingsFieldIdentityDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  type Declared = Readonly<{ id: string; path: readonly (string | number)[] }>;
  const nonSecrets: (Declared & Readonly<{ scope: string }>)[] = [];
  const secrets: Declared[] = [];
  manifest.contributes.settings.forEach((contribution, contributionIndex) => {
    contribution.fields.forEach((field, fieldIndex) => {
      const path = ['contributes', 'settings', contributionIndex, 'fields', fieldIndex, 'id'] as const;
      if (readPluginSettingSecretCustody(field.secret) === null) {
        nonSecrets.push({ id: field.id, scope: contribution.scope, path });
      } else {
        secrets.push({ id: field.id, path });
      }
    });
  });
  manifest.secrets.forEach((secret, secretIndex) => {
    secrets.push({ id: secret.id, path: ['secrets', secretIndex, 'id'] });
  });

  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  const conflict = (current: Declared, prior: Declared, rule: string): void => {
    diagnostics.push({
      code: 'plugin_manifest_duplicate_contribution_id',
      path: [...current.path],
      message: `Settings id '${current.id}' ${rule} it is already declared at ${prior.path.join('.')}.`,
    });
  };
  const nonSecretByScopedId = new Map<string, Declared>();
  const nonSecretById = new Map<string, Declared>();
  for (const field of nonSecrets) {
    const scopedId = `${field.scope}\u0000${field.id}`;
    const prior = nonSecretByScopedId.get(scopedId);
    if (prior) conflict(field, prior, `must be unique in Settings scope '${field.scope}';`);
    else nonSecretByScopedId.set(scopedId, field);
    if (!nonSecretById.has(field.id)) nonSecretById.set(field.id, field);
  }
  const secretById = new Map<string, Declared>();
  for (const secret of secrets) {
    const prior = secretById.get(secret.id) ?? nonSecretById.get(secret.id);
    if (prior) {
      conflict(secret, prior, 'names a secret, and secret ids are plugin-global;');
      continue;
    }
    secretById.set(secret.id, secret);
  }
  return diagnostics;
}

type ManifestReferenceCandidate = Readonly<{
  targetFamily: string;
  reference: unknown;
  path: readonly (string | number)[];
}>;

/**
 * Agent UI setting references are qualified because an Agent may have Account
 * and Daemon declarations with the same local id. They are not ordinary
 * contribution references: the target must be this plugin's exact Agent
 * settings contribution, scope, and field. Validate them at manifest ingress
 * so a projected descriptor can never silently turn a missing ref into an
 * unset setting.
 */
function readAgentUiSettingReferenceDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const settingsByAgentScope = new Map<string, Map<string, Set<string>>>();
  manifest.contributes.settings.forEach((contribution) => {
    if (contribution.target.kind !== 'agent') return;
    const agentId = typeof contribution.target.agent === 'string'
      ? contribution.target.agent
      : contribution.target.agent.pluginId === manifest.id
        ? contribution.target.agent.localId
        : null;
    if (!agentId) return;
    const byScope = settingsByAgentScope.get(agentId) ?? new Map<string, Set<string>>();
    const fields = byScope.get(contribution.scope) ?? new Set<string>();
    contribution.fields.forEach((field) => fields.add(field.id));
    byScope.set(contribution.scope, fields);
    settingsByAgentScope.set(agentId, byScope);
  });

  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  const settingReferenceKeys = new Set(['settingKey', 'settingId', 'detailSettingsKey', 'byServerIdSettingKey']);
  const visit = (value: unknown, path: readonly (string | number)[], agentId: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, [...path, index], agentId));
      return;
    }
    if (!value || typeof value !== 'object') return;
    Object.entries(value as Readonly<Record<string, unknown>>).forEach(([key, entry]) => {
      const entryPath = [...path, key];
      if (settingReferenceKeys.has(key) && entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const reference = entry as Readonly<Record<string, unknown>>;
        const scope = reference.scope;
        const localId = reference.localId;
        // Host settings are intentionally host-owned and have no plugin
        // contribution target to validate here.
        if (scope === 'host') return;
        if ((scope !== 'account' && scope !== 'daemon') || typeof localId !== 'string') return;
        const byScope = settingsByAgentScope.get(agentId);
        const exactFields = byScope?.get(scope);
        if (exactFields?.has(localId)) return;
        const existsInOtherScope = byScope
          ? [...byScope.entries()].some(([candidateScope, fields]) => candidateScope !== scope && fields.has(localId))
          : false;
        diagnostics.push({
          code: existsInOtherScope
            ? 'plugin_manifest_wrong_scope_agent_setting_reference'
            : 'plugin_manifest_missing_agent_setting_reference',
          path: entryPath,
          message: existsInOtherScope
            ? `Agent '${agentId}' references setting '${localId}' in scope '${scope}', but that field is declared in a different scope for this plugin Agent.`
            : `Agent '${agentId}' references missing ${scope}-scoped setting '${localId}' in this plugin's Agent settings contributions.`,
        });
        return;
      }
      visit(entry, entryPath, agentId);
    });
  };

  manifest.contributes.agents.forEach((agent, agentIndex) => {
    if (!agent.ui) return;
    visit(agent.ui, ['contributes', 'agents', agentIndex, 'ui'], agent.id);
  });
  return diagnostics;
}

function readHostAccessReferenceCandidates(manifest: ParsedPluginManifestV2): readonly ManifestReferenceCandidate[] {
  const candidates: ManifestReferenceCandidate[] = [];
  for (const [requirement, requests] of [
    ['required', manifest.hostAccess.required],
    ['optional', manifest.hostAccess.optional],
  ] as const) {
    requests.forEach((request, requestIndex) => {
      const root = ['hostAccess', requirement, requestIndex, 'scope'] as const;
      if (request.capability === 'network' || request.capability === 'network.client') {
        request.scope.targets.forEach((target, targetIndex) => {
          if (target.kind === 'connectedAccountOrigin') candidates.push({
            targetFamily: 'connectedAccountDescriptors', reference: target.service,
            path: [...root, 'targets', targetIndex, 'service'],
          });
          if (target.kind === 'scmProviderOrigin') candidates.push({
            targetFamily: 'scmHostingProviders', reference: target.provider,
            path: [...root, 'targets', targetIndex, 'provider'],
          });
        });
      }
      if (request.capability === 'process') {
        request.scope.executables.forEach((executable, executableIndex) => candidates.push({
          targetFamily: executable.kind === 'managedDependency' ? 'managedDependencies' : 'systemTools',
          reference: executable.id,
          path: [...root, 'executables', executableIndex, 'id'],
        }));
      }
      if (request.capability === 'connectedAccounts') {
        request.scope.serviceRefs.forEach((reference, referenceIndex) => candidates.push({
          targetFamily: 'connectedAccountDescriptors', reference,
          path: [...root, 'serviceRefs', referenceIndex],
        }));
      }
      if (request.capability === 'mcp') {
        request.scope.serverRefs.forEach((reference, referenceIndex) => candidates.push({
          targetFamily: 'mcp.servers', reference,
          path: [...root, 'serverRefs', referenceIndex],
        }));
        request.scope.discoverySourceRefs.forEach((reference, referenceIndex) => candidates.push({
          targetFamily: 'mcp.discoverySources', reference,
          path: [...root, 'discoverySourceRefs', referenceIndex],
        }));
      }
    });
  }
  return candidates;
}

function readReferenceDiagnostics(
  manifest: ParsedPluginManifestV2,
  mode: PluginManifestIngestionOptions['mode'],
): PluginManifestIngestionDiagnostic[] {
  const contributes = manifest.contributes as Readonly<Record<string, unknown>>;
  const idsByFamily = new Map<string, Map<string, Readonly<Record<string, unknown>>>>();
  const allLocalIds = new Set<string>();
  idsByFamily.set('manifest.hostAccess', new Map([
    ...manifest.hostAccess.required.map((request) => request.id),
    ...manifest.hostAccess.optional.map((request) => request.id),
  ].map(id => [id, {}])));
  for (const catalogEntry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    const family = catalogEntry.manifestKey;
    const value = catalogEntry.readEntries(contributes);
    const ids = new Map<string, Readonly<Record<string, unknown>>>();
    for (const entry of value) {
      if (entry && typeof entry === 'object' && catalogEntry.identityField !== null
        && typeof (entry as Readonly<Record<string, unknown>>)[catalogEntry.identityField] === 'string') {
        const id = (entry as Readonly<Record<string, string>>)[catalogEntry.identityField];
        ids.set(id, entry as Readonly<Record<string, unknown>>);
        allLocalIds.add(id);
      }
    }
    idsByFamily.set(family, ids);
  }
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  for (const catalogEntry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    const entries = catalogEntry.readEntries(contributes);
    entries.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object') return;
      const record = entry as Readonly<Record<string, unknown>>;
      const references = catalogEntry.extractReferences(record);
      const candidates = mode === 'author' && catalogEntry.manifestKey === 'targetedPluginContributions'
        ? [...references, ...readTargetedContributionSurfaceRendererReferences(record)]
        : references;
      for (const candidate of candidates) {
        if (candidate.targetFamily.startsWith('generated.')) continue;
        const targetFamilies = candidate.targetFamilies ?? [candidate.targetFamily];
        const targetFamilyLabel = targetFamilies.join(' or ');
        const ref = candidate.reference;
        if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
          const structured = ref as Readonly<Record<string, unknown>>;
          if (candidate.allowQualifiedCrossPlugin === false && structured.pluginId !== manifest.id) {
            diagnostics.push({
              code: 'plugin_manifest_dangling_reference',
              path: ['contributes', ...catalogEntry.manifestKey.split('.'), index, ...candidate.path],
              message: 'This declarative contribution reference must target the declaring plugin.',
            });
            continue;
          }
          if (structured.pluginId !== manifest.id) continue;
          if (candidate.allowQualifiedSamePlugin === true) {
            const localId = structured.localId;
            if (typeof localId === 'string' && targetFamilies.some((family) => idsByFamily.get(family)?.has(localId)
              && (candidate.revision === undefined || idsByFamily.get(family)?.get(localId)?.revision === candidate.revision))) {
              continue;
            }
            diagnostics.push({
              code: typeof localId === 'string' && allLocalIds.has(localId)
                && !targetFamilies.some(family => idsByFamily.get(family)?.has(localId))
                ? 'plugin_manifest_wrong_family_reference'
                : 'plugin_manifest_dangling_reference',
              path: ['contributes', ...catalogEntry.manifestKey.split('.'), index, ...candidate.path],
              message: `${catalogEntry.manifestKey} contribution references undeclared ${targetFamilyLabel} id '${String(localId)}'.`,
            });
            continue;
          }
          diagnostics.push({
            code: 'plugin_manifest_dangling_reference',
            path: ['contributes', ...catalogEntry.manifestKey.split('.'), index, ...candidate.path],
            message: `Same-plugin references must use a local id string rather than a structured self-reference.`,
          });
          continue;
        }
        if (typeof ref !== 'string' || targetFamilies.some((family) => idsByFamily.get(family)?.has(ref))) continue;
        diagnostics.push({
          code: allLocalIds.has(ref) ? 'plugin_manifest_wrong_family_reference' : 'plugin_manifest_dangling_reference',
          path: ['contributes', ...catalogEntry.manifestKey.split('.'), index, ...candidate.path],
          message: `${catalogEntry.manifestKey} contribution references undeclared ${targetFamilyLabel} id '${ref}'.`,
        });
      }
    });
  }
  for (const candidate of readHostAccessReferenceCandidates(manifest)) {
    const ref = candidate.reference;
    if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
      const structured = ref as Readonly<Record<string, unknown>>;
      if (structured.pluginId !== manifest.id) continue;
      diagnostics.push({
        code: 'plugin_manifest_dangling_reference',
        path: candidate.path,
        message: 'Same-plugin host-access references must use a local id string rather than a structured self-reference.',
      });
      continue;
    }
    if (typeof ref !== 'string' || idsByFamily.get(candidate.targetFamily)?.has(ref)) continue;
    diagnostics.push({
      code: allLocalIds.has(ref) ? 'plugin_manifest_wrong_family_reference' : 'plugin_manifest_dangling_reference',
      path: candidate.path,
      message: `Host access references undeclared ${candidate.targetFamily} id '${ref}'.`,
    });
  }
  return diagnostics;
}

/**
 * Agent component slots are symbolic references to the declaring plugin's
 * ordinary inline views. Keep this check in the manifest integrity pass so a
 * malformed slot cannot become a projected Agent and only fail later in a
 * client renderer. The slot and view ids are local to this manifest; a view
 * must exist exactly once and carry the role named by the slot.
 */
function readAgentInlineSurfaceDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const viewsById = new Map<string, ParsedPluginManifestV2['contributes']['ui']['views']>();
  for (const view of manifest.contributes.ui.views) {
    const existing = viewsById.get(view.id);
    viewsById.set(view.id, existing ? [...existing, view] : [view]);
  }
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.agents.forEach((agent, agentIndex) => {
    const slots = agent.ui?.components?.slots ?? [];
    slots.forEach((slot, slotIndex) => {
      if ('chip' in slot) return;
      if (slot.slot !== 'sessionSubagents.launchCards'
        && slot.slot !== 'sessionSubagents.teammateDetailsTab') return;
      const expectedRole = slot.slot === 'sessionSubagents.launchCards'
        ? 'sessionSubagentLaunch'
        : 'sessionSubagentDetails';
      const path = ['contributes', 'agents', agentIndex, 'ui', 'components', 'slots', slotIndex, 'surfaceId'] as const;
      const matches = viewsById.get(slot.surfaceId) ?? [];
      if (matches.length === 0) {
        diagnostics.push({
          code: 'plugin_manifest_dangling_reference',
          path,
          message: `Agent component slot references undeclared ui.views id '${slot.surfaceId}'.`,
        });
        return;
      }
      if (matches.length !== 1) {
        diagnostics.push({
          code: 'plugin_manifest_invalid',
          path,
          message: `Agent component slot ui.views id '${slot.surfaceId}' must resolve unambiguously to one view.`,
        });
        return;
      }
      if (matches[0]!.container !== expectedRole) {
        diagnostics.push({
          code: 'plugin_manifest_invalid',
          path,
          message: `Agent component slot '${slot.slot}' must reference a '${expectedRole}' inline view.`,
        });
      }
    });
  });
  return diagnostics;
}

/**
 * Event Automation setup remains a declaration-to-declaration binding.  The
 * Event owns the source contract; the Action owns its executable result.  This
 * manifest owner proves their exact shared shape without activating either
 * contribution or giving a consumer an Action-search fallback.
 */
function readEventAutomationSetupActionDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const actionsById = new Map(manifest.contributes.actions.map((action) => [action.id, action] as const));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.events.forEach((event, eventIndex) => {
    if (event.kind !== 'event') return;
    const source = event.automation?.source;
    if (!source || source.setupActionRef.pluginId !== manifest.id) return;
    const setupActionRef = source.setupActionRef;
    const path = ['contributes', 'events', eventIndex, 'automation', 'source', 'setupActionRef'] as const;
    const action = actionsById.get(setupActionRef.localId);
    // Generic nested-reference diagnostics own missing and wrong-family refs.
    if (!action) return;
    if (!action.surfaces.includes('plugin')) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Event Automation setup Action '${setupActionRef.localId}' must declare the plugin surface.`,
      });
      return;
    }
    const expectedResultSchema = createPluginEventAutomationSetupResultV1JsonSchema(
      source.sourceContractVersion,
      source.sourceConfigSchema,
    );
    if (hasExactCanonicalJsonSchema(action.resultSchema, expectedResultSchema)
      || hasCanonicalSetupResultWithReadonlyPreview(action, expectedResultSchema)) {
      return;
    }
    diagnostics.push({
      code: 'plugin_manifest_invalid',
      path,
      message: `Event Automation setup Action '${setupActionRef.localId}' must declare the exact canonical setup-result schema.`,
    });
  });
  return diagnostics;
}

/** Preview is disjoint from the strict Save result consumed by Event enrollment. */
function hasCanonicalSetupResultWithReadonlyPreview(
  action: ParsedPluginManifestV2['contributes']['actions'][number], expected: PluginJsonSchemaV2,
): boolean {
  if (!hasExactCanonicalJsonSchema(action.readOnly, { op: 'eq', path: 'mode', value: 'preview' })) return false;
  const schema = action.resultSchema;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return false;
  const branches = schema.oneOf;
  if (!Array.isArray(branches) || branches.length !== 2) return false;
  const saveIndex = branches.findIndex((branch, index) => hasExactCanonicalJsonSchema(branch, embedProtocolJsonSchema(expected, ['oneOf', index])));
  if (saveIndex < 0) return false;
  const preview = branches[1 - saveIndex];
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)
    || preview.type !== 'object' || preview.additionalProperties !== false
    || !Array.isArray(preview.required) || !preview.required.includes('mode')) return false;
  const mode = preview.properties?.mode;
  return mode !== null && typeof mode === 'object' && !Array.isArray(mode) && mode.const === 'preview';
}

function hasExactCanonicalJsonSchema(actual: unknown, expected: unknown): boolean {
  return actual !== undefined
    && createCanonicalJsonSigningInput(actual) === createCanonicalJsonSigningInput(expected);
}

/**
 * The history-gap recovery remains an ordinary same-plugin Action. The Event
 * declaration binds its exact host-filled input and typed result before any
 * cold projection can expose a recovery handle.
 */
function readEventAutomationHistoryGapResetActionDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const actionsById = new Map(manifest.contributes.actions.map((action) => [action.id, action] as const));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.events.forEach((event, eventIndex) => {
    if (event.kind !== 'event') return;
    const source = event.automation?.source;
    const actionRef = source?.historyGapResetActionRef;
    if (!source || !actionRef || actionRef.pluginId !== manifest.id) return;
    const path = ['contributes', 'events', eventIndex, 'automation', 'source', 'historyGapResetActionRef'] as const;
    const action = actionsById.get(actionRef.localId);
    // Generic nested-reference diagnostics own missing and wrong-family refs.
    if (!action) return;
    if (!action.surfaces.includes('plugin')) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Event Automation history-gap recovery Action '${actionRef.localId}' must declare the plugin surface.`,
      });
      return;
    }
    if (!hasExactCanonicalJsonSchema(
      action.inputSchema,
      PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    )) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Event Automation history-gap recovery Action '${actionRef.localId}' must declare the exact canonical input schema.`,
      });
      return;
    }
    if (!hasExactCanonicalJsonSchema(
      action.resultSchema,
      PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
    )) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Event Automation history-gap recovery Action '${actionRef.localId}' must declare the exact canonical result schema.`,
      });
    }
  });
  return diagnostics;
}

function readDynamicResourceHostAccessDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const requestsById = new Map([
    ...manifest.hostAccess.required,
    ...manifest.hostAccess.optional,
  ].map((request) => [request.id, request] as const));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.resources.forEach((resource, resourceIndex) => {
    if (!isDynamicPluginResourceContributionV2(resource)) return;
    resource.hostAccess?.forEach((requestId, requestIndex) => {
      const request = requestsById.get(requestId);
      // Generic reference diagnostics own absent request ids.
      if (!request || request.capability === 'storage.account') return;
      // Only a mounted surface carries its viewer; other scopes share one snapshot between people.
      if (request.capability === 'connectedAccounts' && resource.scope === 'surface') return;
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path: ['contributes', 'resources', resourceIndex, 'hostAccess', requestIndex],
        message: `Dynamic Resource HostAccess request '${requestId}' must use the storage.account capability, or connectedAccounts on a Resource with scope 'surface'.`,
      });
    });
  });
  return diagnostics;
}

function readTranslationResourceDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  if (manifest.contributes.ui.translations.length === 0) return [];
  const resourcesById = new Map(manifest.contributes.resources.map(resource => [resource.id, resource] as const));
  return manifest.contributes.ui.translations.flatMap((translation, index) => {
    if (!('resourceId' in translation)) return [];
    const resource = resourcesById.get(translation.resourceId);
    // The catalog owns missing and wrong-family Resource reference diagnostics.
    if (!resource) return [];
    if (!isDynamicPluginResourceContributionV2(resource)
      && resource.kind === 'asset'
      && resource.contentType === 'application/json'
      && isPortableRelativePath(resource.path)) return [];
    return [{
      code: 'plugin_manifest_invalid' as const,
      path: ['contributes', 'ui', 'translations', index, 'resourceId'],
      message: 'Translation Resources must be packaged JSON assets with a confined portable relative path.',
    }];
  });
}

/**
 * Openable-content bindings are host-custodied viewer mounts.
 * The details destination persists only the qualified destination identity, so
 * a multiple-instance view has no safe durable per-file instance key.
 */
function readOpenableContentViewerDestinationDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const viewsById = new Map(manifest.contributes.ui.views.map((view) => [view.id, view]));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.openableContentViewers.forEach((viewer, viewerIndex) => {
    if (!('destination' in viewer)) return;
    const destination = viewsById.get(viewer.destination);
    // Generic reference diagnostics own absent and wrong-family destinations.
    if (!destination) return;
    // `instancePolicy` is the canonical parsed-union discriminant: inline
    // views deliberately omit all destination-only metadata.
    if ('instancePolicy' in destination && isPluginUiOpenableContentViewerSlotV1({
      container: destination.container,
      targetKind: destination.target.kind,
      instancePolicy: destination.instancePolicy,
    })) return;
    diagnostics.push({
      code: 'plugin_manifest_invalid',
      path: ['contributes', 'openableContentViewers', viewerIndex, 'destination'],
      message: 'Openable-content viewer destinations must be a singleton details tab of the App, a Session, or a Project.',
    });
  });
  return diagnostics;
}

/**
 * A declarative document source is a live Resource binding, not merely a
 * generic Resource reference. The Resource contribution remains the sole
 * source/type authority; this manifest owner rejects the packaged arm, which
 * cannot supply the document's required invalidation lifecycle, and requires
 * the same declared per-read byte ceiling the other synchronous UI-thread
 * Resource consumers already require.
 */
function readDeclarativeDocumentSourceDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const resourcesById = new Map(
    manifest.contributes.resources.map((resource) => [resource.id, resource]),
  );
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.ui.renderers.forEach((renderer, rendererIndex) => {
    if (renderer.kind !== 'declarative' || !renderer.documentSource) return;
    const resource = resourcesById.get(renderer.documentSource.resourceId);
    // Generic reference diagnostics own missing/wrong-family Resource ids.
    if (!resource) return;
    if (!isDynamicPluginResourceContributionV2(resource)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path: ['contributes', 'ui', 'renderers', rendererIndex, 'documentSource', 'resourceId'],
        message: `Declarative document source '${renderer.documentSource.resourceId}' must reference a dynamic Resource.`,
      });
      return;
    }
    if (!isPluginDeclarativeDocumentContentTypeV1(resource.contentType)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path: ['contributes', 'ui', 'renderers', rendererIndex, 'documentSource', 'resourceId'],
        message: `Declarative document source '${renderer.documentSource.resourceId}' must declare the exact V1 document content type.`,
      });
    }
    if (
      resource.maxBytes === undefined
      || resource.maxBytes > MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1
    ) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path: ['contributes', 'ui', 'renderers', rendererIndex, 'documentSource', 'resourceId'],
        message: `Declarative document source '${renderer.documentSource.resourceId}' Resource maxBytes must be declared and no greater than ${MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1}.`,
      });
    }
  });
  return diagnostics;
}

/** A transcript activity binds a narrowly typed, same-plugin live Resource. */
function readTranscriptActivityDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const resourcesById = new Map(manifest.contributes.resources.map((resource) => [resource.id, resource]));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.transcriptActivities.forEach((activity, activityIndex) => {
    const resource = resourcesById.get(activity.resourceId);
    // The generic catalog diagnostics owns dangling/wrong-family ids.
    if (!resource) return;
    const path = ['contributes', 'transcriptActivities', activityIndex, 'resourceId'];
    if (!isDynamicPluginResourceContributionV2(resource)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Transcript activity '${activity.id}' must reference a dynamic Resource.`,
      });
      return;
    }
    if (resource.scope !== 'session') {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Transcript activity '${activity.id}' must reference a session-scoped dynamic Resource.`,
      });
      return;
    }
    if (!isPluginTranscriptActivityContentTypeV1(resource.contentType)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Transcript activity '${activity.id}' must reference the exact V1 activity Resource content type.`,
      });
    }
    if (
      resource.maxBytes === undefined
      || resource.maxBytes > MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1
    ) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Transcript activity '${activity.id}' Resource maxBytes must be declared and no greater than ${MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1}.`,
      });
    }
  });
  return diagnostics;
}

/** Session-info sections reuse the whole-document Resource and Action owners. */
function readSessionInfoSectionDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const resourcesById = new Map(manifest.contributes.resources.map((resource) => [resource.id, resource]));
  const actionsById = new Map(manifest.contributes.actions.map((action) => [action.id, action]));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.sessionInfoSections.forEach((section, sectionIndex) => {
    const resource = resourcesById.get(section.resourceId);
    const resourcePath = ['contributes', 'sessionInfoSections', sectionIndex, 'resourceId'];
    if (resource) {
      if (!isDynamicPluginResourceContributionV2(resource)
        || resource.scope !== 'session'
        || !isPluginDeclarativeDocumentContentTypeV1(resource.contentType)
        || resource.maxBytes === undefined
        || resource.maxBytes > MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1) {
        diagnostics.push({
          code: 'plugin_manifest_invalid',
          path: resourcePath,
          message: `Session-info section '${section.id}' must reference a session-scoped dynamic V1 declarative-document Resource with maxBytes no greater than ${MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1}.`,
        });
      }
    }
    section.actions.forEach((actionId, actionIndex) => {
      const action = actionsById.get(actionId);
      if (action && !action.surfaces.includes('ui')) {
        diagnostics.push({
          code: 'plugin_manifest_invalid',
          path: ['contributes', 'sessionInfoSections', sectionIndex, 'actions', actionIndex],
          message: `Session-info section '${section.id}' Action '${actionId}' must reference a declared same-plugin UI Action.`,
        });
      }
    });
  });
  return diagnostics;
}

/**
 * A Composer control binds a narrowly typed, bounded same-plugin live Resource.
 * The Composer decodes and parses that document on the UI thread, so an
 * unbounded or generically typed Resource is not admissible here even though
 * the generic Resource family allows both.
 */
function readComposerControlStateResourceDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const resourcesById = new Map(manifest.contributes.resources.map((resource) => [resource.id, resource]));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.composerControls.forEach((control, controlIndex) => {
    const binding = control.state;
    if (!binding) return;
    const resource = resourcesById.get(binding.resource);
    // The generic catalog diagnostics own dangling/wrong-family ids.
    if (!resource) return;
    const path = ['contributes', 'composerControls', controlIndex, 'state', 'resource'];
    if (!isDynamicPluginResourceContributionV2(resource)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Composer control '${control.id}' state must reference a dynamic Resource.`,
      });
      return;
    }
    if (!isComposerControlStateContentTypeV1(resource.contentType)) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Composer control '${control.id}' state must reference the exact V1 control-state Resource content type.`,
      });
    }
    if (
      resource.maxBytes === undefined
      || resource.maxBytes > MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1
    ) {
      diagnostics.push({
        code: 'plugin_manifest_invalid',
        path,
        message: `Composer control '${control.id}' state Resource maxBytes must be declared and no greater than ${MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1}.`,
      });
    }
  });
  return diagnostics;
}

function readRightSidebarCountResourceDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  const resourcesById = new Map(manifest.contributes.resources.map(resource => [resource.id, resource]));
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.ui.views.forEach((view, index) => {
    if (view.container !== 'rightSidebarTab' && !(view.container === 'appPage' && view.target.kind === 'project')) return;
    const resourceId = view.counts?.resourceId ?? view.countResourceId;
    if (resourceId === undefined) return;
    const resource = resourcesById.get(resourceId);
    // The catalog owns dangling and wrong-family reference diagnostics.
    if (!resource) return;
    if (!isDynamicPluginResourceContributionV2(resource) || resource.contentType !== 'application/json'
      || resource.scope === 'session' && view.target.kind !== 'session') {
      diagnostics.push({ code: 'plugin_manifest_invalid', path: ['contributes', 'ui', 'views', index,
        ...(view.counts ? ['counts', 'resourceId'] : ['countResourceId'])],
        message: `Destination count '${resourceId}' must reference a dynamic JSON Resource with a compatible target scope.` });
    }
  });
  return diagnostics;
}

/**
 * A brand icon is intentionally narrower than an arbitrary Resource consumer:
 * it is a same-plugin, packaged PNG asset. Byte existence, decoding, and
 * bounds remain with packaged-resource admission, so a release can retain a
 * textual fallback when the file later becomes unavailable.
 */
function readBrandIconDiagnostics(
  manifest: ParsedPluginManifestV2,
): PluginManifestIngestionDiagnostic[] {
  const brand = manifest.brand;
  if (!brand) return [];
  const resource = manifest.contributes.resources.find((candidate) => (
    candidate.id === brand.iconResourceId
  ));
  if (!resource) {
    const localIdExistsInAnotherFamily = PLUGIN_CONTRIBUTION_CATALOG_V2.some((entry) => (
      entry.manifestKey !== 'resources'
      && entry.readEntries(manifest.contributes as Readonly<Record<string, unknown>>).some((candidate) => (
        candidate !== null
        && typeof candidate === 'object'
        && !Array.isArray(candidate)
        && (candidate as Readonly<Record<string, unknown>>).id === brand.iconResourceId
      ))
    ));
    return [{
      code: localIdExistsInAnotherFamily
        ? 'plugin_manifest_wrong_family_reference'
        : 'plugin_manifest_dangling_reference',
      path: ['brand', 'iconResourceId'],
      message: `Brand icon Resource '${brand.iconResourceId}' is not declared.`,
    }];
  }
  if (
    isDynamicPluginResourceContributionV2(resource)
    || resource.kind !== 'asset'
    || resource.contentType !== 'image/png'
  ) {
    return [{
      code: 'plugin_manifest_invalid',
      path: ['brand', 'iconResourceId'],
      message: `Brand icon Resource '${brand.iconResourceId}' must be a packaged image/png asset.`,
    }];
  }
  return [];
}

function readModelPackOriginDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  const covered: string[] = [];
  const coveredHostSuffixes: string[] = [];
  for (const request of [...manifest.hostAccess.required, ...manifest.hostAccess.optional]) {
    if (request.capability !== 'network') continue;
    for (const target of request.scope.targets) {
      if (target.kind === 'fixedOrigin') covered.push(target.origin);
      if (target.kind === 'httpsHostSuffix') coveredHostSuffixes.push(target.hostSuffix);
    }
  }
  const packs = manifest.contributes.modelPacks;
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  packs.forEach((pack, packIndex) => {
    const urls: Array<{ value: unknown; path: readonly (string | number)[] }> = [
      { value: pack.manifest.provenance.source, path: ['manifest', 'provenance', 'source'] },
      { value: pack.manifest.license.url, path: ['manifest', 'license', 'url'] },
      ...pack.manifest.files.map((file, fileIndex) => ({ value: file.url, path: ['manifest', 'files', fileIndex, 'url'] })),
    ];
    for (const candidate of urls) {
      if (typeof candidate.value !== 'string') continue;
      let origin: string;
      try {
        const parsed = new URL(candidate.value);
        if (parsed.protocol !== 'https:') continue;
        origin = parsed.origin;
      } catch {
        continue;
      }
      if (!pluginNetworkOriginPolicyAdmitsOrigin({
        origins: covered,
        hostSuffixes: coveredHostSuffixes,
      }, origin)) diagnostics.push({
        code: 'plugin_manifest_dangling_reference',
        path: ['contributes', 'modelPacks', packIndex, ...candidate.path],
        message: `Model-pack HTTPS origin '${origin}' is not covered by hostAccess.network.`,
      });
    }
  });
  return diagnostics;
}

/** Field identity is plugin-qualified; a mark never borrows a field from another entity. */
function readListExtensionFieldDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  const fields = new Map<string, string>();
  const diagnostics: PluginManifestIngestionDiagnostic[] = [];
  manifest.contributes.ui.listExtensions?.forEach((extension, extensionIndex) => {
    extension.filterFields?.forEach((field, fieldIndex) => {
      const key = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: field.id });
      if (fields.has(key)) diagnostics.push({ code: 'plugin_manifest_duplicate_contribution_id',
        path: ['contributes', 'ui', 'listExtensions', extensionIndex, 'filterFields', fieldIndex, 'id'],
        message: `List field '${key}' is already declared.`,
      });
      else fields.set(key, extension.entity);
    });
  });
  manifest.contributes.ui.listExtensions?.forEach((extension, index) => {
    if (!extension.rowMark) return;
    const reference = extension.rowMark.fieldId;
    const identity = parseQualifiedPluginContributionKey(reference)
      ?? (PluginContributionLocalIdSchema.safeParse(reference).success ? { pluginId: manifest.id, localId: reference } : null);
    const entity = identity ? fields.get(buildQualifiedPluginContributionKey(identity)) : undefined;
    if (entity === extension.entity) return;
    diagnostics.push({ code: entity === undefined ? 'plugin_manifest_dangling_reference' : 'plugin_manifest_wrong_family_reference',
      path: ['contributes', 'ui', 'listExtensions', index, 'rowMark', 'fieldId'],
      message: `Row mark '${reference}' must reference a declared field for '${extension.entity}'.`,
    });
  });
  return diagnostics;
}

function readAgentCliSystemToolDiagnostics(manifest: ParsedPluginManifestV2): PluginManifestIngestionDiagnostic[] {
  const toolIds = new Set(manifest.contributes.systemTools.map(tool => tool.id));
  return manifest.contributes.agents.flatMap((agent, index) => {
    const binding = agent.catalog?.agentCliSystemTool;
    if (!binding) return [];
    const path = ['contributes', 'agents', index, 'catalog', 'agentCliSystemTool'];
    const diagnostics: PluginManifestIngestionDiagnostic[] = [];
    if (!toolIds.has(binding.toolId)) diagnostics.push({ code: 'plugin_manifest_invalid', path,
      message: `Agent '${agent.id}' CLI system-tool binding '${binding.toolId}' names no declared system tool` });
    if (!agent.cli) diagnostics.push({ code: 'plugin_manifest_invalid', path,
      message: `Agent '${agent.id}' CLI system-tool binding requires declared CLI metadata` });
    return diagnostics;
  });
}

const manifestAnswer = projectAnswerReadSchema(lazyZodSchema(() => {
  const definition = PluginManifestV2Schema._zod.def;
  const runtime = PluginRuntimeV2Schema._zod.def;
  return z.core.clone(PluginManifestV2Schema, {
    ...definition,
    shape: {
      ...definition.shape,
      runtime: z._default(z.core.clone(PluginRuntimeV2Schema, {
        ...runtime,
        shape: { ...runtime.shape, agentFactories: exactAnswerPart(runtime.shape.agentFactories) },
      }), () => definition.shape.runtime._zod.def.defaultValue),
      hostAccess: exactAnswerPart(definition.shape.hostAccess),
      secrets: exactAnswerPart(definition.shape.secrets),
    },
  });
}));

type PluginManifestIngestionOptions = Readonly<{
  /** Authoring stays strict. Host load withdraws failed contributions as units. */
  mode?: 'author' | 'load' | 'answer';
  referenceManifests?: readonly ParsedPluginManifestV2[];
  unavailablePlugins?: readonly PluginUnavailableSourceDiagnostic[];
}>;

export function ingestPluginManifestV2(input: unknown, options: PluginManifestIngestionOptions = {}): PluginManifestIngestionResult {
  const decoded = readJsonInput(input);
  if (!decoded.ok) return decoded.result;
  return admitDecodedPluginManifestV2(decoded.value, options);
}

/** Shared schema/semantic owner after transport decoding, preserving admitted schema leaves. */
export function admitDecodedPluginManifestV2(input: unknown, options: PluginManifestIngestionOptions = {}): PluginManifestIngestionResult {
  if (!isSafeForPluginManifestSchemaValidation(input)) {
    return {
      ok: false,
      diagnostics: [{
        code: 'plugin_manifest_invalid',
        message: 'Plugin manifest is too deeply nested to validate safely.',
      }],
    };
  }
  const skipped: PluginManifestIngestionDiagnostic[] = [];
  const loadsContributions = options.mode === 'load' || options.mode === 'answer';
  const schema = options.mode === 'answer' ? manifestAnswer : PluginManifestV2Schema;
  let candidate = loadsContributions ? normalizeStoredPluginContributionFamilies(input) : input;
  // Each retry removes at least one declaration. Settle dependency chains
  // iteratively rather than growing the JavaScript call stack with the graph.
  while (true) {
  let parsed = schema.safeParse(candidate);
  while (!parsed.success && loadsContributions) {
    const withdrawn = skipInvalidPluginContributions(candidate, readSchemaDiagnostics(parsed.error.issues));
    if (!withdrawn) break;
    skipped.push(...withdrawn.diagnostics);
    candidate = withdrawn.input;
    parsed = schema.safeParse(candidate);
  }
  if (!parsed.success) {
    return {
      ok: false,
      diagnostics: readSchemaDiagnostics(parsed.error.issues),
    };
  }
  let manifest = parsed.data;
  const decodedMetadata = input !== null
    && typeof input === 'object'
    && Object.hasOwn(input, 'metadata')
    ? Reflect.get(input, 'metadata')
    : undefined;
  if (
    decodedMetadata !== null
    && typeof decodedMetadata === 'object'
    && Object.hasOwn(decodedMetadata, '__proto__')
    && manifest.metadata
  ) {
    const metadata = { ...manifest.metadata };
    Object.defineProperty(metadata, '__proto__', {
      value: Reflect.get(decodedMetadata, '__proto__'),
      enumerable: true,
      configurable: true,
      writable: true,
    });
    manifest = { ...manifest, metadata };
  }
  const semanticDiagnostics = [
    ...readAgentCliSystemToolDiagnostics(manifest),
    ...readContributionIds(manifest.contributes as Readonly<Record<string, unknown>>),
    ...readSettingsFieldIdentityDiagnostics(manifest),
    ...readListExtensionFieldDiagnostics(manifest),
    ...readAgentUiSettingReferenceDiagnostics(manifest),
    ...readReferenceDiagnostics(manifest, options.mode),
    ...readAgentInlineSurfaceDiagnostics(manifest),
    ...readEventAutomationSetupActionDiagnostics(manifest),
    ...readEventAutomationHistoryGapResetActionDiagnostics(manifest),
    ...readDynamicResourceHostAccessDiagnostics(manifest),
    ...readTranslationResourceDiagnostics(manifest),
    ...readOpenableContentViewerDestinationDiagnostics(manifest),
    ...readDeclarativeDocumentSourceDiagnostics(manifest),
    ...readTranscriptActivityDiagnostics(manifest),
    ...readSessionInfoSectionDiagnostics(manifest),
    ...readComposerControlStateResourceDiagnostics(manifest),
    ...readRightSidebarCountResourceDiagnostics(manifest),
    ...readBrandIconDiagnostics(manifest),
    ...readModelPackOriginDiagnostics(manifest),
    ...(options.referenceManifests ? (() => {
      const resolution = resolvePluginManifestSetReferencesV2([
        ...options.referenceManifests.filter(reference => reference.id !== manifest.id), manifest,
      ], new Set([manifest.id]), { unavailablePlugins: options.unavailablePlugins });
      return [...(resolution.ok ? [] : resolution.diagnostics), ...(resolution.unavailableReferences ?? [])]
        .filter(diagnostic => diagnostic.pluginId === manifest.id);
    })() : []),
  ];
  if (semanticDiagnostics.length > 0 && loadsContributions) {
    const withdrawn = skipInvalidPluginContributions(manifest, semanticDiagnostics);
    if (withdrawn) {
      skipped.push(...withdrawn.diagnostics);
      candidate = withdrawn.input;
      continue;
    }
  }
  return semanticDiagnostics.length > 0
    ? { ok: false, diagnostics: semanticDiagnostics }
    : { ok: true, manifest, ...(skipped.length ? { diagnostics: skipped } : {}) };
  }
}

/**
 * Plugin ids a manifest's qualified contribution references target, read from the
 * same candidates the set resolver validates. A narrow admission uses it to load the
 * exact reference closure instead of every bundled manifest.
 */
export function readPluginManifestReferencedPluginIdsV2(manifest: ParsedPluginManifestV2): ReadonlySet<string> {
  const pluginIds = new Set<string>();
  const add = (reference: unknown) => {
    if (!reference || typeof reference !== 'object' || Array.isArray(reference)) return;
    const pluginId = (reference as Readonly<{ pluginId?: unknown }>).pluginId;
    if (typeof pluginId === 'string' && pluginId !== manifest.id) pluginIds.add(pluginId);
  };
  for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    for (const value of entry.readEntries(manifest.contributes as Readonly<Record<string, unknown>>)) {
      if (!value || typeof value !== 'object') continue;
      for (const candidate of entry.extractReferences(value as Readonly<Record<string, unknown>>)) add(candidate.reference);
    }
  }
  for (const candidate of readHostAccessReferenceCandidates(manifest)) add(candidate.reference);
  return pluginIds;
}

export function resolvePluginManifestSetReferencesV2(
  manifests: readonly ParsedPluginManifestV2[],
  affectedPluginIds?: ReadonlySet<string>,
  options?: Readonly<{
    /**
     * Declarations whose single-manifest semantics the build publisher already
     * admitted (bundled `admission: 'build'`). Their intra-manifest checks are
     * deterministic in the manifest alone, so only set-level references are
     * resolved for them here; their deferred Action schemas stay unread.
     */
    declarationAdmittedPluginIds?: ReadonlySet<string>;
    unavailablePlugins?: readonly PluginUnavailableSourceDiagnostic[];
  }>,
): PluginManifestSetReferenceResolutionResult {
  const unavailablePlugins = new Map((options?.unavailablePlugins ?? []).map(source => [source.pluginId, source]));
  const index = new Map<string, Map<string, Map<string, Readonly<Record<string, unknown>>>>>();
  for (const manifest of manifests) {
    const families = new Map<string, Map<string, Readonly<Record<string, unknown>>>>();
    for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
      const ids = new Map<string, Readonly<Record<string, unknown>>>();
      for (const value of entry.readEntries(manifest.contributes as Readonly<Record<string, unknown>>)) {
        if (!value || typeof value !== 'object' || entry.identityField === null) continue;
        const id = (value as Readonly<Record<string, unknown>>)[entry.identityField];
        if (typeof id === 'string') ids.set(id, value as Readonly<Record<string, unknown>>);
      }
      families.set(entry.manifestKey, ids);
    }
    index.set(manifest.id, families);
  }

  const affectedManifests = (affectedPluginIds ? manifests.filter(manifest => affectedPluginIds.has(manifest.id)) : manifests)
    .filter(manifest => options?.declarationAdmittedPluginIds?.has(manifest.id) !== true);
  const diagnostics: (PluginManifestIngestionDiagnostic & Readonly<{ pluginId: string }>)[] = affectedManifests.flatMap(
    manifest => [
      ...readOpenableContentViewerDestinationDiagnostics(manifest),
      ...readAgentInlineSurfaceDiagnostics(manifest),
      ...readEventAutomationSetupActionDiagnostics(manifest),
      ...readEventAutomationHistoryGapResetActionDiagnostics(manifest),
    ].map(diagnostic => ({ ...diagnostic, pluginId: manifest.id })),
  );
  const unavailableReferences: PluginManifestSetReferenceDiagnostic[] = [];
  for (const manifest of manifests) {
    for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
      entry.readEntries(manifest.contributes as Readonly<Record<string, unknown>>).forEach((value, contributionIndex) => {
        if (!value || typeof value !== 'object') return;
        for (const candidate of entry.extractReferences(value as Readonly<Record<string, unknown>>)) {
          if (!candidate.reference || typeof candidate.reference !== 'object' || Array.isArray(candidate.reference)) continue;
          const reference = candidate.reference as Readonly<{ pluginId?: unknown; localId?: unknown }>;
          if (typeof reference.pluginId !== 'string' || typeof reference.localId !== 'string') continue;
          const targetPluginId = reference.pluginId;
          const targetLocalId = reference.localId;
          if (affectedPluginIds && !affectedPluginIds.has(manifest.id) && !affectedPluginIds.has(targetPluginId)) continue;
          if (candidate.allowQualifiedCrossPlugin === false && targetPluginId !== manifest.id) {
            diagnostics.push({
              pluginId: manifest.id,
              code: 'plugin_manifest_dangling_reference',
              path: ['contributes', ...entry.manifestKey.split('.'), contributionIndex, ...candidate.path],
              message: 'This declarative Action reference must use a same-plugin local id string.',
            });
            continue;
          }
          const targetFamilyIndex = index.get(targetPluginId);
          const targetFamilies = candidate.targetFamilies ?? [candidate.targetFamily];
          if (!targetFamilyIndex && !unavailablePlugins.has(targetPluginId)) {
            unavailablePlugins.set(targetPluginId, { pluginId: targetPluginId, code: 'plugin_source_missing' });
          }
          const foundInTarget = targetFamilies.some((targetFamily) => (
            targetFamilyIndex?.get(targetFamily)?.has(targetLocalId) === true
              && (candidate.revision === undefined || targetFamilyIndex?.get(targetFamily)?.get(targetLocalId)?.revision === candidate.revision)
          ));
          if (foundInTarget) continue;
          const foundElsewhere = targetFamilyIndex
            ? [...targetFamilyIndex.values()].some((ids) => ids.has(targetLocalId))
            : false;
          const reason = foundElsewhere && !targetFamilies.some(family => targetFamilyIndex?.get(family)?.has(targetLocalId))
            ? 'plugin_manifest_wrong_family_reference' as const : 'plugin_manifest_dangling_reference' as const;
          const contributionId = entry.identityField ? (value as Readonly<Record<string, unknown>>)[entry.identityField] : undefined;
          (candidate.optionalEntryPath ? unavailableReferences : diagnostics).push({
            pluginId: manifest.id,
            code: candidate.optionalEntryPath ? 'plugin_optional_reference_unavailable' : reason,
            ...(candidate.optionalEntryPath ? { reason, ...(typeof contributionId === 'string' ? { contributionId } : {}) } : {}),
            ...(!targetFamilyIndex ? { unavailableSource: unavailablePlugins.get(targetPluginId)! } : {}),
            path: ['contributes', ...entry.manifestKey.split('.'), contributionIndex, ...candidate.path],
            message: `${manifest.id} references missing ${targetFamilies.join(' or ')} contribution ${targetPluginId}/${targetLocalId}.`,
          });
        }
      });
    }
    for (const candidate of readHostAccessReferenceCandidates(manifest)) {
      if (!candidate.reference || typeof candidate.reference !== 'object' || Array.isArray(candidate.reference)) continue;
      const reference = candidate.reference as Readonly<{ pluginId?: unknown; localId?: unknown }>;
      if (typeof reference.pluginId !== 'string' || typeof reference.localId !== 'string') continue;
      const targetPluginId = reference.pluginId;
      const targetLocalId = reference.localId;
      if (affectedPluginIds && !affectedPluginIds.has(manifest.id) && !affectedPluginIds.has(targetPluginId)) continue;
      const targetFamilies = index.get(targetPluginId);
      const foundInTarget = targetFamilies?.get(candidate.targetFamily)?.has(targetLocalId) === true;
      if (foundInTarget) continue;
      const foundElsewhere = targetFamilies
        ? [...targetFamilies.values()].some((ids) => ids.has(targetLocalId))
        : false;
      diagnostics.push({
        pluginId: manifest.id,
        code: foundElsewhere ? 'plugin_manifest_wrong_family_reference' : 'plugin_manifest_dangling_reference',
        path: candidate.path,
        message: `${manifest.id} references missing ${candidate.targetFamily} contribution ${targetPluginId}/${targetLocalId}.`,
      });
    }
  }
  const optional = {
    ...(unavailableReferences.length ? { unavailableReferences } : {}),
    ...(unavailablePlugins.size ? { unavailablePlugins: [...unavailablePlugins.values()] } : {}),
  };
  return diagnostics.length > 0 ? { ok: false, diagnostics, ...optional } : { ok: true, ...optional };
}

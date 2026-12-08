import { PLUGIN_CONTRIBUTION_CATALOG_V2 } from '../contributions/catalog.js';
import type { PluginManifestIngestionDiagnostic } from './ingest.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginIdSchema } from '../pluginId.js';

type Path = readonly (string | number)[];

/** Normalizes predecessor families at the stored manifest boundary only. */
export function normalizeStoredPluginContributionFamilies(input: unknown): unknown {
  const contributes = readAtPath(input, ['contributes']);
  if (!contributes || typeof contributes !== 'object' || Array.isArray(contributes)) return input;
  // Stored Account records and installed packages predating the Action-owned
  // tool/CLI cut carry empty defaults. Remove this compatibility arm once every
  // stored/installed manifest is rewritten or the minimum supported host advances.
  // Nonempty/malformed families still use ordinary reported contribution withdrawal.
  let admitted = input;
  const legacyVoicePacks = readAtPath(contributes, ['voiceModelPacks']);
  if (Array.isArray(legacyVoicePacks) && !Object.hasOwn(contributes, 'modelPacks')) {
    const current = { ...contributes, modelPacks: legacyVoicePacks };
    Reflect.deleteProperty(current, 'voiceModelPacks');
    admitted = { ...input as object, contributes: current };
  }
  for (const family of ['tools', 'commands', 'voiceModelPacks']) {
    const value = readAtPath(contributes, [family]);
    if (Array.isArray(value) && value.length === 0) admitted = withoutAtPath(admitted, ['contributes', family]);
  }
  return admitted;
}

/** Copy only withdrawn declarations' ancestors; opaque admitted schema leaves stay intact. */
function withoutAtPath(input: unknown, path: Path): unknown {
  const [key, ...rest] = path;
  if (key === undefined || input === null || typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    const copy = [...input];
    if (typeof key !== 'number') return copy;
    if (rest.length === 0) copy.splice(key, 1);
    else copy[key] = withoutAtPath(copy[key], rest);
    return copy;
  }
  const copy = { ...input };
  if (rest.length === 0) Reflect.deleteProperty(copy, key);
  else Reflect.set(copy, key, withoutAtPath(Reflect.get(copy, key), rest));
  return copy;
}

function readAtPath(root: unknown, path: Path): unknown {
  let value = root;
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = Reflect.get(value, key);
  }
  return value;
}

/** Return the whole declaration, never an unknown field that might restrict it. */
function contributionPath(path: Path): Path | null {
  if (path[0] !== 'contributes' || path.length < 2) return null;
  for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    const family = ['contributes', ...entry.manifestKey.split('.')];
    if (!family.every((key, index) => path[index] === key)) continue;
    return typeof path[family.length] === 'number'
      ? path.slice(0, family.length + 1)
      : family;
  }
  // Unknown families have no registration rights. A malformed known container
  // is withdrawn as a whole; the strict schema supplies its empty defaults.
  let familyDepth = 2;
  for (const entry of PLUGIN_CONTRIBUTION_CATALOG_V2) {
    const container = ['contributes', ...entry.manifestKey.split('.')].slice(0, -1);
    if (container.length < path.length && container.every((key, index) => path[index] === key)) {
      familyDepth = Math.max(familyDepth, container.length + 1);
    }
  }
  return path.slice(0, familyDepth);
}

/** Only the catalog can identify a safely withdrawable optional reference entry. */
function withdrawalPath(input: unknown, diagnostic: PluginManifestIngestionDiagnostic): Path | null {
  const path = diagnostic.path && contributionPath(diagnostic.path);
  if (!path) return null;
  if (diagnostic.code !== 'plugin_manifest_dangling_reference'
    && diagnostic.code !== 'plugin_manifest_wrong_family_reference'
    && diagnostic.code !== 'plugin_optional_reference_unavailable') return path;
  const family = PLUGIN_CONTRIBUTION_CATALOG_V2.find(entry => (
    ['contributes', ...entry.manifestKey.split('.')].every((key, index) => path[index] === key)
  ));
  const value = readAtPath(input, path);
  if (!family || !value || typeof value !== 'object' || Array.isArray(value)) return path;
  const candidate = family.extractReferences(value as Readonly<Record<string, unknown>>).find(candidate => {
    const referencePath = [...path, ...candidate.path];
    return candidate.optionalEntryPath && referencePath.length === diagnostic.path?.length
      && referencePath.every((key, index) => diagnostic.path?.[index] === key);
  });
  return candidate?.optionalEntryPath ? [...path, ...candidate.optionalEntryPath] : path;
}

/**
 * Schema and semantic checks remain at their existing owners; this only
 * withdraws failed declarations without mutating the caller's value.
 * Any plugin-wide diagnostic is fatal, even alongside skippable diagnostics.
 */
export function skipInvalidPluginContributions(
  input: unknown,
  diagnostics: readonly PluginManifestIngestionDiagnostic[],
): Readonly<{ input: unknown; diagnostics: readonly PluginManifestIngestionDiagnostic[] }> | null {
  const removals = new Map<string, Path>();
  for (const diagnostic of diagnostics) {
    const path = withdrawalPath(input, diagnostic);
    if (!path || readAtPath(input, path) === undefined) return null;
    removals.set(JSON.stringify(path), path);
  }
  if (removals.size === 0) return null;
  // Siblings are removed backwards so diagnostic indices cannot shift a later
  // removal onto a healthy declaration. Parent removals subsume children.
  const paths = [...removals.values()].filter(path => ![...removals.values()].some(parent => (
    parent.length < path.length && parent.every((part, index) => path[index] === part)
  ))).sort((left, right) => {
    const leftIndex = left.at(-1);
    const rightIndex = right.at(-1);
    return typeof leftIndex === 'number' && typeof rightIndex === 'number' ? rightIndex - leftIndex : 0;
  });
  const pluginId = PluginIdSchema.safeParse(readAtPath(input, ['id']));
  const skipped = paths.map(path => {
    const family = PLUGIN_CONTRIBUTION_CATALOG_V2.find(entry => (
      ['contributes', ...entry.manifestKey.split('.')].every((key, index) => path[index] === key)
    ));
    const declarationPath = contributionPath(path);
    const optionalReference = declarationPath !== null && declarationPath.length < path.length;
    const localId = family?.identityField && declarationPath
      ? PluginContributionLocalIdSchema.safeParse(readAtPath(input, [...declarationPath, family.identityField]))
      : undefined;
    const failure = diagnostics.find(diagnostic => path.every((key, index) => diagnostic.path?.[index] === key));
    return {
      code: optionalReference ? 'plugin_optional_reference_unavailable' as const : 'plugin_contribution_skipped' as const,
      path: failure?.path ?? path,
      ...(pluginId.success ? { pluginId: pluginId.data } : {}),
      ...(localId?.success ? { contributionId: localId.data } : {}),
      ...(failure ? { reason: failure.reason ?? failure.code } : {}),
      ...(failure?.unavailableSource ? { unavailableSource: failure.unavailableSource } : {}),
      message: optionalReference
        ? 'Optional connected-account reference is unavailable; the owning contribution remains admitted.'
        : 'Contribution skipped because its declaration is unknown, invalid, or references an unavailable contribution.',
    };
  });
  return { input: paths.reduce(withoutAtPath, input), diagnostics: skipped };
}

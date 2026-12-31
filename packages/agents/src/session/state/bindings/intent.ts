import type {
  AcpConfigOptionIntentV1,
  AcpConfigOptionOverridesV1,
  AcpSessionModeIntentV1,
  ModelOverrideV1,
  SessionModelSelectionIntentReadCompatV1,
  SessionModelSelectionIntentV1,
  PermissionModeIntentV1,
  SessionMetadata,
} from '@happier-dev/protocol';
import { projectSessionModelSelectionIntentToLegacyModelOverrideV1, readSessionModelSelectionIntentSourceV1, SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/schemas';
import { AcpConfigOptionOverridesV1Schema, AcpSessionModeOverrideV1Schema, ModelOverrideV1Schema } from '@happier-dev/protocol/sessions/metadata/overrides';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { MODEL_BOUND_SESSION_CONFIG_OPTION_CATEGORY } from '@happier-dev/protocol/models/descriptor';
import { readSessionModelCatalogV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { parsePermissionIntentAlias } from '../../../permissions/index.js';
import { resolveAgentIdFromSessionMetadata } from '../../../resolveAgentIdFromSessionMetadata.js';
import { resolveSessionModeKind, resolveSessionPlanModeId } from '../../../sessionModes.js';
import { resolveTimestampedFieldUpdate, type TimestampedFieldStaleBehavior } from '../../timestamps/resolveTimestampedFieldUpdate.js';
import { readAcpSessionModeIntentFromMetadata } from './sessionModeIntent.js';
export { readAcpSessionModeIntentFromMetadata };
import type { SessionStateBinding } from './_types.js';
import {
  LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY,
  MODEL_OVERRIDE_KEY,
  MODEL_SELECTION_INTENT_KEY,
  PERMISSION_MODE_KEY,
  PERMISSION_MODE_UPDATED_AT_KEY,
  SESSION_CONFIG_OPTION_OVERRIDES_KEY,
  SESSION_MODE_OVERRIDE_KEY,
  getIntentMetadataKeysForAlias,
} from './metadataKeys.js';

type MetadataRecord = Record<string, unknown>;

function asRecord(value: unknown): MetadataRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as MetadataRecord;
}

function asFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function readStringOverrideIntentFromMetadata(params: Readonly<{
  metadata: MetadataRecord;
  overrideKey: string;
  valueKey: string;
}>): { value: string | null; updatedAt: number } | null {
  if (params.valueKey !== 'modelId' && params.valueKey !== 'modeId') return null;
  const parsed = params.valueKey === 'modelId'
    ? ModelOverrideV1Schema.safeParse(params.metadata[params.overrideKey])
    : AcpSessionModeOverrideV1Schema.safeParse(params.metadata[params.overrideKey]);
  if (!parsed.success) return null;

  const value = parsed.data[params.valueKey];
  return {
    value: typeof value === 'string' && value.trim() ? value.trim() : null,
    updatedAt: asFiniteNumber(parsed.data.updatedAt),
  };
}

/**
 * Reads persisted model intent through the Protocol precedence owner.
 *
 * This binding must not re-decide canonical-vs-legacy precedence: two
 * implementations of that rule assign different meaning to one stored payload
 * (a Provider-bound canonical selection losing to a newer providerless
 * override, for instance). A canonical carrier that is present but malformed
 * resolves to `null` rather than to the legacy override, so corrupted state
 * fails closed instead of silently applying a different model.
 */
export function readModelIntentFromMetadata(metadata: SessionMetadata): SessionModelSelectionIntentReadCompatV1 | null {
  const record = metadata as MetadataRecord;
  const source = readSessionModelSelectionIntentSourceV1({
    canonical: record[MODEL_SELECTION_INTENT_KEY],
    legacy: record[MODEL_OVERRIDE_KEY],
  });
  return source.status === 'canonical' || source.status === 'legacy' ? source.intent : null;
}

/** Return the timestamp and value from the same model intent carrier. */
function readModelIntentFrontier(metadata: SessionMetadata) {
  const current = readModelIntentFromMetadata(metadata);
  const v2 = SessionModelSelectionV2Schema.safeParse((metadata as MetadataRecord).modelSelectionIntentV2);
  if (v2.success && (!current || v2.data.updatedAt >= current.updatedAt)) {
    return { value: v2.data.ref, updatedAt: v2.data.updatedAt };
  }
  if (!current) return null;
  const value = 'selection' in current
    ? current.selection
    : current.modelId === null ? null : { legacyModelId: current.modelId };
  return { value, updatedAt: current.updatedAt };
}

export function readModelIntentUpdatedAtFromMetadata(metadata: SessionMetadata): number {
  return readModelIntentFrontier(metadata)?.updatedAt ?? 0;
}

export function writeModelIntentToMetadata(
  metadata: SessionMetadata,
  update: SessionModelSelectionIntentV1,
): SessionMetadata {
  const candidate = SessionModelSelectionIntentV1Schema.parse(update);
  const current = readModelIntentFrontier(metadata);
  const result = resolveTimestampedFieldUpdate({
    current,
    candidate: { value: candidate.selection, updatedAt: candidate.updatedAt },
    staleBehavior: 'bump-if-value-changed',
    isEqual: (left, right) => JSON.stringify(left) === JSON.stringify(right),
  });
  if (!result.accepted) return metadata;
  const nextIntent = {
    v: 1 as const,
    updatedAt: result.updatedAt,
    selection: candidate.selection,
  };
  const nextMetadata: MetadataRecord = {
    ...(metadata as MetadataRecord),
    [MODEL_SELECTION_INTENT_KEY]: nextIntent,
  };
  delete nextMetadata.modelSelectionIntentV2;
  const legacyProjection = projectSessionModelSelectionIntentToLegacyModelOverrideV1(nextIntent);
  if (legacyProjection) {
    nextMetadata[MODEL_OVERRIDE_KEY] = legacyProjection;
  } else {
    delete nextMetadata[MODEL_OVERRIDE_KEY];
  }
  return JSON.stringify(current?.value ?? null) === JSON.stringify(candidate.selection)
    ? nextMetadata as SessionMetadata
    : resetModelBoundConfigOptionIntents(nextMetadata as SessionMetadata, result.updatedAt);
}

/** Settle choices from the old model in the same write as the new model intent. */
export function resetModelBoundConfigOptionIntents(metadata: SessionMetadata, modelUpdatedAt: number): SessionMetadata {
  const root = readAcpConfigOptionOverridesFromMetadata(metadata);
  if (!root || !Object.values(root.overrides).some(entry => entry.value !== null && entry.updatedAt < modelUpdatedAt)) return metadata;
  const catalog = readSessionModelCatalogV1(metadata);
  if (!catalog) return metadata;

  const models = catalog.currentModel ? [catalog.currentModel, ...catalog.availableModels] : catalog.availableModels;
  const optionIds = new Set(models.flatMap(model => (model.modelOptions ?? [])
    .filter(option => option.category === MODEL_BOUND_SESSION_CONFIG_OPTION_CATEGORY)
    .map(option => option.id)));
  let next = metadata;
  for (const configId of optionIds) {
    const entry = root.overrides[configId];
    if (entry && entry.value !== null && entry.updatedAt < modelUpdatedAt) {
      next = writeAcpConfigOptionIntentToMetadata(next, { configId, value: null, updatedAt: modelUpdatedAt });
    }
  }
  return next;
}

export function readPermissionModeIntentFromMetadata(
  metadata: SessionMetadata,
): PermissionModeIntentV1 | null {
  const rawMode = asTrimmedString((metadata as MetadataRecord)[PERMISSION_MODE_KEY]);
  if (!rawMode) return null;
  const permissionMode = parsePermissionIntentAlias(rawMode);
  if (!permissionMode) return null;
  return {
    v: 1,
    permissionMode,
    updatedAt: asFiniteNumber((metadata as MetadataRecord)[PERMISSION_MODE_UPDATED_AT_KEY]),
  };
}

export function writePermissionModeIntentToMetadata(
  metadata: SessionMetadata,
  update: Readonly<{ permissionMode: string; updatedAt: number | null }>,
): SessionMetadata {
  const permissionMode = parsePermissionIntentAlias(update.permissionMode);
  if (!permissionMode) return metadata;
  if (update.updatedAt === null) {
    const nextMetadata: MetadataRecord = { ...(metadata as MetadataRecord), [PERMISSION_MODE_KEY]: permissionMode };
    delete nextMetadata[PERMISSION_MODE_UPDATED_AT_KEY];
    return nextMetadata as SessionMetadata;
  }

  const current = readPermissionModeIntentFromMetadata(metadata);
  const result = resolveTimestampedFieldUpdate({
    current: current
      ? { value: current.permissionMode, updatedAt: current.updatedAt }
      : null,
    candidate: {
      value: permissionMode,
      updatedAt: asFiniteNumber(update.updatedAt),
    },
    staleBehavior: 'drop',
  });
  if (!result.accepted) return metadata;

  return {
    ...(metadata as MetadataRecord),
    [PERMISSION_MODE_KEY]: result.value,
    [PERMISSION_MODE_UPDATED_AT_KEY]: result.updatedAt,
  } as SessionMetadata;
}

/** Plan remembers the "Ask first" it replaces, whoever chose Plan, so that Start does not give more than before. */
function readModeReplacedByPlan(metadata: SessionMetadata, modeId: string | null): string | undefined {
  if (!modeId || resolveSessionModeKind(metadata) !== 'ask-first') return undefined;
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  return agentId && modeId === resolveSessionPlanModeId(agentId)
    ? readAcpSessionModeIntentFromMetadata(metadata)?.modeId ?? undefined
    : undefined;
}

export function writeAcpSessionModeIntentToMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  update: Readonly<{ modeId: string | null; updatedAt: number; resumeModeId?: string }>,
  staleBehavior?: TimestampedFieldStaleBehavior,
): TMetadata {
  const current = readAcpSessionModeIntentFromMetadata(metadata);
  const modeId = asTrimmedString(update.modeId) || null;
  const result = resolveTimestampedFieldUpdate({
    current: current ? { value: current.modeId ?? '__cleared__', updatedAt: current.updatedAt } : null,
    candidate: { value: modeId ?? '__cleared__', updatedAt: asFiniteNumber(update.updatedAt) },
    staleBehavior: staleBehavior ?? 'bump-if-value-changed',
  });
  if (!result.accepted) return metadata;

  // Another Mode ends it; the same Mode written again keeps it.
  const resumeModeId = update.resumeModeId
    ?? (current?.modeId === modeId ? current.resumeModeId : readModeReplacedByPlan(metadata, modeId));
  const nextOverride = { v: 1, modeId, updatedAt: result.updatedAt, ...(modeId && resumeModeId ? { resumeModeId } : {}) };
  const nextMetadata: MetadataRecord = { ...metadata };
  for (const key of getIntentMetadataKeysForAlias(SESSION_MODE_OVERRIDE_KEY)) {
    nextMetadata[key] = nextOverride;
  }
  return nextMetadata as TMetadata;
}

export function readAcpConfigOptionOverridesFromMetadata(metadata: SessionMetadata): AcpConfigOptionOverridesV1 | null {
  const record = metadata as MetadataRecord;
  const parsedRoots = [
    AcpConfigOptionOverridesV1Schema.safeParse(record[SESSION_CONFIG_OPTION_OVERRIDES_KEY]),
    AcpConfigOptionOverridesV1Schema.safeParse(record[LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY]),
  ].filter((parsed): parsed is { success: true; data: AcpConfigOptionOverridesV1 } => parsed.success);
  if (parsedRoots.length === 0) return null;

  const overrides: Record<string, { updatedAt: number; value: string | number | boolean | null }> = {};
  let rootUpdatedAt = 0;
  for (const parsed of parsedRoots) {
    rootUpdatedAt = Math.max(rootUpdatedAt, asFiniteNumber(parsed.data.updatedAt));
    for (const [configId, entry] of Object.entries(parsed.data.overrides)) {
      const normalizedConfigId = readNonBlankOpaqueIdentifier(configId);
      if (!normalizedConfigId) continue;
      const current = overrides[normalizedConfigId];
      const updatedAt = asFiniteNumber(entry.updatedAt);
      if (current && updatedAt <= asFiniteNumber(current.updatedAt)) continue;
      overrides[normalizedConfigId] = {
        updatedAt,
        value: entry.value,
      };
      rootUpdatedAt = Math.max(rootUpdatedAt, updatedAt);
    }
  }

  return {
    v: 1,
    updatedAt: rootUpdatedAt,
    overrides,
  };
}

export function readAcpConfigOptionIntentFromMetadata(
  metadata: SessionMetadata,
  configId: string,
): AcpConfigOptionIntentV1 | null {
  const normalizedConfigId = readNonBlankOpaqueIdentifier(configId);
  if (!normalizedConfigId) return null;
  const root = readAcpConfigOptionOverridesFromMetadata(metadata);
  const entry = root?.overrides[normalizedConfigId];
  return entry
    ? {
      v: 1,
      configId: normalizedConfigId,
      value: entry.value,
      updatedAt: asFiniteNumber(entry.updatedAt),
    }
    : null;
}

export function readLatestAcpConfigOptionIntentFromMetadata(
  metadata: SessionMetadata,
): AcpConfigOptionIntentV1 | null {
  const root = readAcpConfigOptionOverridesFromMetadata(metadata);
  if (!root) return null;

  let latest: AcpConfigOptionIntentV1 | null = null;
  for (const [configId, entry] of Object.entries(root.overrides)) {
    const normalizedConfigId = readNonBlankOpaqueIdentifier(configId);
    if (!normalizedConfigId) continue;
    const updatedAt = asFiniteNumber(entry.updatedAt);
    if (latest && updatedAt < latest.updatedAt) continue;
    if (latest && updatedAt === latest.updatedAt && normalizedConfigId >= latest.configId) continue;
    latest = {
      v: 1,
      configId: normalizedConfigId,
      value: entry.value,
      updatedAt,
    };
  }
  return latest;
}

export function writeAcpConfigOptionIntentToMetadata(
  metadata: SessionMetadata,
  update: Readonly<{ configId: string; value: string | number | boolean | null; updatedAt: number }>,
): SessionMetadata {
  const configId = readNonBlankOpaqueIdentifier(update.configId);
  if (!configId) return metadata;
  const value = update.value;

  const root = readAcpConfigOptionOverridesFromMetadata(metadata);
  const currentEntry = root?.overrides[configId];
  const result = resolveTimestampedFieldUpdate({
    current: currentEntry
      ? { value: currentEntry.value, updatedAt: asFiniteNumber(currentEntry.updatedAt) }
      : null,
    candidate: {
      value,
      updatedAt: asFiniteNumber(update.updatedAt),
    },
    staleBehavior: 'drop',
    isEqual: (left, right) => JSON.stringify(left) === JSON.stringify(right),
  });
  if (!result.accepted) return metadata;

  const nextOverrides = { ...(root?.overrides ?? {}) };
  nextOverrides[configId] = {
    updatedAt: result.updatedAt,
    value: result.value,
  };
  const nextRoot = {
    v: 1,
    updatedAt: Math.max(root?.updatedAt ?? 0, result.updatedAt),
    overrides: nextOverrides,
  };

  const nextMetadata: MetadataRecord = { ...(metadata as MetadataRecord) };
  for (const key of getIntentMetadataKeysForAlias(SESSION_CONFIG_OPTION_OVERRIDES_KEY)) {
    nextMetadata[key] = nextRoot;
  }
  return nextMetadata as SessionMetadata;
}

/** Retire one settled intent without deleting a newer edit or reviving an older alias. */
export function clearMatchingAcpConfigOptionIntentFromMetadata(
  metadata: SessionMetadata,
  expected: Readonly<{ configId: string; value: string | number | boolean | null; updatedAt: number }>,
): SessionMetadata {
  const root = readAcpConfigOptionOverridesFromMetadata(metadata);
  const current = root?.overrides[expected.configId];
  if (!root || !current || current.updatedAt !== expected.updatedAt || !Object.is(current.value, expected.value)) return metadata;
  const overrides = { ...root.overrides };
  delete overrides[expected.configId];
  const nextRoot = { v: 1, updatedAt: root.updatedAt, overrides };
  const nextMetadata: MetadataRecord = { ...(metadata as MetadataRecord) };
  for (const key of getIntentMetadataKeysForAlias(SESSION_CONFIG_OPTION_OVERRIDES_KEY)) nextMetadata[key] = nextRoot;
  return nextMetadata as SessionMetadata;
}

export const modelIntentBinding: SessionStateBinding<'intent.model'> = {
  read: (metadata) => {
    const value = readModelIntentFromMetadata(metadata);
    return { value, updatedAt: value?.updatedAt ?? null };
  },
  write: (metadata, update) => writeModelIntentToMetadata(metadata, {
    v: 1,
    selection: update.value.selection,
    updatedAt: update.updatedAt ?? update.value.updatedAt,
  }),
};

export const permissionModeIntentBinding = {
  read: (metadata) => {
    const value = readPermissionModeIntentFromMetadata(metadata);
    return { value, updatedAt: value?.updatedAt ?? null };
  },
  write: (metadata, update) => writePermissionModeIntentToMetadata(metadata, {
    permissionMode: update.value.permissionMode,
    updatedAt: update.updatedAt ?? update.value.updatedAt,
  }),
} satisfies SessionStateBinding<'intent.permissionMode'>;

export const acpSessionModeIntentBinding = {
  read: (metadata) => {
    const value = readAcpSessionModeIntentFromMetadata(metadata);
    return { value, updatedAt: value?.updatedAt ?? null };
  },
  // An explicit choice can renew an existing Mode, including from a device with an older clock.
  write: (metadata, update) => writeAcpSessionModeIntentToMetadata(metadata, {
    modeId: update.value.modeId,
    updatedAt: update.updatedAt ?? update.value.updatedAt,
  }, 'bump'),
} satisfies SessionStateBinding<'intent.acpSessionMode'>;

export const acpConfigOptionIntentBinding = {
  read: (metadata) => {
    const value = readLatestAcpConfigOptionIntentFromMetadata(metadata);
    return { value, updatedAt: value?.updatedAt ?? null };
  },
  write: (metadata, update) => writeAcpConfigOptionIntentToMetadata(metadata, {
    configId: update.value.configId,
    value: update.value.value,
    updatedAt: update.updatedAt ?? update.value.updatedAt,
  }),
} satisfies SessionStateBinding<'intent.acpConfigOption'>;

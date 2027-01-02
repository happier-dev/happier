import { isDeepStrictEqual } from 'node:util';
import type { AgentSessionModelOption, AgentSessionModesSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';

import {
  projectSessionModesV1Compatibility,
  type SessionOwnerCompatibilityViewV1,
  type SessionOwnerModeCatalogV2,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

/** Project observed inventory and accepted current facts; desired mode overrides are not evidence. */
export function projectSessionRuntimeModes(params: Readonly<{
  agentId: string;
  snapshot: AgentSessionModesSnapshot;
  previous?: SessionOwnerModeCatalogV2 | null;
}>): SessionOwnerModeCatalogV2 | null {
  const previous = params.previous?.agentId === params.agentId ? params.previous : null;
  if (params.snapshot.modes === null && !params.snapshot.currentModeId) return previous;
  const currentModeId = (params.snapshot.currentModeId || previous?.currentModeId) ?? null;
  const modes = params.snapshot.modes ?? previous?.availableModes;
  if (!modes) return null;
  if (previous?.currentModeId === currentModeId && isDeepStrictEqual(previous.availableModes, modes)) return previous;
  return {
    v: 2,
    agentId: params.agentId,
    updatedAt: params.snapshot.observedAt ?? previous?.updatedAt ?? 0,
    currentModeId,
    availableModes: [...modes],
  };
}

type SessionControlMetadataPatch = Pick<SessionOwnerCompatibilityViewV1,
  'sessionModesV1' | 'sessionModesV2' | 'acpSessionModesV1' | 'sessionModelsV1' | 'sessionConfigOptionsV1'>;

export function projectSessionRuntimeConfigOptions(
  agentId: string,
  snapshot: Readonly<{ configOptions: readonly AgentSessionModelOption[]; modelConfigOptionId?: string }>,
  updatedAt: number,
): NonNullable<SessionControlMetadataPatch['sessionConfigOptionsV1']> {
  const { configOptions, modelConfigOptionId } = snapshot;
  return {
    v: 1, agentId, updatedAt,
    ...(modelConfigOptionId === undefined ? {} : { modelConfigOptionId }),
    configOptions: configOptions.map(({ options, groups, overridesWhenOn, ...option }) => ({ ...option,
      ...(overridesWhenOn === undefined ? {} : { overridesWhenOn: { ...overridesWhenOn, optionIds: [...overridesWhenOn.optionIds] } }),
      ...(options === undefined ? {} : { options: [...options] }),
      ...(groups === undefined ? {} : { groups: groups.map(group => ({ ...group, options: [...group.options] })) }),
    })),
  };
}

export type SessionControlMetadataProjection = Readonly<{
  sessionModesState?: SessionControlMetadataPatch['sessionModesV1'] | null;
  sessionModesStateV2?: SessionOwnerModeCatalogV2 | null;
  sessionModelsState?: SessionControlMetadataPatch['sessionModelsV1'] | null;
  sessionConfigOptionsState?: SessionControlMetadataPatch['sessionConfigOptionsV1'] | null;
}>;

export async function publishSessionControlsMetadataBestEffort(params: SessionControlMetadataProjection & Readonly<{
  session: Readonly<{
    ensureMetadataSnapshot?: (opts: Readonly<{ timeoutMs: number }>) => Promise<unknown> | unknown;
    updateMetadata: (patch: SessionControlMetadataPatch) => Promise<void> | void;
  }>;
  metadataSnapshot?: object | null;
  timeoutMs?: number;
}>): Promise<void> {
  if (!params.sessionModesState && !params.sessionModesStateV2 && !params.sessionModelsState && !params.sessionConfigOptionsState) {
    return;
  }

  const hasMetadataSnapshotCapability = typeof params.session.ensureMetadataSnapshot === 'function';
  const snapshot = params.metadataSnapshot
    ?? (hasMetadataSnapshotCapability
      ? await Promise.resolve(params.session.ensureMetadataSnapshot({
        timeoutMs: params.timeoutMs ?? 60_000,
      })).catch(() => null)
      : null);
  if (!snapshot && hasMetadataSnapshotCapability) return;
  await params.session.updateMetadata(projectSessionControlsMetadata(params));
}

export function projectSessionControlsMetadata(params: SessionControlMetadataProjection): SessionControlMetadataPatch {
  const modes = params.sessionModesStateV2 ?? (params.sessionModesState ? { ...params.sessionModesState, v: 2 as const } : null);

  return {
    ...(modes ? {
      sessionModesV2: modes,
      sessionModesV1: projectSessionModesV1Compatibility(modes),
      acpSessionModesV1: undefined,
    } : {}),
    ...(params.sessionModelsState
      ? {
          sessionModelsV1: params.sessionModelsState,
        }
      : {}),
    ...(params.sessionConfigOptionsState
      ? {
          sessionConfigOptionsV1: params.sessionConfigOptionsState,
        }
      : {}),
  };
}

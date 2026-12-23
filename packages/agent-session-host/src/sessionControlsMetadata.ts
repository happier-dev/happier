import {
  projectSessionModesV1Compatibility,
  type SessionOwnerCompatibilityViewV1,
  type SessionOwnerModeCatalogV2,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

type SessionControlMetadataPatch = Pick<SessionOwnerCompatibilityViewV1,
  'sessionModesV1' | 'sessionModesV2' | 'acpSessionModesV1' | 'sessionModelsV1' | 'sessionConfigOptionsV1'>;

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

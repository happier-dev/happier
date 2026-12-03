import type { Metadata, PermissionMode } from '@/api/types';

import { readPermissionModeAdmissionFromMetadataSnapshot } from './modeFromMetadata';
import type { SessionPermissionModeRefusal } from './modeCanonical';
import { resolveStartupPermissionModeFromSession } from './startupSeed';

export type PermissionModeSeedSession = {
  getMetadataSnapshot: () => Metadata | null;
  fetchLatestUserPermissionIntentFromTranscript: (
    opts?: { take?: number },
  ) => Promise<{ intent: PermissionMode; updatedAt: number } | null>;
};

export function readPermissionModeUpdatedAtFromMetadataSnapshot(metadata: Metadata | null | undefined): number {
  return typeof metadata?.permissionModeUpdatedAt === 'number' ? metadata.permissionModeUpdatedAt : 0;
}

export async function applyStartupPermissionModeSeed(opts: {
  explicitPermissionMode: unknown;
  session: PermissionModeSeedSession;
  sessionKind?: 'fresh' | 'attach' | 'resume';
  currentPermissionModeUpdatedAt: number;
  take?: number;
  apply: (next: { mode: PermissionMode; updatedAt: number }) => void;
}): Promise<number> {
  if (typeof opts.explicitPermissionMode === 'string') {
    return opts.currentPermissionModeUpdatedAt;
  }

  const seeded = await resolveStartupPermissionModeFromSession({
    session: opts.session,
    sessionKind: opts.sessionKind,
    take: opts.take,
  });

  // A copied timestamp does not prove that the new process applied its saved mode.
  // Initialization adopts an equal-age seed; subsequent metadata sync remains strictly newer.
  if (!seeded || seeded.updatedAt < opts.currentPermissionModeUpdatedAt) {
    return opts.currentPermissionModeUpdatedAt;
  }

  opts.apply({ mode: seeded.mode, updatedAt: seeded.updatedAt });
  return seeded.updatedAt;
}

export function applyPermissionIntentFromMetadataIfNewer(opts: {
  metadata: Metadata | null | undefined;
  currentPermissionModeUpdatedAt: number;
  apply: (next: { intent: PermissionMode; updatedAt: number }) => void;
  refuse?: (refusal: SessionPermissionModeRefusal) => void;
}): number {
  const resolved = readPermissionModeAdmissionFromMetadataSnapshot({
    metadata: opts.metadata,
    afterUpdatedAt: opts.currentPermissionModeUpdatedAt,
  });
  if (!resolved) return opts.currentPermissionModeUpdatedAt;

  if (resolved.ok) opts.apply({ intent: resolved.mode, updatedAt: resolved.updatedAt });
  else opts.refuse?.(resolved);
  return resolved.updatedAt;
}

export async function initializePermissionModeStateSync(opts: {
  explicitPermissionMode: unknown;
  session: PermissionModeSeedSession;
  currentPermissionModeUpdatedAt: number;
  take?: number;
  applyMode: (next: { mode: PermissionMode; updatedAt: number }) => void;
  refuseMode?: (refusal: SessionPermissionModeRefusal) => void;
}): Promise<{
  permissionModeUpdatedAt: number;
  syncFromMetadata: (metadata: Metadata | null | undefined) => number;
}> {
  let permissionModeUpdatedAt = await applyStartupPermissionModeSeed({
    explicitPermissionMode: opts.explicitPermissionMode,
    session: opts.session,
    currentPermissionModeUpdatedAt: opts.currentPermissionModeUpdatedAt,
    take: opts.take,
    apply: ({ mode, updatedAt }) => {
      opts.applyMode({ mode, updatedAt });
    },
  });

  const syncFromMetadata = (metadata: Metadata | null | undefined): number => {
    permissionModeUpdatedAt = applyPermissionIntentFromMetadataIfNewer({
      metadata,
      currentPermissionModeUpdatedAt: permissionModeUpdatedAt,
      apply: ({ intent, updatedAt }) => {
        opts.applyMode({ mode: intent, updatedAt });
      },
      refuse: opts.refuseMode,
    });
    return permissionModeUpdatedAt;
  };

  return {
    permissionModeUpdatedAt,
    syncFromMetadata,
  };
}

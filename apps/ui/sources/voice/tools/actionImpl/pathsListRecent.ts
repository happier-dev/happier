import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { readDisplayIdentityForSession } from '@/sync/ops/sessionMachineTarget';
import { resolveVoiceActionTargetAddress, useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { getRecentPathsForMachine } from '@/utils/sessions/recentPaths';
import { buildSafeWorkspaceLabel, buildSafeWorkspaceLabels } from '@/utils/worktree/workspaceHandles';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveCanonicalMachineId } from '@/sync/domains/machines/identity/resolveCanonicalMachineId';
import { normalizeNonEmptyString, resolveVoiceMachineLabel } from './shared';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveActiveLocalVoiceAgentBinding } from '@/voice/context/resolveActiveLocalVoiceAgentBinding';

function resolveDefaultMachineId(state: any): string | null {
  const machines = Object.values(state?.machines ?? {}) as Array<{ id: string; replacedByMachineId?: string | null; replacedAt?: unknown }>;
  const voiceTarget = useVoiceTargetStore.getState();
  const targetSessionAddress = resolveVoiceActionTargetAddress({
    scope: voiceTarget.scope,
    binding: resolveActiveLocalVoiceAgentBinding()?.binding,
    primaryActionSessionAddress: voiceTarget.primaryActionSessionAddress,
    lastFocusedSessionAddress: voiceTarget.lastFocusedSessionAddress,
  });
  const candidates = targetSessionAddress ? [targetSessionAddress] : [];

  for (const address of candidates) {
    const ownerMetadata = readVoiceSessionOwnerMetadataFromState(state, address);
    const machineId = readDisplayIdentityForSession({
      sessionId: address.sessionId,
      serverId: address.serverId,
      metadata: ownerMetadata,
      preferProvidedMetadata: true,
    }).machineId || normalizeNonEmptyString(ownerMetadata?.machineId);
    if (machineId) return machineId;
  }

  const recent = state?.authoringMemory?.recentMachinePaths?.[0] ?? null;
  const machineId = normalizeNonEmptyString(recent?.machineId);
  if (machineId) return resolveCanonicalMachineId(machineId, machines)?.machineId ?? machineId;
  return null;
}

export async function listRecentPathsForVoiceTool(params: Readonly<{ machineId?: string; limit?: number }>): Promise<unknown> {
  const voicePrivacy = readVoicePrivacySettings(storage.getState().settings);
  if (!voicePrivacy.shareDeviceInventory) {
    return { ok: false, errorCode: 'privacy_disabled', errorMessage: 'privacy_disabled' };
  }
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (lifetime) {
    await sync.prepareAuthoringMemory(lifetime);
    if (!lifetime.isCurrent()) return { items: [] };
  }
  const state = storage.getState();
  const currentPrivacy = readVoicePrivacySettings(state.settings);
  if (!currentPrivacy.shareDeviceInventory) {
    return { ok: false, errorCode: 'privacy_disabled', errorMessage: 'privacy_disabled' };
  }
  const shareFilePaths = currentPrivacy.shareFilePaths;
  const sessionsById: Record<string, Session> = state?.sessions ?? {};
  const activeServerId = getActiveServerSnapshot().serverId;
  const sessions = Object.values(sessionsById).map((session) => ({
    ...session,
    metadata: readVoiceSessionOwnerMetadataFromState(
      state,
      normalizeSessionAddress(session.serverId ?? activeServerId, session.id) ?? session.id,
    ),
  }));
  const recentMachinePaths = Array.isArray(state?.authoringMemory?.recentMachinePaths)
    ? state.authoringMemory.recentMachinePaths
    : [];

  const targetMachineId = normalizeNonEmptyString(params.machineId) || resolveDefaultMachineId(state) || '';
  if (!targetMachineId) return { items: [] };

  const machinesObj: any = state?.machines ?? {};
  const machine = machinesObj?.[targetMachineId] ?? { id: targetMachineId };
  const machineLabel = resolveVoiceMachineLabel(machine);

  const recentPaths = getRecentPathsForMachine({
    machineId: targetMachineId,
    recentMachinePaths,
    sessions,
    preferProvidedSessionMetadata: true,
  });

  const limit = typeof params.limit === 'number' && Number.isFinite(params.limit) ? Math.max(1, Math.floor(params.limit)) : undefined;
  const limitedRecentPaths = recentPaths.slice(0, limit);
  const safeLabels = shareFilePaths ? null : buildSafeWorkspaceLabels({ machineLabel, paths: limitedRecentPaths });

  const maxUpdatedAtByPath = new Map<string, number>();
  for (const session of sessions) {
    const displayIdentity = readDisplayIdentityForSession({
      sessionId: session.id,
      serverId: session.serverId ?? activeServerId,
      metadata: session.metadata,
      preferProvidedMetadata: true,
    });
    const machineId = displayIdentity.machineId || normalizeNonEmptyString(session.metadata?.machineId);
    if (machineId !== targetMachineId) continue;
    const path = displayIdentity.basePath || normalizeNonEmptyString(session.metadata?.path);
    if (!path) continue;
    const updatedAtRaw = Number(session.updatedAt ?? 0);
    const updatedAt = Number.isFinite(updatedAtRaw) ? Math.floor(updatedAtRaw) : 0;
    maxUpdatedAtByPath.set(path, Math.max(maxUpdatedAtByPath.get(path) ?? 0, updatedAt));
  }

  const items: Array<{ label: string; lastUsedAt: number; machineId?: string; path?: string }> = [];
  for (const path of limitedRecentPaths) {
    const label = shareFilePaths ? path : (safeLabels?.get(path) ?? buildSafeWorkspaceLabel({ machineLabel, path }));
    const lastUsedAt = maxUpdatedAtByPath.get(path) ?? 0;
    items.push({
      label,
      lastUsedAt,
      ...(shareFilePaths ? { machineId: targetMachineId, path } : {}),
    });
  }

  return { items };
}

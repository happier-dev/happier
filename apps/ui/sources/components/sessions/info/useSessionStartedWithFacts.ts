import * as React from 'react';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import type { SessionCreationImmutableRecipeV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { buildSessionStartFacts } from '@/components/sessions/new/startAs/sessionStartFacts';
import type { StartAsFact } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartFolderName } from '@/components/sessions/new/startAs/useStartFolderName';
import { findBundledModelName, resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { getPermissionModeLabel, getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { readSessionOwnerMetadataStartProvenance, type readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';

/**
 * What the Session started with, in the lines the composer showed before Send. Values are the ones recorded at its
 * creation; an older Session or computer that recorded no sources shows the values alone.
 */
export function useSessionStartedWithFacts(params: Readonly<{
  birth: SessionCreationImmutableRecipeV1;
  metadata: ReturnType<typeof readSessionOwnerMetadataView>;
  serverId: string;
  agentId: string | null;
  agentTitle: string | null;
  presetName: string | null;
}>): readonly StartAsFact[] {
  const { birth, metadata, agentId, agentTitle, presetName } = params;
  const { machineId } = birth.execution;
  const machine = useServerScopedMachine(params.serverId, machineId);
  const modelId = birth.modelSelection?.ref.modelId ?? null;
  const provenance = readSessionOwnerMetadataStartProvenance(metadata);
  // Nobody set one: the Agent's own default applied, as the composer said before Send.
  const permission = parsePermissionIntentAlias(birth.requestedPermissionMode) ?? (provenance?.permission === 'none' ? 'default' : null);
  const { directory } = birth.execution;
  const path = directory.kind === 'path' ? directory.path : null;
  const homeDir = metadata?.homeDir;
  const folder = useStartFolderName(params.serverId, React.useMemo(() => path === null ? null : { path, homeDir, machineId }, [homeDir, machineId, path]));
  const facts = buildSessionStartFacts({
    agent: agentTitle,
    model: modelId ? (agentId ? resolveSessionModelLabel(agentId, metadata, modelId) : null) ?? findBundledModelName(modelId) ?? modelId
      : t('agentInput.model.useCliSettings'),
    permission: permission && (agentId ? getPermissionModeLabelForAgentType(agentId, permission) : getPermissionModeLabel(permission)),
    machine: getSessionMachineLabel({ machineId, machine, session: { machineId: metadata?.machineId, host: metadata?.host } }),
    folder,
  }, provenance, presetName);
  return presetName ? [{ id: 'preset', label: t('sessionInfo.aiProfile'), value: presetName }, ...facts] : facts;
}

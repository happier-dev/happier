import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import type { SessionCreationImmutableRecipeV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { buildSessionStartFacts } from '@/components/sessions/new/startAs/sessionStartFacts';
import type { StartAsFact } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { findBundledModelName, resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { getPermissionModeLabel, getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { readSessionOwnerMetadataStartProvenance, type readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';

const NONE: readonly StartAsFact[] = [];

/**
 * What the Session started with, in the lines the composer showed before Send. Values are the ones recorded at its
 * creation; an older Session or computer that recorded no sources shows the values alone.
 */
export function useSessionStartedWithFacts(params: Readonly<{
  /** Nothing is read for the closed disclosure. */
  expanded: boolean;
  birth: SessionCreationImmutableRecipeV1 | null;
  metadata: ReturnType<typeof readSessionOwnerMetadataView>;
  serverId: string;
  agentId: string | null;
  agentTitle: string | null;
  presetName: string | null;
}>): readonly StartAsFact[] {
  const { birth, metadata, agentId, agentTitle, presetName } = params;
  const machineId = params.expanded && birth ? birth.execution.machineId : null;
  const machine = useServerScopedMachine(params.serverId, machineId);
  if (!birth || !machineId) return NONE;
  const modelId = birth.modelSelection?.ref.modelId ?? null;
  const provenance = readSessionOwnerMetadataStartProvenance(metadata);
  // Nobody set one: the Agent's own default applied, as the composer said before Send.
  const permission = parsePermissionIntentAlias(birth.requestedPermissionMode) ?? (provenance?.permission === 'none' ? 'default' : null);
  const { directory } = birth.execution;
  const facts = buildSessionStartFacts({
    agent: agentTitle,
    model: modelId ? (agentId ? resolveSessionModelLabel(agentId, metadata, modelId) : null) ?? findBundledModelName(modelId) ?? modelId
      : t('agentInput.model.useCliSettings'),
    permission: permission && (agentId ? getPermissionModeLabelForAgentType(agentId, permission) : getPermissionModeLabel(permission)),
    machine: getSessionMachineLabel({ machineId, machine, session: { machineId: metadata?.machineId, host: metadata?.host } }),
    folder: directory.kind === 'path' ? formatSessionPath(directory.path, metadata?.homeDir) : t('newSession.folder.noFolder'),
  }, provenance, presetName);
  return presetName ? [{ id: 'preset', label: t('sessionInfo.aiProfile'), value: presetName }, ...facts] : facts;
}

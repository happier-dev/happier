import * as React from 'react';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { SessionCreationImmutableRecipeV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { resolveAgentCatalogProjection, resolveConfiguredAcpAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDaemonMergedProjectionSummary } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import { buildSessionStartFacts } from '@/components/sessions/new/startAs/sessionStartFacts';
import type { StartAsFact } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartFolderName } from '@/components/sessions/new/startAs/useStartFolderName';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { findBundledModelName, resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { readSessionOwnerMetadataStartProvenance, type readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { useAcpCatalogDataForServer } from '@/sync/store/useAcpCatalog';
import { t } from '@/text';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';

import { useSessionStartedAccount } from './useSessionStartedAccount';

/** The copy the start went on in, as it was then. What nobody could read is left out. */
function describeExistingCopy(copy: NonNullable<SessionCreationImmutableRecipeV1['projectFilesOrigin']>['existingCopy']): string | null {
  if (!copy) return null;
  const { localChangeCount, revision } = copy;
  const then = joinHappierFacts(
    localChangeCount === null ? null : localChangeCount === 0 ? t('sessionInfo.existingCopyNoChanges')
      : t('projects.localChanges.filesNotCommitted', { count: localChangeCount }),
    revision && t('settingsPlugins.gitInstall.commit', { commit: formatCodeCommitShortOid(revision) }),
  );
  return joinHappierFacts(t('sessionInfo.existingCopy'), then && t('sessionInfo.existingCopyAtStart', { facts: then }));
}

/**
 * What the Session started with, in the lines the composer showed before Send. Values are the ones recorded at its
 * creation; an older Session or computer that recorded no sources shows the values alone.
 */
export function useSessionStartedWithFacts(params: Readonly<{
  birth: SessionCreationImmutableRecipeV1;
  metadata: ReturnType<typeof readSessionOwnerMetadataView>;
  serverId: string;
  presetName: string | null;
  ownsSession: boolean;
}>): readonly StartAsFact[] {
  const { birth, metadata, serverId, presetName } = params;
  const { machineId } = birth.execution;
  const { identity, definitionId } = birth.agentTarget;
  const agentId = resolveBundledAgentIdFromContributionIdentity(identity) ?? buildQualifiedPluginContributionKey(identity);
  const gate = useLayoutPresentationSignal();
  const projection = useDaemonMergedProjectionSummary({ serverId, machineId, gate, agentId });
  const acpCatalog = useAcpCatalogDataForServer(serverId, undefined, { enabled: definitionId !== undefined });
  const definition = definitionId ? acpCatalog?.definitions.find(candidate => candidate.id === definitionId) : undefined;
  const catalogParams = {
    enabledAgentIds: [],
    mergedBackendProjectionById: projection.inputs?.mergedBackendProjectionById,
    mergedProviderProjectionById: projection.inputs?.mergedProviderProjectionById,
  };
  const agentTitle = definition
    ? resolveConfiguredAcpAgentCatalogProjection(definition, catalogParams).title
    : definitionId ?? resolveAgentCatalogProjection(agentId, catalogParams).title;
  const machine = useServerScopedMachine(serverId, machineId);
  const modelId = birth.modelSelection?.ref.modelId ?? null;
  const provenance = readSessionOwnerMetadataStartProvenance(metadata);
  // Nobody set one: the Agent's own default applied, as the composer said before Send.
  const permission = parsePermissionIntentAlias(birth.requestedPermissionMode) ?? (provenance?.permission === 'none' ? 'default' : null);
  const { directory } = birth.execution;
  const path = directory.kind === 'path' ? directory.path : null;
  const homeDir = metadata?.homeDir;
  const folder = useStartFolderName(serverId, React.useMemo(() => path === null ? null : { path, homeDir, machineId }, [homeDir, machineId, path]));
  const account = useSessionStartedAccount({ birth, metadata, serverId, ownsSession: params.ownsSession });
  const facts = buildSessionStartFacts({
    agent: agentTitle,
    model: modelId ? resolveSessionModelLabel(agentId, metadata, modelId) ?? findBundledModelName(modelId) ?? modelId
      : t('agentInput.model.useCliSettings'),
    permission: permission && getPermissionModeLabelForAgentType(agentId, permission),
    machine: getSessionMachineLabel({ machineId, machine, session: { machineId: metadata?.machineId, host: metadata?.host } }),
    folder: { ...folder, found: describeExistingCopy(birth.projectFilesOrigin?.existingCopy) },
  }, provenance, presetName, account, serverId);
  return presetName ? [{ id: 'preset', label: t('sessionInfo.aiProfile'), value: presetName }, ...facts] : facts;
}

import * as React from 'react';
import {
  normalizeAuthoredExecutableParticipantSelectionV1,
  type AuthoredExecutableParticipantSelectionV1,
  type ExecutableParticipantSelectionV1,
} from '@happier-dev/protocol/discussions/executableParticipants';
import { projectDiscussionModelParticipantDisplayV1, type DiscussionModelParticipantDisplayV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { findBundledModelName, resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { resolveRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { t } from '@/text';

export function resolveModelParticipantDisplay(
  { agentIdentity, modelId, name: publicName }: DiscussionModelParticipantDisplayV1,
  machineLabel: string | null = null,
  name: string | null = publicName ?? null,
) {
  const agentId = resolveBundledAgentIdFromContributionIdentity(agentIdentity);
  const agentLabel = resolveAgentCatalogTitle(agentId ?? agentIdentity.localId);
  // Match ordinary Session authoring: a selected freeform id remains its label
  // when the Agent catalog supplies none; it is never reinterpreted as default.
  const modelLabel = resolveSessionModelLabel(agentId ?? agentIdentity.localId, null, modelId ?? 'default')
    ?? (modelId && modelId !== 'default' ? findBundledModelName(modelId) ?? modelId : t('agentInput.model.useCliSettings'));
  return { agentId, agentLabel, modelLabel, machineLabel, name,
    displayLabel: [name, agentLabel, name ? null : modelLabel, machineLabel].filter(Boolean).join(' · ') };
}

/** Read-only naming from the selected recipe and this Home's existing inventory. */
export function resolveExecutableModelParticipantDisplay(
  launch: Extract<ExecutableParticipantSelectionV1, { kind: 'model' }>['launch'],
  machines: readonly Machine[],
) {
  const machine = machines.find(entry => entry.id === launch.executionTarget.machineId);
  const machineLabel = getMachineDisplayName(machine ?? { id: launch.executionTarget.machineId, absence: 'unlisted' }, machines);
  // A participant started from a saved Preset or Role carries that name in its launch.
  return resolveModelParticipantDisplay(projectDiscussionModelParticipantDisplayV1(launch), machineLabel, launch.title?.trim() || null);
}

function readSelections(
  value: unknown,
): readonly AuthoredExecutableParticipantSelectionV1[] {
  const values = Array.isArray(value)
    ? value
    : value === undefined || value === null
      ? []
      : [value];
  return values.flatMap((entry) => {
    const selection = normalizeAuthoredExecutableParticipantSelectionV1(entry);
    return selection ? [selection] : [];
  });
}

/**
 * What a chosen participant value reads as in its field: a session by its title, a model by the
 * session it will start. Mount it only in a field that holds a participant value.
 */
export function useExecutableParticipantLabel(
  value: unknown,
  serverId: string | null,
  enabled = true,
): string | undefined {
  const values = React.useMemo(() => [value], [value]);
  return useExecutableParticipantLabels(values, serverId, enabled)[0];
}

/**
 * The same naming for several participant values at once (one chip per participant input): one
 * Session-title and one Machine subscription for all of them, one label per value.
 */
export function useExecutableParticipantLabels(
  values: readonly unknown[],
  serverId: string | null,
  enabled = true,
): readonly (string | undefined)[] {
  const selections = React.useMemo(() => values.map(readSelections), [values]);
  const addresses = React.useMemo(
    () =>
      enabled ? selections.flat().flatMap((selection) =>
        selection.kind === 'session'
          ? [
              {
                serverId: selection.session.serverId,
                sessionId: selection.session.sessionId,
              },
            ]
          : [],
      ) : [],
    [enabled, selections],
  );
  const titles = useSessionDisplayTitles(addresses);
  const machines = useMachineListForServer(serverId ?? '', enabled && selections.some(entries => entries.some(selection => selection.kind === 'model')));
  const roles = useRoleCatalog(serverId, undefined, enabled && selections.some(entries => entries.some(selection =>
    selection.kind === 'agent' && selection.choice.kind === 'role')));
  const labels = React.useMemo(() => {
    if (!enabled) return undefined;
    let sessionIndex = 0;
    return selections.map(entries => entries.length === 0 ? undefined : entries
      .map((selection) => {
        if (selection.kind === 'session') {
          return (
            titles[sessionIndex++] ??
            t('session.collaboration.discussion.participants.session')
          );
        }
        if (selection.kind === 'agent') {
          const { choice } = selection;
          return choice.kind === 'preset' ? choice.presetName : resolveRoleDisplayName(choice.roleId, undefined, {
            entry: roles.entries.find(entry => entry.roleId === choice.roleId) ?? null, status: roles.status });
        }
        if (selection.launch.title) return selection.launch.title;
        const machine = (machines ?? []).find(
          (entry) => entry.id === selection.launch.executionTarget.machineId,
        );
        return t('workflows.start.participantModel', {
          agent: resolveAgentCatalogTitle(selection.launch.agentTarget.identity.localId),
          machine: (machine ? getMachineDisplayName(machine) : null) ?? t('session.collaboration.unnamed'),
        });
      })
      .join(', '));
  }, [enabled, machines, roles, selections, titles]);
  // A retained field keeps its last labels while its detail subscriptions are withdrawn.
  const retainedLabels = React.useRef<readonly (string | undefined)[]>(labels ?? EMPTY_LABELS);
  React.useLayoutEffect(() => { if (labels) retainedLabels.current = labels; }, [labels]);
  return labels ?? retainedLabels.current;
}

const EMPTY_LABELS: readonly (string | undefined)[] = Object.freeze([]);

import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { LlmTaskRunnerConfigV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { projectSessionModelRefToExecutionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import {
  VoiceAgentConnectedServicesSchema,
  VoiceAgentEffortSchema,
} from '@happier-dev/protocol/voice/settings/localConversation';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { isTeamCredentialProviderModelPickerValue } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import {
  projectLlmTaskRunnerAuthoringSelection,
  readLlmTaskRunnerFromAuthoringSelection,
} from '@/components/settings/llmTasks/llmTaskRunnerAuthoringSelection';
import {
  readLocalConversationVoiceSettings,
  writeLocalConversationVoiceSettings,
  type VoiceLocalConversationSettings,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { updateVoiceRoleModelChoice } from '@/voice/settings/roleModelChoice';
import {
  applyVoiceAgentSelection,
  type VoiceAgentSelectionChoice,
} from '@/voice/settings/voiceAgentSelection';

type VoiceAgent = VoiceLocalConversationSettings['agent'];
type CatalogEntry = Extract<
  VoiceAgentSelectionChoice,
  { kind: 'catalog' }
>['entry'];

const NO_ENGINE: WorkflowStepExecutionSelection = Object.freeze({});

/**
 * The Voice agent's engine as one runner, the shape the shared runner picker already maps (Background tasks use the
 * same owner). Null while no Agent is fixed: a Voice agent that still follows the session has no engine of its own.
 */
function readVoiceAgentRunner(
  agent: VoiceAgent,
  legacyTargetKey: string | null,
): LlmTaskRunnerConfigV1 | null {
  const route = {
    ...(agent.connectedServices !== undefined
      ? { connectedServices: agent.connectedServices }
      : {}),
    ...(agent.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: agent.sessionConfigOptionOverrides }
      : {}),
  };
  // An imported Provider chat is the engine until the person picks another.
  if (agent.providerChat?.status === 'configured')
    return { v: 1, modelSelection: agent.providerChat.chat, ...route };
  if (agent.agentSource !== 'agent') return null;
  const agentTargetKey = agent.agentTargetKey ?? legacyTargetKey;
  if (!agentTargetKey) return null;
  const chosen =
    agent.chatModelSource === 'session' ? null : agent.chatModelSelection;
  const modelSelection =
    chosen === null
      ? {
          agentTargetKey,
          providerConnectionId: null,
          modelId:
            agent.chatModelSource === 'session'
              ? 'default'
              : agent.chatModelId || 'default',
        }
      : isTeamCredentialProviderModelPickerValue(chosen)
        ? (({ kind: _kind, ...teamRef }) => ({
            source: 'team_resource' as const,
            ...teamRef,
          }))(chosen)
        : chosen;
  return { v: 1, modelSelection, ...route };
}

/** The runner's model as the Voice chat model: the Agent's default is no model, a Team model keeps its tuple. */
function readVoiceChatModel(ref: LlmTaskRunnerConfigV1['modelSelection']) {
  const model = projectSessionModelRefToExecutionModelSelection(ref);
  if (model.modelSelection === undefined) return model.teamCredentialModel;
  const personal = model.modelSelection;
  if ('source' in personal) return undefined;
  return personal.modelId === 'default' && personal.providerConnectionId === null ? null : personal;
}

/**
 * Voice local conversation → the shared engine selection (`ExplicitLlmTaskRunnerPicker`'s value). `legacyTargetKey`
 * names the catalog target of a selection saved before exact target facts existed (raw `agentId` only).
 */
export function projectVoiceAgentRunnerSelection(
  agent: VoiceAgent,
  legacyTargetKey: string | null = null,
): WorkflowStepExecutionSelection {
  const runner = readVoiceAgentRunner(agent, legacyTargetKey);
  return runner
    ? projectLlmTaskRunnerAuthoringSelection(runner, undefined)
    : NO_ENGINE;
}

/**
 * Apply one engine patch from the shared runner picker to the Voice agent, atomically: a new Agent goes through the
 * Voice Agent selection owner (which drops the outgoing model, effort and route), the model through the role-model
 * owner, effort and Auth through their schemas. Null when the patch cannot apply (an Agent the catalog does not offer,
 * or a Voice profile whose agent is waiting on an import).
 */
export function applyVoiceAgentRunnerChange(
  voice: VoiceSettings,
  patch: Partial<WorkflowStepExecutionSelection>,
  deps: Readonly<{
    resolveCatalogEntry: (agentTargetKey: string) => CatalogEntry | null;
    legacyTargetKey?: string | null;
  }>,
): VoiceSettings | null {
  const cfg = readLocalConversationVoiceSettings(voice);
  const current = projectVoiceAgentRunnerSelection(
    cfg.agent,
    deps.legacyTargetKey ?? null,
  );
  let next = voice;
  let base: Partial<WorkflowStepExecutionSelection> = current;
  let modelTouched =
    'modelSelection' in patch || 'teamCredentialBindings' in patch;
  if ('agentTarget' in patch) {
    const key = patch.agentTarget
      ? buildBackendTargetKeyV2(patch.agentTarget)
      : null;
    if (!key) return null;
    const currentKey = current.agentTarget
      ? buildBackendTargetKeyV2(current.agentTarget)
      : null;
    if (key !== currentKey || cfg.agent.agentSource !== 'agent') {
      const entry = deps.resolveCatalogEntry(key);
      if (!entry) return null;
      const fixed = writeLocalConversationVoiceSettings(voice, {
        ...cfg,
        agent: { ...cfg.agent, agentSource: 'agent' },
      });
      next = applyVoiceAgentSelection(fixed, { kind: 'catalog', entry });
      base = { agentTarget: patch.agentTarget };
      modelTouched = true;
    }
  }
  // A Team model arrives as its credential binding beside an empty model selection.
  const merged = {
    ...base,
    ...('teamCredentialBindings' in patch && !('modelSelection' in patch)
      ? { modelSelection: null }
      : {}),
    ...patch,
  };
  const runner = readLlmTaskRunnerFromAuthoringSelection(merged, 'read_only');
  if (!runner) return null;
  if (modelTouched) {
    const voiceModel = readVoiceChatModel(runner.modelSelection);
    // A Connected Account model has no Voice representation; the Voice model stays as it was (as the retired Voice
    // model picker did).
    if (voiceModel !== undefined) {
      const updated = updateVoiceRoleModelChoice(next, 'chat', {
        source: 'custom',
        model: voiceModel,
      });
      if (!updated) return null;
      next = updated;
    }
  }
  if (
    'sessionConfigOptionOverrides' in patch ||
    'connectedServices' in patch ||
    modelTouched
  ) {
    const latest = readLocalConversationVoiceSettings(next);
    const {
      sessionConfigOptionOverrides: _effort,
      connectedServices: _route,
      ...agent
    } = latest.agent;
    const effort =
      'sessionConfigOptionOverrides' in patch || modelTouched
        ? runner.sessionConfigOptionOverrides
        : latest.agent.sessionConfigOptionOverrides;
    const route =
      'connectedServices' in patch || modelTouched
        ? runner.connectedServices
        : latest.agent.connectedServices;
    next = writeLocalConversationVoiceSettings(next, {
      ...latest,
      agent: {
        ...agent,
        ...(effort
          ? {
              sessionConfigOptionOverrides:
                VoiceAgentEffortSchema.parse(effort),
            }
          : {}),
        ...(route !== undefined
          ? {
              connectedServices: VoiceAgentConnectedServicesSchema.parse(route),
            }
          : {}),
      },
    });
  }
  return next;
}

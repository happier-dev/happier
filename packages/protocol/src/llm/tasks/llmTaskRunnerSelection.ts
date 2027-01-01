import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { AcpConfigOptionOverridesV1 } from '../../sessions/metadata/metadataOverridesV1.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '../../providers/catalog/reasoningEffort.js';
import { isSessionModelRefSourceBound, type SessionModelRef } from '../../providers/selection/v2.js';
import type { ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import type { CapabilitySupport } from '../../providers/capabilities/v1.js';
import type { ProviderModelDescriptorV1 } from '../../models/descriptor.js';
import type { PluginAgentToolsCapabilityV2 } from '../../plugins/contributions/v2.js';
import {
  isLlmTaskRunnerAutoV1,
  type LlmTaskPermissionMode,
  type LlmTaskRunnerChoiceV1,
  type LlmTaskRunnerConfigV1,
  LlmTaskRunnerConfigV1WriteSchema,
} from './llmTaskRunnerConfigV1.js';

/** Background tasks whose runner this owner picks. */
const BACKGROUND_EXECUTION_RUN_TASK_IDS_V1 = ['session_title', 'voice_cleanup', 'qa_feature_suggestion'] as const;
/** Happier's own small text tasks that a Run names. A person starts the foreground tasks, and their caller picks the runner. */
export const ExecutionRunOwnTaskIdV1Schema = lazyZodSchema(() => z.enum([
  ...BACKGROUND_EXECUTION_RUN_TASK_IDS_V1, 'deploy_suggestion', 'session_replay_summary', 'bot_template_try',
]));
export const LLM_TASK_IDS_V1 = Object.freeze(['memory_hints', 'deploy_suggestion', 'scm_commit_message', 'scm_diff_summary', 'session_replay_summary', 'side_question', 'page_part', ...BACKGROUND_EXECUTION_RUN_TASK_IDS_V1] as const);
export type LlmTaskIdV1 = typeof LLM_TASK_IDS_V1[number];
export const LlmTaskIdV1Schema = lazyZodSchema(() => z.enum(LLM_TASK_IDS_V1));

/**
 * What a task needs. Tasks declare; only `resolveLlmTaskRunnerV1` decides.
 * A provider's `low` cost tier is its cheap, fast tier (for example Haiku or Luna).
 */
export type LlmTaskDeclarationV1 = Readonly<{
  /** Existing settings anchor that owns this task's runner preference. */
  settingKey: string;
  backgroundDefault?: true;
  /** The task parses JSON output, so Auto skips models without supported structured output. */
  structuredOutput: 'required' | 'optional';
  /** Permission levels a person may choose. The first one is the task's default. */
  permissionModes: readonly [LlmTaskPermissionMode, ...LlmTaskPermissionMode[]];
  /** `standard_first`: standard, then premium, then low. Other tasks retain their cheapest-first or low-only policy. */
  costTiers: 'low_only' | 'cheapest_first' | 'standard_first';
}>;

export const LLM_TASK_DECLARATIONS_V1: Readonly<Record<LlmTaskIdV1, LlmTaskDeclarationV1>> = Object.freeze({
  deploy_suggestion: { settingKey: 'deployments.suggestionAgent', structuredOutput: 'required', permissionModes: ['no_tools'], costTiers: 'standard_first' },
  memory_hints: { settingKey: 'memory.summarizerBackend', backgroundDefault: true, structuredOutput: 'required', permissionModes: ['no_tools', 'read_only'], costTiers: 'cheapest_first' },
  // Fast: the low tier ranks first. Its prompt asks for JSON. Commit generation is never tool-capable.
  scm_commit_message: { settingKey: 'sourceControl.commitMessageAgent', backgroundDefault: true, structuredOutput: 'required', permissionModes: ['no_tools'], costTiers: 'cheapest_first' },
  scm_diff_summary: { settingKey: 'sourceControl.summaryModel', structuredOutput: 'required', permissionModes: ['read_only'], costTiers: 'low_only' },
  // A person waits for it. It has no choice of its own: the default for background tasks decides.
  page_part: { settingKey: 'backgroundTasks.defaultRunner', structuredOutput: 'required', permissionModes: ['no_tools'], costTiers: 'cheapest_first' },
  qa_feature_suggestion: { settingKey: 'backgroundTasks.defaultRunner', backgroundDefault: true, structuredOutput: 'required', permissionModes: ['no_tools'], costTiers: 'cheapest_first' },
  side_question: { settingKey: 'session.resume.sideQuestionRunner', structuredOutput: 'optional', permissionModes: ['read_only', 'no_tools'], costTiers: 'cheapest_first' },
  session_replay_summary: { settingKey: 'session.resume.summaryModel', structuredOutput: 'optional', permissionModes: ['no_tools', 'read_only'], costTiers: 'cheapest_first' },
  session_title: { settingKey: 'backgroundTasks.sessionTitleRunner', backgroundDefault: true, structuredOutput: 'optional', permissionModes: ['no_tools'], costTiers: 'cheapest_first' },
  voice_cleanup: { settingKey: 'backgroundTasks.voiceCleanupRunner', backgroundDefault: true, structuredOutput: 'optional', permissionModes: ['no_tools'], costTiers: 'cheapest_first' },
});

/** Absence inherits. Null and an explicit Auto remain choices for the task owner. */
export function resolveLlmTaskRunnerChoiceV1(params: Readonly<{
  task: LlmTaskIdV1;
  invocationChoice?: LlmTaskRunnerChoiceV1;
  taskChoice?: LlmTaskRunnerChoiceV1 | null;
  backgroundDefault?: LlmTaskRunnerChoiceV1 | null;
}>): LlmTaskRunnerChoiceV1 | null | undefined {
  if (params.invocationChoice !== undefined) return params.invocationChoice;
  if (params.taskChoice !== undefined) return params.taskChoice;
  return LLM_TASK_DECLARATIONS_V1[params.task].backgroundDefault ? params.backgroundDefault ?? undefined : undefined;
}

const LLM_TASK_RUNNER_UNAVAILABLE_REASONS_V1 = ['not_enabled', 'not_installed', 'sign_in_required', 'auth_unavailable',
  'connected_default_unavailable', 'account_metadata_unavailable'] as const;
/** Why an Agent on the executing machine cannot run a task right now. */
export type LlmTaskRunnerUnavailableReasonV1 = typeof LLM_TASK_RUNNER_UNAVAILABLE_REASONS_V1[number];

/** One model an enabled Agent can run on the executing machine, through its current credential route. */
export type LlmTaskRunnerCandidateV1 = Readonly<{
  modelSelection: SessionModelRef;
  connectedServices?: ConnectedServiceBindingsV2 | null;
  title: string;
  costTier?: ProviderModelDescriptorV1['costTier'];
  structuredOutput?: CapabilitySupport;
  noTools?: PluginAgentToolsCapabilityV2['noTools'];
  /** The model's own effort values, in the order its catalog declares them (lowest first). */
  effortValues?: readonly string[];
}>;

export type LlmTaskRunnerUnavailableAgentV1 = Readonly<{ agentTargetKey: string; reason: LlmTaskRunnerUnavailableReasonV1 }>;

export type LlmTaskRunnerResolutionV1<C extends LlmTaskRunnerCandidateV1 = LlmTaskRunnerCandidateV1> =
  | Readonly<{ ok: true; source: 'explicit'; runner: LlmTaskRunnerConfigV1 }>
  | Readonly<{ ok: true; source: 'auto'; runner: LlmTaskRunnerConfigV1; title: string; candidate: C }>
  | Readonly<{
    ok: false;
    errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE';
    /** `no_ready_agent`: no enabled Agent can run now. `no_matching_model`: ready Agents offer no model this task can use. */
    reason: 'no_ready_agent' | 'no_matching_model';
    unavailableAgents: readonly LlmTaskRunnerUnavailableAgentV1[];
  }>;

const COST_TIER_RANK = { low: 0, standard: 1, premium: 2 } as const;
const STANDARD_FIRST_COST_TIER_RANK = { standard: 0, premium: 1, low: 2 } as const;

function readPermissionMode(task: LlmTaskDeclarationV1, requested: LlmTaskPermissionMode | undefined): LlmTaskPermissionMode {
  return requested && task.permissionModes.includes(requested) ? requested : task.permissionModes[0];
}

/** A task's run permission: the requested level when the task allows it, else the task's declared default. */
export function readLlmTaskPermissionModeV1(task: LlmTaskIdV1, requested?: LlmTaskPermissionMode): LlmTaskPermissionMode {
  return readPermissionMode(LLM_TASK_DECLARATIONS_V1[task], requested);
}

/** Whether runner selection needs the executing Machine's candidate inventory. */
export function needsLlmTaskRunnerCandidatesV1(task: LlmTaskIdV1, choice: LlmTaskRunnerChoiceV1 | null | undefined): boolean {
  return isLlmTaskRunnerAutoV1(choice) || readLlmTaskPermissionModeV1(task, choice.permissionMode) === 'no_tools';
}

/** Whether the Agent can enforce the task's effective permission mode. */
export function supportsLlmTaskRunnerPermissionV1(
  permissionMode: LlmTaskPermissionMode,
  noTools: PluginAgentToolsCapabilityV2['noTools'],
): boolean {
  return permissionMode !== 'no_tools' || noTools === true;
}

/**
 * The one owner of "which Agent + model + connected service + effort + permission
 * level runs this background task". The person's explicit choice wins unless
 * its Agent is known to lack the required permission support.
 * Auto follows the task's cost policy among every enabled Agent that is ready
 * on the machine; the Session's own Agent wins a tie, then catalog order. It asks
 * for the model's lowest effort unless the person set one. A disabled, signed-out
 * or unavailable Agent is never used; nothing fits ⇒ a typed failure.
 */
export function resolveLlmTaskRunnerV1<C extends LlmTaskRunnerCandidateV1>(params: Readonly<{
  task: LlmTaskIdV1;
  choice: LlmTaskRunnerChoiceV1 | null | undefined;
  backgroundDefault?: LlmTaskRunnerChoiceV1 | null;
  /** Ready models of enabled Agents on the executing machine, in catalog order. */
  candidates: readonly C[];
  /** Agents present on the machine that cannot run now; their models are never picked. */
  unavailableAgents?: readonly LlmTaskRunnerUnavailableAgentV1[];
  /** The Session's own Agent, which wins a cost tie. */
  sessionAgentTargetKey?: string | null;
}>): LlmTaskRunnerResolutionV1<C> {
  const task = LLM_TASK_DECLARATIONS_V1[params.task];
  const choice = resolveLlmTaskRunnerChoiceV1({ task: params.task, taskChoice: params.choice, backgroundDefault: params.backgroundDefault });
  const permissionMode = readPermissionMode(task, choice?.permissionMode);
  const unavailableAgents = params.unavailableAgents ?? [];
  const canEnforcePermission = (candidate: C) => supportsLlmTaskRunnerPermissionV1(permissionMode, candidate.noTools);
  if (!isLlmTaskRunnerAutoV1(choice)) {
    // A confirmed sign-out applies to this Agent even when the saved model is absent from the catalog.
    if (!isSessionModelRefSourceBound(choice.modelSelection) && choice.connectedServices == null
      && unavailableAgents.some(agent => agent.agentTargetKey === choice.modelSelection.agentTargetKey
        && agent.reason === 'sign_in_required')) {
      return { ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_ready_agent', unavailableAgents };
    }
    if (permissionMode === 'no_tools') {
      // Tool enforcement belongs to the Agent, across its models and credential routes.
      const selectedAgent = params.candidates.find(candidate => candidate.modelSelection.agentTargetKey === choice.modelSelection.agentTargetKey);
      if (selectedAgent && !canEnforcePermission(selectedAgent)) {
        return { ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_matching_model', unavailableAgents };
      }
    }
    return { ok: true, source: 'explicit', runner: { ...choice, permissionMode } };
  }
  const unavailableKeys = new Set(unavailableAgents.map(agent => agent.agentTargetKey));
  const ready = params.candidates.filter(candidate => !unavailableKeys.has(candidate.modelSelection.agentTargetKey));
  const eligible = ready.filter(candidate => canEnforcePermission(candidate)
    && (task.structuredOutput === 'optional' || candidate.structuredOutput === 'supported')
    && (task.costTiers !== 'low_only' || candidate.costTier === 'low'));
  const picked = pickPreferredCost(eligible, params.sessionAgentTargetKey ?? null, task.costTiers);
  if (!picked) {
    return { ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: ready.length > 0 ? 'no_matching_model' : 'no_ready_agent', unavailableAgents };
  }
  const effort = choice?.sessionConfigOptionOverrides ?? lowestEffortOverrides(picked);
  return { ok: true, source: 'auto', title: picked.title, candidate: picked, runner: {
    v: 1,
    modelSelection: picked.modelSelection,
    ...(picked.connectedServices !== undefined ? { connectedServices: picked.connectedServices } : {}),
    ...(effort ? { sessionConfigOptionOverrides: effort } : {}),
    permissionMode,
  } };
}

/**
 * Task-preferred tagged tier across all candidates; the Session's Agent wins a tie, then
 * catalog order. An untagged model is never assumed cheap: only when no candidate
 * is tagged does Auto take one Agent (the Session's, else the first in catalog
 * order) and its catalog `default`, else its first model.
 */
function pickPreferredCost<C extends LlmTaskRunnerCandidateV1>(models: readonly C[], sessionAgentTargetKey: string | null,
  policy: LlmTaskDeclarationV1['costTiers']): C | null {
  const rank = policy === 'standard_first' ? STANDARD_FIRST_COST_TIER_RANK : COST_TIER_RANK;
  const isSession = (model: C) => model.modelSelection.agentTargetKey === sessionAgentTargetKey;
  let picked: C | null = null;
  for (const model of models) {
    if (!model.costTier) continue;
    if (!picked?.costTier) { picked = model; continue; }
    const delta = rank[model.costTier] - rank[picked.costTier];
    if (delta < 0 || (delta === 0 && isSession(model) && !isSession(picked))) picked = model;
  }
  if (picked) return picked;
  const agentKey = models.find(isSession)?.modelSelection.agentTargetKey ?? models[0]?.modelSelection.agentTargetKey;
  const agentModels = models.filter(model => model.modelSelection.agentTargetKey === agentKey);
  return agentModels.find(model => model.modelSelection.modelId === 'default') ?? agentModels[0] ?? null;
}

/** The model's own lowest declared effort; nothing when the model declares none. */
function lowestEffortOverrides(model: LlmTaskRunnerCandidateV1): AcpConfigOptionOverridesV1 | null {
  const lowest = model.effortValues?.[0];
  return lowest === undefined ? null
    : { v: 1, updatedAt: 0, overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: lowest, updatedAt: 0 } } };
}

/** Wire projection of a resolution, as the executing machine reports it to a picker or a starter. */
export const LlmTaskRunnerResolutionWireV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), source: z.enum(['explicit', 'auto']), runner: LlmTaskRunnerConfigV1WriteSchema, title: z.optional(z.string()) }),
  z.strictObject({
    ok: z.literal(false),
    errorCode: z.literal('LLM_TASK_RUNNER_UNAVAILABLE'),
    reason: z.enum(['no_ready_agent', 'no_matching_model']),
    unavailableAgents: z.array(z.strictObject({ agentTargetKey: z.string(), reason: z.enum(LLM_TASK_RUNNER_UNAVAILABLE_REASONS_V1) })),
  }),
]));
export const LlmTaskRunnerResolutionWireV1AnswerSchema: typeof LlmTaskRunnerResolutionWireV1Schema =
  createAnswerReadSchema(LlmTaskRunnerResolutionWireV1Schema);
export type LlmTaskRunnerResolutionWireV1 = z.infer<typeof LlmTaskRunnerResolutionWireV1Schema>;

export function projectLlmTaskRunnerResolutionWireV1(resolution: LlmTaskRunnerResolutionV1): LlmTaskRunnerResolutionWireV1 {
  if (!resolution.ok) return { ok: false, errorCode: resolution.errorCode, reason: resolution.reason, unavailableAgents: [...resolution.unavailableAgents] };
  return { ok: true, source: resolution.source, runner: resolution.runner, ...(resolution.source === 'auto' ? { title: resolution.title } : {}) };
}

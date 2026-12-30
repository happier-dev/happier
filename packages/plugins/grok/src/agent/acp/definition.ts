import { isRecord } from '@happier-dev/plugin-sdk';
import type {
  AgentAcpNotificationExtension,
  AgentAcpRequestExtension,
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeExtensions,
  AgentSessionRuntimeContext,
  AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createAcpToolNameInferencePreset, requestAcpPlanReview } from '@happier-dev/plugin-sdk/agents/runtime';

import { selectGrokAuthentication } from './auth.js';
import { readGrokConnectedAccountMode } from '../connectedAccount.js';
import { GROK_PROMPT_COMPLETE_METHODS, handleGrokPromptComplete, projectGrokPromptError } from './completion.js';
import { GROK_MCP_SERVERS_UPDATED_METHOD, handleGrokMcpServersUpdated } from './mcpServersUpdated.js';
import {
  projectGrokModel,
  projectGrokSetModelResponse,
  readGrokStartupModelId,
  resolveGrokReasoningEffortUpdate,
} from './modelControls.js';
import {
  buildGrokHostQuestions,
  buildGrokQuestionResponse,
  GROK_ASK_USER_QUESTION_METHODS,
  parseGrokQuestionRequest,
} from './questions.js';
import { projectGrokGeneratedMedia } from './generatedMedia.js';
import { GROK_ACP_HISTORY } from './historyControls.js';
import { GROK_ACP_MANAGED_HOOKS } from './managedHooks.js';
import { GROK_PROMPT_USAGE } from './usage.js';
import {
  createGrokSessionNotificationObserver,
  handleGrokRetryNotification,
  GROK_SESSION_NOTIFICATION_METHODS,
  projectGrokBackgroundReplyCompletion,
  projectGrokChildLifecycle,
  readGrokBackgroundReplyId,
} from './sessionNotifications.js';
import { resolveGrokAcpToolName } from './toolNames.js';

export function buildGrokAcpRuntimeDefinition(
  launchEnvironment: Readonly<Record<string, string>>,
  providerBinding?: AgentSessionOpenRequest['providerBinding'],
  reopened: Readonly<{ modelGone: boolean }> = { modelGone: false },
): AgentAcpRuntimeDefinition {
  return Object.freeze({
    auth: {
      selectMethod: (context) => selectGrokAuthentication(context, launchEnvironment, providerBinding),
    },
    permissions: {
      scope: 'session' as const,
      // Grok treats a plain rejection as Stop. This metadata declines the tool and resumes the prompt.
      projectAutomaticRefusalMeta: () => ({
        followup_message: 'Happier denied this tool call under its permission policy. Continue with permitted tools or explain the limitation.',
      }),
    },
    parameterizedModelPicker: true,
    // Grok then goes on with its built-in model, although the person may have another default.
    isProviderBindingModel: () => reopened.modelGone,
    readNewConversationModelId: readGrokStartupModelId,
    acceptsVerifiedImageInput: true,
    managedHooks: GROK_ACP_MANAGED_HOOKS,
    toolNameInference: createAcpToolNameInferencePreset(),
    toolNameResolver: resolveGrokAcpToolName,
    toolUpdates: {
      minInProgressIntervalMs: 250,
      maxStringChars: 8_192,
    },
    models: {
      ...(readGrokConnectedAccountMode(launchEnvironment) ? {
        catalogConfidence: 'account_unverified' as const,
      } : {}),
      projectModel(rawModel, normalizedModel) {
        const modelRecord = rawModel !== null && typeof rawModel === 'object' && !Array.isArray(rawModel)
          ? rawModel as Readonly<Record<string, unknown>>
          : {};
        return projectGrokModel(modelRecord, normalizedModel);
      },
      projectUpdate({ configId, value, currentModel }) {
        return resolveGrokReasoningEffortUpdate({ configId, value, currentModel });
      },
      projectSetModelResponse(input) {
        return projectGrokSetModelResponse(input);
      },
    },
    generatedMedia: {
      projectTerminalOutput: projectGrokGeneratedMedia,
    },
    sessionUpdates: {
      project: () => null,
      readBackgroundReplyId: readGrokBackgroundReplyId,
      backgroundReplyCompletion: { methods: GROK_SESSION_NOTIFICATION_METHODS, project: projectGrokBackgroundReplyCompletion },
      projectTerminalEvidence: projectGrokPromptError,
      childLifecycle: { methods: GROK_SESSION_NOTIFICATION_METHODS, project: projectGrokChildLifecycle },
    },
    usage: GROK_PROMPT_USAGE,
    history: GROK_ACP_HISTORY,
    ...(providerBinding ? {
      // Grok logs each Chat request failure here, including optional background
      // requests. The correlated ACP prompt response owns the turn outcome.
      stderrRules: { suppress: [{ includes: ['ERROR chat/completions API error status=', 'error_message=', 'model_id='] }] },
    } : {}),
    mcp: { policy: 'pass_through' as const },
  });
}

export const GROK_ACP_RUNTIME_DEFINITION: AgentAcpRuntimeDefinition =
  buildGrokAcpRuntimeDefinition({});

const GROK_CREATE_PLAN_METHOD = 'cursor/create_plan';

export function createGrokAcpRuntimeExtensions(
  context: Pick<AgentSessionRuntimeContext, 'services'>
    | Pick<AgentSessionRuntimeContext, 'services' | 'session' | 'workState'>,
  reopened: { modelGone: boolean } = { modelGone: false },
): AgentAcpRuntimeExtensions {
  const createPlan: AgentAcpRequestExtension = async (params, { requestId, signal }) => {
    const request = isRecord(params) ? params : {};
    const name = typeof request.name === 'string' ? request.name : '';
    const overview = typeof request.overview === 'string' ? request.overview : '';
    const plan = typeof request.plan === 'string' ? request.plan : '';
    const toolCallId = typeof request.toolCallId === 'string' ? request.toolCallId : undefined;
    const review = await requestAcpPlanReview(context.services.interactions, {
      title: name || 'Approve plan',
      plan: [overview, plan].filter(Boolean).join('\n\n') || 'Approve plan',
      toolCallId,
      requestId,
      source: 'grok',
    }, signal);
    if (review.status === 'approved') return { outcome: { outcome: 'accepted' } };
    if (review.status === 'declined') {
      return { outcome: { outcome: 'rejected', ...(review.feedback ? { reason: review.feedback } : {}) } };
    }
    return { outcome: { outcome: 'cancelled' } };
  };
  const sessionNotification = 'workState' in context ? createGrokSessionNotificationObserver({
    context,
    onModelGone: () => { reopened.modelGone = true; },
  }) : null;
  const askQuestion = async (
    params: Parameters<NonNullable<AgentAcpRuntimeExtensions['requests']>[string]>[0],
    extensionContext: Parameters<NonNullable<AgentAcpRuntimeExtensions['requests']>[string]>[1],
  ) => {
    if (extensionContext.signal.aborted) return { outcome: 'cancelled' };
    if (!extensionContext.providerSessionId) {
      throw new Error('Grok question arrived before an ACP provider session was bound');
    }
    if (!extensionContext.currentTurn) {
      throw new Error('Grok question arrived without an active ACP turn');
    }
    const request = parseGrokQuestionRequest(
      params,
      extensionContext.providerSessionId,
      extensionContext.method,
    );
    const result = await context.services.interactions.askQuestions({
      kind: 'questions',
      title: request.mode === 'plan' ? 'Grok plan question' : 'Grok question',
      questions: buildGrokHostQuestions(request),
    }, { signal: extensionContext.signal, toolCallId: request.toolCallId });
    if (extensionContext.signal.aborted) return { outcome: 'cancelled' };
    return buildGrokQuestionResponse(request, result);
  };

  const onSessionNotification: AgentAcpNotificationExtension = (params, extensionContext) => {
    if (!handleGrokRetryNotification(params, extensionContext)) return sessionNotification?.(params, extensionContext);
  };

  return Object.freeze({
    requests: Object.freeze({
      ...Object.fromEntries(GROK_ASK_USER_QUESTION_METHODS.map((method) => [method, askQuestion])),
      [GROK_CREATE_PLAN_METHOD]: createPlan,
    }),
    interactiveRequestMethods: Object.freeze([...GROK_ASK_USER_QUESTION_METHODS, GROK_CREATE_PLAN_METHOD]),
    notifications: Object.freeze({
      ...Object.fromEntries(GROK_PROMPT_COMPLETE_METHODS.map((method) => [
        method,
        (params: Parameters<typeof handleGrokPromptComplete>[0], extensionContext: Parameters<typeof handleGrokPromptComplete>[1]) => {
          handleGrokPromptComplete(params, extensionContext);
        },
      ])),
      [GROK_MCP_SERVERS_UPDATED_METHOD]: handleGrokMcpServersUpdated,
      ...Object.fromEntries(GROK_SESSION_NOTIFICATION_METHODS.map((method) => [method, onSessionNotification])),
    }),
  });
}

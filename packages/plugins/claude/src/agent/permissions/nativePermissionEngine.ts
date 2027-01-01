import { randomUUID } from 'node:crypto';
import type { AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentRuntimeJsonValueSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  InteractionTransientAuthorRequestV1Schema,
  type ApprovalInteractionOptions,
  type InteractionTransientApprovalAuthorRequestV1,
  type InteractionTransientAuthorQuestionV1,
  type InteractionTransientQuestionAnswerV1,
} from '@happier-dev/plugin-sdk/interactions';

import { CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY, resolveClaudeYoloRemovalSafetyPolicy } from '../../agentSettings/definition.js';
import type { PermissionResult } from '../sdk/types.js';
import { isAskUserQuestionToolName } from './askUserQuestion.js';
import { completeClaudePlanModeBestEffort, isExitPlanModeToolName, limitClaudePlanExitPermission, resolveClaudePermissionResult, type ClaudePermissionContext, type ClaudePermissionEngine, type ClaudePermissionDecision } from './createClaudePermissionEngine.js';
import { buildClaudePermissionChoices, isClaudeExternalMcpTool, readClaudePermissionSuggestions } from './permissionChoices.js';

type QuestionRecord = Readonly<{
  id: string;
  prompt: string;
  multiple: boolean;
  choices: readonly [
    Readonly<{ id: string; label: string; description?: string }>,
    ...Readonly<{ id: string; label: string; description?: string }>[],
  ];
}>;

type HostQuestion = InteractionTransientAuthorQuestionV1;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function toQuestionId(value: string, index: number): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return normalized || `question-${index + 1}`;
}

function readQuestions(input: unknown): QuestionRecord[] | null {
  if (!isRecord(input) || !Array.isArray(input.questions) || input.questions.length === 0) return null;
  const questions: QuestionRecord[] = [];
  const ids = new Set<string>();
  for (const [index, value] of input.questions.entries()) {
    if (!isRecord(value)) return null;
    const prompt = readString(value.question);
    const header = readString(value.header);
    if (!prompt || !Array.isArray(value.options) || value.options.length === 0) return null;
    let id = toQuestionId(header ?? prompt, index);
    if (ids.has(id)) id = `${id}-${index + 1}`;
    ids.add(id);
    const choices: QuestionRecord['choices'][number][] = [];
    for (const [choiceIndex, option] of value.options.entries()) {
      if (!isRecord(option)) return null;
      const label = readString(option.label);
      if (!label) return null;
      choices.push({
        id: readString(option.value) ?? `choice-${choiceIndex + 1}`,
        label,
        ...(readString(option.description) ? { description: readString(option.description)! } : {}),
      });
    }
    const firstChoice = choices[0];
    if (!firstChoice) return null;
    questions.push({
      id,
      prompt,
      multiple: value.multiSelect === true,
      choices: [firstChoice, ...choices.slice(1)],
    });
  }
  return questions;
}

function selectedLabels(
  question: QuestionRecord,
  answer: InteractionTransientQuestionAnswerV1 | undefined,
): string | null {
  if (!answer) return null;
  const choiceById = new Map(question.choices.map((choice) => [choice.id, choice.label]));
  if (answer.kind === 'singleChoice') {
    if (answer.answer.kind === 'choice') return choiceById.get(answer.answer.choiceId) ?? null;
    return readString(answer.answer.value);
  }
  if (answer.kind === 'multipleChoice') {
    const labels = answer.answers.flatMap((item) => {
      if (item.kind === 'choice') {
        const label = choiceById.get(item.choiceId);
        return label ? [label] : [];
      }
      const custom = readString(item.value);
      return custom ? [custom] : [];
    });
    return labels.length > 0 ? labels.join(', ') : null;
  }
  return null;
}

async function answerClaudeQuestions(
  context: AgentRuntimeContext,
  input: unknown,
  options: Parameters<ClaudePermissionEngine['canCallTool']>[2] = {},
): Promise<PermissionResult> {
  const questions = readQuestions(input);
  if (!questions) {
    return { behavior: 'deny', message: 'Claude supplied invalid questions', interrupt: true };
  }
  const toHostQuestion = (question: QuestionRecord): HostQuestion => ({
    id: question.id,
    prompt: question.prompt,
    type: question.multiple ? 'multipleChoice' : 'singleChoice',
    required: true,
    choices: question.choices.map((choice) => ({
      id: choice.id,
      label: choice.label,
      ...(choice.description ? { description: choice.description } : {}),
    })) as [QuestionRecord['choices'][number], ...QuestionRecord['choices'][number][]],
    allowCustom: true,
  });
  const [firstQuestion, ...remainingQuestions] = questions;
  if (!firstQuestion) {
    return { behavior: 'deny', message: 'Claude supplied invalid questions', interrupt: true };
  }
  // The question and Claude's own tool call share one id, so the transcript shows one row.
  const toolCallId = readString(options.toolUseId);
  const sidechainId = 'agentId' in options ? readString(options.agentId) : null;
  const result = await context.services.interactions.askQuestions({
    kind: 'questions',
    questions: [
      toHostQuestion(firstQuestion),
      ...remainingQuestions.map(toHostQuestion),
    ],
  }, {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(sidechainId ? { sidechainId } : {}),
  });
  if (result.status === 'userCancelled') {
    return { behavior: 'deny', message: 'The user dismissed this question', interrupt: false };
  }
  if (result.status !== 'answered') {
    return { behavior: 'deny', message: 'Permission denied', interrupt: true };
  }
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const answer = result.answers[question.id];
    const label = selectedLabels(question, answer);
    if (!label) return { behavior: 'deny', message: 'Permission denied', interrupt: true };
    answers[question.prompt] = label;
  }
  return {
    behavior: 'allow',
    updatedInput: {
      ...(isRecord(input) ? input : {}),
      answers,
    },
  };
}

export function allowsClaudeNativeSessionPersistence(toolName: string): boolean {
  // Explicit next-mode operations last for the Session; ordinary native tool grants remain once-only.
  return isExitPlanModeToolName(toolName) || isClaudeExternalMcpTool(toolName);
}

export async function requestClaudeNativePermissionDecision(
  context: AgentRuntimeContext,
  toolName: string,
  input: unknown,
  options: Parameters<ClaudePermissionEngine['canCallTool']>[2] = {},
): Promise<ClaudePermissionDecision> {
  const toolInput = AgentRuntimeJsonValueSchema.safeParse(isRecord(input) ? input : {});
  if (!toolInput.success) return { decision: 'denied', rationale: 'Claude supplied invalid tool input' };
  const toolCallId = readString(options.toolUseId) ?? readString(options.requestId);
  const requirementId = toolCallId ?? randomUUID();
  const requireExplicitApproval = options.requireExplicitApproval === true;
  const nativeSuggestions = options.useNativePermissionSuggestions
    ? readClaudePermissionSuggestions(toolName, requireExplicitApproval ? [] : options.permissionSuggestions ?? [])
    : undefined;
  // Claude always requires an answer to a plan. That answer still chooses the next Mode.
  const allowSessionEditGrant = options.allowSessionEditGrant !== false && (nativeSuggestions?.editGrant ?? true);
  const allowSessionPersistence = isExitPlanModeToolName(toolName)
    || (!requireExplicitApproval && (nativeSuggestions
      ? (nativeSuggestions.editGrant && allowSessionEditGrant) || nativeSuggestions.rules.length > 0
      : allowsClaudeNativeSessionPersistence(toolName)));
  const choiceInput = { requestId: requirementId, toolName, toolInput: input, allowSessionPersistence,
    allowSessionEditGrant, ...(nativeSuggestions ? { nativeRules: nativeSuggestions.rules } : {}) };
  let nativeChoices = buildClaudePermissionChoices(choiceInput);
  const buildNativeChoices: NonNullable<ApprovalInteractionOptions['buildNativeChoices']> = ({ mcpTool }) => {
    nativeChoices = buildClaudePermissionChoices({ ...choiceInput, mcpTool });
    return nativeChoices;
  };
  if (options.preToolUse) buildNativeChoices.acceptsListedToolApproval = true;
  const approval: InteractionTransientApprovalAuthorRequestV1 = {
    kind: 'approval', title: 'Claude permission', nativeChoices,
    subject: { kind: 'tool', name: toolName, input: toolInput.data,
      ...(toolCallId ? { toolCallId } : {}),
    },
    // Session grants stay with the host; next-mode operations carry explicit setMode updates.
    ...(allowSessionPersistence ? { allowSessionPersistence: true } : {}),
  };
  const description = options.decisionReason?.trim();
  const describedApproval = { ...approval, description };
  const request = description && InteractionTransientAuthorRequestV1Schema.safeParse(describedApproval).success
    ? describedApproval : approval;
  if (options.removalSafetyCheck && !options.signal?.aborted) {
    try {
      const value = await context.services.settings.forScope({ kind: 'account' }).get(CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY);
      const policy = resolveClaudeYoloRemovalSafetyPolicy(value);
      if (policy === 'allow_once') buildNativeChoices.fullAccessAnswer = { decision: 'approved' };
      if (policy === 'deny') {
        buildNativeChoices.fullAccessAnswer = {
          decision: 'denied',
          rationale: ['Declined under your Claude YOLO removal-check preference.', request.description].filter(Boolean).join(' '),
        };
      }
    } catch (error) {
      context.services.logger.warn('Could not read the Claude YOLO removal-check preference', {
        errorType: error instanceof Error ? error.name : typeof error,
      });
    }
  }
  const requestApproval = options.requestNativeChildApproval ?? context.services.interactions.requestApproval;
  const result = await requestApproval(request, { ...(options.signal ? { signal: options.signal } : {}),
    ...(requireExplicitApproval ? { requireExplicitApproval: true } : {}),
    ...(options.nativeSubagentInheritsPlan ? { nativeSubagentInheritsPlan: true } : {}),
    buildNativeChoices,
  });
  const selected = result.nativeChoice
    ? nativeChoices?.choices.find((choice) => choice.id === result.nativeChoice?.choiceId) : undefined;
  const decision: ClaudePermissionDecision = selected
    ? { ...selected.response, decision: selected.decision, nativeChoice: result.nativeChoice }
    : { decision: result.status === 'approved' ? 'approved' : result.status === 'userCancelled' ? 'abort' : 'denied',
        ...(result.nativeChoice ? { nativeChoice: result.nativeChoice } : {}) };
  if (result.status === 'approved' && result.permissionModeAfterPlan) {
    return { ...decision, permissionModeAfterPlan: result.permissionModeAfterPlan };
  }
  if (result.status !== 'declined') return decision;
  return { ...decision,
    ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
    ...(result.rationale ? { rationale: result.rationale } : {}),
  };
}

export function createClaudeNativePermissionEngine(
  context: AgentRuntimeContext,
  sessionModes?: NonNullable<ClaudePermissionContext['agentRuntime']>['modes'],
): ClaudePermissionEngine {
  return Object.freeze({
    async canCallTool(toolName, input, options = {}, plainPlanExitCeiling) {
      if (isAskUserQuestionToolName(toolName)) return await answerClaudeQuestions(context, input, options);
      const result = await requestClaudeNativePermissionDecision(context, toolName, input, options);
      if (sessionModes && result.decision === 'approved') {
        await completeClaudePlanModeBestEffort({ agentRuntime: { modes: sessionModes }, logger: context.services.logger }, toolName);
      }
      const reply = resolveClaudePermissionResult(toolName, input, result, options.onPermissionAbort, result.permissionModeAfterPlan);
      return result.permissionModeAfterPlan && plainPlanExitCeiling !== undefined
        ? limitClaudePlanExitPermission(reply, plainPlanExitCeiling, true)
        : reply;
    },
  });
}

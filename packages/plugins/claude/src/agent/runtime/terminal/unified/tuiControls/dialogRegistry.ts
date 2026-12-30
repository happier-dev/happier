import type { ClaudeNativePermissionPresentation } from './nativePermissionScreen.js';
import type { NativePermissionChoicesV1 } from '@happier-dev/plugin-sdk/sessions';
import { CLAUDE_WORKSPACE_TRUST_LABELS, type ClaudeScreenState } from '../screenState.js';

/**
 * ONE registry over the recognized Claude Unified TUI screen-state dialogs. It consumes the parsed
 * `ClaudeScreenState` detector booleans — it never re-matches terminal text — and supplies, per
 * dialog: the owner that may answer it directly (slash controls / the startup resume resolver), the
 * needs-attention presentation (header/question/options), and the exact terminal answer recipe per
 * option. The generalized dialog-choice broker/probe, the slash controls, and the startup
 * resolver all resolve answers through this single owner so there is no second option/answer table.
 */

export type ClaudeUnifiedRecognizedDialogId =
  | 'switch_model'
  | 'usage_limit'
  | 'resume_choice'
  | 'safeguard_pause'
  | 'effort_change'
  | 'trust_folder';

export type ClaudeUnifiedDialogId = ClaudeUnifiedRecognizedDialogId | 'unrecognized_confirmation' | 'ask_user_question' | 'tool_permission';

export type ClaudeUnifiedDialogBlockedReason =
  | 'switch_model_dialog'
  | 'usage_limit_dialog'
  | 'resume_choice_dialog'
  | 'safeguard_pause_dialog'
  | 'effort_change_dialog'
  | 'trust_folder_prompt'
  | 'unrecognized_confirmation_dialog'
  | 'ask_user_question'
  | 'permission_prompt';

export type ClaudeUnifiedDialogDetectorStateKey =
  | 'switchModelDialogVisible'
  | 'usageLimitDialogVisible'
  | 'resumeChoiceDialogVisible'
  | 'safeguardPauseDialogVisible'
  | 'effortChangeDialogVisible'
  | 'trustFolderPromptVisible';

export type ClaudeUnifiedDialogOwner = 'slash_controls' | 'resume_startup' | 'prompt_injection';

export type ClaudeUnifiedDialogOwnerRegistration = Readonly<{
  kind: ClaudeUnifiedDialogOwner;
  controlKeys: readonly ('model' | 'reasoningEffort' | 'launchOption')[];
}>;

export type ClaudeUnifiedDialogSettingMutation =
  | Readonly<{
    settingId: 'claudeUnifiedTerminalWorkspaceTrust';
    value: 'always_trust_happier_workspaces' | 'always_reject_happier_workspaces';
  }>
  | Readonly<{
    settingId: 'claudeUnifiedTerminalResumeChoice';
    value: 'resume_from_summary' | 'resume_full_session';
  }>;

export type ClaudeUnifiedDialogOption = Readonly<{
  choice: string;
  label: string;
  description: string;
  answer:
    | Readonly<{ kind: 'literal'; text: string }>
    | Readonly<{ kind: 'key'; key: 'Enter' }>
    | Readonly<{ kind: 'selection'; targetLabel: string }>
    | Readonly<{ kind: 'unavailable' }>;
  settingMutation?: ClaudeUnifiedDialogSettingMutation | undefined;
}>;

export type ClaudeUnifiedRecognizedDialogRegistryEntry = Readonly<{
  dialogId: ClaudeUnifiedRecognizedDialogId;
  detectorStateKey: ClaudeUnifiedDialogDetectorStateKey;
  owner: ClaudeUnifiedDialogOwnerRegistration | null;
  /** Stable AskUserQuestion question id used when the dialog is published for a user decision. */
  questionId: string;
  /** Stable request reason surfaced to the needs-attention UI; a published contract per dialog. */
  requestReason: string;
  header: string;
  question: string;
  options: (state: ClaudeScreenState) => readonly ClaudeUnifiedDialogOption[];
}>;

export type ClaudeUnifiedVisibleRecognizedDialog = Readonly<{
  kind: 'recognized';
  dialogId: ClaudeUnifiedRecognizedDialogId;
  detectorStateKey: ClaudeUnifiedDialogDetectorStateKey;
  owner: ClaudeUnifiedDialogOwnerRegistration | null;
  questionId: string;
  requestReason: string;
  header: string;
  question: string;
  options: readonly ClaudeUnifiedDialogOption[];
  sourceSignature: string | null;
}>;

export type ClaudeUnifiedUnrecognizedDialogNotice = Readonly<{
  notice: 'open_terminal';
  questionId: string;
  requestReason: string;
  header: string;
  question: string;
  options: readonly ClaudeUnifiedDialogOption[];
}>;

export const CLAUDE_UNIFIED_UNRECOGNIZED_DIALOG_NOTICE: ClaudeUnifiedUnrecognizedDialogNotice = Object.freeze({
  notice: 'open_terminal',
  questionId: 'claudeUnifiedTerminalUnrecognizedDialog',
  requestReason: 'claude_unified_terminal_unrecognized_dialog',
  header: 'Claude needs attention',
  question: 'Claude is showing a dialog Happier does not recognize.',
  options: Object.freeze([]),
});

type ClaudeUnifiedVisibleUnrecognizedDialogBase = Readonly<{
  kind: 'unrecognized';
  dialogId: 'unrecognized_confirmation';
  owner: null;
  questionId: string;
  requestReason: string;
  header: string;
  question: string;
  context: readonly string[];
  options: readonly ClaudeUnifiedDialogOption[];
}>;

export type ClaudeUnifiedVisibleUnrecognizedDialog =
  | (ClaudeUnifiedVisibleUnrecognizedDialogBase & Readonly<{ mode: 'generic'; signature: string }>)
  | (ClaudeUnifiedVisibleUnrecognizedDialogBase & Readonly<{ mode: 'notice'; notice?: 'provider' }>);

export type ClaudeUnifiedVisibleDialog =
  | ClaudeUnifiedVisibleRecognizedDialog
  | ClaudeUnifiedVisibleUnrecognizedDialog
  | ClaudeUnifiedVisibleNativeToolDialog;

export type ClaudeUnifiedVisibleNativeToolDialog = Readonly<{
  kind: 'native';
  dialogId: 'ask_user_question' | 'tool_permission';
  occurrenceId: string;
  toolName: string;
  toolInput: unknown;
  questions: readonly unknown[];
  responseLocation: 'app_and_terminal' | 'terminal_only';
  owner: null;
  questionId: string;
  requestReason: string;
  header: string;
  question: string;
  options: readonly ClaudeUnifiedDialogOption[];
  permissionPresentation?: ClaudeNativePermissionPresentation;
  nativeChoices?: NativePermissionChoicesV1;
}>;

function option(
  choice: string,
  label: string,
  description: string,
  answer: string | ClaudeUnifiedDialogOption['answer'],
  settingMutation?: ClaudeUnifiedDialogOption['settingMutation'],
): ClaudeUnifiedDialogOption {
  return {
    choice,
    label,
    description,
    answer: typeof answer === 'string' ? { kind: 'literal', text: answer } : answer,
    ...(settingMutation ? { settingMutation } : {}),
  };
}

function resolveSelectionAnswer(
  state: ClaudeScreenState,
  fallbackText: string | null,
  matchers: readonly RegExp[],
): ClaudeUnifiedDialogOption['answer'] {
  const presentation = state.visibleDialogSelection;
  const matches = presentation?.options.filter((candidate) => (
    matchers.some((matcher) => matcher.test(candidate.label.trim()))
  ));
  if (!presentation || matches?.length !== 1) {
    return fallbackText !== null && presentation?.kind !== 'focused'
      ? { kind: 'literal', text: fallbackText }
      : { kind: 'unavailable' };
  }
  const match = matches[0]!;
  return presentation.kind === 'indexed' && match.shortcut
    ? { kind: 'literal', text: match.shortcut }
    : { kind: 'selection', targetLabel: match.label };
}

function exactLabelMatcher(label: string): RegExp {
  return new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'iu');
}

export const CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY: readonly ClaudeUnifiedRecognizedDialogRegistryEntry[] = Object.freeze([
  {
    dialogId: 'switch_model',
    detectorStateKey: 'switchModelDialogVisible',
    owner: { kind: 'slash_controls', controlKeys: ['model'] },
    questionId: 'claudeUnifiedTerminalSwitchModel',
    requestReason: 'claude_unified_terminal_switch_model',
    header: 'Claude model',
    question: 'Claude is asking whether to switch models.',
    options: (state) => [
      option('confirm', 'Switch model', 'Confirm Claude\'s model switch.', resolveSelectionAnswer(state, '1', [/^yes\b.*\bswitch\b/iu])),
      option('cancel', 'Keep current model', 'Dismiss the model switch.', resolveSelectionAnswer(state, '2', [/^no\b/iu, /^keep\b/iu, /^cancel\b/iu])),
    ],
  },
  {
    dialogId: 'usage_limit',
    detectorStateKey: 'usageLimitDialogVisible',
    owner: { kind: 'prompt_injection', controlKeys: [] },
    questionId: 'claudeUnifiedTerminalUsageLimit',
    requestReason: 'claude_unified_terminal_usage_limit',
    header: 'Claude usage limit',
    question: 'Claude reached a usage limit. What should it do?',
    options: (state) => state.visibleDialogSelection?.options.map((dialogOption, index) => option(
      dialogOption.shortcut ?? `option_${index + 1}`,
      dialogOption.label,
      'Send this exact visible choice to Claude.',
      dialogOption.shortcut
        ? { kind: 'literal', text: dialogOption.shortcut }
        : { kind: 'selection', targetLabel: dialogOption.label },
    )) ?? [],
  },
  {
    dialogId: 'resume_choice',
    // resume_choice is a startup-only dialog owned exclusively by the startup resume resolver (its
    // dedicated single publisher). The generalized dialog-choice broker must never publish it too, or
    // startup double-publishes one dialog into two needs-attention requests. The probe treats this
    // `resume_startup` owner as owned DURING the startup window (defer) and fails OPEN afterward
    // (publish), so a resume dialog surfacing post-startup is never silently deferred.
    detectorStateKey: 'resumeChoiceDialogVisible',
    owner: { kind: 'resume_startup', controlKeys: [] },
    questionId: 'claudeUnifiedTerminalResumeChoice',
    requestReason: 'claude_unified_terminal_resume_choice',
    header: 'Claude resume',
    question: 'How should Claude resume this session?',
    options: (state) => [
      option('resume_from_summary', 'Resume from summary', 'Resume faster from Claude\'s saved summary.', resolveSelectionAnswer(state, '1', [/^resume from summary\b/iu])),
      option(
        'always_resume_from_summary',
        'Always resume from summary',
        'Resume from Claude\'s saved summary now and remember this choice.',
        resolveSelectionAnswer(state, '1', [/^resume from summary\b/iu]),
        {
          settingId: 'claudeUnifiedTerminalResumeChoice',
          value: 'resume_from_summary',
        },
      ),
      option('resume_full_session', 'Resume full session', 'Load the full session context.', resolveSelectionAnswer(state, '2', [/^resume full session\b/iu])),
      option(
        'always_resume_full_session',
        'Always resume full session',
        'Load the full session context now and remember this choice.',
        resolveSelectionAnswer(state, '2', [/^resume full session\b/iu]),
        {
          settingId: 'claudeUnifiedTerminalResumeChoice',
          value: 'resume_full_session',
        },
      ),
    ],
  },
  {
    dialogId: 'safeguard_pause',
    detectorStateKey: 'safeguardPauseDialogVisible',
    owner: null,
    questionId: 'claudeUnifiedTerminalSafeguardChoice',
    requestReason: 'claude_unified_terminal_safeguard_choice',
    header: 'Claude paused',
    question: 'How should Claude continue?',
    options: (state) => state.safeguardPauseDialogOptions.map((dialogOption, index) => option(
      dialogOption.choice,
      dialogOption.label,
      dialogOption.choice === 'switch_model'
        ? 'Send Claude the chooser option to switch models and continue.'
        : 'Send Claude the chooser option to edit the prompt and retry.',
      resolveSelectionAnswer(state, String(index + 1), [exactLabelMatcher(dialogOption.label)]),
    )),
  },
  {
    dialogId: 'effort_change',
    detectorStateKey: 'effortChangeDialogVisible',
    owner: { kind: 'slash_controls', controlKeys: ['reasoningEffort', 'launchOption'] },
    questionId: 'claudeUnifiedTerminalEffortChange',
    requestReason: 'claude_unified_terminal_effort_change',
    header: 'Claude effort',
    question: 'Claude is asking whether to change the effort level.',
    options: (state) => {
      const target = state.effortChangeDialogTarget;
      return [
        option(
          'confirm',
          target ? `Switch to ${target}` : 'Change effort',
          'Apply the effort-level change in Claude.',
          resolveSelectionAnswer(state, '1', [/^yes\b.*(?:switch|change)/iu, /^switch\b/iu]),
        ),
        option('cancel', 'Keep current effort', 'Dismiss the effort-level change.', resolveSelectionAnswer(state, '2', [/^no\b/iu, /^keep\b/iu, /^cancel\b/iu])),
      ];
    },
  },
  {
    // Claude suppresses every hook source until workspace trust is accepted, so the normal
    // PermissionRequest bridge cannot bootstrap this provider-owned prompt. Keep this narrow trust
    // decision in the canonical terminal dialog owner and require an explicit user choice; never
    // infer or auto-accept workspace trust.
    dialogId: 'trust_folder',
    detectorStateKey: 'trustFolderPromptVisible',
    owner: null,
    questionId: 'claudeUnifiedTerminalTrustFolder',
    requestReason: 'claude_unified_terminal_trust_folder',
    header: 'Trust this folder',
    question: 'Claude needs your permission to trust and run code from this folder.',
    options: (state) => {
      const accept = resolveSelectionAnswer(state, null, [CLAUDE_WORKSPACE_TRUST_LABELS.accept]);
      const reject = resolveSelectionAnswer(state, null, [CLAUDE_WORKSPACE_TRUST_LABELS.reject]);
      if (accept.kind === 'unavailable' || reject.kind === 'unavailable') return [];
      return [
        option('trust_once', 'Trust and proceed', 'Trust this workspace for this prompt.', accept),
        option(
          'always_trust_happier_workspaces',
          'Always trust Happier workspaces',
          'Trust this prompt and remember the choice for future Claude workspaces opened by Happier.',
          accept,
          { settingId: 'claudeUnifiedTerminalWorkspaceTrust', value: 'always_trust_happier_workspaces' },
        ),
        option('reject_once', 'Do not trust', 'Reject this workspace for this prompt.', reject),
        option(
          'always_reject_happier_workspaces',
          'Always reject Happier workspaces',
          'Reject this prompt and remember the choice for future Claude workspaces opened by Happier.',
          reject,
          { settingId: 'claudeUnifiedTerminalWorkspaceTrust', value: 'always_reject_happier_workspaces' },
        ),
      ];
    },
  },
]);

const ENTRY_BY_ID = new Map(
  CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY.map((entry) => [entry.dialogId, entry] as const),
);

const BLOCKED_REASON_BY_DIALOG_ID: Readonly<Record<ClaudeUnifiedDialogId, ClaudeUnifiedDialogBlockedReason>> = {
  switch_model: 'switch_model_dialog',
  usage_limit: 'usage_limit_dialog',
  resume_choice: 'resume_choice_dialog',
  safeguard_pause: 'safeguard_pause_dialog',
  effort_change: 'effort_change_dialog',
  trust_folder: 'trust_folder_prompt',
  ask_user_question: 'ask_user_question',
  tool_permission: 'permission_prompt',
  unrecognized_confirmation: 'unrecognized_confirmation_dialog',
};

const DIALOG_BLOCKED_REASONS = new Set<ClaudeUnifiedDialogBlockedReason>(
  Object.values(BLOCKED_REASON_BY_DIALOG_ID),
);

export function getClaudeUnifiedRecognizedDialogRegistryEntry(
  dialogId: ClaudeUnifiedRecognizedDialogId,
): ClaudeUnifiedRecognizedDialogRegistryEntry {
  const entry = ENTRY_BY_ID.get(dialogId);
  if (!entry) throw new Error(`unknown_claude_unified_dialog:${dialogId}`);
  return entry;
}

export function isClaudeUnifiedRegisteredDialogVisible(
  state: ClaudeScreenState,
  entry: ClaudeUnifiedRecognizedDialogRegistryEntry,
): boolean {
  return state[entry.detectorStateKey] === true;
}

export function resolveClaudeUnifiedRegisteredDialogOption(
  state: ClaudeScreenState,
  entry: ClaudeUnifiedRecognizedDialogRegistryEntry,
  choice: string,
): ClaudeUnifiedDialogOption | null {
  return entry.options(state).find((candidate) => candidate.choice === choice) ?? null;
}

const AUTO_MODE_SAFETY_NOTIFICATION = "Auto mode can't check actions in this session and needs your choice";

export function isClaudeAutoModeSafetyNotification(payload: Readonly<Record<string, unknown>>): boolean {
  return payload.notification_type === 'agent_needs_input' && payload.message === AUTO_MODE_SAFETY_NOTIFICATION;
}

export function createClaudeUnifiedUnrecognizedDialogNotice(): Extract<ClaudeUnifiedVisibleUnrecognizedDialog, { mode: 'notice' }> {
  const notice = CLAUDE_UNIFIED_UNRECOGNIZED_DIALOG_NOTICE;
  return {
    kind: 'unrecognized',
    mode: 'notice',
    dialogId: 'unrecognized_confirmation',
    owner: null,
    questionId: notice.questionId,
    requestReason: notice.requestReason,
    header: notice.header,
    question: notice.question,
    context: [],
    options: notice.options,
  };
}

export const CLAUDE_UNIFIED_MODEL_PICKER_QUESTION_ID = 'claudeUnifiedTerminalModelPicker';

export function resolveClaudeUnifiedVisibleDialog(state: ClaudeScreenState): ClaudeUnifiedVisibleDialog | null {
  for (const entry of CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY) {
    if (!isClaudeUnifiedRegisteredDialogVisible(state, entry)) continue;
    const options = entry.options(state);
    if (entry.dialogId === 'trust_folder' && options.length === 0) return createClaudeUnifiedUnrecognizedDialogNotice();
    return {
      kind: 'recognized',
      dialogId: entry.dialogId,
      detectorStateKey: entry.detectorStateKey,
      owner: entry.owner,
      questionId: entry.questionId,
      requestReason: entry.requestReason,
      header: entry.header,
      question: entry.question,
      options,
      sourceSignature: state.visibleNumberedDialog?.signature ?? null,
    };
  }
  if (state.modelPickerVisible) {
    return {
      ...createClaudeUnifiedUnrecognizedDialogNotice(),
      notice: 'provider',
      questionId: CLAUDE_UNIFIED_MODEL_PICKER_QUESTION_ID,
      header: 'Claude’s model picker is open',
      question: 'Close the model picker in the terminal to deliver queued messages.',
      context: [CLAUDE_UNIFIED_MODEL_PICKER_QUESTION_ID],
    };
  }
  if (state.autoModeSafetyDialogVisible) {
    return {
      ...createClaudeUnifiedUnrecognizedDialogNotice(),
      notice: 'provider',
      header: 'Claude needs you in the terminal',
      question: AUTO_MODE_SAFETY_NOTIFICATION,
      context: [AUTO_MODE_SAFETY_NOTIFICATION],
    };
  }
  if (state.unrecognizedConfirmationDialogVisible) {
    const generic = state.unrecognizedConfirmationDialog;
    if (generic) {
      return {
        kind: 'unrecognized',
        mode: 'generic',
        dialogId: 'unrecognized_confirmation',
        owner: null,
        questionId: 'claudeUnifiedTerminalGenericDialog',
        requestReason: 'claude_unified_terminal_generic_dialog',
        header: 'Claude needs attention',
        question: generic.context.join('\n'),
        context: generic.context,
        signature: generic.signature,
        options: generic.options.map((candidate) => option(
          candidate.choice,
          candidate.label,
          'Send this exact visible choice to Claude.',
          generic.confirmKey
            ? { kind: 'key', key: generic.confirmKey }
            : state.visibleDialogSelection?.kind === 'focused'
            ? { kind: 'selection', targetLabel: candidate.label }
            : { kind: 'literal', text: candidate.choice },
        )),
      };
    }
    return createClaudeUnifiedUnrecognizedDialogNotice();
  }
  return null;
}

export function hasClaudeUnifiedVisibleDialog(state: ClaudeScreenState): boolean {
  return resolveClaudeUnifiedVisibleDialog(state) !== null;
}

export function resolveClaudeUnifiedDialogBlockedReason(
  state: ClaudeScreenState,
): ClaudeUnifiedDialogBlockedReason | null {
  const dialog = resolveClaudeUnifiedVisibleDialog(state);
  return dialog ? BLOCKED_REASON_BY_DIALOG_ID[dialog.dialogId] : null;
}

export function isClaudeUnifiedDialogBlockedReason(
  value: unknown,
): value is ClaudeUnifiedDialogBlockedReason {
  return typeof value === 'string' && DIALOG_BLOCKED_REASONS.has(value as ClaudeUnifiedDialogBlockedReason);
}

function normalizeChoiceToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/gu, '_');
}

/**
 * Build the `AskUserQuestion` input published to the needs-attention UI for a visible dialog. The
 * `happierDialog` envelope is a STRUCTURAL discriminator (kind + dialogId + optional notice) so the
 * app presentation boundary can localize labels without text-matching the English strings, and the
 * submitted answer is a stable `option.choice` token rather than a translated label.
 */
export function buildClaudeUnifiedDialogQuestion(dialog: ClaudeUnifiedVisibleDialog): Readonly<{
  input: Readonly<Record<string, unknown>>;
  options: readonly ClaudeUnifiedDialogOption[];
  terminalOnly: boolean;
}> {
  const options = dialog.kind === 'recognized'
    ? dialog.options.filter((entry) => entry.answer.kind !== 'unavailable')
    : dialog.options;
  if (dialog.kind === 'recognized' && options.length === 0) {
    return buildClaudeUnifiedDialogQuestion(createClaudeUnifiedUnrecognizedDialogNotice());
  }
  if (dialog.kind === 'native' && dialog.dialogId === 'ask_user_question') {
    return {
      input: {
        happierDialog: { kind: 'recognized', dialogId: dialog.dialogId, secondaryAction: 'open_terminal' },
        questions: dialog.questions,
      },
      options,
      terminalOnly: false,
    };
  }
  const feedback = dialog.kind === 'native' ? dialog.permissionPresentation?.feedback : undefined;
  const happierDialog = dialog.kind === 'unrecognized'
    ? dialog.mode === 'generic'
      ? {
        kind: 'unrecognized', mode: 'generic', dialogId: dialog.dialogId,
        signature: dialog.signature, secondaryAction: 'open_terminal',
      }
      : {
        kind: 'unrecognized', mode: 'notice', dialogId: dialog.dialogId, action: 'open_terminal',
        ...(dialog.notice ? { notice: dialog.notice } : {}),
      }
    : {
      kind: 'recognized', dialogId: dialog.dialogId, secondaryAction: 'open_terminal',
      ...(options.length < dialog.options.length ? { hasTerminalOnlyOptions: true } : {}),
    };
  return {
    input: {
      happierDialog,
      questions: [{
        id: dialog.questionId,
        header: dialog.header,
        question: dialog.question,
        multiSelect: false,
        ...(feedback ? { freeform: { multiline: true } } : {}),
        options: options.filter((_, index) => index !== feedback?.optionIndex).map((entry) => ({
          choice: entry.choice,
          label: entry.label,
          description: entry.description,
          ...(entry.settingMutation ? { settingMutation: entry.settingMutation } : {}),
        })),
      }],
    },
    options,
    terminalOnly: dialog.kind === 'unrecognized' && dialog.mode === 'notice',
  };
}

/** Only structural dialog facts may leave the private native presentation in traces. */
export function buildClaudeUnifiedDialogTraceSummary(dialog: ClaudeUnifiedVisibleDialog) {
  const questions = dialog.kind === 'native' && dialog.dialogId === 'ask_user_question' ? dialog.questions : null;
  return {
    kind: dialog.kind === 'unrecognized' ? 'unrecognized' : 'recognized',
    ...(/^[a-z0-9_]{1,80}$/.test(dialog.dialogId) ? { id: dialog.dialogId } : {}),
    ...(dialog.kind === 'unrecognized' ? { mode: dialog.mode } : {}),
    itemCount: questions ? questions.length : 1,
    optionCount: questions
      ? questions.reduce<number>((count, question) => count + (question && typeof question === 'object'
        && 'options' in question && Array.isArray(question.options) ? question.options.length : 0), 0)
      : dialog.options.length,
  };
}

/** Full visible identity used for request replacement and the final pre-byte recapture guard. */
export function getClaudeUnifiedDialogIdentity(dialog: ClaudeUnifiedVisibleDialog): string {
  if (dialog.kind === 'native') {
    // A tab, focus move or checkbox is progress inside this occurrence. Only a new tool call
    // or a changed native permission scope replaces the published request.
    return JSON.stringify({
      dialogId: dialog.dialogId, occurrenceId: dialog.occurrenceId,
      toolName: dialog.toolName, toolInput: dialog.toolInput,
      ...(dialog.dialogId === 'tool_permission'
        ? {
          // Claude's unattended safety countdown changes the display, not the permission.
          context: dialog.permissionPresentation?.context.replace(
            /(Claude\s+Code\s+will\s+automatically\s+block\s+this\s+request\s+in\s+)\d+:\d{2}(,)/u,
            '$1<countdown>$2',
          ),
          options: dialog.options,
        }
        : {}),
    });
  }
  return JSON.stringify({
    dialogId: dialog.dialogId,
    kind: dialog.kind,
    mode: dialog.kind === 'unrecognized' ? dialog.mode : 'recognized',
    context: dialog.kind === 'unrecognized' ? dialog.context : [dialog.header, dialog.question],
    signature: dialog.kind === 'unrecognized' && dialog.mode === 'generic' ? dialog.signature : null,
    sourceSignature: dialog.kind === 'recognized' ? dialog.sourceSignature : null,
    options: dialog.options.map((candidate) => ({
      choice: candidate.choice,
      label: candidate.label,
      answer: candidate.answer,
      settingMutation: candidate.settingMutation ?? null,
    })),
  });
}

/**
 * Map a decision's `answers` payload back to a registry option WITHOUT re-matching terminal text.
 * Matches the returned value against the stable `choice` token first, then the option label, so both
 * `{ choice }`-submitting UIs and label-submitting UIs resolve to the same recipe.
 */
export function resolveClaudeUnifiedDialogSelectedOption(
  answers: Readonly<Record<string, unknown>> | null | undefined,
  options: readonly ClaudeUnifiedDialogOption[],
): ClaudeUnifiedDialogOption | null {
  if (!answers) return null;
  for (const value of Object.values(answers)) {
    const answer = typeof value === 'string'
      ? value
      : Array.isArray(value) && value.length === 1 && typeof value[0] === 'string'
        ? value[0]
        : null;
    if (answer === null) continue;
    const normalized = normalizeChoiceToken(answer);
    const match = options.find((candidate) => (
      normalizeChoiceToken(candidate.choice) === normalized
      || normalizeChoiceToken(candidate.label) === normalized
    ));
    if (match) return match;
  }
  return null;
}

import type { LocalVoiceAgentToolResultEntry } from '@/voice/tools/localVoiceEffectOutcomeCustody';
import { formatVoiceToolResultsFollowUp, VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX } from '@happier-dev/protocol/voice/toolResultsChannel';
import { ACTION_INVOKE_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { FILE_VIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { resolveVoiceToolResultHumanSummary } from './resolveVoiceToolResultHumanSummary';
import { isHeldApprovalToolResult, VOICE_FINISH_AFTER_READOUT_INSTRUCTION } from './spokenActionOutcome';
import { compactVoiceToolResultForProvider, isVoiceToolResultBlockedByPrivacy, redactVoiceActionExecutionResultForProvider, redactVoiceToolResultForProvider, redactVoiceToolResultValue,
  type VoiceToolResultRedactionPrefs } from './redactVoiceToolResult';
import { resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';

function projectVoiceToolResults(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
  forDelivery: boolean,
): ReadonlyArray<LocalVoiceAgentToolResultEntry> {
  return toolResults.map(entry => {
    const resultOwner = resolveVoiceExecutionSpec(entry.t, entry.args)?.id ?? entry.t;
    if (isVoiceToolResultBlockedByPrivacy(resultOwner, prefs)) {
      return { t: entry.t, args: null, result: redactVoiceToolResultForProvider(resultOwner, null, prefs) };
    }
    const wrapped = entry.t === VOICE_ACTION_EXECUTE_TOOL_NAME;
    const result = wrapped
      ? redactVoiceActionExecutionResultForProvider(resultOwner, entry.result, prefs)
      : redactVoiceToolResultForProvider(resultOwner, entry.result, prefs);
    const omitArguments = resultOwner === ACTION_INVOKE_ACTION_ID_V1 || resultOwner === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID
      || (resultOwner === FILE_VIEW_GET_ACTION_ID_V1 && !prefs.shareFilePaths);
    const args = omitArguments ? null : redactVoiceToolResultValue(entry.args, prefs);
    const summary = resolveVoiceToolResultHumanSummary({ toolName: entry.t, toolInput: omitArguments ? entry.args : args,
      toolResult: result, shareFilePaths: prefs.shareFilePaths, shareSessionSummary: prefs.shareSessionSummary });
    const body = forDelivery ? compactVoiceToolResultForProvider(resultOwner, result, wrapped) : result;
    return {
      t: entry.t,
      // The provider already owns this call. Repeating input would disclose Action
      // operands or an ephemeral current-UI command id in the result channel.
      args,
      result: !summary ? body : body && typeof body === 'object' && !Array.isArray(body)
        ? { ...body, summary } : { summary, value: body },
    };
  });
}

/** Retain the full privacy-projected result for host readers and approval custody. */
export function projectVoiceToolResultsForFollowUp(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
): ReadonlyArray<LocalVoiceAgentToolResultEntry> {
  return projectVoiceToolResults(toolResults, prefs, false);
}

export function projectVoiceToolResultsForDelivery(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
): ReadonlyArray<LocalVoiceAgentToolResultEntry> {
  return projectVoiceToolResults(toolResults, prefs, true);
}

export function buildToolResultsFollowUpPrompt(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
  afterReadout: boolean | 'uncertain_send' = false,
): string {
  const projected = projectVoiceToolResultsForDelivery(toolResults, prefs);
  projected.forEach(({ result }, index) => toolResults[index]?.onApprovalLookupDelivered?.(result));
  const hasErrors = projected.some(({ result }) => result !== null && typeof result === 'object'
    && !isHeldApprovalToolResult(result)
    && (('ok' in result && result.ok === false) || ('errorCode' in result && typeof result.errorCode === 'string')));
  const failure = 'Report what happened, including any completed steps. For a failed action, explain the failure plainly. Do not claim completion or repeat a requested success token for unfinished work. Do not retry interrupted work.';
  const report = 'Report the actual outcome, including pending, unknown or approval-required outcomes. Confirm completion only when the result establishes it.';
  const instruction = afterReadout === 'uncertain_send'
    ? 'The app presents the send outcome. Do not report the send or attempt any Actions. Answer only questions independent of the send. End silently if there are none.'
    : afterReadout
      ? [VOICE_FINISH_AFTER_READOUT_INSTRUCTION, ...(hasErrors ? [failure] : [])].join(' ')
      : hasErrors ? failure : report;
  return formatVoiceToolResultsFollowUp({ toolResults: projected })
    + '\n' + VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX + ' ' + instruction;
}

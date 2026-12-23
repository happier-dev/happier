import type { LocalVoiceAgentToolResultEntry } from '@/voice/tools/localVoiceEffectOutcomeCustody';
import { formatVoiceToolResultsFollowUp, VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX } from '@happier-dev/protocol/voice/toolResultsChannel';
import { ACTION_INVOKE_ACTION_ID_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { FILE_VIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { resolveVoiceToolResultHumanSummary } from './resolveVoiceToolResultHumanSummary';
import { isHeldApprovalToolResult } from './spokenActionOutcome';
import { isVoiceToolResultBlockedByPrivacy, redactVoiceActionExecutionResultForProvider, redactVoiceToolResultForProvider, redactVoiceToolResultValue,
  type VoiceToolResultRedactionPrefs } from './redactVoiceToolResult';
import { resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';

/** Preserve the owner's selection, paging and completeness; only privacy projects its data. */
export function projectVoiceToolResultsForFollowUp(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
): ReadonlyArray<LocalVoiceAgentToolResultEntry> {
  return toolResults.map(entry => {
    const resultOwner = resolveVoiceExecutionSpec(entry.t, entry.args)?.id ?? entry.t;
    if (isVoiceToolResultBlockedByPrivacy(resultOwner, prefs)) {
      return { t: entry.t, args: null, result: { ok: false, errorCode: 'privacy_disabled', errorMessage: 'privacy_disabled' } };
    }
    const result = entry.t === VOICE_ACTION_EXECUTE_TOOL_NAME
      ? redactVoiceActionExecutionResultForProvider(resultOwner, entry.result, prefs)
      : redactVoiceToolResultForProvider(resultOwner, entry.result, prefs);
    const omitArguments = resultOwner === ACTION_INVOKE_ACTION_ID_V1 || resultOwner === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID
      || (resultOwner === FILE_VIEW_GET_ACTION_ID_V1 && !prefs.shareFilePaths);
    const args = omitArguments ? null : redactVoiceToolResultValue(entry.args, prefs);
    const summary = resolveVoiceToolResultHumanSummary({ toolName: entry.t, toolInput: omitArguments ? entry.args : args,
      toolResult: result, shareFilePaths: prefs.shareFilePaths, shareSessionSummary: prefs.shareSessionSummary });
    return {
      t: entry.t,
      // The provider already owns this call. Repeating input would disclose Action
      // operands or an ephemeral current-UI command id in the result channel.
      args,
      result: !summary ? result : result && typeof result === 'object' && !Array.isArray(result)
        ? { ...result, summary } : { summary, value: result },
    };
  });
}

export function buildToolResultsFollowUpPrompt(
  toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>,
  prefs: VoiceToolResultRedactionPrefs,
): string {
  const hasErrors = toolResults.some(({ result }) => result !== null && typeof result === 'object'
    && !isHeldApprovalToolResult(result)
    && (('ok' in result && result.ok === false) || ('errorCode' in result && typeof result.errorCode === 'string')));
  const instruction = hasErrors
    ? VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX + ' At least one action failed. Do not claim success, do not repeat a requested success token, and explain the failure plainly.'
    : VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX + ' Report the actual outcome, including pending, unknown or approval-required outcomes. Confirm completion only when the result establishes it.';
  return formatVoiceToolResultsFollowUp({ toolResults: projectVoiceToolResultsForFollowUp(toolResults, prefs) }) + '\n' + instruction;
}

import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { storage } from '@/sync/domains/state/storage';
import { serializeVoiceActionExecuteResult } from '@/voice/tools/voiceActionResult';
import { VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';
import type { VoiceRequestEnd } from '@/voice/visual/voiceWaitingRequest';

import { redactVoiceActionExecutionResultForProvider, redactVoiceToolResultValue } from './redactVoiceToolResult';
import { resolveVoiceToolResultHumanSummary } from './resolveVoiceToolResultHumanSummary';

/** How a request that waited for the person's tap ended, with the same result and words its tool call would have carried. */
export function formatVoiceRequestReport({ actionId, input, result }: VoiceRequestEnd, continues: boolean): string {
    const prefs = readVoicePrivacySettings(storage.getState().settings);
    const projected = redactVoiceActionExecutionResultForProvider(actionId,
        JSON.parse(serializeVoiceActionExecuteResult(actionId, result, { canonicalResult: true })), prefs);
    const summary = resolveVoiceToolResultHumanSummary({ toolName: VOICE_ACTION_EXECUTE_TOOL_NAME,
        toolInput: redactVoiceToolResultValue({ actionId, input }, prefs), toolResult: projected,
        shareFilePaths: prefs.shareFilePaths, shareSessionSummary: prefs.shareSessionSummary });
    const next = continues ? 'The person approved it. Tell them how it went, then go on with what they asked for.'
        : result.ok ? 'Tell them how it went.'
        : result.errorCode === 'approval_rejected' ? 'The person said no. Tell them once that nothing was done. Do not ask for it again unless they ask.'
        : isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? 'It may have been done. Tell them to check. Do not do it again unless they ask.'
        : 'Tell them what happened, including any completed steps. Do not do it again unless they ask.';
    return `The request that waited for the person's tap has ended: ${JSON.stringify({ actionId, ...(summary ? { summary } : {}), result: projected })}\n${next}`;
}

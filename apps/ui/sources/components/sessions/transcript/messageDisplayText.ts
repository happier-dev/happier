import { readCodexSpendLimitCode } from '@happier-dev/protocol/agents/codex/spendLimit';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import type { Settings } from '@/sync/domains/settings/settings';
import { normalizeVoiceAgentTurnTranscriptText } from '@happier-dev/agents';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import {
    readUnsupportedContentMeta,
    resolveUnsupportedContentPresentation,
    type UnsupportedContentKind,
    type UnsupportedContentPresentation,
} from '@happier-dev/session-core/messages';
import { parseHappierMetaEnvelope } from './structured/happierMetaEnvelope';
export { readTranscriptAttachmentsMeta } from './structured/happierMetaEnvelope';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { t } from '@/text';
import { readPageEditorNeedsCode } from '@/sync/domains/browser/pageEdits/readPageEditorNeedsCode';
import { resolveUnsupportedContentLabel } from '@/sync/domains/messages/resolveUnsupportedContentLabel';
import { readAgentStartupFailureCode, SESSION_PREPARATION_FAILURE_PREVIEWS, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { EXECUTION_RUN_TOOL_REFUSED } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readSessionModelTransitionFailureStatus } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { isRuntimeIssueMessageMeta, readRuntimeIssueMessageMeta } from './events/runtimeIssueMessage';
import { presentSessionTeamCredentialDenial } from '../presentation/sessionTeamCredentialDenialPresentation';
import { presentSessionAgentAuthRequired } from '../presentation/sessionAgentAuthRequiredPresentation';
import { formatSessionFailureLine, isAgentsAtOnceLimitIssue, isSessionNativeConversationUnreachable, isUsageLimitedRuntimeIssue, presentExecutionRunFailure, presentSessionRuntimeIssue } from '../presentation/sessionRuntimeIssuePresentation';
import { resolveSessionStartFailureNotice } from '../startFailure/sessionStartFailureNotice';
import '@/components/tools/shell/approvals/approvalFailureOutcome';
import {
    prepareUserTextMessageBody,
    readableMessageText,
    type UserTextMessageDisplayOptions,
} from './userMessageDisplayText';
export {
    prepareUserTextMessageBody,
    readableMessageText,
    readableMessageTextWithReferences,
    stripLegacyAttachmentsBlock,
} from './userMessageDisplayText';

type TranscriptMessageBodyOptions = UserTextMessageDisplayOptions & Readonly<{ nowMs?: number; configuredAgentTitle?: string }>;

export type TranscriptMessageDisplayOptions = TranscriptMessageBodyOptions & Readonly<{
    debugInformationEnabled?: boolean;
    thinkingDisplayMode?: Settings['sessionThinkingDisplayMode'];
}>;

export type TranscriptMessageDisplayText = Readonly<{
    text: string | null;
    unsupportedContentText: string | null;
    isVoiceAgentTurn: boolean;
    providerKeyError?: ProviderErrorV1;
}>;

export function resolveTranscriptMessageDisplayText(
    message: UserTextMessage | AgentTextMessage,
    options: TranscriptMessageDisplayOptions,
): TranscriptMessageDisplayText {
    const prepared = prepareTranscriptMessageBody(message, options);
    const { isVoiceAgentTurn } = prepared;
    const unsupportedKind = readUnsupportedContentMeta(message.meta);
    const presentation = unsupportedKind
        ? resolveUnsupportedContentPresentation({ kind: unsupportedKind, debugInformationEnabled: options.debugInformationEnabled ?? false })
        : null;
    const unsupportedContentText = unsupportedKind && presentation
        ? resolveUnsupportedContentText({ kind: unsupportedKind, presentation, rawText: message.text })
        : null;
    if (presentation === 'hidden' || (message.kind === 'agent-text' && message.isThinking && options.thinkingDisplayMode === 'hidden')) {
        return { text: null, unsupportedContentText, isVoiceAgentTurn };
    }
    const text = unsupportedContentText ?? prepared.text;
    return { text, unsupportedContentText, isVoiceAgentTurn, providerKeyError: prepared.providerKeyError };
}

/** The host's failure line ends in the bare code when the Agent gave no words (`runtimeFailureTranscript`). */
function rowSaysOnlyTheCode(issue: SessionRuntimeIssueV1, text: string): boolean {
    const line = text.trim();
    return line === issue.code || line.endsWith(`: ${issue.code}`);
}

/** Body preprocessing is shared with copy selection, which has its own eligibility contract. */
export function prepareTranscriptMessageBody(
    message: UserTextMessage | AgentTextMessage,
    options: TranscriptMessageBodyOptions,
): Pick<TranscriptMessageDisplayText, 'text' | 'isVoiceAgentTurn' | 'providerKeyError'> {
    if (message.kind === 'user-text') {
        return prepareUserTextMessageBody(message, options);
    }
    const isLegacyVoiceAgentTurn = parseHappierMetaEnvelope(message.meta)?.kind === 'voice_agent_turn.v1';
    const origin = readConversationTurnOriginV1FromMessageMeta(message.meta);
    const isVoiceAgentTurn = isLegacyVoiceAgentTurn || origin?.modality === 'voice';
    const runtimeIssue = !message.isThinking
        ? readRuntimeIssueMessageMeta(message.meta) : null;
    const teamDenial = !message.isThinking
        ? presentSessionTeamCredentialDenial({ issue: runtimeIssue,
            // History has no catalog-name projection; do not infer one from
            // owner-private metadata or fetch a catalog per failure row.
            resolveResourceDisplayName: () => null })
        : null;
    const agentAuth = !message.isThinking
        ? presentSessionAgentAuthRequired(runtimeIssue, options.configuredAgentTitle)
        : null;
    const presentedIssue = runtimeIssue ? presentSessionRuntimeIssue(runtimeIssue, {
        sessionRestart: options.sessionRestart,
        nowMs: options.nowMs,
        configuredAgentTitle: options.configuredAgentTitle,
        nativeTranscriptFailureText: message.meta?.runtimeIssueHasNativeReason ? message.text : undefined,
    }) : null;
    const usageLimitIssue = isUsageLimitedRuntimeIssue(runtimeIssue) ? presentedIssue : null;
    const showNativeReason = message.meta?.runtimeIssueHasNativeReason
        && !presentedIssue?.providerKeyError
        && !presentedIssue?.transcriptNativeReasonInDetails
        && !(runtimeIssue?.source === 'auth_error' && presentedIssue?.transcriptSummary);
    // Every failure row reads as one line through the line owner: what failed · its cause, ending as a sentence.
    const runtimeFailure = isSessionNativeConversationUnreachable(runtimeIssue?.code)
        ? formatSessionFailureLine([t('session.resumeConversationUnavailable')])
        : !message.isThinking && isEmbedWindowContext() && isRuntimeIssueMessageMeta(message.meta)
        // The host's row can name the owner's Provider, account or computer; an older one has only its code.
        ? formatSessionFailureLine([presentedIssue?.summary ?? t('session.embedded.answerFailed')])
        : runtimeIssue?.code === EXECUTION_RUN_TOOL_REFUSED
        ? presentExecutionRunFailure({ code: runtimeIssue.code, refusedTool: message.meta?.runtimeRefusedToolV1 })?.message ?? null
        : presentedIssue?.recoveryAction === 'choose_model'
        ? formatSessionFailureLine([presentedIssue.summary], presentedIssue.transcriptModelDetail)
        : usageLimitIssue
        // The spend-cap sentence travels in the private diagnostic row.
        ? showNativeReason && readCodexSpendLimitCode(runtimeIssue?.failureCause?.providerErrorCode) !== undefined
            ? formatSessionFailureLine([message.text])
            : formatSessionFailureLine([usageLimitIssue.summary,
                isAgentsAtOnceLimitIssue(runtimeIssue) ? t('planSurface.quotaLive.agents') : usageLimitIssue.reset])
        : presentedIssue?.transcriptRecovery
        ? formatSessionFailureLine([message.text, presentedIssue.transcriptRecovery])
        : runtimeIssue && (presentedIssue?.transcriptSummary
            || (presentedIssue?.unexplained && message.meta?.runtimeIssueHasNativeReason))
        ? formatSessionFailureLine([showNativeReason ? message.text : presentedIssue.transcriptSummary])
        : readAgentStartupFailureCode(runtimeIssue?.code) !== null
        ? (showNativeReason
            ? formatSessionFailureLine([message.text])
            : formatSessionFailureLine([presentedIssue?.message], runtimeIssue?.failureCause?.providerErrorMessage))
        // A refused model change reads as its status; the Agent's own words wait in the row's Details.
        : readSessionModelTransitionFailureStatus(runtimeIssue?.code) !== null
            ? formatSessionFailureLine([presentedIssue?.message])
        // Other closed startup causes (preparation) read exactly as the Session's start-failure banner.
        : runtimeIssue && Object.hasOwn(SESSION_PREPARATION_FAILURE_PREVIEWS, runtimeIssue.code)
            ? formatSessionFailureLine([resolveSessionStartFailureNotice({ issue: runtimeIssue, sessionActive: false })?.message])
        // A failure no known cause explains reads as the plain line; the Agent's own text (SDK output, paths)
        // waits in Details. Rows with a known cause keep the words written for them, unless the Agent gave none and
        // the row would only repeat its code ("Codex turn failed: codex_continuation_unreachable").
        : runtimeIssue ? (rowSaysOnlyTheCode(runtimeIssue, message.text)
            ? formatSessionFailureLine([presentedIssue?.summary])
            : presentedIssue?.unexplained ? presentedIssue.summary : null) : null;
    let text: string | null;
    if (teamDenial) text = formatSessionFailureLine([teamDenial.title, teamDenial.body]);
    else if (agentAuth) text = formatSessionFailureLine([agentAuth.title, agentAuth.message]);
    else if (runtimeFailure) text = runtimeFailure;
    else if (isLegacyVoiceAgentTurn) text = normalizeVoiceAgentTurnTranscriptText(message.text);
    else text = message.text;
    if (text !== null && message.isThinking) text = unwrapLegacyThinkingWrapper(text);
    if (text !== null) {
        const needsCode = message.isThinking ? null : readPageEditorNeedsCode(text);
        text = needsCode
            ? [readableMessageText(needsCode.answer), needsCode.wish].filter(Boolean).join('\n\n')
            : readableMessageText(text);
    }
    return { text, isVoiceAgentTurn, providerKeyError: presentedIssue?.providerKeyError };
}

export function resolveUnsupportedContentText(params: Readonly<{
    presentation: UnsupportedContentPresentation;
    kind: UnsupportedContentKind;
    rawText: string | null | undefined;
}>): string {
    if (params.presentation !== 'diagnostic') return resolveUnsupportedContentLabel(params.kind);
    const raw = typeof params.rawText === 'string' ? params.rawText.trim() : '';
    return raw.length > 0 ? raw : resolveUnsupportedContentLabel(params.kind);
}

export function unwrapLegacyThinkingWrapper(text: string): string {
    const match = text.match(/^\*Thinking\.\.\.\*\n\n\*([\s\S]*)\*$/);
    return match ? match[1] : text;
}

import type { TranscriptAccountActor, UserTextMessage } from '@happier-dev/session-core/messages';
import { normalizeVoiceAgentTurnTranscriptText } from '@happier-dev/agents';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import type { SessionReactionWakeMetaV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { readSessionHostOnboardingPresentationV1 } from '@happier-dev/protocol/sessions/creation/hostOnboardingPresentationV1';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { readManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { t } from '@/text';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { parseHappierMetaEnvelope, readTranscriptAttachmentsMeta } from './structured/happierMetaEnvelope';
import {
    resolveInlineMessageReference,
    resolveMessageStructuredReferences,
    type MessageStructuredReferences,
} from './references/messageStructuredReferences';
import { readApprovalResultReceiptText } from './references/approvalResultInput';
import { readWorkerUpdateInput } from '@/sync/domains/session/input/workerUpdateInput';
import { readInvestigationText } from '@/components/inbox/investigation/investigationText';
import { readChangedPlanWords } from '@/components/sessions/plans/changedPlanText';

export type UserTextMessageDisplayOptions = Readonly<{
    /** Selection callers already know whether an attachment row replaced the legacy suffix. */
    hasAttachmentBlockToStrip?: boolean;
    /** Only the Markdown chip renderer consumes the token-bearing source. */
    preserveInlineReferences?: boolean;
    accountActorViewerScope?: ServerAccountScope | null;
    /** The transcript source's (or held Session's) answer: 'unavailable' leaves restart advice out of failure rows. */
    sessionRestart?: 'unavailable';
}>;

export type PreparedTranscriptMessageBody = Readonly<{
    text: string | null;
    isVoiceAgentTurn: boolean;
}>;

export function formatSessionReactionWakeDisplayText(
    reaction: SessionReactionWakeMetaV1,
    accountActor?: TranscriptAccountActor | null,
    viewerScope: ServerAccountScope | null = null,
): string {
    const actor = accountActor ? resolveAccountActorPresentation(accountActor, viewerScope) : null;
    const items = {
        emoji: reaction.emoji,
        actor: actor ? (actor.isSelf ? undefined : actor.name) : resolveUnknownAccountActorName('sentence'),
        changedFrom: reaction.changedFrom,
    };
    return reaction.quote
        ? t('committedMessageActions.reactedToMessage', { ...items, quote: reaction.quote })
        : t('committedMessageActions.reacted', items);
}

type PresentDeclineReason = Parameters<typeof readApprovalResultReceiptText>[1];
let presentDeclineReason: PresentDeclineReason = () => null;

/** The approval wording says here how a declined check's reason reads, instead of being imported. */
export function registerDeclineReasonPresenter(present: PresentDeclineReason): void {
    presentDeclineReason = present;
}

function readHostOnboardingDisplayText(meta: unknown): string | null {
    const provenance = readSessionMessageProvenance(meta, 'stored');
    if (provenance?.kind !== 'host' || provenance.producer !== 'hostOnboarding') return null;
    const facts = readSessionHostOnboardingPresentationV1(meta);
    return facts
        ? `${facts.authorDisplayName ? t('botTemplates.firstRunFromAuthor', { name: facts.authorDisplayName })
            : t('botTemplates.firstRunFromTemplate', { name: facts.templateName })} · v${facts.templateVersion}`
        : t('message.provenanceFrom', { source: 'Happier' });
}

/** A manager notice is written for the Agent, in English and with Session ids; the person reads what changed. */
export function readManagerNoticeDisplayText(localId: string | null | undefined): string | null {
    const notice = readManagerNoticeLocalId(localId);
    return notice && t(notice.managerSessionId === null ? 'message.managerRemoved' : 'message.managerChanged');
}

/**
 * A user message as a person reads it: Session titles, the transcript and every list. Failure
 * presentation stays out of here, because the store reads titles and that wording reads the store.
 */
export function prepareUserTextMessageBody(
    message: UserTextMessage,
    options: UserTextMessageDisplayOptions = {},
): PreparedTranscriptMessageBody {
    const isLegacyVoiceAgentTurn = parseHappierMetaEnvelope(message.meta)?.kind === 'voice_agent_turn.v1';
    const origin = readConversationTurnOriginV1FromMessageMeta(message.meta);
    const isVoiceAgentTurn = isLegacyVoiceAgentTurn
        || origin?.modality === 'voice'
        || readSessionMessageProvenance(message.meta, 'stored')?.kind === 'voice';
    if (message.admittedReactionWake) {
        return {
            text: formatSessionReactionWakeDisplayText(message.admittedReactionWake, message.accountActor, options.accountActorViewerScope),
            isVoiceAgentTurn,
        };
    }
    const hostOnboarding = readHostOnboardingDisplayText(message.meta);
    if (hostOnboarding !== null) return { text: hostOnboarding, isVoiceAgentTurn };
    const managerNotice = readManagerNoticeDisplayText(message.localId);
    if (managerNotice !== null) return { text: managerNotice, isVoiceAgentTurn };
    const workerUpdate = readWorkerUpdateInput(message);
    if (workerUpdate !== null) return { text: workerUpdate.result ?? workerUpdate.headline, isVoiceAgentTurn };
    // A decided approval's result is the Agent's input; the person reads a receipt, never its payload.
    const approvalReceipt = readApprovalResultReceiptText(message, presentDeclineReason);
    if (approvalReceipt !== null) return { text: approvalReceipt, isVoiceAgentTurn };
    let text: string | null;
    if (message.displayText !== undefined) text = message.displayText;
    else if (isLegacyVoiceAgentTurn) text = normalizeVoiceAgentTurnTranscriptText(message.text);
    else if (options.hasAttachmentBlockToStrip ?? readTranscriptAttachmentsMeta(message.meta) !== null) {
        text = stripLegacyAttachmentsBlock(message.text);
    } else text = message.text;
    if (text !== null && (!options.preserveInlineReferences || readChangedPlanWords(text) !== null)) {
        text = readableMessageText(text, message.meta);
    }
    return { text, isVoiceAgentTurn };
}

/** Human readers never disclose token syntax; only typed message records supply markers. */
export function readableMessageText(text: string, meta?: unknown): string {
    const hostOnboarding = readHostOnboardingDisplayText(meta);
    if (hostOnboarding !== null) return hostOnboarding;
    const investigation = readInvestigationText(text);
    if (investigation !== null) return investigation;
    const changedPlan = readChangedPlanWords(text);
    if (changedPlan !== null) return `${t('session.planOutput.changedInChat')}\n\n${changedPlan}`;
    if (meta == null) return projectInlineReferenceLabelsV1(text);
    return readableMessageTextWithReferences(text, resolveMessageStructuredReferences({ text, meta }).inline);
}

/** Resource adapters supply typed bindings, never pretend their files are Session paths. */
export function readableMessageTextWithReferences(text: string, inline: MessageStructuredReferences['inline']): string {
    const tokens = scanInlineReferenceTokensV1(text);
    if (tokens.length === 0) return text;
    const chunks: string[] = [];
    let cursor = 0;
    for (const token of tokens) {
        const reference = resolveInlineMessageReference(inline, token.ref, text.slice(token.start, token.end), token.start);
        chunks.push(text.slice(cursor, token.start), reference?.marker ?? token.label);
        cursor = token.end;
    }
    chunks.push(text.slice(cursor));
    return chunks.join('');
}

export function stripLegacyAttachmentsBlock(text: string): string {
    const startTag = '[attachments]';
    const endTag = '[/attachments]';
    const start = text.indexOf(startTag);
    const end = text.indexOf(endTag);
    if (start < 0 || end < 0 || end <= start) return text;

    let stripStart = start;
    const intro = text.lastIndexOf('Attachments:', start);
    if (intro >= 0) {
        const lineStart = text.lastIndexOf('\n', intro - 1) + 1;
        if (lineStart === intro || text.slice(lineStart, intro).trim() === '') stripStart = lineStart;
    }
    const before = text.slice(0, stripStart).trimEnd();
    const after = text.slice(end + endTag.length).trimStart();
    if (!before) return after;
    if (!after) return before;
    return `${before}\n\n${after}`;
}

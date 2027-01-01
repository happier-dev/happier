import { isHostOnboardingInput, isUnattributedHostInput, readHostFollowInput, readHostManagerNotice, type HostManagerNotice, type TranscriptAccountActor, type UserTextMessage } from '@happier-dev/session-core/messages';
import { normalizeVoiceAgentTurnTranscriptText } from '@happier-dev/agents';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import type { SessionReactionWakeMetaV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { readSessionHostOnboardingPresentationV1 } from '@happier-dev/protocol/sessions/creation/hostOnboardingPresentationV1';
import { readSessionInputForgeEvidenceV1, readTextAfterForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { t } from '@/text';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { forgeEvidenceSourceKindLabel } from './forgeEvidence/forgeEvidenceSourceKind';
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
    ownerAccountId: string | undefined;
    /** Selection callers already know whether an attachment row replaced the legacy suffix. */
    hasAttachmentBlockToStrip?: boolean;
    /** Structured-only selection keeps the original text of a person’s input. */
    preferRawAuthorText?: boolean;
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

function formatHostOnboardingDisplayText(meta: unknown): string {
    const facts = readSessionHostOnboardingPresentationV1(meta);
    return facts
        ? `${facts.authorDisplayName ? t('botTemplates.firstRunFromAuthor', { name: facts.authorDisplayName })
            : t('botTemplates.firstRunFromTemplate', { name: facts.templateName })} · v${facts.templateVersion}`
        : t('message.provenanceFrom', { source: 'Happier' });
}

/** A manager notice is written for the Agent, in English and with Session ids; the person reads what changed. */
export function formatManagerNoticeDisplayText(notice: HostManagerNotice): string {
    return t(notice.managerSessionId === null ? 'message.managerRemoved' : 'message.managerChanged');
}

/**
 * A Channels input keeps the evidence frame it was rendered with in its text. After a pull request update only the
 * Agent's instructions follow, so the person reads what the evidence card is headed with; after anything else, their words.
 */
function withoutForgeEvidenceFrame(text: string, meta: unknown): string {
    const rest = readTextAfterForgeEvidenceV1(text);
    const source = rest === undefined ? undefined : readSessionInputForgeEvidenceV1(meta)?.items[0]?.source;
    if (rest === undefined || !source) return text;
    return source.kind === 'pullRequest' || rest.trim() === '' ? `${forgeEvidenceSourceKindLabel(source.kind)} · ${source.label}` : rest;
}

/**
 * A user message as a person reads it: Session titles, the transcript and every list. Failure
 * presentation stays out of here, because the store reads titles and that wording reads the store.
 */
export function prepareUserTextMessageBody(
    message: UserTextMessage,
    options: UserTextMessageDisplayOptions,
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
    if (isHostOnboardingInput(message, options.ownerAccountId)) {
        return { text: formatHostOnboardingDisplayText(message.meta), isVoiceAgentTurn };
    }
    const managerNotice = readHostManagerNotice(message, options.ownerAccountId);
    if (managerNotice !== null) return { text: formatManagerNoticeDisplayText(managerNotice), isVoiceAgentTurn };
    const workerUpdate = readWorkerUpdateInput(message, options.ownerAccountId);
    if (workerUpdate !== null) return { text: workerUpdate.result ?? workerUpdate.headline, isVoiceAgentTurn };
    // A decided approval's result is the Agent's input; the person reads a receipt, never its payload.
    const approvalReceipt = readApprovalResultReceiptText(message, presentDeclineReason, options.ownerAccountId);
    if (approvalReceipt !== null) return { text: approvalReceipt, isVoiceAgentTurn };
    let text: string | null;
    if (isUnattributedHostInput(message, options.ownerAccountId)) text = null;
    else if (message.displayText !== undefined && !options.preferRawAuthorText) text = message.displayText;
    // Follow lines carry context for the Agent. Other quiet host lines can carry their own visible words.
    else if (readHostFollowInput(message, undefined, options.ownerAccountId) !== null) text = null;
    else if (isLegacyVoiceAgentTurn) text = normalizeVoiceAgentTurnTranscriptText(message.text);
    else if (options.hasAttachmentBlockToStrip ?? readTranscriptAttachmentsMeta(message.meta) !== null) {
        text = stripLegacyAttachmentsBlock(message.text);
    } else text = message.text;
    if (text !== null) text = withoutForgeEvidenceFrame(text, message.meta);
    if (text !== null && (!options.preserveInlineReferences || readChangedPlanWords(text) !== null)) {
        text = readableMessageText(text, message.meta);
    }
    return { text, isVoiceAgentTurn };
}

/** Human readers never disclose token syntax; only typed message records supply markers. */
export function readableMessageText(text: string, meta?: unknown): string {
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

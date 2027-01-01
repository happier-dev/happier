import React from 'react';
import { reviewRunCommentsTargetFromFindings } from '@/sync/domains/reviews/comments/reviewRunComments';
import { z, type core } from 'zod/mini';
import { t } from '@/text';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { FileReviewNoteV1Schema } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { FileReviewNoteLine, projectFileReviewNoteText } from '@/components/sessions/files/review/FileReviewNoteLine';

import { ReviewCommentsMessageCard, projectReviewCommentsFindText } from '@/components/sessions/reviews/messages/ReviewCommentsMessageCard';
import type { ExecutionRunCompletionV1 } from '@happier-dev/protocol/execution/runs/completionInputV1';
import { WorkerUpdateV1Schema, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { ParticipantMessageV1Schema } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { SessionSummaryShardV1Schema } from '@happier-dev/protocol/messages/structured/sessionSummaryShardV1';
import { SessionSynopsisV1Schema } from '@happier-dev/protocol/messages/structured/sessionSynopsisV1';
import { SubagentCommandV1Schema } from '@happier-dev/protocol/messages/structured/subagentCommandV1';
import { SubagentLaunchV1Schema } from '@happier-dev/protocol/messages/structured/subagentLaunchV1';
import { VoiceAgentTurnV1Schema } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';
import { ConversationTurnV1Schema } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { ReviewFindingsMessageCard, projectReviewFindingsFindText } from '@/components/sessions/reviews/messages/ReviewFindingsMessageCard';
import { ReviewFollowUpMessageCard, projectReviewFollowUpFindText } from '@/components/sessions/reviews/messages/ReviewFollowUpMessageCard';
import { SESSION_PLAN_OFFER_META_KIND_V1, SessionPlanOfferV1Schema } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { SessionPlanOfferMessageCard } from '@/components/sessions/plans/messages/SessionPlanOfferMessageCard';
import { PlanOutputMessageCard, projectPlanOutputFindText } from '@/components/sessions/plans/messages/PlanOutputMessageCard';
import { DelegateOutputMessageCard, projectDelegateOutputFindText } from '@/components/sessions/delegations/messages/DelegateOutputMessageCard';
import { StartedDelegateOutputCard } from '@/components/sessions/delegations/messages/StartedDelegateOutputCard';
import type { Message } from "@happier-dev/session-core/messages";
import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { readStructuredUserMessageText } from '@/components/sessions/transcript/structured/readStructuredUserMessageText';
import { ParticipantMessageCard, projectParticipantMessageFindText } from '@/components/sessions/participants/messages/ParticipantMessageCard';
import { SubagentLaunchMessageCard, projectSubagentLaunchFindText } from '@/components/sessions/subagents/messages/SubagentLaunchMessageCard';
import { SubagentCommandMessageCard, projectSubagentCommandFindText } from '@/components/sessions/subagents/messages/SubagentCommandMessageCard';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { WorkerUpdateCard, projectWorkerUpdateFindText } from '@/components/sessions/work/WorkerUpdateCard';
import { VoiceTranscriptNotePayloadSchema } from '@/voice/transcript/voiceTranscriptNoteMeta';
import { resolveVoiceContinuationNoteText } from '@/voice/transcript/voiceTranscriptNotePresentation';
import { TranscriptEventLine } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { StructuredFindText, type StructuredFindTextBlock, type StructuredFindProjectionContext } from './structuredFindText';
import { readScmDiffSummaryPublicationReceipt } from '@/sync/domains/scm/diffSummary/publicationReceipt';
import { ScmResultReceiptCard, projectScmResultReceiptFindText } from '@/components/sessions/files/walkthrough/ScmResultReceiptCard';
import { STRUCTURED_TOOL_RESULT_CARDS } from './structuredToolResultCards';

export type StructuredMessageKind =
    | 'file_review_note.v1'
    | 'voice_note.v1'
    | 'participant_message.v1'
    | 'subagent_launch.v1'
    | 'subagent_command.v1'
    | 'review_comments.v1'
    | 'review_findings.v1'
    | 'review_findings.v2'
    | 'review_follow_up.v1'
    | 'plan_output.v1'
    | typeof SESSION_PLAN_OFFER_META_KIND_V1
    | 'delegate_output.v1'
    | 'execution_run_completion.v1'
    | typeof WORKER_UPDATE_META_KIND_V1
    | 'voice_agent_turn.v1'
    | 'conversation_turn.v1'
    | 'session_synopsis.v1'
    | 'session_summary_shard.v1'
    | 'scm_diff_summary.v1';

export type StructuredMessageRendererParams = Readonly<{
    ownerAccountId?: string;
    sessionId: string;
    serverId?: string | null;
    message: Message;
    interaction: TranscriptInteraction;
    onJumpToAnchor?: (target: { filePath: string; source: ReviewCommentSource; anchor: ReviewCommentAnchor }) => void;
}>;

export type StructuredMessageSafeParseResult<T> =
    | Readonly<{ success: true; data: T }>
    | Readonly<{ success: false; error: unknown }>;

export type StructuredMessageSchema<T> = Readonly<{
    safeParse: (value: unknown) => StructuredMessageSafeParseResult<T>;
}>;

export type StructuredMessageRegistryEntry<T> = Readonly<{
    kind: string;
    schema: StructuredMessageSchema<T>;
    render: (payload: T, params: StructuredMessageRendererParams) => React.ReactElement | null;
    projectFindText: (payload: T, params: StructuredFindProjectionContext & Readonly<{ message: Message }>) => readonly StructuredFindTextBlock[] | null;
    reviewRunTargets?: (payload: T) => readonly ReturnType<typeof reviewRunCommentsTargetFromFindings>[];
    usesSessionMessages?: true;
}>;

// A structured card that quotes the message body only exists when the message carries one
// (a `subagent_launch.v1` envelope can ride a tool call, which has no user text). Callers read
// `renderStructuredMessage(...) != null` to decide whether the structured card *replaces* the
// surrounding chrome, so that emptiness has to be decided here, before an element exists — a
// card that returns null from its own body still yields a non-null element and would suppress
// the chrome in favour of a row that paints nothing.
function renderUserTextStructuredCard(
    params: StructuredMessageRendererParams,
    renderCard: (messageText: string) => React.ReactElement,
): React.ReactElement | null {
    const messageText = readStructuredUserMessageText(params.message, params.ownerAccountId);
    if (!messageText) return null;
    return renderCard(messageText);
}

function legacyCompletionUpdate(payload: ExecutionRunCompletionV1, sessionId: string): WorkerUpdateV1 {
    return {
        v: 1, workerKind: 'execution_run', workerId: payload.runId, ownerState: payload.status,
        wake: 'finished', headline: t('executionRuns.details.titles.executionRun'),
        result: payload.summary ?? '', canInspect: payload.canInspect,
        transcriptPointer: { kind: 'execution_run', sessionId, runId: payload.runId },
    };
}

const structuredMessageRegistryEntries: readonly (StructuredMessageRegistryEntry<any> & Readonly<{ schema: core.$ZodType }>)[] = [
    {
        kind: 'file_review_note.v1',
        schema: FileReviewNoteV1Schema,
        render: (payload, params) => <FileReviewNoteLine note={payload} sessionId={params.sessionId} serverId={params.serverId} />,
        projectFindText: (payload, params) => [{ id: 'structured-file-review-note', text: projectFileReviewNoteText(payload, params.sessionId) }],
    },
    {
        kind: 'voice_note.v1',
        schema: VoiceTranscriptNotePayloadSchema,
        // A Voice note ("Continued on Chrome") is an event in the conversation, not something the agent said.
        render: (_payload, params) => {
            if (params.message.kind !== 'agent-text') return null;
            const text = resolveVoiceContinuationNoteText(params.message.meta) ?? params.message.text;
            return <TranscriptEventLine icon="planet" testID="transcript-voice-note" renderText={(textStyle) => (
                <StructuredFindText blockId="structured-voice-note" style={textStyle} text={text} />
            )} />;
        },
        projectFindText: (_payload, params) => params.message.kind === 'agent-text'
            ? [{ id: 'structured-voice-note', text: resolveVoiceContinuationNoteText(params.message.meta) ?? params.message.text }]
            : null,
    },
    {
        kind: 'participant_message.v1',
        schema: ParticipantMessageV1Schema,
        usesSessionMessages: true,
        render: (payload, params) => renderUserTextStructuredCard(params, (messageText) => (
            <ParticipantMessageCard payload={payload} messageText={messageText} />
        )),
        projectFindText: (payload, params) => {
            const text = readStructuredUserMessageText(params.message, params.ownerAccountId);
            return text ? projectParticipantMessageFindText(payload, text, params.sessionMessages) : null;
        },
    },
    {
        kind: 'subagent_launch.v1',
        schema: SubagentLaunchV1Schema,
        render: (payload, params) => renderUserTextStructuredCard(params, (messageText) => (
            <SubagentLaunchMessageCard payload={payload} messageText={messageText} />
        )),
        projectFindText: (payload, params) => {
            const text = readStructuredUserMessageText(params.message, params.ownerAccountId);
            return text ? projectSubagentLaunchFindText(payload, text) : null;
        },
    },
    {
        kind: 'subagent_command.v1',
        schema: SubagentCommandV1Schema,
        render: (payload, params) => renderUserTextStructuredCard(params, (messageText) => (
            <SubagentCommandMessageCard payload={payload} messageText={messageText} />
        )),
        projectFindText: (payload, params) => {
            const text = readStructuredUserMessageText(params.message, params.ownerAccountId);
            return text ? projectSubagentCommandFindText(payload, text) : null;
        },
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.reviewComments,
        render: (payload, params) => (
            <ReviewCommentsMessageCard payload={payload} onJumpToAnchor={params.onJumpToAnchor} />
        ),
        projectFindText: (payload, params) => projectReviewCommentsFindText(payload, { canJumpToAnchor: params.canJumpToAnchor }),
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.reviewFindingsV1,
        render: (payload, params) => (
            <ReviewFindingsMessageCard
                payload={payload}
                sessionId={params.sessionId}
                serverId={params.serverId}
                canSendMessages={params.interaction.canSendMessages === true}
            />
        ),
        projectFindText: (payload, params) => projectReviewFindingsFindText(payload, { ...params, reviewComments: params.readReviewComments?.(payload.runRef.runId) }),
        reviewRunTargets: (payload) => [reviewRunCommentsTargetFromFindings(payload)],
        usesSessionMessages: true,
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.reviewFindingsV2,
        render: (payload, params) => (
            <ReviewFindingsMessageCard
                payload={payload}
                sessionId={params.sessionId}
                serverId={params.serverId}
                canSendMessages={params.interaction.canSendMessages === true}
            />
        ),
        projectFindText: (payload, params) => projectReviewFindingsFindText(payload, { ...params, reviewComments: params.readReviewComments?.(payload.runRef.runId) }),
        reviewRunTargets: (payload) => [reviewRunCommentsTargetFromFindings(payload)],
        usesSessionMessages: true,
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.reviewFollowUp,
        render: (payload) => <ReviewFollowUpMessageCard payload={payload} />,
        projectFindText: (payload) => projectReviewFollowUpFindText(payload),
    },
    {
        kind: SESSION_PLAN_OFFER_META_KIND_V1,
        schema: SessionPlanOfferV1Schema,
        render: (offer, params) => params.message.kind === 'agent-text' ? (
            <SessionPlanOfferMessageCard offer={offer} sessionId={params.sessionId} serverId={params.serverId}
                canSendMessages={params.interaction.canSendMessages === true} />
        ) : null,
        projectFindText: (offer, params) => params.message.kind === 'agent-text' ? projectPlanOutputFindText(offer.plan, { complete: true }) : null,
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.planOutput,
        render: (payload, params) => (
            <PlanOutputMessageCard
                payload={payload}
                retainedMessagePlan={payload}
                sessionId={params.sessionId}
                serverId={params.serverId}
                canSendMessages={params.interaction.canSendMessages === true}
            />
        ),
        projectFindText: (payload, params) => projectPlanOutputFindText(payload, { canSendMessages: params.canSendMessages }),
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.delegateOutput,
        render: (payload, params) => params.message.kind === 'tool-call'
            ? <StartedDelegateOutputCard payload={payload} />
            : <DelegateOutputMessageCard payload={payload} />,
        projectFindText: (payload) => projectDelegateOutputFindText(payload),
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.executionRunCompletion,
        // Retained 0.2 rows have no effective-engine fact; do not infer one from the current lead.
        render: (payload, params) => <WorkerUpdateCard update={legacyCompletionUpdate(payload, params.sessionId)} serverId={params.serverId} navigationEnabled={params.interaction.permissionDisabledReason !== 'public'} />,
        projectFindText: (payload, params) => projectWorkerUpdateFindText(legacyCompletionUpdate(payload, params.sessionId ?? ''), { canInspect: payload.canInspect && params.canNavigate === true }),
    },
    {
        // What an Agent's Session, Workflow or Run brought back, on the input that wakes the Agent with it.
        kind: WORKER_UPDATE_META_KIND_V1,
        schema: WorkerUpdateV1Schema,
        render: (payload, params) => <WorkerUpdateCard update={payload} serverId={params.serverId} at={params.message.createdAt} navigationEnabled={params.interaction.permissionDisabledReason !== 'public'} />,
        projectFindText: (payload, params) => projectWorkerUpdateFindText(payload, { at: params.message.createdAt, canInspect: payload.canInspect && params.canNavigate === true }),
    },
    {
        ...STRUCTURED_TOOL_RESULT_CARDS.scmDiffSummary,
        // Only a saved publication is a receipt (it carries `scmResultUpdate` beside the payload);
        // baselines, refusals and discussion keep the ordinary prose path.
        render: (payload, params) => {
            const receipt = readScmDiffSummaryPublicationReceipt(payload, params.message.meta?.scmResultUpdate, params.message.meta?.scmResultCwd);
            return receipt ? (
                <ScmResultReceiptCard receipt={receipt} sessionId={params.sessionId} serverId={params.serverId}
                    canNavigate={params.interaction.permissionDisabledReason !== 'public'}
                    canControl={params.interaction.canSendMessages === true} />
            ) : null;
        },
        projectFindText: (payload, params) => {
            const receipt = readScmDiffSummaryPublicationReceipt(payload, params.message.meta?.scmResultUpdate);
            return receipt ? projectScmResultReceiptFindText(receipt) : null;
        },
    },
    {
        kind: 'conversation_turn.v1',
        schema: ConversationTurnV1Schema,
        // The origin annotates ordinary turn text; it never replaces the body with a card.
        render: () => null,
        projectFindText: () => null,
    },
    {
        kind: 'voice_agent_turn.v1',
        schema: VoiceAgentTurnV1Schema,
        // Voice turns are rendered in the voice sidebar; the transcript registry should still validate the payload.
        render: () => null,
        projectFindText: () => null,
    },
    {
        kind: 'session_synopsis.v1',
        schema: SessionSynopsisV1Schema,
        render: () => null,
        projectFindText: () => null,
    },
    {
        kind: 'session_summary_shard.v1',
        schema: SessionSummaryShardV1Schema,
        render: () => null,
        projectFindText: () => null,
    },
];

// Avoid freezing an inline literal: it forces TS to infer a huge union of anonymous object types.
export const STRUCTURED_MESSAGE_REGISTRY: readonly StructuredMessageRegistryEntry<any>[] =
    // This registry only reads retained transcript metadata. Authored schemas
    // remain strict; all card/Find consumers share their canonical read projection.
    Object.freeze(structuredMessageRegistryEntries.map((entry) => ({ ...entry, schema: createStoredReadSchema(entry.schema) })));

export function findStructuredMessageRenderer(kind: string): StructuredMessageRegistryEntry<any> | null {
    for (const entry of STRUCTURED_MESSAGE_REGISTRY) {
        if (entry.kind === kind) return entry;
    }
    return null;
}

import { projectLiveActivityAsk, selectLiveActivityPermissionChoices, type LiveActivityAsk } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { readSessionAwarenessWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { AttentionPreviewBehavior } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { selectOldestPendingRequest, type SessionPendingRequest } from '@happier-dev/session-core/pending';

import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import { resolveAgentIdForPermissionUi } from '@/agents/catalog/resolve';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { readSessionTurnStartedAtMs } from '@/sync/domains/session/awareness/useSessionAwareness';
import {
    listSessionListPresentationPendingRequests,
    readSessionListPresentationDisplay,
    readSessionListPresentationOwnerMetadata,
} from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readSessionPresentationAgentId, readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionPermissionBehavior } from '@/sync/ops/sessionPermissionAnswers';
import {
    resolveSessionPermissionChoices,
} from '@/sync/ops/sessionPermissionChoices';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';

export type LiveActivityPendingAction = Readonly<{
    kind: 'permission' | 'question';
    choiceId: string;
    phase: 'sending' | 'done' | 'failed';
}>;

export type LiveActivitySessionFacts = Readonly<{
    work: Readonly<Pick<ReturnType<typeof readSessionAwarenessWorkStatusV1>, 'bucket' | 'tone'>>;
    turnStartedAtMs: number | null;
    ask: LiveActivityAsk | null;
    identity: Readonly<{ kind: 'agent' | 'bot' | 'planet'; assetKey: string }>;
    pendingAction: LiveActivityPendingAction | null;
    previewCeiling: AttentionPreviewBehavior;
}>;

function readIdentity(candidate: SessionActivityAttention): LiveActivitySessionFacts['identity'] {
    const { session, presentationSource } = candidate;
    const display = presentationSource ? readSessionListPresentationDisplay(presentationSource) : session;
    const bot = readSessionBotFaceFacts(display, candidate.serverId ?? session.serverId ?? null, presentationSource);
    // The Bot face seed can include a private workspace path. The Session id is the
    // stable key for the system surface and never exports that seed.
    if (bot) return { kind: 'bot', assetKey: candidate.sessionId };
    const agentId = presentationSource ? readSessionPresentationAgentId(display) : readSessionRowPresentationAgentId(session);
    return agentId ? { kind: 'agent', assetKey: agentId } : { kind: 'planet', assetKey: 'planet' };
}

export function readLiveActivityAskRequest(candidate: SessionActivityAttention): SessionPendingRequest | null {
    if (candidate.workStatus.bucket !== 'needs_you') return null;
    const { session, presentationSource } = candidate;
    return selectOldestPendingRequest(presentationSource
        ? listSessionListPresentationPendingRequests(presentationSource)
        : 'agentState' in session ? listPendingSessionRequests(session) : []);
}

function readPermissionOffers(candidate: SessionActivityAttention, request: SessionPendingRequest) {
    const { session, presentationSource } = candidate;
    if (!deriveTranscriptInteractionFromSession({
        access: session.access,
        active: presentationSource?.lifecycle.active ?? session.active,
    }).canApprovePermissions) return [];
    const metadata = presentationSource
        ? readSessionListPresentationOwnerMetadata(presentationSource)
        : readSessionOwnerMetadataView(session);
    const flavor = metadata && 'flavor' in metadata && typeof metadata.flavor === 'string' ? metadata.flavor : null;
    const permissionBehavior = resolveSessionPermissionBehavior({
        agentId: resolveAgentIdForPermissionUi({ metadata, flavor, toolName: request.tool }),
        metadata,
        accountScope: undefined,
    });
    return resolveSessionPermissionChoices({
        toolName: request.tool,
        toolInput: request.arguments,
        nativeChoices: request.nativeChoices,
        nativeChoiceAvailability: request.nativeChoiceAvailability,
        source: request.source,
        suggestions: request.permissionSuggestions,
        permissionBehavior,
        mcpTool: request.mcpTool,
    }).map(choice => ({ ...choice, decision: choice.decision ?? choice.response.decision }));
}

export function readLiveActivityPermissionChoices(candidate: SessionActivityAttention, request: SessionPendingRequest) {
    return selectLiveActivityPermissionChoices(readPermissionOffers(candidate, request));
}

export function readSystemActivitySessionFacts(candidate: SessionActivityAttention, showIdentity: boolean) {
    const { bucket, tone } = candidate.workStatus;
    return {
        work: { bucket, tone },
        turnStartedAtMs: readSessionTurnStartedAtMs(candidate.presentationSource?.lifecycle ?? candidate.session),
        request: readLiveActivityAskRequest(candidate),
        identity: showIdentity ? readIdentity(candidate) : { kind: 'planet', assetKey: 'planet' } as const,
    };
}

export function buildLiveActivitySessionFacts(params: Readonly<{
    candidate: SessionActivityAttention;
    previewCeiling: AttentionPreviewBehavior;
    showIdentity: boolean;
    showSummary: boolean;
    allowActions: boolean;
    readPendingAction?: (requestId: string) => LiveActivityPendingAction | null;
}>): LiveActivitySessionFacts {
    const { candidate } = params;
    const { request, ...sessionFacts } = readSystemActivitySessionFacts(candidate, params.showIdentity);
    const facts = {
        ...sessionFacts,
        pendingAction: request ? params.readPendingAction?.(request.id) ?? null : null,
        previewCeiling: params.previewCeiling,
    } as const;
    if (!request) return { ...facts, ask: null };

    const kind = request.kind === 'permission' ? 'permission' : 'question';
    const choices = kind === 'permission' && params.allowActions ? readPermissionOffers(candidate, request) : [];
    return {
        ...facts,
        ask: projectLiveActivityAsk({
            sessionId: candidate.sessionId,
            serverId: candidate.serverId ?? candidate.session.serverId,
            kind,
            requestId: request.id,
            sinceMs: request.createdAt,
            ...(params.showSummary ? { tool: { name: request.tool, input: request.arguments } } : {}),
            permissionChoices: choices,
        }),
    };
}

import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readSessionAwarenessWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { AttentionPreviewBehavior } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { selectOldestPendingRequest, type SessionPendingRequest } from '@happier-dev/session-core/pending';

import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import { createActivitySurfaceSessionTarget, createLiveActivityAskTarget } from '@/activity/actions/activitySurfaceTargets';
import { resolveAgentIdForPermissionUi } from '@/agents/catalog/resolve';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { formatPermissionRequestDisplaySummary, resolveRequestToolLabel } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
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
    getSessionPermissionChoiceKind,
    resolveSessionPermissionChoices,
    resolveSessionPermissionChoiceShortLabels,
    selectPrimaryPermissionChoice,
} from '@/sync/ops/sessionPermissionChoices';
import { t } from '@/text';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';

export type LiveActivityPendingAction = Readonly<{
    kind: 'permission' | 'question';
    choiceId: string;
    phase: 'sending' | 'done' | 'failed';
}>;

export type LiveActivitySessionFacts = Readonly<{
    work: Readonly<Pick<ReturnType<typeof readSessionAwarenessWorkStatusV1>, 'bucket' | 'tone'>>;
    turnStartedAtMs: number | null;
    ask: Readonly<{
        kind: 'permission' | 'question';
        requestId: string;
        sinceMs: number | null;
        summary: string | null;
        choices: readonly Readonly<{
            id: string;
            kind: 'approve' | 'deny';
            label: string;
            accessibilityLabel: string;
            primary: boolean;
            target: string;
        }>[];
        replyTarget: string | null;
    }> | null;
    identity: Readonly<{ kind: 'agent' | 'bot' | 'planet'; assetKey: string }>;
    pendingAction: LiveActivityPendingAction | null;
    requiresUnlock: true;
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

export function readLiveActivityPermissionChoices(candidate: SessionActivityAttention, request: SessionPendingRequest) {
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
    }).filter(choice => {
        if (choice.availability?.allowed === false) return false;
        const kind = getSessionPermissionChoiceKind(choice);
        return kind === 'approve' || kind === 'deny';
    });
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
    const { bucket, tone } = candidate.workStatus;
    const request = readLiveActivityAskRequest(candidate);
    const identity = params.showIdentity ? readIdentity(candidate) : { kind: 'planet', assetKey: 'planet' } as const;
    const facts = {
        work: { bucket, tone },
        turnStartedAtMs: readSessionTurnStartedAtMs(candidate.presentationSource?.lifecycle ?? candidate.session),
        identity,
        pendingAction: request ? params.readPendingAction?.(request.id) ?? null : null,
        requiresUnlock: true,
        previewCeiling: params.previewCeiling,
    } as const;
    if (!request) return { ...facts, ask: null };

    const kind = request.kind === 'permission' ? 'permission' : 'question';
    const sessionTarget = createActivitySurfaceSessionTarget(
        candidate.sessionId, candidate.serverId ?? candidate.session.serverId,
    );
    const choices = kind === 'permission' && params.allowActions ? readLiveActivityPermissionChoices(candidate, request) : [];
    const primary = selectPrimaryPermissionChoice(choices);
    const shortLabels = resolveSessionPermissionChoiceShortLabels(choices);
    let summary: string | null = null;
    if (params.showSummary) {
        const toolLabel = resolveRequestToolLabel({ toolName: request.tool, toolInput: request.arguments, mcpTool: request.mcpTool });
        summary = kind === 'permission'
            ? formatPermissionRequestDisplaySummary({ toolName: request.tool, toolInput: request.arguments, toolLabel })
            : buildAgentRequestSemanticSummary({ kind: request.kind, toolName: request.tool, toolInput: request.arguments, toolLabel }).firstQuestionText;
    }
    return {
        ...facts,
        ask: {
            kind,
            requestId: request.id,
            sinceMs: request.createdAt,
            summary,
            choices: choices.map(choice => {
                const choiceKind = getSessionPermissionChoiceKind(choice) === 'deny' ? 'deny' : 'approve';
                const fallbackLabel = choiceKind === 'deny' ? t('notifications.actions.deny') : t('settingsDesktop.overlay.notchAllowOnce');
                return {
                    id: choice.id,
                    kind: choiceKind,
                    label: params.showSummary ? shortLabels.get(choice.id) ?? choice.label : fallbackLabel,
                    accessibilityLabel: params.showSummary ? choice.label : fallbackLabel,
                    primary: choice.id === primary,
                    target: createLiveActivityAskTarget(sessionTarget, request.id, choice.id),
                };
            }),
            replyTarget: kind === 'question' ? createLiveActivityAskTarget(sessionTarget, request.id, null) : null,
        },
    };
}

import {
    createDemoGenericReply, QA_BED_DEMO_STORY, type DemoMessage, type DemoStory,
} from '@happier-dev/protocol/demo/story';
import { DECISION_ACTION_IDS, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSendMessageInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { SessionPermissionRespondInputSchema } from '@happier-dev/protocol/actions/specs/session/interaction';
import { buildSessionPermissionRespondRpcParamsV1, SessionPermissionRespondRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { projectSessionSummaryV1, type SessionStatusActionResultV1 } from '@happier-dev/protocol/sessions/control/contract';
import { composeSessionReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import { isSessionSpawnNewHomeActionInputV2, SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionMessageMeta } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@happier-dev/agents';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { randomUUID } from '@/platform/randomUUID';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { normalizePlainSessionRow } from '@/sync/domains/session/normalizePlainSessionRow';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { projectSessionEffectiveAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { demoUnavailableError, demoUnavailableResult, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';
import { createTurnPlayer, type DemoClock } from './turnPlayer';

const [, permissionAction] = DECISION_ACTION_IDS;
const demoAgentRoutingIds = indexAgentRoutingIdsByContributionIdentity(
    Object.entries(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES).map(([id, identity]) => ({ id, identity })),
);

function normalizeDemoMessage(record: DemoMessage) {
    const message = normalizeRawMessage(record.id, record.localId ?? null, record.createdAt, record.content.v, { seq: record.seq });
    if (!message) throw new Error(`Invalid demo transcript record ${record.id}`);
    return message;
}

function applyMessage(sessionId: string, record: DemoMessage, stream?: { textLength: number | undefined; updatedAtMs: number }): void {
    const message = normalizeDemoMessage(record);
    if (!stream || message.role !== 'agent') {
        storage.getState().applyMessages(sessionId, [message]);
        return;
    }
    const { textLength, updatedAtMs } = stream;
    const segment = {
        v: 1,
        segmentKind: 'assistant',
        segmentLocalId: record.localId ?? record.id,
        segmentState: textLength === undefined ? 'complete' : 'streaming',
        updatedAtMs,
    } satisfies NonNullable<SessionMessageMeta['happierStreamSegmentV1']>;
    const content = textLength === undefined ? message.content : message.content.map(part =>
        part.type === 'text' ? { ...part, text: part.text.slice(0, textLength) } : part);
    storage.getState().applyMessages(sessionId, [{ ...message, content, meta: { ...message.meta, happierStreamSegmentV1: segment } }]);
}

export function createDemoSessionRuntime(story: DemoStory, clock: DemoClock, still: boolean) {
    const player = createTurnPlayer(clock, still);
    const featuredId = story.featuredSessionId;
    const describe = (row: typeof story.waitingSession) => normalizePlainSessionRow(row, {
        accountMode: 'plain', serverId: story.serverId,
    });
    function publishOrdinaryRows(rows: readonly (typeof story.waitingSession)[], mode: 'replace' | 'append'): void {
        const state = storage.getState();
        state.applySessions(rows.map(describe));
        const renderables = storage.getState().sessionListRowsByServerId[story.serverId];
        state.applyServerScopedSessionListRows(story.serverId, rows.map(row => renderables[row.id]), { source: 'ordinary', mode });
    }
    function updateSession(id: string, patch: Partial<Session>): void {
        const session = storage.getState().sessions[id];
        if (session) storage.getState().applySessions([{ ...session, ...patch }]);
    }

    function settle(id: string, status: 'completed' | 'cancelled'): void {
        const now = clock.now();
        updateSession(id, { thinking: false, latestTurnStatus: status, latestTurnStatusObservedAt: now,
            meaningfulActivityAt: now, updatedAt: now });
    }

    function recordPermission(id: string, requestId: string, status: 'approved' | 'denied' | 'canceled'): boolean {
        const session = storage.getState().sessions[id];
        const state = session?.agentState;
        const pending = state?.requests?.[requestId];
        if (!session || !pending) return false;
        const requests = { ...state?.requests };
        delete requests[requestId];
        updateSession(id, {
            agentState: {
                ...state, requests,
                completedRequests: { ...state?.completedRequests, [requestId]: { ...pending, completedAt: clock.now(), status } },
            },
            agentStateVersion: session.agentStateVersion + 1,
            pendingPermissionRequestCount: 0,
            pendingRequestObservedAt: clock.now(),
        });
        return true;
    }

    function stop(id: string): void {
        player.cancel(id);
        cancelFeaturedPermission(id);
        settle(id, 'cancelled');
    }

    function cancelFeaturedPermission(id: string): void {
        if (id !== featuredId) return;
        const requestId = Object.keys(storage.getState().sessions[id]?.agentState?.requests ?? {})[0];
        if (requestId) recordPermission(id, requestId, 'canceled');
    }

    function appendText(id: string, messageId: string, text: string): void {
        const session = storage.getState().sessions[id];
        if (!session) return;
        const now = clock.now();
        const raw: DemoMessage['content']['v'] = {
            role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: messageId,
                message: { role: 'assistant', usage: undefined, content: [{ type: 'text', text }] } } },
        };
        applyMessage(id, { id: messageId, localId: null, createdAt: now, seq: session.seq + 1, content: { t: 'plain', v: raw } });
    }

    function respond(id: string, requestId: string | undefined, decision: 'approve' | 'deny' | 'abort') {
        if (id !== featuredId || !requestId) throw demoUnavailableError('Session permission');
        const approved = decision === 'approve';
        const denied = decision === 'deny';
        if (!recordPermission(id, requestId, approved ? 'approved' : denied ? 'denied' : 'canceled')) {
            throw demoUnavailableError('Session permission already settled');
        }
        if (decision === 'abort') {
            stop(id);
        } else {
            updateSession(id, { thinking: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: clock.now() });
            player.play(id, story.continuation[approved ? 'approve' : 'deny'].map((step, index) => ({
                atMs: step.atMs,
                apply: () => {
                    appendText(id, `${requestId}-${index}`, step.text);
                    settle(id, 'completed');
                },
            })));
        }
        return { ok: true as const };
    }

    function send(id: string, text: string, localId: string) {
        if (!storage.getState().sessions[id]) throw demoUnavailableError('Session message');
        player.materialize(id);
        // A new prompt takes over the scripted turn. The previous permission
        // still settles through the same Session request writer.
        cancelFeaturedPermission(id);
        const session = storage.getState().sessions[id];
        const example = story.featuredTurn[0].content.v;
        if (id === featuredId && example.role === 'user' && example.content.type === 'text' && text.trim() === example.content.text) {
            const turnId = randomUUID();
            const startedAt = clock.now();
            const records = QA_BED_DEMO_STORY.featuredTurn(index => `${turnId}-${index}`, id => `${turnId}-${id}`)
                .map((raw, index): DemoMessage => {
                    const id = `${turnId}-${index}`;
                    return {
                        id, localId: index === 0 ? localId : id, seq: session.seq + index + 1,
                        createdAt: startedAt + story.featuredTurn[index].createdAt - story.featuredTurn[0].createdAt,
                        content: { t: 'plain', v: raw },
                    };
                });
            playFeatured(records, `${story.pendingApproval.id}-${turnId}`);
            return { status: 'accepted' as const, localId };
        }
        const replies = createDemoGenericReply({ turnId: localId, prompt: text, firstSeq: session.seq + 1, nowMs: clock.now() });
        storage.getState().applyMessages(id, replies.map(normalizeDemoMessage));
        settle(id, 'completed');
        return { status: 'accepted' as const, localId };
    }

    function register(backend: DemoBackend): void {
        backend.registerAction(SESSION_SPAWN_NEW_ACTION_ID_V1, input => {
            const value = SessionSpawnNewActionInputV2Schema.parse(input);
            if (isSessionSpawnNewHomeActionInputV2(value)) return demoUnavailableResult();
            const { executionTarget, directory, agentTarget, initialInput } = value;
            const agentId = agentTarget && !agentTarget.definitionId
                ? readAgentRoutingIdForContributionIdentity(demoAgentRoutingIds, agentTarget.identity) : null;
            if (!executionTarget || executionTarget.serverId !== story.serverId
                || executionTarget.machineId !== story.plugins.machineId || !agentId
                || value.sourceContext || value.managedTargetPlacement || value.managedCreation || value.machineSetupPlanInput
                || value.checkoutCreationDraft || value.secretReferenceOverlay || value.primaryTeamId
                || value.teamCredentialBindings || value.initialAccess || value.initialTriggers?.length || value.agentInstallConsent
                || value.environmentVariables || value.connectedServicesAuthIntent || value.discussionParticipant
                || initialInput?.attachments || initialInput?.structuredInput || initialInput?.reviewComments) return demoUnavailableResult();
            const template = story.sessions[0];
            if (template.ownerMetadata?.t !== 'plain') return demoUnavailableResult();
            const id = randomUUID();
            const now = clock.now();
            const workspace = template.ownerMetadata.v.workspace;
            const row: typeof template = {
                id, seq: 0, active: true, activeAt: now, createdAt: now, updatedAt: now,
                encryptionMode: 'plain', dataEncryptionKey: null, ownerAccountId: story.profile.id,
                share: null, metadataLayoutVersion: 1, metadataVersion: 1,
                metadata: JSON.stringify({ v: 1, bot: { kind: 'bot' }, agentPresentation: { agentId },
                    ...(value.title ? { summary: { text: value.title, updatedAt: now } } : {}) }),
                ownerMetadata: { t: 'plain', v: { v: 1, workspace: { ...workspace,
                    path: directory?.kind === 'path' ? directory.path : story.checkout.root, machineId: executionTarget.machineId, flavor: agentId },
                } },
                agentState: null, agentStateVersion: 0,
            };
            publishOrdinaryRows([row], 'append');
            storage.getState().markSessionMessagesHistoryStartLoaded(id);
            const first = initialInput?.text?.trim() ? send(id, initialInput.text, randomUUID()) : undefined;
            return { ok: true, result: {
                type: 'success', disposition: 'created', sessionId: id, executionTarget,
                organizationPlacement: { sectionId: null, tagIds: [] },
                initialInput: first ? { status: first.status, localId: first.localId } : { status: 'notRequested' },
            } };
        });
        backend.registerAction(permissionAction, (input, context) => {
            const value = SessionPermissionRespondInputSchema.safeParse(input);
            if (!value.success || !value.data.requestId || !value.data.decision) return demoUnavailableResult();
            try {
                const rpc = buildSessionPermissionRespondRpcParamsV1({ id: value.data.requestId, decision: value.data.decision });
                return { ok: true, result: respond(readSessionId(value.data.sessionId ?? context?.defaultSessionId), rpc.id,
                    rpc.decision === 'abort' ? 'abort' : rpc.approved ? 'approve' : 'deny') };
            } catch (error) {
                if (isDemoUnavailable(error)) return demoUnavailableResult();
                throw error;
            }
        });
        backend.registerRpc(RPC_METHODS.SESSION_PERMISSION_RESPOND, ({ target, payload }) => {
            const value = SessionPermissionRespondRpcParamsV1Schema.parse(payload);
            if (value.approved === undefined) throw demoUnavailableError('Session permission choice');
            return respond(target.id, value.id, value.decision === 'abort' ? 'abort' : value.approved ? 'approve' : 'deny');
        });
        backend.registerAction('session.status.get', (input, context) => {
            const value = input && typeof input === 'object' ? input : {};
            const id = readSessionId('sessionId' in value ? value.sessionId : context?.defaultSessionId);
            const session = storage.getState().sessions[id];
            if (!session) return demoUnavailableResult();
            const metadata = readSessionOwnerMetadataView(session) ?? session.metadata;
            const invocation = projectSessionEffectiveAccess(session.access);
            const row = projectSessionSummaryV1({ row: { ...session, ...(invocation ? { effectiveAccess: invocation } : {}) }, metadata, encryption: null });
            const machineId = row.machineId;
            const agentId = readSessionPresentationAgentId(session);
            const readiness = composeSessionReadinessV1({
                configured: true, operation: 'operation' in value && value.operation === 'credential' ? 'credential' : 'conversation',
                machine: machineId ? { status: 'ready', machineId } : null,
                agent: agentId ? { agentId, state: 'ready', current: true, observedAtMs: clock.now(), repair: null } : null,
                invocation,
                credential: { kind: 'not_required' },
            });
            return { ok: true, result: { session: row, readiness } satisfies SessionStatusActionResultV1 };
        });
        backend.registerAction(SESSION_TURN_CANCEL_ACTION_ID_V1, (input, context) => {
            const target = input && typeof input === 'object' && 'sessionId' in input ? input.sessionId : context?.defaultSessionId;
            const id = readSessionId(target);
            if (!storage.getState().sessions[id]) return demoUnavailableResult();
            stop(id);
            return { ok: true, result: { requested: true } };
        });
        backend.registerAction(SESSION_MESSAGE_SEND_ACTION_ID_V1, (input, context) => {
            const value = SessionSendMessageInputSchema.safeParse(input);
            if (!value.success || !('message' in value.data)) return demoUnavailableResult();
            const id = readSessionId(value.data.sessionId ?? context?.defaultSessionId);
            if (!storage.getState().sessions[id]) return demoUnavailableResult();
            const localId = value.data.localId ?? `demo-${id}-${storage.getState().sessions[id].seq + 1}`;
            return { ok: true, result: send(id, value.data.message, localId) };
        });
    }

    function playFeatured(turn: readonly DemoMessage[], requestId: string): void {
        const records = new Map(story.featuredTurn.map((record, index) => [record.id, turn[index]]));
        const streamedIds = new Set(story.arrival.flatMap(step =>
            step.kind === 'message' && step.textLength !== undefined ? [step.recordId] : []));
        const arrivalStartedAt = clock.now();
        player.play(featuredId, story.arrival.map(step => ({
            atMs: step.atMs,
            apply: () => {
                if (step.kind === 'message') {
                    const record = records.get(step.recordId);
                    if (!record) throw new Error(`Missing demo message ${step.recordId}`);
                    applyMessage(featuredId, record, streamedIds.has(step.recordId) ? {
                        textLength: step.textLength,
                        updatedAtMs: arrivalStartedAt + step.atMs,
                    } : undefined);
                } else if (step.kind === 'thinking') {
                    updateSession(featuredId, { thinking: true, latestTurnStatus: 'in_progress',
                        latestTurnStatusObservedAt: clock.now() });
                } else {
                    const observedAt = clock.now();
                    const session = storage.getState().sessions[featuredId];
                    const { tool, arguments: args } = story.pendingApproval;
                    updateSession(featuredId, {
                        thinking: false, updatedAt: observedAt, meaningfulActivityAt: observedAt,
                        latestTurnStatus: 'waiting', latestTurnStatusObservedAt: observedAt,
                        pendingPermissionRequestCount: 1, pendingRequestObservedAt: observedAt,
                        agentStateVersion: session.agentStateVersion + 1,
                        agentState: {
                            ...session.agentState,
                            requests: { [requestId]: { tool, arguments: args, createdAt: observedAt } },
                        },
                    });
                }
            },
        })));
    }

    function start(): void {
        publishOrdinaryRows(story.sessions, 'replace');
        for (const { sessionId, messages } of story.sessionMessages) {
            storage.getState().applyMessages(sessionId, messages.map(normalizeDemoMessage));
        }
        for (const session of story.sessions) {
            const state = storage.getState();
            state.applyMessagesLoaded(session.id);
            state.markSessionMessagesHistoryStartLoaded(session.id);
        }
        playFeatured(story.featuredTurn, story.pendingApproval.id);
        player.play('ambient', story.ambient.map(step => ({
            atMs: step.atMs,
            apply: () => {
                const { id, seq, updatedAt, meaningfulActivityAt, latestTurnStatus, latestTurnStatusObservedAt,
                    latestReadyEventSeq, latestReadyEventAt, lastViewedSessionSeq, unreadSince } = describe(step.session);
                storage.getState().applyMessages(id, [normalizeDemoMessage(step.message)], { sessionActivity: {
                    seq, updatedAt, meaningfulActivityAt, latestTurnStatus, latestTurnStatusObservedAt,
                    latestReadyEventSeq, latestReadyEventAt, lastViewedSessionSeq, unreadSince,
                } });
            },
        })));
    }
    return { start, register, updateSession, player };
}

function readSessionId(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'sessionId' in value && typeof value.sessionId === 'string') return value.sessionId;
    return '';
}

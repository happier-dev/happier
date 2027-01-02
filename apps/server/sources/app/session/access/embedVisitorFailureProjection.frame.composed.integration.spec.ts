import { describe, expect, it, vi } from 'vitest';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { buildAgentEventLocalId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { encodeBase64 } from 'privacy-kit';
import { buildMessageUpdatedUpdate, buildNewMessageUpdate } from '@/app/events/eventRouter';
import { projectSessionDeliveryForSocket } from '@/app/events/sessionDeliveryProjection';
import type { Socket } from 'socket.io';
import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { applyTranscriptObservationMetadata, readTranscriptAccountActorMetadata } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import {
    buildSessionAgentTransitionDividerLocalId, readSessionTransitionDivider, SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE,
    SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY,
} from '@happier-dev/protocol/sessions/agentTransitionDivider';

vi.hoisted(() => {
    vi.stubGlobal('window', { location: new URL('https://app.example.test/embed/s1'), addEventListener() {}, removeEventListener() {} });
});
vi.mock('react-native', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SessionInputResultGetResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/sessions/spawnSession';
import { projectActionAnswerForRequester, projectHttpAnswerForRequester } from './embedVisitorFailureProjection';
import { resolveResumeFailurePresentation, resumeFailureNeedsOwner } from '../../../../../ui/sources/sync/domains/session/resume/resolveResumeFailurePresentation';
import { createMcpAlwaysAllowController } from '../../../../../ui/sources/components/tools/shell/permissions/mcpAlwaysAllow';
import { requireActionSuccess } from '../../../../../ui/sources/sync/ops/actions/actionResult';
import { readSessionSpawnNewFailure } from '../../../../../ui/sources/sync/ops/actions/sessionSpawnFailurePresentation';

const words = 'MARK-COMPUTER: cannot read My Project/MARK-FOLDER';
const request = { apiTokenPrincipal: { parentTokenId: 'embed', embedConfig: { v: 1 }, grant: API_TOKEN_FULL_GRANT_V1 } } as unknown as
    Parameters<typeof projectActionAnswerForRequester>[0];
type Execution = Readonly<{ ok: boolean; errorCode?: string; error?: string; details?: unknown; result?: unknown }>;
const tell = (actionId: string, execution: Execution): Execution => projectActionAnswerForRequester(request, { actionId, execution }).execution;
const diagnostic = (code: string) => ({ code, failurePhase: 'materialization', source: 'spawn_resume', retryable: false,
    profileId: 'MARK-PROFILE', suggestedActions: ['reconnect_profile'] });

const eventMessage = (data: unknown, seq = 1) => ({
    id: 'm' + seq, localId: null, createdAt: seq, seq,
    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'event-' + seq, data } } },
});

async function sealEvent(data: { type: string }, localId: string, seq: number, messageRole: 'event' | 'agent' = 'event') {
    const row = eventMessage(data, seq);
    return { ...row, messageRole, localId, updatedAt: seq,
        content: { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(row.content.v, new Uint8Array(32).fill(17))) } };
}

const emptyVisitorEvent = { t: 'plain', v: { role: 'agent', content: { type: 'event', id: '', data: { type: 'message', message: '' } } } };
const visitorSocket = { authTokenKind: 'api_token', apiTokenPrincipal: request.apiTokenPrincipal,
    clientType: 'session-scoped', clientPurpose: 'sync', sessionId: 's1' } as Socket['data'];

function checkSealedVisitorEvent(row: Awaited<ReturnType<typeof sealEvent>>, revised: Awaited<ReturnType<typeof sealEvent>>) {
    const matchesPosition = { id: row.id, seq: row.seq, createdAt: row.createdAt, localId: null, content: emptyVisitorEvent };
    for (const [answer, readRows] of [
        [{ messages: [row] }, (answer: unknown) => (answer as { messages: unknown[] }).messages],
        [{ message: row }, (answer: unknown) => [(answer as { message: unknown }).message]],
    ] as const) {
        const bytes = JSON.stringify(projectHttpAnswerForRequester(request, answer));
        expect.soft(bytes).not.toContain(row.content.c);
        expect.soft(readRows(JSON.parse(bytes))).toMatchObject([matchesPosition]);
        expect.soft(projectHttpAnswerForRequester({}, answer)).toEqual(answer);
        expect.soft(projectHttpAnswerForRequester({ ...request, apiTokenPrincipal: {
            ...request.apiTokenPrincipal!, parentTokenId: null,
        } }, answer)).toEqual(answer);
    }

    const asUpdateInput = (input: typeof row) => ({ ...input, createdAt: new Date(input.createdAt), updatedAt: new Date(input.updatedAt) });
    const newMessage = buildNewMessageUpdate(asUpdateInput(row), 's1', row.seq, 'first');
    const changedMessage = buildMessageUpdatedUpdate(asUpdateInput(revised), 's1', revised.seq, 'revision', {
        append: { content: revised.content, base: { updatedAt: row.updatedAt, length: 0 } },
    });
    for (const update of [newMessage, changedMessage]) {
        const bytes = JSON.stringify(projectSessionDeliveryForSocket(visitorSocket, 's1', 'update', update, false, 1));
        expect.soft(bytes).not.toContain(row.content.c);
        expect.soft(bytes).not.toContain(revised.content.c);
        expect.soft(bytes).not.toContain(row.localId);
        expect.soft(JSON.parse(bytes)).toMatchObject({ body: { message: matchesPosition } });
    }
}

function readTranscript(messages: readonly ReturnType<typeof eventMessage>[]) {
    return reducer(createReducer(), messages.map(row => {
        const normalized = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v, { seq: row.seq });
        if (!normalized) throw new Error('Expected a transcript message');
        return normalized;
    })).messages;
}

/** The computer's answer, Home's projection and the frame's own decision, each one real. */
describe("what the frame knows from a visitor's reduced answer", () => {
    it('keeps a visitor’s sent text, waiting input, refusal, tool and event', async () => {
        const { getPendingMessageVisualState, presentNotDeliveredMessage } = await import(
            '../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState');
        const { resolveTranscriptMessageDisplayText } = await import(
            '../../../../../ui/sources/components/sessions/transcript/messageDisplayText');
        const accountId = 'sample-owner';
        const rawActor = { v: 1, accountId, profile: null };
        const receipt = { v: 1, issuer: 'authenticatedAccount' as const, actorAccountId: accountId, sessionRelationship: 'owner' as const };
        const wireMessage = (seq: number, localId: string, value: unknown) => ({
            id: 'm' + seq, localId, createdAt: seq, seq, content: { t: 'plain', v: value },
        });
        const user = (seq: number, localId: string, text: string) => ({
            ...wireMessage(seq, localId, { role: 'user', content: { type: 'text', text } }),
            inputAdmissionReceipt: { ...receipt, sentByEmbedVisitor: true }, accountActor: null,
        });
        const agent = (seq: number, data: unknown) => wireMessage(seq, 'sample-agent-' + seq, {
            role: 'agent', content: { type: 'acp', provider: 'codex', data },
        });
        const answer = {
            messages: [
                agent(1, { type: 'message', message: 'A visible answer' }),
                user(2, 'sent-message', 'I sent this'),
                { ...user(3, 'refused-message', 'Try this too'), notDelivered: { reason: 'provider_rejected_before_acceptance' as const } },
                agent(4, { type: 'tool-call', callId: 'call-1', name: 'Bash', input: { command: 'pwd' } }),
                eventMessage({ type: 'task-lifecycle', event: 'turn_cancelled', cause: 'user' }, 5),
            ],
            pending: [{ ...wireMessage(6, 'waiting-message', { role: 'user', content: { type: 'text', text: 'Keep this queued' } }),
                status: 'queued', deliveryStatus: { status: 'queued' }, authorAccountId: accountId, accountActor: rawActor,
                sentWithLimitedAccess: true as const }],
        };
        function present(payload: typeof answer) {
            const messages = reducer(createReducer(), payload.messages.map(row => {
                const normalized = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v, {
                    seq: row.seq,
                });
                if (!normalized) throw new Error('Expected a transcript message');
                if ('notDelivered' in row) applyTranscriptObservationMetadata(normalized, { notDelivered: row.notDelivered });
                return normalized;
            })).messages.map(row => {
                if (row.kind === 'agent-event') return { kind: row.kind, event: row.event };
                if (row.kind === 'tool-call') return { kind: row.kind, name: row.tool.name };
                if (row.kind !== 'user-text' && row.kind !== 'agent-text') return { kind: row.kind };
                return { kind: row.kind, text: resolveTranscriptMessageDisplayText(row, { ownerAccountId: undefined }).text,
                    refusal: row.kind === 'user-text' ? presentNotDeliveredMessage(row) : null };
            });
            const [pending] = payload.pending;
            const raw = normalizeRawMessage(pending.id, pending.localId, pending.createdAt, pending.content.v);
            if (raw?.role !== 'user' || raw.content.type !== 'text') throw new Error('Expected queued user text');
            const waiting = getPendingMessageVisualState({
                id: pending.id, localId: pending.localId, createdAt: pending.createdAt, updatedAt: pending.createdAt,
                text: raw.content.text, source: 'server_pending', pendingDeliveryStatus: pending.deliveryStatus.status === 'queued' ? 'server_queued' : 'blocked',
                pendingSentWithLimitedAccess: pending.sentWithLimitedAccess,
            });
            return { messages, pending: { text: raw.content.text, state: waiting.kind } };
        }
        const original = present(answer);
        expect(original.messages).toEqual([
            { kind: 'agent-text', text: 'A visible answer', refusal: null },
            { kind: 'user-text', text: 'I sent this', refusal: null },
            { kind: 'user-text', text: 'Try this too', refusal: expect.any(String) },
            { kind: 'tool-call', name: 'Bash' },
            { kind: 'agent-event', event: { type: 'task-lifecycle', event: 'turn_cancelled', cause: 'user' } },
        ]);
        expect(original.pending).toEqual({ text: 'Keep this queued', state: 'queued' });
        const visitor = projectHttpAnswerForRequester(request, answer);
        expect(present(visitor)).toEqual(original);
        expect.soft(JSON.stringify(visitor)).not.toContain(accountId);
    });

    it('keeps the owner’s byline in a Session with a named collaborator', async () => {
        const { resolveVisibleAccountActorPresentation } = await import(
            '../../../../../ui/sources/sync/domains/account/accountActorPresentation');
        const serverId = 'sample-home';
        const viewerScope = { serverId, accountId: 'sample-owner' };
        const actorMessage = (seq: number, accountId: string, name: string, sessionRelationship: 'owner' | 'sharedEditor') => ({
            id: 'm' + seq, localId: 'input-' + seq, createdAt: seq, seq,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'A sent message' } } },
            accountActor: { v: 1, accountId, profile: { name, firstName: null, lastName: null, username: null, avatarUrl: null } },
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship },
        });
        const messages = [actorMessage(1, 'sample-owner', 'Morgan', 'owner'), actorMessage(2, 'sample-collaborator', 'Riley', 'sharedEditor')];
        const shown = projectHttpAnswerForRequester(request, { messages });
        const bylines = shown.messages.map(row => resolveVisibleAccountActorPresentation({
            actor: readTranscriptAccountActorMetadata(row.accountActor, serverId).accountActor,
            viewerScope,
            hasOtherNamedCollaborator: true,
        })?.name);
        expect(bylines).toEqual(['You', 'Riley']);
    });

    it('sends an empty position for an encrypted private event and its replacement', async () => {
        const localId = buildAgentEventLocalId('allowed-action', ['private-action']);
        const first = await sealEvent({ type: 'allowed-action', ...{ v: 1, actionId: 'session.edit',
            title: 'Private edit', settledAtMs: 1, outcome: 'done' } }, localId, 8);
        const revised = await sealEvent({ type: 'allowed-action', ...{ v: 1, actionId: 'session.edit',
            title: 'Private revision', settledAtMs: 2, outcome: 'done' } }, localId, 8);
        checkSealedVisitorEvent(first, { ...revised, updatedAt: 9 });
        const ordinary = await sealEvent({ type: 'message', ...{ message: 'Keep this' } }, localId, 9, 'agent');
        expect(projectHttpAnswerForRequester(request, { messages: [ordinary] })).toEqual({ messages: [ordinary] });
    });

    it.each([
        { type: 'mcp-binding-usage', usage: { v: 1, evidenceId: 'usage', sessionId: 's1', turnId: 'turn',
            observedAtMs: 0, window: { startMs: 0, endMs: 0 }, coverage: 'partial', bindings: [] } },
        { type: 'prompt-composition', composition: { evidenceId: 'composition' } },
        { type: 'connected-service-account-switch-attempt', ok: false, action: 'none' },
        { type: 'connected-service-account-switch-deferral', policy: 'after_turn', timeoutMs: 100 },
        { type: 'connected-service-account-switch-deferral-completed', policy: 'after_turn', reason: 'turn_completed' },
        { type: 'connected-service-account-switch-deferral-superseded', policy: 'after_turn' },
        { type: 'agent-state-sharing-degraded', code: 'state_unavailable' },
    ] as const)('keeps only the encrypted $type position when the writer supplies its kind', async data => {
        const localId = buildAgentEventLocalId(data.type, ['example']);
        const row = await sealEvent(data, localId, 8);
        const revised = await sealEvent({ ...data, ...{ revision: 1 } }, localId, 8);
        checkSealedVisitorEvent(row, { ...revised, updatedAt: 9 });
    });

    it('retains the ciphertext of waits, visible events, unknown kinds and unmarked legacy usage', async () => {
        const events = await Promise.all([
            'agent-quota-wait', 'limit-reached', 'agent-quota-recovered', 'connected-service-account-switch',
            'connected-service-runtime-auth-recovery', 'terminal-composer-draft-blocked', 'message',
            'worker-update', 'worker-report', 'context-compaction', 'unknown-future-kind',
        ].map((type, seq) => sealEvent({ type }, type + ':example', seq + 1)));
        for (const localId of ['session-notice:example', 'mcp-binding-usage-evidence-id']) {
            events.push(await sealEvent({ type: 'mcp-binding-usage' }, localId, events.length + 1));
        }
        expect(projectHttpAnswerForRequester(request, { messages: events })).toEqual({ messages: events });
    });

    it('keeps the stopped turn in the visitor transcript', () => {
        const data = TranscriptRawAgentEventV1Schema.parse({ type: 'task-lifecycle', event: 'turn_cancelled', cause: 'user' });
        const messages = [eventMessage(data)];
        const projected = projectHttpAnswerForRequester(request, { messages });
        const expected = { kind: 'agent-event', event: { type: 'task-lifecycle', event: 'turn_cancelled', cause: 'user' } };
        expect(readTranscript(messages)).toEqual([expect.objectContaining(expected)]);
        expect(readTranscript(projected.messages)).toEqual([expect.objectContaining(expected)]);
    });

    it('keeps a compaction as the latest row when usage evidence follows it', () => {
        const usageEvents = [
            { type: 'mcp-binding-usage', usage: {
                v: 1, evidenceId: 'sample-usage', sessionId: 'sample-session', turnId: 'sample-turn',
                observedAtMs: 1, window: { startMs: 0, endMs: 1 }, coverage: 'complete',
                bindings: [{ serverId: 'sample-server', bindingId: 'sample-binding', serverRevision: 0,
                    bindingRevision: 0, catalogRevision: 0, toolCallCount: 1, schemaBytes: null }],
            } },
            { type: 'prompt-composition', composition: {
                v: 1, evidenceId: 'sample-composition', sessionId: 'sample-session', turnId: null, inputId: 'sample-input',
                observedAtMs: 1, boundary: 'host_pre_dispatch', deliveryKind: 'newTurn', coverage: 'host_only',
                components: [], nativePrefix: null, contextWindowTokens: null,
            } },
        ].map(value => TranscriptRawAgentEventV1Schema.parse(value));
        for (const event of usageEvents) {
            const messages = [eventMessage({ type: 'context-compaction', phase: 'started' }), eventMessage(event, 2)];
            const projected = projectHttpAnswerForRequester(request, { messages });
            const expected = { kind: 'agent-event', event: { type: 'context-compaction', phase: 'started' } };
            expect(readTranscript(messages)).toEqual([expect.objectContaining(expected)]);
            expect.soft(readTranscript(projected.messages)).toEqual([expect.objectContaining(expected)]);
            expect.soft(projected.messages.map(row => row.seq)).toEqual([1, 2]);
            expect.soft(TranscriptRawAgentEventV1Schema.safeParse(projected.messages[1]?.content.v.content.data))
                .toMatchObject({ success: true, data: { type: 'mcp-binding-usage', usage: { bindings: [] } } });
            expect.soft(JSON.stringify(projected)).not.toContain('sample-');
        }
    });

    it('keeps a worker update without its intended recipient', () => {
        const data = { type: 'worker-update', update: {
            v: 1, workerKind: 'session', workerId: 'worker-session', ownerState: 'settled',
            wake: 'finished', headline: 'Finished', canInspect: false,
            meantFor: { kind: 'execution_run', runId: 'starter-run', sessionId: 'starter-session', requestLocalId: 'starter-request' },
        } };
        const answer = { message: eventMessage(data) };
        const projected = projectHttpAnswerForRequester(request, answer);
        const projectedEvent = TranscriptRawAgentEventV1Schema.parse(projected.message.content.v.content.data);
        expect(projectedEvent).toMatchObject({ type: 'worker-update', update: { headline: 'Finished' } });
        expect(projectedEvent).not.toHaveProperty('update.meantFor');
        expect(projectHttpAnswerForRequester({ ...request, externalActionExecutionAuthorized: true }, answer)).toEqual(answer);
    });

    it('draws the same waiting line from the stored event and the answer sent to the frame', async () => {
        const { renderScreen } = await import('../../../../../ui/sources/dev/testkit');
        const { drawnEventRows, eventRow } = await import('../../../../../ui/sources/components/sessions/transcript/events/ownerEventRows.testkit');
        const { TranscriptEventRow: Row } = await import('../../../../../ui/sources/components/sessions/transcript/events/TranscriptEventRow');
        const { filterVisibleTranscriptMessageIds: filter } = await import('../../../../../ui/sources/components/sessions/transcript/events/runtimeIssueRepeatProjection');
        const answer = { message: { id: 'm1', localId: 'm1-local', createdAt: 1, seq: 1, content: {
            t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'm1-local', data: {
                type: 'agent-quota-wait', serviceId: 'happier.agent.codex/openai-codex', profileId: 'sample-profile', resetAtMs: 100, reason: 'usage_limit',
            } } },
        } } };
        const projected = projectHttpAnswerForRequester(request, answer);
        const render = async ({ message }: typeof answer) => {
            const normalized = normalizeRawMessage(message.id, message.localId, message.createdAt, message.content.v);
            const event = normalized?.role === 'event' ? normalized.content : null;
            expect(event).not.toBeNull();
            return (await renderScreen(drawnEventRows({ filter, Row }, [eventRow(message.id, event)]))).getTextContent();
        };
        expect(await render(answer)).toContain('Nobody can answer right now.');
        expect(await render(projected)).toEqual(await render(answer));
        expect(JSON.stringify(projected)).not.toContain('sample-profile');
    });

    it('keeps the plain transition divider labels without its replay details', async () => {
        const { eventRow } = await import('../../../../../ui/sources/components/sessions/transcript/events/ownerEventRows.testkit');
        const { filterVisibleTranscriptMessageIds: filter } = await import('../../../../../ui/sources/components/sessions/transcript/events/runtimeIssueRepeatProjection');
        const localId = buildSessionAgentTransitionDividerLocalId('sample-submission');
        const answer = { message: { id: 'm1', localId, createdAt: 1, seq: 1, content: {
            t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId, data: {
                type: 'message', message: SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE,
                [SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY]: {
                    v: 1, fromAgentId: 'claude', toAgentId: 'codex',
                    sourceCutoffSeqInclusive: 42, returningAgentLastSeenSeqInclusive: 16,
                },
            } } },
        } } };
        const read = ({ message }: typeof answer) => {
            const normalized = normalizeRawMessage(message.id, message.localId, message.createdAt, message.content.v);
            const event = normalized?.role === 'event' ? normalized.content : null;
            const row = eventRow(message.id, event, message.localId);
            expect(filter([message.id], { [message.id]: row })).toEqual([message.id]);
            return readSessionTransitionDivider({ event, localId: message.localId });
        };
        const projected = projectHttpAnswerForRequester(request, answer);
        expect(read(answer)).toMatchObject({ v: 1, fromAgentId: 'claude', toAgentId: 'codex' });
        expect(read(projected)).toMatchObject({ v: 1, fromAgentId: 'claude', toAgentId: 'codex' });
        expect(JSON.stringify(projected)).not.toContain('sample-submission');
        expect(projected.message.content.v.content.data[SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY])
            .toMatchObject({ v: 1, fromAgentId: 'claude', toAgentId: 'codex', sourceCutoffSeqInclusive: 0 });
        expect(projected.message.content.v.content.data[SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY])
            .not.toHaveProperty('returningAgentLastSeenSeqInclusive');
        expect(projectHttpAnswerForRequester({ ...request, externalActionExecutionAuthorized: true }, answer)).toEqual(answer);
        const encrypted = { message: { ...answer.message, content: { t: 'encrypted', c: 'sealed' } } };
        expect(projectHttpAnswerForRequester(request, encrypted)).toEqual(encrypted);
        const accountActor = { v: 1, accountId: 'collaborator', profile: null };
        const sealedLine = (messageRole: 'user' | 'event') => ({ message: { ...encrypted.message, messageRole, accountActor } });
        expect(projectHttpAnswerForRequester(request, sealedLine('event'))).toEqual({
            message: { ...encrypted.message, messageRole: 'event', accountActor: null },
        });
        expect(projectHttpAnswerForRequester(request, sealedLine('user'))).toEqual(sealedLine('user'));
    });

    it('groups compaction phases from the same lifecycle in the frame', async () => {
        const { filterVisibleTranscriptMessageIds: filter } = await import('../../../../../ui/sources/components/sessions/transcript/events/runtimeIssueRepeatProjection');
        const { eventRow } = await import('../../../../../ui/sources/components/sessions/transcript/events/ownerEventRows.testkit');
        const messages = ['started', 'completed'].map((phase, index) => ({
            id: 'm' + (index + 1), localId: null, createdAt: index + 1, seq: index + 1,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: phase, data: {
                type: 'context-compaction', phase, trigger: 'manual', lifecycleId: 'compaction-1', agentSessionId: 'sample-native-session',
            } } } },
        }));
        const visible = (rows: typeof messages) => {
            const byId = Object.fromEntries(rows.map(row => {
                const normalized = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v);
                expect(normalized?.role).toBe('event');
                return [row.id, eventRow(row.id, normalized?.content)];
            }));
            return filter(rows.map(row => row.id), byId);
        };
        const projected = projectHttpAnswerForRequester(request, { messages });
        expect(visible(messages)).toEqual(['m2']);
        expect(visible(projected.messages)).toEqual(['m2']);
        expect(projected.messages.map(row => row.content.v.content.data.lifecycleId)).toEqual(['compaction-1', 'compaction-1']);
        expect(JSON.stringify(projected)).not.toContain('sample-native-session');
    });

    it.each([
        ['no usable account in the pool', { kind: 'launch_error', code: 'spawn_validation_failed', message: words,
            connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [{ profileId: 'MARK-PROFILE', reason: 'auth_invalid' }] } }, true],
        ...['codex_continuation_unreachable', 'AGENT_RESUME_PROVIDER_STATE_MISSING'].map(reason => [reason, { kind: 'connected_service_resume_unreachable',
            continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', agentId: 'codex', reason }, true] as const),
        ['another reopen reason', { kind: 'connected_service_resume_unreachable', continuityErrorCode: 'provider_session_state_unavailable_for_resume',
            failurePhase: 'continuity', agentId: 'codex', reason: 'MARK-OTHER' }, false],
        ['an account to reconnect', { kind: 'launch_error', code: 'spawn_validation_failed', message: words,
            uxDiagnostic: diagnostic('connected_service_credential_reconnect_required') }, true],
        ['signed-out Agent', { kind: 'launch_error', code: 'agent_signed_out', message: words }, true],
        ['missing folder', { kind: 'launch_error', code: 'SESSION_DIRECTORY_MISSING', message: words }, true],
        ['a program that ended', { kind: 'launch_error', code: 'child_exited', message: words }, false],
    ] as const)('still knows whether only the owner can go on: %s', (_name, errorDetail, needsOwner) => {
        expect(normalizeSpawnSessionErrorDetail(errorDetail)).toBeDefined();
        const execution: Execution = { ok: false, errorCode: 'resume_failed', error: words, details: { errorDetail } };
        const decide = ({ errorCode, error, details }: Execution) => resumeFailureNeedsOwner(resolveResumeFailurePresentation(
            { errorCode, errorMessage: error, details }, 'Resume failed'));
        const told = tell('session.open', execution);
        expect(decide(execution)).toBe(needsOwner);
        expect(decide(told)).toBe(needsOwner);
        expect(JSON.stringify(told)).not.toContain('MARK-');
    });

    it.each([
        ['a launch', { code: 'spawn_failed', retryable: true, launchError: { kind: 'launch_error', code: 'child_exited', message: words } }],
        ['a Provider', { code: 'spawn_failed', retryable: false, providerError: createProviderErrorV1('provider_connection_invalid', { connectionId: 'MARK-CONNECTION', machineId: 'MARK-COMPUTER' }) }],
        ['a policy', { code: 'permission_exceeds_ceiling', retryable: false,
            launchError: { kind: 'launch_error', code: 'permission_exceeds_ceiling', message: words, policyPath: 'permissionMode' } }],
        ['a signed-out Agent', { code: 'agent_signed_out', retryable: false, agentId: 'claude', launchError: { kind: 'launch_error', code: 'agent_signed_out', message: words } }],
        ['an older computer', { code: 'update_required', retryable: false,
            details: { kind: 'update_required', operation: 'session.spawn_new', component: 'daemon', reason: 'session_initial_access_update_required' } }],
        ['a shared credential', { code: 'session_team_credential_binding_rejected', retryable: false, reason: 'access_removed' }],
    ])("reads a new chat's refusal by %s, whichever way it arrives", (_name, facts) => {
        const refusal = { type: 'error', ...facts };
        expect(readSessionSpawnNewFailure(refusal)).not.toBeNull();
        for (const execution of [{ ok: true, result: refusal }, { ok: false, errorCode: facts.code, error: words, details: refusal }]) {
            const told = tell('session.spawn_new', execution);
            expect(readSessionSpawnNewFailure(told)).toMatchObject({ type: 'error', code: facts.code, retryable: facts.retryable });
            expect(JSON.stringify(told)).not.toContain('MARK-');
        }
    });

    it('tells a failed input read and a slowed follow without their words', () => {
        const read = { ok: true, sessionId: 'session', localId: 'one', result: { kind: 'failed', message: words,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1, sanitizedPreview: words } } };
        expect(SessionInputResultGetResultV1Schema.safeParse(read).success).toBe(true);
        const told = tell('session.input.result.get', { ok: true, result: read });
        expect(SessionInputResultGetResultV1Schema.parse(told.result)).toMatchObject({ result: { kind: 'failed', runtimeIssueV1: { code: 'answer_failed_for_now' } } });
        expect(JSON.stringify(told)).not.toContain('MARK-');
        expect(tell('transcript.follow', { ok: false, errorCode: 'rate_limited', error: words, details: { retryAfterMs: 500, note: words } }))
            .toEqual({ ok: false, errorCode: 'rate_limited', error: 'rate_limited', details: { retryAfterMs: 500 } });
        expect(tell('session.turn.cancel', { ok: false, errorCode: 'failed', error: words, details: { errorDetail: words, status: words } }))
            .toEqual({ ok: false, errorCode: 'failed', error: 'failed' });
    });

    it('still offers only the extra step again once a permission answer arrived', async () => {
        const followUp = { actionId: 'mcp.servers.tools.set', input: { serverId: 'docs', tools: { write: 'allow' } } };
        const told = tell('session.permission.respond', { ok: false, errorCode: 'approval_request_created', error: words,
            details: { kind: 'approval_request_created', artifactId: 'ask', actionId: followUp.actionId, note: words, answered: true, followUp } });
        const choice = createMcpAlwaysAllowController({ followUp, identity: { server: 'docs', tool: 'write', item: { serverId: 'docs' }, serverTitle: 'Docs',
            decision: { exposed: true, approval: 'ask', effectClass: 'unknown', source: 'server_default' } },
            answerForSession: async () => { requireActionSuccess(told as Parameters<typeof requireActionSuccess>[0]); },
            execute: async () => ({ ok: true, result: {} }) });
        await choice.allow();
        expect(choice.getSnapshot()).toEqual({ status: 'save_failed', answered: true, errorCode: 'approval_request_created', followUp });
        expect(JSON.stringify(told)).not.toContain('MARK-');
    });

    it('tells what an approved Action came to by its code', () => {
        const execution = { executedAtMs: 1, ok: false, errorCode: 'resume_failed', error: words };
        const told = { ...execution, error: 'resume_failed' };
        expect(tell('approval.request.decide', { ok: true, result: { ok: true, status: 'failed', execution } }))
            .toEqual({ ok: true, result: { ok: true, status: 'failed', execution: told } });
        expect(tell('approval.request.get', { ok: true, result: { artifactId: 'ask', request: { status: 'failed', execution } } }))
            .toEqual({ ok: true, result: { artifactId: 'ask', request: { status: 'failed', execution: told } } });
    });
});

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { projectSessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import { SessionMessageReplyReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { SessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import {
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createPendingMessageFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { t } from '@/text';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { SessionAskRecord } = await import('./SessionAskRecord');
const { AppSessionTranscriptSourceProvider } = await import('../source/appSessionTranscriptSource');
beforeEach(async () => { await homes.reset(); });
afterEach(standardCleanup);

/** The composer's one non-executing entry, round-tripped through the real transcript reducer. */
function composerInput(serverId: string, target: SessionTargetV1, results: ReadonlyArray<readonly [string, ActionExecuteResult]>, reply: 'none' | 'return' = 'return', actionResult?: ActionExecuteResult) {
    const invocation = projectSessionMessageInvocationV1({ serverId, localId: 'attempt', requestLocalId: 'attempt', target, reply,
        result: actionResult ?? (typeof target === 'string' ? results[0]![1] : { ok: true, result: { kind: 'fanout',
            results: results.map(([sessionId, result]) => ({ target: { serverId, sessionId }, result })) } }) });
    const raw = normalizeRawMessage('source-entry', 'attempt', 10, { role: 'agent', content: { type: 'event', id: 'attempt', data: {
        type: 'message', message: 'Does a replayed charge need a different banner?', sessionMessageInvocationV1: invocation,
    } } }, { messageRole: 'event', seq: 1 });
    if (!raw) throw new Error('Source entry must normalize');
    return raw;
}
function composerEntry(...args: Parameters<typeof composerInput>) {
    return reducer(createReducer(), [composerInput(...args)]).messages[0]!;
}
const accepted = { ok: true, result: { status: 'accepted', localId: 'attempt' } } as const satisfies ActionExecuteResult;
const refused = { ok: false, errorCode: 'permission_denied', error: 'Unavailable' } as const satisfies ActionExecuteResult;

async function activateHome(serverId: string) {
    const { storage } = await import('@/sync/domains/state/storage');
    const { publishAppliedActiveServerSnapshot, getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const previousState = storage.getState();
    onTestFinished(() => { publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable); storage.setState(previousState, true); });
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://ask-record.test', generation: previousRuntime.generation + 1 });
}

function answerReplies(serverId: string, outcomes: Readonly<Record<string, 'answer' | 'pass' | 'cancelled' | 'terminal_no_result'>>,
    answerDisposition: 'return_pending' | 'returned' = 'returned') {
    homes.answer(serverId, 'POST /v2/sessions/messages/replies/read-batch', { select: input => ({ body: {
        results: SessionMessageReplyReadBatchRequestV1Schema.parse(input).requests.map(key => ({ ...key, reply: {
            v: 1, status: 'available', progress: { v: 1, mode: 'return', humanOrigin: { sessionId: 'source' },
                disposition: outcomes[key.sessionId] === 'answer' ? answerDisposition : outcomes[key.sessionId] ? 'returned' : 'observing',
                ...(outcomes[key.sessionId] ? { outcome: outcomes[key.sessionId] !== 'answer' ? { kind: outcomes[key.sessionId] }
                    : { kind: 'answer', result: { sessionId: key.sessionId, messageId: `answer-${key.sessionId}` } } } : {}) },
        } })),
    } }) });
}

const label = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => screen.findHostByTestId(`${id}:label`)?.children.join('') ?? null;

describe('Ask record row', () => {
    it('names the specific helper in a Session send and keeps the Session name for a plain send', async () => {
        await loadSyncSingletonForTests();
        const serverId = await homes.addHome({ name: 'Helper sends', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionFixture } = await import('@/dev/testkit');
        const binding = getActionSpec('session.message.send').bindings?.mcpToolName;
        if (!binding) throw new Error('Session message Action requires its catalog binding');
        storage.getState().applySessions([createSessionFixture({ id: 'source', serverId,
            metadata: { name: 'Parent Session', path: '/repo', host: 'host' } })]);
        const run: NormalizedMessage = {
            id: 'helper-launch', localId: null, createdAt: 5, seq: 1, role: 'agent', isSidechain: false,
            content: [{ type: 'tool-call', id: 'launch', name: 'SubAgentRun', description: null, uuid: 'launch', parentUUID: null,
                input: { runId: 'run_birch', intent: 'delegate', display: { title: 'Birch sample' } } }],
        };
        await act(async () => { storage.getState().applyMessages('source', [run]); });
        const send = (id: string, recipient?: { kind: 'execution_run'; runId: string }) =>
            createToolCallMessageFixture({ id, createdAt: 10, tool: {
                name: `mcp__happier__${binding}`, input: { sessionId: 'source', message: 'Hello', ...(recipient ? { recipient } : {}) },
                result: accepted, state: 'completed', createdAt: 10, startedAt: 10, completedAt: 11, description: null,
            } });
        const render = (message: ReturnType<typeof send>) => <AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>;
        const screen = await renderScreen(render(send('helper-send', { kind: 'execution_run', runId: 'run_birch' })));
        expect(screen.getTextContent()).toContain('Birch sample');
        await screen.update(render(send('session-send')));
        expect(screen.getTextContent()).toContain('Parent Session');
        await screen.unmount();
    });
    it('withdraws only the recorded Ask and displays the canonical cancellation outcome', async () => {
        await loadSyncSingletonForTests();
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const baseline = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({ capabilities: { session: { ...baseline.capabilities.session,
            pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } } });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const outcomes: Record<string, 'cancelled'> = {};
        answerReplies(serverId, outcomes);
        const endpoint = '/v2/sessions/bot/pending/attempt/withdraw';
        homes.answer(serverId, `POST ${endpoint}`, { select: () => {
            outcomes.bot = 'cancelled';
            return { body: { ok: true, outcome: 'removed' } };
        } });
        const message = composerEntry(serverId, 'bot', [['bot', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        await screen.pressByTestIdAsync(`session-ask-record-cancel:${message.id}`);
        await vi.waitFor(() => expect(homes.requestsFor(endpoint)).toMatchObject([{ serverId }]));
        await vi.waitFor(() => expect(label(screen, `session-ask-record-state:${message.id}`)).toBe(t('session.askRecord.cancelled')));
        expect(screen.findHostByTestId(`session-ask-record-cancel:${message.id}`)).toBeNull();
    });
    it.each([
        ['held_by_person', 'errors.sessionHeldByPerson'],
        ['held_by_manager', 'errors.sessionHeldByManager'],
    ] as const)('explains a %s receipt through the invocation projection and clears the explanation for an accepted send', async (errorCode, copyKey) => {
        const serverId = await homes.addHome({ name: 'Held record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const held = { ok: true, result: { status: 'held', localId: 'attempt', code: 'session_input_target_unavailable',
            failureCause: { phase: 'session.message.send', errorClass: 'UnknownThrownValue', errorCode, httpStatus: null } } } as const satisfies ActionExecuteResult;
        const view = (result: ActionExecuteResult) => <AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={composerEntry(serverId, 'a', [['a', result]], 'none')} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>;
        const screen = await renderScreen(view(held));
        expect(screen.getTextContent()).toContain(t(copyKey));
        await screen.update(view(accepted));
        expect(screen.getTextContent()).not.toContain(t(copyKey));
        await screen.unmount();
    });
    it('clears the failed-target hint after the same-original retry receipt and then shows its returned answer', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        answerReplies(serverId, { a: 'answer' });
        const state = createReducer();
        const initial = reducer(state, [composerInput(serverId, { selector: 'siblings' }, [['a', accepted], ['b', refused]])]).messages[0]!;
        const view = (message: typeof initial) => <AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>;
        const screen = await renderScreen(view(initial));
        await flushHookEffects({ cycles: 20 });
        expect(label(screen, 'session-ask-record-target-state:a')).toBe('Answered');
        expect(label(screen, 'session-ask-record-target-state:b')).toBe('Not sent');
        expect(screen.findHostByTestId(`session-ask-record-retry:${initial.id}`)).not.toBeNull();

        const corrected = { ...composerInput(serverId, { selector: 'siblings' }, [['a', accepted], ['b', accepted]]), isAuthoritativeUpdate: true as const };
        const updated = reducer(state, [corrected]).messages;
        expect(updated).toHaveLength(1);
        expect(state.messages.size).toBe(1);
        await screen.update(view(updated[0]!));
        await flushHookEffects({ cycles: 20 });
        expect(label(screen, 'session-ask-record-target-state:a')).toBe('Answered');
        expect(label(screen, 'session-ask-record-target-state:b')).not.toBe('Not sent');
        expect(screen.findHostByTestId(`session-ask-record-retry:${initial.id}`)).toBeNull();
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => { storage.getState().applyMessages('source', [{ id: 'returned-b', localId: 'returned-b', seq: 2, createdAt: 20,
            role: 'user', isSidechain: false, content: { type: 'text', text: 'The retry kept the original question.' },
            meta: { happierInputAuthorityV1: { v: 1, producer: 'sessionAction', permission: { admittedPermissionCeiling: 'read-only' },
                caller: { kind: 'host' }, returnedAnswer: { requestSessionId: 'b', requestLocalId: 'attempt', outcome: 'answer',
                    delivery: 'wake', senderSessionId: 'b' } } },
        }]); });
        await flushHookEffects({ cycles: 10 });
        expect(label(screen, 'session-ask-record-target-state:b')).toBe('Answered');
        expect(screen.getTextContent()).toContain('The retry kept the original question.');
        expect(label(screen, 'session-ask-record-target-state:a')).toBe('Answered');
        expect(screen.findHostByTestId(`session-ask-record-retry:${initial.id}`)).toBeNull();
        expect(homes.requestsFor('/v1/actions/session.message.send')).toHaveLength(0);
        await screen.unmount();
    });

    it('shows the person’s text once, one result line per frozen target and the live answer, pass and refusal', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        answerReplies(serverId, { a: 'answer', c: 'pass' });
        const message = composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', refused], ['c', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        expect(screen.getTextContent().split('Does a replayed charge need a different banner?').length - 1).toBe(1);
        expect(screen.getTextContent()).toContain('Siblings');
        expect(label(screen, 'session-ask-record-target-state:a')).toBe('Answered');
        expect(label(screen, 'session-ask-record-target-state:c')).toBe('Passed');
        expect(label(screen, 'session-ask-record-target-state:b')).toBe('Not sent');
        expect(screen.getTextContent()).toContain('1 answered · 1 passed · 1 not sent');
        await screen.unmount();
    });

    it.each([{ kind: 'one Session', selector: null }, { kind: 'a group', selector: { selector: 'siblings' as const } }])(
        'says the computer is off under an Ask to $kind that still waits, and stops when it is back', async ({ selector }) => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture, createSessionFixture } = await import('@/dev/testkit');
        const machine = (id: string, active: boolean) => createMachineFixture({ id, active, activeAt: Date.now(), presenceProtocolVersion: 1,
            metadata: { host: `${id}.local`, displayName: `${id} desk` } as never });
        const session = (id: string, machineId: string) => createSessionFixture({ id, serverId, metadata: { machineId, path: '/repo', host: 'host' } });
        const apply = (machines: ReturnType<typeof machine>[]) => act(async () =>
            storage.getState().applyMachines(machines, true, { sourceServerId: serverId, sourceAccountId: 'alice' }));
        storage.setState({ sessions: { a: session('a', 'off'), b: session('b', 'off'), c: session('c', 'on') } });
        await apply([machine('off', false), machine('on', true)]);
        answerReplies(serverId, { b: 'answer' });
        const message = selector ? composerEntry(serverId, selector, [['a', accepted], ['b', accepted], ['c', accepted]])
            : composerEntry(serverId, 'a', [['a', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        const reason = t('session.transcriptNavigation.machineOffline', { machine: 'off desk' });
        // Only the Session that still waits on that computer says so: not the answered one, not one whose computer is on.
        expect(screen.getTextContent().split(reason).length - 1).toBe(1);
        expect(label(screen, selector ? 'session-ask-record-target-state:a' : `session-ask-record-state:${message.id}`)).toBe('No answer yet');
        await apply([machine('off', true), machine('on', true)]);
        expect(screen.getTextContent()).not.toContain(reason);
        await screen.unmount();
    });

    it('clears the delivery hint when the asking Session receives the queued answer', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        answerReplies(serverId, { a: 'answer' }, 'return_pending');
        const message = composerEntry(serverId, 'a', [['a', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        const hint = `session-ask-record-waiting-answer:${message.id}`;
        expect(screen.findHostByTestId(hint)).not.toBeNull();

        const { storage } = await import('@/sync/domains/state/storage');
        const admission = buildTrustedHostSessionInputAdmissionV1('agent');
        const pending = (requestSessionId: string, localId: string) => createPendingMessageFixture({
            id: localId, localId, source: 'server_pending', text: 'Here is the answer.',
            pendingOutboxScope: { serverId, accountId: 'alice' },
            rawRecord: buildProtectedSessionInputTextRecordV1({
                text: 'Here is the answer.',
                admission: { ...admission, request: { ...admission.request, returnedAnswer: {
                    requestSessionId, requestLocalId: 'attempt', outcome: 'answer', delivery: 'wake',
                    senderSessionId: requestSessionId,
                } } },
            }),
        });
        await act(async () => { storage.getState().applyPendingMessages('source', [pending('b', 'returned-b')]); });
        expect(screen.findHostByTestId(hint)).not.toBeNull();
        await act(async () => {
            storage.getState().applyPendingMessages('source', [pending('b', 'returned-b'), pending('a', 'returned-a')]);
        });
        expect(screen.findHostByTestId(hint)).toBeNull();

        await act(async () => { storage.getState().applyMessages('source', [{
            id: 'returned-a', localId: 'returned-a', seq: 2, createdAt: 20, role: 'user', isSidechain: false,
            content: { type: 'text', text: 'Here is the answer.' },
            meta: { happierInputAuthorityV1: { v: 1, producer: 'sessionAction', permission: { admittedPermissionCeiling: 'read-only' },
                caller: { kind: 'host' }, returnedAnswer: { requestSessionId: 'a', requestLocalId: 'attempt', outcome: 'answer',
                    delivery: 'wake', senderSessionId: 'a' } } },
        }]); });
        await flushHookEffects({ cycles: 10 });
        expect(screen.findHostByTestId(hint)).toBeNull();
        await screen.unmount();
    });

    it.each([{ kind: 'one target', group: false }, { kind: 'a group', group: true }])(
        'shows the owner’s Stop while $kind waits and updates when the Session resumes or answers', async ({ group }) => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const ownerMetadata = { machineId: 'shared-computer', path: '/repo', host: 'shared-computer' };
        const owned = createSessionFixture({ id: 'a', serverId, ownerAccountId: 'alice', metadataLayoutVersion: 1,
            metadata: null, ownerMetadataView: ownerMetadata });
        const stopped = { ...owned, ownerMetadataView: { ...ownerMetadata, sessionExplicitStopV1: {
            v: 1 as const, cause: 'explicit_stop' as const, requestId: 'stop-a', requestedAtMs: 2,
        } } };
        const idle = { ...owned, id: 'b' };
        const shared = { ...idle, id: 'c', ownerAccountId: 'bob', access: createSessionAccessFixture('edit'), ownerMetadataView: null };
        const apply = (target: typeof owned) => act(async () => {
            storage.setState({ sessions: { a: target, b: idle, c: shared } });
        });
        await apply(stopped);
        answerReplies(serverId, {});
        const message = group ? composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', accepted], ['c', accepted]])
            : composerEntry(serverId, 'a', [['a', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        const targetStateId = group ? 'session-ask-record-target-state:a' : `session-ask-record-state:${message.id}`;
        expect(label(screen, targetStateId)).toBe(t('session.askRecord.waitsForResume'));
        if (group) {
            expect(label(screen, 'session-ask-record-target-state:b')).toBe(t('session.askRecord.noAnswerYet'));
            expect(label(screen, 'session-ask-record-target-state:c')).toBe(t('session.askRecord.noAnswerYet'));
        }
        await apply({ ...owned, active: true });
        expect(label(screen, targetStateId)).toBe(t('session.askRecord.noAnswerYet'));
        await apply(owned);
        expect(label(screen, targetStateId)).toBe(t('session.askRecord.noAnswerYet'));
        await apply(stopped);
        expect(label(screen, targetStateId)).toBe(t('session.askRecord.waitsForResume'));
        await act(async () => { storage.getState().applyMessages('source', [{
            id: 'returned-a', localId: 'returned-a', seq: 2, createdAt: 20,
            role: 'user', isSidechain: false, content: { type: 'text', text: 'Here is the answer.' },
            meta: { happierInputAuthorityV1: { v: 1, producer: 'sessionAction', permission: { admittedPermissionCeiling: 'read-only' },
                caller: { kind: 'host' }, returnedAnswer: { requestSessionId: 'a', requestLocalId: 'attempt', outcome: 'answer',
                    delivery: 'wake', senderSessionId: 'a' } } },
        }]); });
        await flushHookEffects({ cycles: 10 });
        expect(label(screen, targetStateId)).toBe(t('session.askRecord.answered'));
        await screen.unmount();
    });

    it('shows each composer Ask refusal beside the Session that was refused', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const message = composerEntry(serverId, { selector: 'siblings' }, [
            ['a', { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }],
            ['b', { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' }],
        ]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        expect(screen.getTextContent()).toContain(t('session.askRecord.retryHint'));
        const rowContains = (id: string, reason: string) => screen.findHostByTestId(`session-ask-record-target:${id}`)
            ?.findAll(node => typeof node.type === 'string' && node.children.includes(reason)).length;
        const unavailable = t('errors.actionTargetUnavailable');
        const inputUnavailable = t('session.pendingMessages.admissionRejected.targetUnavailable');
        expect(rowContains('a', unavailable)).toBeGreaterThan(0);
        expect(rowContains('a', inputUnavailable)).toBe(0);
        expect(rowContains('b', inputUnavailable)).toBeGreaterThan(0);
        expect(rowContains('b', unavailable)).toBe(0);
        await screen.unmount();
    });

    it('says that an Ask stopped before its start was stopped', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const message = composerEntry(serverId, 'bot', [['bot', { ok: false, errorCode: 'cancelled', error: 'cancelled' }]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        expect(screen.getTextContent()).toContain(t('voiceSurface.actionCanceled'));
        expect(screen.getTextContent()).not.toContain(t('approvals.failureUnworded'));
        await screen.unmount();
    });

    it('offers to send a single failed Ask again, without speaking of several', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const message = composerEntry(serverId, 'bot', [['bot', refused]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        expect(screen.findHostByTestId(`session-ask-record-retry:${message.id}`)?.children.join('')).toBe(t('session.askRecord.retryOneHint'));
        await screen.unmount();
    });

    it('shows an unresolved matching Ask as not sent without a recipient count', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const message = composerEntry(serverId, { selector: 'matching', filter: normalizeSessionListFilterV1({ show: ['sessions'] }) }, [],
            'return', { ok: false, errorCode: 'session_target_unavailable', error: 'incomplete_session_corpus' });
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        expect(label(screen, `session-ask-record-state:${message.id}`)).toBe('Not sent');
        expect(screen.getTextContent()).toContain('Matching sessions');
        expect(screen.getTextContent()).not.toContain('Matching sessions · 0');
        await screen.unmount();
    });

    it.each([{ kind: 'one Session', selector: null }, { kind: 'a group', selector: { selector: 'siblings' as const } }])(
        'names the asked Session\'s own Agent when it is not installed, under an Ask to $kind', async ({ selector }) => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionFixture } = await import('@/dev/testkit');
        const session = (id: string, flavor: string) => createSessionFixture({ id, serverId, metadata: { path: '/repo', host: 'host', flavor } });
        storage.setState({ sessions: { a: session('a', 'opencode'), b: session('b', 'codex') } });
        homes.answer(serverId, 'POST /v2/sessions/messages/replies/read-batch', { select: input => ({ body: {
            results: SessionMessageReplyReadBatchRequestV1Schema.parse(input).requests.map(key => ({ ...key, reply: {
                v: 1, status: 'available', progress: { v: 1, mode: 'return', humanOrigin: { sessionId: 'source' }, disposition: 'returned',
                    outcome: { kind: 'failed', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 12,
                        code: 'agent_cli_missing', source: 'agent_session_error' } } },
            } })),
        } }) });
        const message = selector ? composerEntry(serverId, selector, [['a', accepted], ['b', accepted]])
            : composerEntry(serverId, 'a', [['a', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        const missing = (agent: string) => t('session.collaboration.readiness.cause.agentNotInstalled', { agent });
        expect(screen.getTextContent()).toContain(missing('OpenCode'));
        if (selector) expect(screen.getTextContent()).toContain(missing('Codex'));
        await screen.unmount();
    });

    it.each([
        { issue: { source: 'agent_session_error', code: 'provider_endpoint_unavailable', failureCause: { phase: 'turn', failureReason: 'unknown' } },
            reason: 'session.providerEndpointFailure.unavailable' },
        { issue: { source: 'stream_error', code: 'session_host_lost' }, reason: 'session.transcriptTurnEnd.cutOff' },
        // No known cause, and the Agent's own words stay in its Session: still say that it stopped with an error.
        { issue: { source: 'agent_session_error', code: 'opencode_empty_provider_response', failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error' } },
            reason: 'errors.agentStoppedWithError' },
    ] as const)('shows why the asked Session failed under a single Ask ($issue.code)', async ({ issue, reason }) => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        homes.answer(serverId, 'POST /v2/sessions/messages/replies/read-batch', { body: { results: [{
            sessionId: 'bot', localId: 'attempt', reply: { v: 1, status: 'available', progress: {
                v: 1, mode: 'return', humanOrigin: { sessionId: 'source' }, disposition: 'returned',
                outcome: { kind: 'failed', runtimeIssueV1: {
                    v: 1, scope: 'primary_session', status: 'failed', occurredAt: 12, ...issue,
                } },
            } },
        }] } });
        const message = composerEntry(serverId, 'bot', [['bot', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await vi.waitFor(() => expect(label(screen, `session-ask-record-state:${message.id}`)).toBe(t('session.askRecord.notAnswered')));
        expect(screen.getTextContent()).toContain(t(reason));
        // It arrived, so its text has left the composer and can't be sent again from there.
        expect(screen.findHostByTestId(`session-ask-record-retry:${message.id}`)).toBeNull();
        await screen.unmount();
    });

    it('counts only a target that can still answer as waiting', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const outcomes: Record<string, 'cancelled' | 'terminal_no_result' | 'pass'> = { a: 'cancelled', b: 'terminal_no_result' };
        answerReplies(serverId, outcomes);
        const message = composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', accepted], ['c', accepted]]);
        const view = () => <AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>;
        const waiting = await renderScreen(view());
        await flushHookEffects({ cycles: 20 });
        expect(label(waiting, `session-ask-record-state:${message.id}`)).toBe('1 didn’t answer · 1 cancelled · 1 waiting');
        await waiting.unmount();
        outcomes.c = 'pass';
        const settled = await renderScreen(view());
        await flushHookEffects({ cycles: 20 });
        expect(label(settled, `session-ask-record-state:${message.id}`)).toBe('1 passed · 1 didn’t answer · 1 cancelled');
        await settled.unmount();
    });

    it('counts a target whose delivery is unknown as unsure in the summary, never as not delivered', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        // The Home finds nothing under b's id, so its send stays unsure.
        homes.answer(serverId, 'POST /v2/sessions/messages/replies/read-batch', { body: { results: [
            { sessionId: 'a', localId: 'attempt', reply: { v: 1, status: 'available', progress: { v: 1, mode: 'return', humanOrigin: { sessionId: 'source' },
                disposition: 'returned', outcome: { kind: 'answer', result: { sessionId: 'a', messageId: 'answer-a' } } } } },
            { sessionId: 'b', localId: 'attempt', reply: { v: 1, status: 'unavailable' } },
        ] } });
        const unknown = { ok: false, errorCode: 'outcome_unknown', error: 'Lost' } as const satisfies ActionExecuteResult;
        const message = composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', unknown]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        expect(label(screen, 'session-ask-record-target-state:b')).toBe('Not sure it was sent');
        expect(screen.getTextContent()).toContain('1 answered · 1 not sure');
        // It may have arrived: the person checks before sending again, so no retry prompt invites a duplicate.
        expect(screen.findHostByTestId(`session-ask-record-retry:${message.id}`)).toBeNull();
        expect(screen.findHostByTestId(`session-ask-record-unsure:${message.id}`)).not.toBeNull();
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => { storage.getState().applyMessages('source', [{
            id: 'wake-answer-b', localId: 'wake-answer-b', seq: 2, createdAt: 20,
            role: 'user', isSidechain: false, content: { type: 'text', text: 'It arrived after wake.' },
            meta: { happierInputAuthorityV1: { v: 1, producer: 'sessionAction', permission: { admittedPermissionCeiling: 'read-only' },
                caller: { kind: 'host' }, returnedAnswer: { requestSessionId: 'b', requestLocalId: 'attempt', outcome: 'answer',
                    delivery: 'wake', senderSessionId: 'b' } } },
        }]); });
        await flushHookEffects({ cycles: 10 });
        expect(label(screen, 'session-ask-record-target-state:b')).toBe('Answered');
        expect(screen.getTextContent()).toContain('It arrived after wake.');
        expect(screen.findHostByTestId(`session-ask-record-unsure:${message.id}`)).toBeNull();
        await screen.unmount();
    });

    it('puts one line of the answer a target returned beside its name, and none beside a pass', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        answerReplies(serverId, { a: 'answer', c: 'pass' });
        const { storage } = await import('@/sync/domains/state/storage');
        const returnedMessage = (id: string, requestSessionId: string, outcome: 'answer' | 'pass', text: string): NormalizedMessage => ({
            id, localId: id, createdAt: 20, role: 'user', isSidechain: false, content: { type: 'text', text },
            meta: { happierInputAuthorityV1: { v: 1, producer: 'sessionAction', permission: { admittedPermissionCeiling: 'read-only' },
                caller: { kind: 'host' }, returnedAnswer: { requestSessionId, requestLocalId: 'attempt', outcome, delivery: 'wake',
                    senderSessionId: requestSessionId } } },
        });
        const answer = returnedMessage('ra', 'a', 'answer', 'No banner change;\n\nreplays read as **confirmed**');
        const pass = returnedMessage('rc', 'c', 'pass', 'The requested session passed without an answer.');
        storage.getState().applyMessages('source', [answer, pass]);
        const message = composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', refused], ['c', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        expect(screen.getTextContent()).toContain('No banner change; replays read as confirmed');
        expect(screen.getTextContent()).not.toContain('passed without an answer');
        expect(label(screen, 'session-ask-record-target-state:c')).toBe('Passed');
        await screen.unmount();
    });

    it('explains an offline shared computer only once Home names it for that Session', async () => {
        const serverId = await homes.addHome({ name: 'Ask record', serverUrl: 'https://ask-record.test', accountId: 'alice', currentAccount: true });
        await activateHome(serverId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture, createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit');
        const shared = (id: string) => createSessionFixture({
            id, serverId, ownerAccountId: 'bob', access: createSessionAccessFixture('edit'),
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null,
        });
        const applyPresence = (active: boolean) => act(async () => {
            storage.getState().applyMachines([createMachineFixture({
                id: 'shared-computer', active, activeAt: Date.now(), presenceProtocolVersion: 1,
                metadata: { displayName: 'Shared desk' } as never,
            })], true, { sourceServerId: serverId, sourceAccountId: 'alice' });
        });
        const target = shared('a');
        storage.getState().applySessions([target, { ...shared('b'), computerMachineBinding: null }]);
        await applyPresence(false);
        answerReplies(serverId, {});
        const message = composerEntry(serverId, { selector: 'siblings' }, [['a', accepted], ['b', accepted]]);
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="source" serverId={serverId}>
            <SessionAskRecord message={message} sessionId="source" serverId={serverId} />
        </AppSessionTranscriptSourceProvider>);
        await flushHookEffects({ cycles: 20 });
        expect(screen.findHostByTestId('session-ask-record-computer-off:a')).toBeNull();
        expect(label(screen, 'session-ask-record-target-state:b')).toBe(t('session.askRecord.noAnswerYet'));

        // Only the recipient-authorized detail names this Session's computer.
        await act(async () => { storage.getState().applySessions([{
            ...target, computerMachineBinding: { homeId: serverId, machineId: 'shared-computer' },
        }]); });
        expect(screen.findHostByTestId('session-ask-record-computer-off:a')).not.toBeNull();
        expect(screen.findHostByTestId('session-ask-record-computer-off:b')).toBeNull();

        await applyPresence(true);
        expect(screen.findHostByTestId('session-ask-record-computer-off:a')).toBeNull();
        await screen.unmount();
    });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ACTION_SPEC_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionSendUserTextInputFieldsSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, readHappierStructuredInputV1FromMeta, sanitizeSessionStructuredInputMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { projectSessionInputReferencesV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';

import { act, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { handleNewMessageSocketUpdate } from '@/sync/engine/sessions/sessionSocketUpdate';
import { t } from '@/text';

import type { TellLeadOfferInput } from './useTellLeadOffer';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { useTellLeadOffer, changesWorkerDirection } = await import('./useTellLeadOffer');
await import('@/sync/ops/actions/defaultActionExecutor');
const initialState = storage.getState();

let input: TellLeadOfferInput;
const renderOffer = (initialProps: TellLeadOfferInput) => renderHook(useTellLeadOffer, { initialProps });
const reportedQuestion = { kind: 'question_answer', requestId: 'question', turnId: 'turn', createdAt: 12 };
async function deliverReport(
    seq: number,
    directionReport?: { leadSessionId: string; occurrence: typeof reportedQuestion },
    source: 'external' | 'history' | null = 'external',
) {
    const lead = storage.getState().sessions.lead!;
    const content = { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'event', data: {
            type: 'worker-update', followInputLocalId: `input-${seq}`,
            update: { v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'published', wake: 'published',
                headline: 'Published an update', canInspect: true, ...(directionReport ? { directionReport } : {}) },
        } } },
    } };
    await act(async () => handleNewMessageSocketUpdate({
        serverId: input.home!.serverId,
        updateData: { seq, createdAt: seq, body: { t: 'new-message', delivery: 'full', sid: lead.id,
            message: { id: `message-${seq}`, localId: `notice-${seq}`, seq, createdAt: seq, messageRole: 'event', content,
                ...(source ? { transcriptObservationProvenance: { kind: 'non_dependent', source } } : {}) },
        } },
        getSessionEncryption: () => null,
        getSession: id => storage.getState().sessions[id],
        applySessions: storage.getState().applySessions,
        fetchSessions: () => {},
        applyMessages: storage.getState().applyMessages,
        isMutableToolCall: () => false,
        invalidateScmStatus: () => {},
        isSessionMessagesLoaded: () => true,
        isSessionFullContentConsumerActive: () => true,
        getSessionMaterializedMaxSeq: () => seq - 1,
        markSessionMaterializedMaxSeq: () => {},
        onMessageGapDetected: () => {},
    }));
    expect(storage.getState().sessionMessages.lead?.latestWorkerUpdates?.session?.worker).toMatchObject({
        headline: 'Published an update',
    });
}
type WorkerTurnFacts = Pick<ReturnType<typeof createSessionFixture>,
    'latestTurnId' | 'latestTurnStatus' | 'latestTurnStatusObservedAt' | 'sessionTurns'>;
async function setWorkerTurn(facts: Partial<WorkerTurnFacts>) {
    await act(async () => {
        const sessions = storage.getState().sessions;
        storage.setState({ sessions: { ...sessions, worker: { ...sessions.worker!, ...facts } } });
    });
}
const leadMachineId = 'machine-1';
const sendRoute = `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`;
function observedDelivery(result: ReturnType<typeof useTellLeadOffer>) {
    return JSON.stringify({ failure: result?.failureReason,
        requests: homes.requests.map(({ method, path, serverId }) => ({ method, path, serverId })) });
}
async function answerLeadMachine(execute: (input: unknown) => unknown) {
    const serverId = input.home!.serverId;
    const { machine } = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: leadMachineId, actionId: ACTION_SPEC_GET_ACTION_ID_V1, tokenEpoch: 0,
        execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
            surface: 'ui', includeOutputSchema: false,
        }) }),
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
    await answerExternalActionAccountForHome(homes, serverId, {
        machineId: leadMachineId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0, execute,
    });
}

beforeEach(async () => {
    await homes.reset();
    clearPersistenceStorage();
    storage.setState(initialState, true);
    const profileId = await homes.addHome({ name: 'Worker Home', serverUrl: 'https://tell-lead.test',
        serverIdentityId: 'srv_tell_lead', accountId: 'alice', currentAccount: true });
    const serverId = resolveServerProfileScopeIdForIdentifier(profileId);
    const lead = createSessionFixture({ id: 'lead', serverId, encryptionMode: 'plain', active: true, access: createSessionAccessFixture('owner') });
    const worker = createSessionFixture({ id: 'worker', serverId, manager: { sessionId: lead.id },
        latestTurnId: 'turn', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 10 });
    storage.setState({ sessions: { worker, lead } });
    const record = createPlainSessionCurrentProjectionRecordFixture({ id: lead.id, active: true, metadata: lead.metadata });
    homes.answer(serverId, '/v2/sessions/lead', { body: { session: record } });
    homes.answer(serverId, '/v2/sessions/lead?accessProjectionVersion=1', { body: { session: record } });
    input = {
        home: { serverId, accountId: 'alice' }, workerSessionId: worker.id,
        request: { id: 'question', turnId: 'turn', createdAt: 12 },
        answerCommittedAt: 20,
        context: { mode: 'wait', type: 'decision', lasting: false },
        answer: { question: 'Who gets the discount?', answer: 'Only new customers' },
        answeredBy: { kind: 'person', accountId: 'alice' },
    };
});
afterEach(() => standardCleanup());

it.each([
    { facts: {}, words: 'Only new customers', expected: true },
    { facts: { type: 'blocked' }, words: 'Only new customers', expected: false },
    { facts: { recommendation: 'Only new customers' }, words: 'Only new customers', expected: false },
    { facts: { recommendation: 'Only new customers' }, words: 'All customers', expected: true },
    { facts: { assumption: 'All customers' }, words: 'All customers', expected: false },
    { facts: { assumption: 'All customers' }, words: 'Only new customers', expected: true },
    { facts: { recommendation: 'only-new' }, words: 'Only new customers', choiceValue: 'only-new', expected: false },
    { facts: { assumption: 'All customers' }, words: '   ', expected: false },
] as const)('uses only supplied answer and baseline facts ($facts, $words)', ({ facts, words, expected, ...row }) => {
    expect(changesWorkerDirection(facts, words, 'choiceValue' in row ? row.choiceValue : undefined)).toBe(expected);
});

it('offers a committed decision with unknown report state and withdraws it when the current lead is reported', async () => {
    const hook = await renderOffer({ ...input, answer: null });
    expect(hook.getCurrent()).toBeNull();
    await hook.rerender(input);
    expect(hook.getCurrent()?.suggestedNote).toEqual({ question: input.answer?.question, answer: input.answer?.answer });
    expect(hook.getCurrent()?.status).toBe('idle');
    const occurrence = reportedQuestion;
    await deliverReport(1, { leadSessionId: 'lead', occurrence: { ...occurrence, createdAt: 13 } });
    await deliverReport(2, { leadSessionId: 'old-lead', occurrence });
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
    const previousOffer = hook.getCurrent()!;
    await deliverReport(3, { leadSessionId: 'lead', occurrence });
    expect(hook.getCurrent()).toBeNull();
    await act(async () => previousOffer.send());
    expect(homes.requestsFor(sendRoute)).toEqual([]);
    await deliverReport(4);
    await hook.unmount();
    const reopened = await renderOffer(input);
    expect(reopened.getCurrent()).toBeNull();
    await act(async () => {
        const sessions = storage.getState().sessions;
        const newLead = createSessionFixture({ id: 'new-lead', serverId: input.home!.serverId, active: true,
            access: createSessionAccessFixture('owner') });
        storage.setState({ sessions: { ...sessions, [newLead.id]: newLead,
            worker: { ...sessions.worker!, manager: { sessionId: newLead.id } } } });
    });
    expect(reopened.getCurrent()?.leadSessionId).toBe('new-lead');
});

it.each([null, 'history'] as const)('leaves the offer available when a stored report has %s observation provenance', async (source) => {
    const hook = await renderOffer(input);
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
    await deliverReport(1, { leadSessionId: 'lead', occurrence: reportedQuestion }, source);
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
});

it('withdraws the offer only after the Lead transcript rematerializes on a cold reopen', async () => {
    const hook = await renderOffer(input);
    await deliverReport(1, { leadSessionId: 'lead', occurrence: reportedQuestion });
    expect(hook.getCurrent()).toBeNull();
    await hook.unmount();
    await act(async () => { storage.getState().replaceSessionMessages('lead', []); });
    const reopened = await renderOffer(input);
    expect(reopened.getCurrent()?.leadSessionId).toBe('lead');
    await deliverReport(1, { leadSessionId: 'lead', occurrence: reportedQuestion });
    expect(reopened.getCurrent()).toBeNull();
});

it('withholds old answers after the worker finishes, even during a subsequent turn', async () => {
    await setWorkerTurn({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 30 });
    const hook = await renderOffer(input);
    expect(hook.getCurrent()).toBeNull();
    await setWorkerTurn({ latestTurnId: 'next', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 40,
        sessionTurns: { v: 1, sessionId: 'worker', latestTurnId: 'next', updatedAt: 40, turns: [
            { turnId: 'turn', status: 'completed', startedAt: 10, updatedAt: 30, terminalAt: 30 },
            { turnId: 'next', status: 'in_progress', startedAt: 40, updatedAt: 40 },
        ] } });
    expect(hook.getCurrent()).toBeNull();
});

it('offers in the question’s running turn and withdraws the unopened offer when it ends', async () => {
    const hook = await renderOffer({ ...input, initialText: 'A new direction' });
    const offer = hook.getCurrent()!;
    expect(offer.leadSessionId).toBe('lead');
    await setWorkerTurn({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 30 });
    expect(hook.getCurrent()).toBeNull();
    await act(async () => { offer.open(); await offer.send(); });
    expect(homes.requestsFor(sendRoute)).toEqual([]);
});

it('uses the answer commit time when the worker had already finished its turn', async () => {
    await setWorkerTurn({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 19 });
    const hook = await renderOffer(input);
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
});

it('needs a local acknowledgement when no turn ordering is held', async () => {
    await setWorkerTurn({ latestTurnId: null, latestTurnStatus: null, latestTurnStatusObservedAt: null });
    const hook = await renderOffer(input);
    expect(hook.getCurrent()).toBeNull();
    await hook.rerender({ ...input, answeredHere: true });
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
});

it('keeps an opened note and its text when the worker ends the turn and the lead is reported', async () => {
    const props = { ...input, initialText: 'A new direction' };
    const hook = await renderOffer(props);
    expect(hook.getCurrent()).toMatchObject({ opened: false });
    await act(async () => hook.getCurrent()!.open());
    await setWorkerTurn({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 30 });
    expect(hook.getCurrent()).toMatchObject({ opened: true, text: 'A new direction' });
    await act(async () => hook.getCurrent()!.setText('Keep what I wrote'));
    await deliverReport(1, { leadSessionId: 'lead', occurrence: reportedQuestion });
    expect(hook.getCurrent()).toMatchObject({ opened: true, text: 'Keep what I wrote' });
    await act(async () => hook.getCurrent()!.dismiss());
    expect(hook.getCurrent()).toBeNull();
});

it('restores edited unsent text on the settled card after the tray and Session close', async () => {
    const props = input;
    const tray = await renderOffer({ ...props, presentation: 'tray' });
    await act(async () => tray.getCurrent()!.setText('Keep my tray edits'));
    await tray.unmount();
    await setWorkerTurn({ latestTurnStatus: 'completed', latestTurnStatusObservedAt: 30 });
    const reopened = await renderOffer({ ...props, presentation: 'transcript' });
    expect(reopened.getCurrent()).toMatchObject({ opened: true, text: 'Keep my tray edits' });
});

it('closes the old lead’s opened note when the worker gets a different lead', async () => {
    const hook = await renderOffer(input);
    await act(async () => hook.getCurrent()!.setText('For the previous lead'));
    await act(async () => {
        const sessions = storage.getState().sessions;
        storage.setState({ sessions: { ...sessions, worker: { ...sessions.worker!, manager: { sessionId: 'new-lead' } },
            'new-lead': { ...sessions.lead!, id: 'new-lead' } } });
    });
    expect(hook.getCurrent()).toMatchObject({ leadSessionId: 'new-lead', opened: false, text: '' });
});

it('allows one editor when the same settled question is presented twice', async () => {
    const first = await renderOffer(input);
    await act(async () => first.getCurrent()!.setText('Keep the same note'));
    const second = await renderOffer({ ...input, presentation: 'surface' as const });
    expect(first.getCurrent()).toBeNull();
    expect(second.getCurrent()?.text).toBe('Keep the same note');
    await second.unmount();
    expect(first.getCurrent()?.text).toBe('Keep the same note');
});

it('never loads a lead for a worker with no manager or an unsettled answer', async () => {
    const held = storage.getState().sessions;
    storage.setState({ sessions: { ...held, worker: { ...held.worker!, manager: null } } });
    homes.requests.length = 0;
    const hook = await renderOffer(input);
    expect(hook.getCurrent()).toBeNull();
    await hook.rerender({ ...input, answer: null });
    await act(async () => storage.setState({ sessions: held }));
    expect(hook.getCurrent()).toBeNull();
    expect(homes.requests).toEqual([]);
});

it('omits a lead that answered and a lead the person can only view', async () => {
    const hook = await renderOffer({ ...input, answeredBy: { kind: 'session' as const, sessionId: 'lead' } });
    expect(hook.getCurrent()).toBeNull();
    await act(async () => {
        const sessions = storage.getState().sessions;
        storage.setState({ sessions: { ...sessions, lead: { ...sessions.lead!, access: createSessionAccessFixture('view') } } });
    });
    await hook.rerender(input);
    expect(hook.getCurrent()).toBeNull();
});

it('offers only for this account or an answer just committed here with no actor yet', async () => {
    const hook = await renderOffer({ ...input, answeredBy: { kind: 'person' as const, accountId: 'bob' } });
    expect(hook.getCurrent()).toBeNull();
    await hook.rerender({ ...input, answeredBy: undefined });
    expect(hook.getCurrent()).toBeNull();
    await hook.rerender({ ...input, answeredBy: undefined, answeredHere: true });
    expect(hook.getCurrent()?.leadSessionId).toBe('lead');
});

it('sends one ordinary person-authored message to the exact lead on the worker Home', async () => {
    await homes.addHome({ name: 'Other Home', serverUrl: 'https://tell-lead-other.test', accountId: 'bob', currentAccount: true });
    const deliver = vi.fn((_input: unknown) => ({ status: 'accepted', localId: 'accepted-note' }));
    await answerLeadMachine(deliver);
    const hook = await renderOffer({ ...input, initialText: 'Discount applies to new customers only.' });
    const offer = hook.getCurrent()!;
    expect(offer.leadSessionId).toBe('lead');
    await act(async () => { await Promise.all([offer.send(), offer.send()]); });
    expect(hook.getCurrent(), observedDelivery(hook.getCurrent())).toMatchObject({ status: 'sent' });
    expect(homes.requestsFor(sendRoute).map(request => resolveServerProfileScopeIdForIdentifier(request.serverId)))
        .toEqual([input.home?.serverId]);
    expect(deliver).toHaveBeenCalledTimes(1);
    const delivered = SessionSendUserTextInputFieldsSchema.parse(deliver.mock.calls[0]![0]);
    expect(delivered).toMatchObject({
        sessionId: 'lead', message: expect.stringContaining('Discount applies to new customers only.'),
    });
    const structured = readHappierStructuredInputV1FromMeta(sanitizeSessionStructuredInputMeta({
        [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: delivered.structuredInput,
    }, { text: delivered.message }));
    expect(structured?.mentions).toEqual([expect.objectContaining({ kind: MENTION_KIND_V1.session, ref: 'session:worker' })]);
    expect(projectSessionInputReferencesV1({ text: delivered.message, references: { mentions: structured?.mentions } }).block).toContain('session_id="worker"');
    await hook.unmount();
    const reopened = await renderOffer(input);
    expect(reopened.getCurrent()).toBeNull();
});

it('keeps the edited note on a typed refusal and after reopening the exact question', async () => {
    await answerLeadMachine(() => ({ status: 'rejected', code: 'session_input_target_unavailable' }));
    const hook = await renderOffer(input);
    await act(async () => hook.getCurrent()!.setText('Keep these edits'));
    await act(async () => hook.getCurrent()!.send());
    expect(hook.getCurrent(), observedDelivery(hook.getCurrent())).toMatchObject({ status: 'failed', text: 'Keep these edits',
        failureReason: t('session.pendingMessages.admissionRejected.targetUnavailable') });
    expect(homes.requestsFor(sendRoute)).toHaveLength(1);
    await hook.unmount();
    const reopened = await renderOffer(input);
    expect(reopened.getCurrent()?.text).toBe('Keep these edits');
    await act(async () => {
        const sessions = storage.getState().sessions;
        storage.setState({ sessions: { ...sessions, worker: { ...sessions.worker, latestTurnId: 'new-turn' } } });
    });
    await reopened.rerender({ ...input, request: { id: 'question', turnId: 'new-turn', createdAt: 13 } });
    expect(reopened.getCurrent()?.text).toBe('');
});

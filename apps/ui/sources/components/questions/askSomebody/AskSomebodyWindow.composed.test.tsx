import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { askAboutQuestions } from '@/components/inbox/questions/askAboutQuestions';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { act, createDeferred, createRootLayoutFeaturesResponse, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerDiscussionThreadForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionListQuerySourceHarness, type SessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { Modal, ModalProvider } from '@/modal';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { openAskSomebody } from './openAskSomebody';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const sourceId = 'inbox-source';
const messagePath = `/v1/sessions/${sourceId}/messages`;
const question = 'Which town can we reach?';
const line = 'We have to leave by noon.';
const picked = 'Amsterdam has a direct train.';
const omitted = 'Utrecht needs a transfer.';
const ada = { id: 'human-ada', firstName: 'Ada', lastName: null, username: 'ada', avatar: null, bio: null, status: 'none', publicKey: null };
let boundary: SessionListQuerySourceHarness | undefined;
let rendered: Awaited<ReturnType<typeof renderScreen>> | undefined;

afterEach(async () => {
    await act(async () => Modal.hideAll());
    await rendered?.unmount();
    await boundary?.dispose();
    rendered = undefined;
    boundary = undefined;
});

async function openWindow({ advisers = [], borrowed = [], people = [], holdAdvisers = false, otherHome = false, settled }: {
    advisers?: string[];
    /** Advisers of somebody else, who let this person write to them. */
    borrowed?: string[];
    people?: readonly (typeof ada)[];
    holdAdvisers?: boolean;
    otherHome?: boolean;
    /** A second question of the window that its Session no longer waits for. */
    settled?: string;
} = {}) {
    const home = boundary = await createSessionListQuerySourceHarness();
    const serverId = otherHome ? home.serverIds.find(id => id !== home.focusedHome())! : home.focusedHome();
    const accountId = home.accountId(serverId);
    const features = createRootLayoutFeaturesResponse({ features: {
        sessions: { enabled: true, filteredListing: { enabled: true }, conversations: { enabled: true } },
        encryption: { plaintextStorage: { enabled: true } },
    } });
    home.http.answer(serverId, '/v1/features', { body: features });
    home.http.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    home.setRows(serverId, advisers, borrowed);
    if (holdAdvisers) home.holdQueries(serverId);
    if (!otherHome) storage.getState().activateSessionLocalStateScope({ serverId, accountId });
    for (const id of [sourceId, ...advisers]) {
        const session = createSessionFixture({ id, serverId, encryptionMode: 'plain', access: createSessionAccessFixture(borrowed.includes(id) ? 'edit' : 'owner'),
            ...(id === sourceId ? { active: true, agentState: { requests: {
                'inbox-question': { tool: 'AskUserQuestion', arguments: { questions: [{ question, options: [] }] },
                    kind: 'user_action' as const, turnId: 'inbox-turn', createdAt: 1 },
            }, completedRequests: {} } } : {}),
            metadata: id === sourceId ? { path: '/travel', host: 'laptop' } : { path: `/${id}`, host: 'laptop', flavor: 'codex' } });
        home.http.answer(serverId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(session) });
        if (id === sourceId) storage.getState().applySessions([session]);
    }
    home.http.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
    home.http.answer(serverId, '/v1/user/search', { body: { users: people, nextCursor: null } });

    const screen = rendered = await renderScreen(<AppPaneProvider><ModalProvider /></AppPaneProvider>);
    const member = (id: string, asked: string) => ({
        key: id, address: { serverId, sessionId: sourceId }, sessionTitle: 'Travel',
        request: { kind: 'user_action' as const, tool: 'AskUserQuestion', id, turnId: 'inbox-turn', createdAt: 1,
            arguments: { questions: [{ question: asked, options: [] }] } },
    });
    await act(async () => askAboutQuestions([member('inbox-question', question), ...(settled ? [member('settled-question', settled)] : [])]));
    return { screen, home, serverId, accountId };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

const posts = (home: SessionListQuerySourceHarness) => home.http.requestsFor('/v1/discussions').filter(request => request.method === 'POST');
const messageReads = (home: SessionListQuerySourceHarness) => home.http.requests.filter(request => request.path.split('?')[0] === messagePath);
const radio = (screen: Screen, id: string) => screen.findHostByTestId(`ask-somebody.who:${id}`);
const askButton = (screen: Screen) => screen.findAllByType(RoundButton).find(button => button.props.testID === 'ask-somebody.ask');
const passageRow = (screen: Screen, text: string) => screen.findAllByType(Item).find(row => row.props.title === text);

async function chooseAda(screen: Screen) {
    await screen.pressByTestIdAsync('ask-somebody.somebody-else');
    await vi.waitFor(() => expect(screen.findByTestId('contextual-start-composer')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('discussion-invite-person-human-ada')).not.toBeNull());
    // What to say is written in the window itself; a second field here would go nowhere.
    expect(screen.findByTestId('second-opinion.question')).toBeNull();
    await screen.pressByTestIdAsync('discussion-invite-person-human-ada');
    await vi.waitFor(() => expect(askButton(screen)?.props.title).toBe(t('askSomebody.ask', { name: 'Ada' })));
    expect(radio(screen, 'account:human-ada')?.props.accessibilityState?.checked).toBe(true);
    expect(screen.findByTestId('contextual-start-composer')).toBeNull();
}

async function chooseVisibleAda(screen: Screen) {
    await vi.waitFor(() => expect(radio(screen, 'account:human-ada')).not.toBeNull());
    await pressTestInstanceAsync(radio(screen, 'account:human-ada')!);
    expect(askButton(screen)?.props.title).toBe(t('askSomebody.ask', { name: 'Ada' }));
}

async function backFromPassages(screen: Screen) {
    // The testkit renders the real body and footer and exposes the chrome action.
    const frame = screen.findAll(node => typeof node.type === 'string' && node.type === 'ModalChromeFacts')[0];
    expect(frame?.props.chrome.back.testID).toBe('ask-somebody.back');
    await act(async () => frame!.props.chrome.back.onPress());
}

function agentMessage(id: string, seq: number, text: string) {
    return { id, seq, localId: null, createdAt: seq, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text } } } } };
}

it('chooses the first ready adviser once, keeps a later explicit choice, and cancels without sending', async () => {
    const otherPeople = ['Abby', 'Abe', 'Abel', 'Abigail', 'Ace'].map(firstName => ({ ...ada, firstName, id: `human-${firstName}`, username: firstName }));
    const { screen, home, serverId } = await openWindow({ advisers: ['first-adviser', 'second-adviser'], people: [...otherPeople, ada] });
    await vi.waitFor(() => expect(radio(screen, 'session:first-adviser')?.props.accessibilityState?.checked).toBe(true));
    await vi.waitFor(() => expect(radio(screen, 'account:human-Abby')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('askSomebody.otherAccount'));
    expect(radio(screen, 'account:human-ada')).toBeNull();
    await chooseAda(screen);
    await vi.waitFor(() => expect(radio(screen, 'session:first-adviser')?.props.accessibilityState?.checked).toBe(false));
    expect(posts(home)).toHaveLength(0);
    await pressTestInstanceAsync(screen.findAllByType(RoundButton).find(button => button.props.title === t('common.cancel'))!);
    expect(askButton(screen)).toBeUndefined();
    expect(posts(home)).toHaveLength(0);
    expect(messageReads(home).filter(request => request.serverId === serverId)).toHaveLength(0);
});

it("says before asking that the owner of a borrowed session reads it too", async () => {
    const { screen } = await openWindow({ advisers: ['sams-session'], borrowed: ['sams-session'] });
    await vi.waitFor(() => expect(radio(screen, 'session:sams-session')?.props.accessibilityState?.checked).toBe(true));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('askSomebody.otherAccount')));
    await act(async () => Modal.hideAll());
});

it('leaves a person unchosen and says when there is nobody to choose', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada] });
    await vi.waitFor(() => expect(radio(screen, 'account:human-ada')?.props.accessibilityState?.checked).toBe(false));
    expect(askButton(screen)?.props.disabled).toBe(true);
    expect(posts(home)).toHaveLength(0);
    await act(async () => Modal.hideAll());
    home.http.answer(serverId, '/v1/user/search', { body: { users: [], nextCursor: null } });
    await act(async () => openAskSomebody({ scope: { serverId, accountId: home.accountId(serverId) }, items: [{
        occurrence: { sessionId: sourceId, requestId: 'another-question', turnId: 'another-turn', requestCreatedAt: 2 },
        questions: [{ question, options: [] }],
    }] }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('askSomebody.nobody')));
    expect(screen.findByTestId('ask-somebody.loading')).toBeNull();
    expect(askButton(screen)?.props.disabled).toBe(true);
});

it('keeps an explicit choice when the first adviser arrives later', async () => {
    const { screen, home, serverId } = await openWindow({ advisers: ['first-adviser'], people: [ada], holdAdvisers: true });
    try {
        await chooseVisibleAda(screen);
    } finally {
        home.releaseQueries(serverId);
    }
    await vi.waitFor(() => expect(radio(screen, 'session:first-adviser')?.props.accessibilityState?.checked).toBe(false));
    expect(radio(screen, 'account:human-ada')?.props.accessibilityState?.checked).toBe(true);
});

it.each([false, true])('loads a cold passage picker and posts exactly what it shows, with refusal=%s', async refused => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada] });
    const page = createDeferred<void>();
    const refusal = createDeferred<void>();
    home.http.answer(serverId, messagePath, { respondAfter: page.promise, body: {
        messages: [agentMessage('newest', 2, picked), agentMessage('older', 1, omitted)], hasMore: false, nextBeforeSeq: null,
    } });
    if (refused) home.http.answer(serverId, 'POST /v1/discussions', {
        respondAfter: refusal.promise, status: 403, body: { error: 'discussion_access_forbidden' },
    });
    else answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await chooseVisibleAda(screen);
    expect(storage.getState().sessionMessages[sourceId]?.isLoaded).not.toBe(true);
    expect(messageReads(home)).toHaveLength(0);
    expect(screen.getTextContent()).not.toContain(t('askSomebody.getsLine'));
    await act(async () => screen.changeTextByTestId('ask-somebody.line', line));
    expect(screen.getTextContent()).toContain(t('askSomebody.getsLine'));
    await screen.pressByTestIdAsync('ask-somebody.add-passage');
    try {
        expect(screen.getTextContent()).toContain(t('common.loading'));
        expect(screen.getTextContent()).not.toContain(t('askSomebody.passagesEmpty'));
        await vi.waitFor(() => expect(messageReads(home).map(request => request.serverId), screen.getTextContent()).toContain(serverId));
    } finally {
        page.resolve();
    }
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(picked));
    expect(screen.getTextContent().indexOf(picked)).toBeLessThan(screen.getTextContent().indexOf(omitted));
    await pressTestInstanceAsync(passageRow(screen, picked)!);
    await backFromPassages(screen);
    await screen.pressByTestIdAsync('ask-somebody.ask');
    try {
        await vi.waitFor(() => expect(posts(home)).toHaveLength(1));
        if (refused) {
            const remove = screen.findAllByType(IconButton).find(button => button.props.accessibilityLabel === t('askSomebody.removePassage'));
            expect(remove?.props.disabled).toBe(true);
        }
    } finally {
        refusal.resolve();
    }
    const sent = DiscussionCreateRequestV1Schema.parse(posts(home)[0]?.input);
    const target = { kind: 'account', accountId: ada.id };
    expect(sent.participants).toEqual([target]);
    expect(sent.firstMessage.content).toEqual({ t: 'plain', v: { v: 1, parts: [
        { t: 'mention', participant: target }, { t: 'text', text: ` 1. ${question}\n\n${line}\n\n${picked}` },
    ] } });
    if (refused) {
        await vi.waitFor(() => expect(screen.findByTestId('ask-somebody.failure')).not.toBeNull());
        expect(screen.findByTestId('ask-somebody.line')?.props.value).toBe(line);
        await screen.pressByTestIdAsync('ask-somebody.add-passage');
        expect(passageRow(screen, picked)?.props.accessibilityChecked).toBe(true);
    } else await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
});

it('loads the Inbox question on its own Home while another Home is focused', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], otherHome: true });
    home.http.answer(serverId, messagePath, { body: {
        messages: [agentMessage('newest', 1, picked)], hasMore: false, nextBeforeSeq: null,
    } });
    await chooseVisibleAda(screen);
    await screen.pressByTestIdAsync('ask-somebody.add-passage');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(picked));
    expect(messageReads(home).map(request => request.serverId)).toEqual([serverId]);
});

it('renders an unavailable passage source as unavailable instead of an empty transcript', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada] });
    home.http.answer(serverId, messagePath, { status: 403, body: { error: 'access_denied' } });
    await chooseVisibleAda(screen);
    await screen.pressByTestIdAsync('ask-somebody.add-passage');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('common.unavailable')));
    expect(screen.getTextContent()).not.toContain(t('askSomebody.passagesEmpty'));
    expect(messageReads(home).map(request => request.serverId)).toContain(serverId);
    expect(posts(home)).toHaveLength(0);
});

it('retries a definite post failure with the same question identity when the form was untouched', async () => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada] });
    await chooseVisibleAda(screen);
    home.http.answer(serverId, 'POST /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.findByTestId('ask-somebody.failure')).not.toBeNull());
    const thread = answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
    const [first, second] = posts(home);
    expect(DiscussionCreateRequestV1Schema.parse(second?.input)).toEqual(DiscussionCreateRequestV1Schema.parse(first?.input));
    expect(thread.messages).toHaveLength(1);
});

it('names a question that was settled meanwhile and sends the rest', async () => {
    const settled = 'Which train leaves first?';
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada], settled });
    const alert = vi.spyOn(Modal, 'alert');
    await chooseVisibleAda(screen);
    // Null, not left out: a window keeps an earlier screen's line that a later screen leaves out.
    expect(screen.findAll(node => typeof node.type === 'string' && node.type === 'ModalChromeFacts')[0]!.props.chrome.subtitle).toBeNull();
    const thread = answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
    expect(JSON.stringify(thread.messages[0]?.content)).toContain(question);
    // The adviser reads what it is about, not this window's own heading.
    expect(JSON.stringify(posts(home)[0]?.input)).not.toContain(t('askSomebody.title', { count: 2 }));
    expect(JSON.stringify(thread.messages[0]?.content)).not.toContain(settled);
    expect(alert).toHaveBeenCalledWith(t('askSomebody.leftOutTitle'), t('askSomebody.leftOut', { name: 'Ada', questions: settled }));
});

it('names a settled question also when the rest could not be sent, and only once', async () => {
    const settled = 'Which train leaves first?';
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada], settled });
    const alert = vi.spyOn(Modal, 'alert');
    alert.mockClear();
    await chooseVisibleAda(screen);
    home.http.answer(serverId, 'POST /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.findByTestId('ask-somebody.failure')).not.toBeNull());
    expect(alert.mock.calls).toEqual([[t('askSomebody.leftOutTitle'), settled]]);
    answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
    expect(alert).toHaveBeenCalledTimes(1);
});

it('says nothing more about the questions once another Account took over the Home', async () => {
    const settled = 'Which train leaves first?';
    const { screen, home, serverId } = await openWindow({ people: [ada], settled });
    const alert = vi.spyOn(Modal, 'alert');
    alert.mockClear();
    await chooseVisibleAda(screen);
    const answer = createDeferred<void>();
    home.http.answer(serverId, 'POST /v1/discussions', { respondAfter: answer.promise, status: 403, body: { error: 'discussion_access_forbidden' } });
    const ask = screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(posts(home)).toHaveLength(1));
    await act(async () => { captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: { serverId, accountId: 'next-person' } }); });
    await act(async () => { answer.resolve(); await ask; });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(alert).not.toHaveBeenCalled();
});

it('names the only question and closes when it was settled while the window stood open', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada] });
    const alert = vi.spyOn(Modal, 'alert');
    alert.mockClear();
    await chooseVisibleAda(screen);
    await act(async () => storage.getState().applySessions([createSessionFixture({ id: sourceId, serverId, encryptionMode: 'plain',
        access: createSessionAccessFixture('owner'), active: true, agentStateVersion: 2, agentState: { requests: {}, completedRequests: {} },
        metadata: { path: '/travel', host: 'laptop' } })]));
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
    expect(alert.mock.calls).toEqual([[t('askSomebody.leftOutTitle'), question]]);
    expect(posts(home)).toHaveLength(0);
});

it('sends one question when Ask is pressed twice at once', async () => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada] });
    await chooseVisibleAda(screen);
    answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    const ask = screen.findHostByTestId('ask-somebody.ask')!;
    await act(async () => { ask.props.onPress({ stopPropagation() {}, preventDefault() {} }); ask.props.onPress({ stopPropagation() {}, preventDefault() {} }); });
    await vi.waitFor(() => expect(askButton(screen)).toBeUndefined());
    expect(posts(home)).toHaveLength(1);
});

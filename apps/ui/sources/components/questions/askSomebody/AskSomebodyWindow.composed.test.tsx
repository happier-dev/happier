import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { SetSessionAccessGrantRequestV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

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

import { readAskedRequest } from './askedRequest';
import { readWhyItStays } from './giveQuestions';
import { openAskSomebody } from './openAskSomebody';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const inspectPath = '/v2/sessions/access-candidates/inspect';
const sourceId = 'inbox-source';
const secondSourceId = 'second-source';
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

async function openWindow({ advisers = [], borrowed = [], people = [], holdAdvisers = false, otherHome = false, settled, secondSource = false, minimumView = false }: {
    advisers?: string[];
    /** Advisers of somebody else, who let this person write to them. */
    borrowed?: string[];
    people?: readonly (typeof ada)[];
    holdAdvisers?: boolean;
    otherHome?: boolean;
    minimumView?: boolean;
    secondSource?: boolean;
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
    if (minimumView) {
        Object.assign(features.features.sharing, { session: { enabled: true }, sessionMinimumView: { enabled: true } });
        home.http.answer(serverId, 'POST ' + inspectPath, { select: input => inspectResponse(input, false) });
    }
    home.http.answer(serverId, '/v1/features', { body: features });
    home.http.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    home.setRows(serverId, advisers, borrowed);
    if (holdAdvisers) home.holdQueries(serverId);
    if (!otherHome) storage.getState().activateSessionLocalStateScope({ serverId, accountId });
    for (const id of [sourceId, ...(secondSource ? [secondSourceId] : []), ...advisers]) {
        const source = id === sourceId || id === secondSourceId;
        const session = createSessionFixture({ id, serverId, encryptionMode: 'plain', access: createSessionAccessFixture(borrowed.includes(id) ? 'edit' : 'owner'),
            ...(source ? { active: true, agentState: { requests: {
                'inbox-question': { tool: 'AskUserQuestion', arguments: { questions: [{ question, options: [] }] },
                    kind: 'user_action' as const, turnId: 'inbox-turn', createdAt: 1, currentHandler: { kind: 'person' as const, accountId } },
            }, completedRequests: {} } } : {}),
            metadata: id === sourceId ? { path: '/travel', host: 'laptop' } : { path: `/${id}`, host: 'laptop', flavor: 'codex' } });
        home.http.answer(serverId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(session) });
        if (source) storage.getState().applySessions([session]);
    }
    home.http.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
    home.http.answer(serverId, '/v1/user/search', { body: { users: people, nextCursor: null } });

    const screen = rendered = await renderScreen(<AppPaneProvider><ModalProvider /></AppPaneProvider>);
    const member = (id: string, asked: string, sessionId = sourceId) => ({
        key: id, address: { serverId, sessionId }, sessionTitle: 'Travel',
        request: { kind: 'user_action' as const, tool: 'AskUserQuestion', id, turnId: 'inbox-turn', createdAt: 1, currentHandler: { kind: 'person' as const, accountId },
            arguments: { questions: [{ question: asked, options: [] }] } },
    });
    await act(async () => askAboutQuestions([
        member('inbox-question', question),
        ...(secondSource ? [member('inbox-question', 'Which train will we take?', secondSourceId)] : []),
        ...(settled ? [member('settled-question', settled)] : []),
    ]));
    return { screen, home, serverId, accountId };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

function inspectResponse(input: unknown, canReadSession?: boolean) {
    const { subjects } = input as { subjects: readonly { kind: 'account'; accountId: string }[] };
    return { body: { v: 1, context: null, candidates: subjects.map(subject => ({
        subject, reason: null, ...(canReadSession === undefined ? {} : { canReadSession }),
    })) } };
}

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
    // Its computer refuses an answer from somebody else's session, so the choice is closed before asking.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('askSomebody.stays.borrowed', { name: t('session.untitled') })));
    await vi.waitFor(() => expect(askButton(screen)?.props.disabled).toBe(false));
    await act(async () => Modal.hideAll());
});

it('keeps a question from the session that asks it, also where the others can go there', () => {
    const wording = { questionKind: 'wording' as const, questionV1: { lasting: false, mode: 'wait' as const } };
    const to = { person: false, borrowed: false, name: 'Sign painter' };
    expect(readWhyItStays(wording, { ...to, asksItself: true })).toBe(t('askSomebody.stays.asksItself', { name: 'Sign painter' }));
    expect(readWhyItStays(wording, { ...to, asksItself: false })).toBeNull();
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
    expect(readAskedRequest(DiscussionMessageContentV1Schema.parse((sent.firstMessage.content as { v: unknown }).v), ada.id)).toEqual({
        questions: [{ question, options: [] }], line, picked: [picked], sources: [],
    });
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

const grantPath = '/v2/sessions/access-grants/set';
const singleShareFailure = `${t('askSomebody.help.questionNotSent')} ${t('askSomebody.help.sharedSession', { name: 'Ada' })}`;
const partialShareFailure = `${t('askSomebody.help.questionNotSent')} ${t('askSomebody.help.sharedSessions', { name: 'Ada', shared: 1, total: 2 })}`;
const grantRequests = (home: SessionListQuerySourceHarness) => home.http.requestsFor(grantPath);

async function chooseSourceSharing(screen: Screen) {
    await vi.waitFor(() => expect(screen.findByTestId('ask-somebody.can-open')).not.toBeNull());
    const toggle = screen.findByTestId('ask-somebody.can-open');
    expect(toggle?.props.value).toBe(false);
    await act(async () => toggle!.props.onValueChange(true));
}

it('keeps the successful source grant and question ID when the window retries a failed post', async () => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada], minimumView: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    home.http.answer(serverId, 'POST ' + grantPath, { body: {
        changed: true, grant: { subject: { kind: 'account', accountId: 'human-ada' }, accessLevel: 'view', canApprovePermissions: false }, canOpen: true,
    } });
    home.http.answer(serverId, 'POST /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(singleShareFailure));
    const thread = answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(thread.messages).toHaveLength(1));
    expect(grantRequests(home)).toHaveLength(1);
    expect(grantRequests(home)[0]?.input).toMatchObject({ atLeastView: true });
    const [first, second] = posts(home);
    expect(DiscussionCreateRequestV1Schema.parse(second?.input)).toEqual(DiscussionCreateRequestV1Schema.parse(first?.input));
});

it('shows the source grant owner’s refusal and does not post', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    home.http.answer(serverId, 'POST ' + grantPath, { status: 403, body: { error: 'session_access_forbidden' } });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.access.ownerOrAdminOnly')));
    expect(grantRequests(home)).toHaveLength(1);
    expect(posts(home)).toHaveLength(0);
    expect(screen.getTextContent()).not.toContain(singleShareFailure);
});

it('names the Session already shared when the next grant is refused and preserves the refusal', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true, secondSource: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    home.http.answer(serverId, 'POST ' + grantPath, { select: input => SetSessionAccessGrantRequestV1Schema.parse(input).sessionId === secondSourceId
        ? { status: 403, body: { error: 'session_access_forbidden' } }
        : { body: { changed: true, grant: {
            subject: { kind: 'account', accountId: ada.id }, accessLevel: 'view', canApprovePermissions: false,
        }, canOpen: true } },
    });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.access.ownerOrAdminOnly')));
    expect(grantRequests(home).map(request => SetSessionAccessGrantRequestV1Schema.parse(request.input).sessionId)).toEqual([sourceId, secondSourceId]);
    expect(posts(home)).toHaveLength(0);
    expect(screen.getTextContent()).toContain(partialShareFailure);
});

it('posts without claiming to have shared a Session the adviser could already access', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    home.http.answer(serverId, 'POST ' + grantPath, { body: {
        changed: false, alreadyHadAccess: true, subject: { kind: 'account', accountId: ada.id },
    } });
    home.http.answer(serverId, 'POST /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
    expect(posts(home)).toHaveLength(1);
    expect(screen.getTextContent()).not.toContain(singleShareFailure);
});

it('asks once per selected person and Session and offers sharing only for a known missing grant', async () => {
    const sam = { ...ada, id: 'human-sam', firstName: 'Sam', username: 'sam' };
    const { screen, home, serverId } = await openWindow({ people: [ada, sam], minimumView: true, secondSource: true });
    const slow = createDeferred<ReturnType<typeof inspectResponse>>();
    home.http.answer(serverId, 'POST ' + inspectPath, { select: input => {
        const { sessionId, subjects } = input as { sessionId: string; subjects: readonly { accountId: string }[] };
        return subjects[0]?.accountId === sam.id
            ? inspectResponse(input, sessionId === sourceId ? true : undefined)
            : sessionId === sourceId ? slow.promise : inspectResponse(input, true);
    } });
    expect(home.http.requestsFor(inspectPath)).toHaveLength(0);
    await chooseVisibleAda(screen);
    await vi.waitFor(() => expect(home.http.requestsFor(inspectPath)).toHaveLength(2));
    await pressTestInstanceAsync(radio(screen, 'account:human-sam')!);
    await vi.waitFor(() => expect(home.http.requestsFor(inspectPath)).toHaveLength(4));
    await act(async () => screen.changeTextByTestId('ask-somebody.line', line));
    await act(async () => slow.resolve(inspectResponse({ subjects: [{ kind: 'account', accountId: ada.id }] }, false)));
    expect(screen.findByTestId('ask-somebody.can-open')).toBeNull();
    // Nothing is said about Sessions that aren't known to be closed to this person.
    expect(screen.getTextContent()).not.toContain(t('askSomebody.sourceStays', { count: 2 }));
    await chooseVisibleAda(screen);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Can open them'));
    expect(screen.findByTestId('ask-somebody.can-open')?.props.value).toBe(false);
    expect(home.http.requestsFor(inspectPath).map(request => request.input)).toEqual(
        [ada, sam].flatMap(person => [sourceId, secondSourceId].map(sessionId => ({
            v: 1, sessionId, subjects: [{ kind: 'account', accountId: person.id }], includeRecipientReadAccess: true,
        }))),
    );
});

it('sends without source access when an older Home rejects inspecting recipient access', async () => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada] });
    home.http.answer(serverId, 'POST ' + inspectPath, { status: 400, body: { error: 'invalid_request' } });
    await chooseVisibleAda(screen);
    await vi.waitFor(() => expect(home.http.requestsFor(inspectPath)).toHaveLength(1));
    expect(screen.findByTestId('ask-somebody.can-open')).toBeNull();
    const thread = answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(thread.messages).toHaveLength(1));
    expect(grantRequests(home)).toHaveLength(0);
});

it.each([
    { secondSource: false, verdict: false }, { secondSource: true, verdict: false }, { secondSource: true, verdict: undefined },
])('sends without offering a share forbidden by the Team (%j)', async ({ secondSource, verdict }) => {
    const { screen, home, serverId, accountId } = await openWindow({ people: [ada], minimumView: true, secondSource });
    home.http.answer(serverId, 'POST ' + inspectPath, { select: input => {
        const { sessionId } = input as { sessionId: string };
        if (secondSource && sessionId === sourceId) return inspectResponse(input, false);
        const response = inspectResponse(input, verdict);
        const reason = 'session_access_external_sharing_disabled';
        return { body: { ...response.body, context: {
            teamId: 'private-team', name: 'Private Team', archived: false, externalSharingReason: reason,
        }, candidates: response.body.candidates.map(candidate => ({ ...candidate, reason })) } };
    } });
    await chooseVisibleAda(screen);
    await vi.waitFor(() => expect(home.http.requestsFor(inspectPath)).toHaveLength(secondSource ? 2 : 1));
    expect(screen.findByTestId('ask-somebody.can-open')).toBeNull();
    const thread = answerDiscussionThreadForTests(home.http, serverId, { accountId, loseCreate: false, loseFirstRejoin: false });
    await screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(thread.messages).toHaveLength(1));
    expect(grantRequests(home)).toHaveLength(0);
});

it('keeps everybody who was offered in place while the question is on its way', async () => {
    const { screen, home, serverId } = await openWindow({ advisers: ['first-adviser'], people: [ada] });
    await vi.waitFor(() => expect(radio(screen, 'session:first-adviser')).not.toBeNull());
    await chooseVisibleAda(screen);
    const posted = createDeferred<void>();
    home.http.answer(serverId, 'POST /v1/discussions', { respondAfter: posted.promise, status: 403, body: { error: 'discussion_access_forbidden' } });
    const sending = screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(posts(home)).toHaveLength(1));
    try {
        expect(radio(screen, 'session:first-adviser')).not.toBeNull();
        expect(askButton(screen)?.props.disabled).toBe(true);
    } finally { await act(async () => { posted.resolve(); await sending; }); }
});

it.each([
    ['refuses it', { status: 403, body: { error: 'discussion_access_forbidden' } }, true],
    ['leaves it unknown', { dispatchThenFail: true }, false],
] as const)('reports the confirmed share when the last question settles while the message is under way and Home %s', async (_, answer, notSent) => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    home.http.answer(serverId, 'POST ' + grantPath, { body: {
        changed: true, grant: {
            subject: { kind: 'account', accountId: ada.id }, accessLevel: 'view', canApprovePermissions: false,
        }, canOpen: true,
    } });
    const posted = createDeferred<void>();
    home.http.answer(serverId, 'POST /v1/discussions', { respondAfter: posted.promise, ...answer });
    const sending = screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(posts(home)).toHaveLength(1));
    await act(async () => storage.getState().applySessions([createSessionFixture({
        id: sourceId, serverId, encryptionMode: 'plain', access: createSessionAccessFixture('owner'), active: true,
        agentStateVersion: 2, agentState: { requests: {}, completedRequests: {} },
        metadata: { path: '/travel', host: 'laptop' },
    })]));
    await act(async () => { posted.resolve(); await sending; });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('askSomebody.help.sharedSession', { name: 'Ada' })));
    expect(screen.getTextContent().includes(t('askSomebody.help.questionNotSent'))).toBe(notSent);
});

it('reports the confirmed share when the last question settles while Home grants access', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true });
    await chooseVisibleAda(screen);
    await chooseSourceSharing(screen);
    const granted = createDeferred<void>();
    home.http.answer(serverId, 'POST ' + grantPath, { respondAfter: granted.promise, body: {
        changed: true, grant: {
            subject: { kind: 'account', accountId: ada.id }, accessLevel: 'view', canApprovePermissions: false,
        }, canOpen: true,
    } });
    const sending = screen.pressByTestIdAsync('ask-somebody.ask');
    await vi.waitFor(() => expect(grantRequests(home)).toHaveLength(1));
    await act(async () => storage.getState().applySessions([createSessionFixture({
        id: sourceId, serverId, encryptionMode: 'plain', access: createSessionAccessFixture('owner'), active: true,
        agentStateVersion: 2, agentState: { requests: {}, completedRequests: {} },
        metadata: { path: '/travel', host: 'laptop' },
    })]));
    await act(async () => { granted.resolve(); await sending; });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(singleShareFailure));
    expect(posts(home)).toHaveLength(0);
});

it('gives a question away only to a person who may answer in its chat, and raises no right by itself', async () => {
    const { screen, home, serverId } = await openWindow({ people: [ada], minimumView: true });
    home.http.answer(serverId, 'POST ' + inspectPath, { select: input => {
        const answered = inspectResponse(input, true);
        return { body: { ...answered.body, candidates: answered.body.candidates.map(candidate => ({ ...candidate, canAnswerQuestion: false })) } };
    } });
    await chooseVisibleAda(screen);
    await vi.waitFor(() => expect(screen.findByTestId('ask-somebody.mode:theirs')).not.toBeNull());
    await screen.pressByTestIdAsync('ask-somebody.mode:theirs');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('askSomebody.shareEditLine', { name: 'Ada', level: t('session.access.edit') })));
    expect(screen.findByTestId('ask-somebody.can-open')).toBeNull();
    expect(askButton(screen)?.props.disabled).toBe(true);
    // Asked for advice, nothing has to be opened to her.
    await screen.pressByTestIdAsync('ask-somebody.mode:mine');
    expect(askButton(screen)?.props.disabled).toBe(false);
    await act(async () => Modal.hideAll());
    expect(home.http.requests.filter(request => request.path.includes('/access') && request.path !== inspectPath)).toHaveLength(0);
    expect(posts(home)).toHaveLength(0);
});

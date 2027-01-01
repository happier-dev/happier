import * as React from 'react';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { SessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';
import { Modal } from '@/modal';
import { projectSessionBlockedSurfacePresentation } from '@/components/sessions/shell/sessionBlockedSurfaceState';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import type { PersonOnTask } from './personOnTask';
import { readLeaveSentence, type TaskFollower } from './TaskFollowing';
import { TaskPersonView, type TaskPersonAnswer, type TaskPersonViewProps } from './TaskPersonView';
import type { OpenWorkState } from './useTaskOpenWork';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

// The Session's own view is a whole screen with its own tests.
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => <View testID="session-content" /> }));

afterEach(standardCleanup);

const WORK: TaskPersonViewProps['work'] = { worker: { kind: 'closed' }, followers: null, followersUnread: false, sharedWithOthers: false, losesView: [], onLeave: async () => true, onStopSharing: async () => true, onShareAgain: async () => true, onOpen: () => {}, onSharing: () => {} };
const NORA: TaskFollower = { key: 'nora', name: 'Nora', face: null, shared: true };
const NORA_VIEW = { principal: { kind: 'account' as const, accountId: 'nora' }, name: 'Nora' };
const KIM: TaskFollower = { key: 'kim', name: 'Kim', face: null, shared: true, cannot: 'No key yet' };
const SESSION = { serverId: 'home', sessionId: 'session-1' };
const READY: Extract<OpenWorkState, { kind: 'ready' }> = { kind: 'ready',
    preview: { startInput: {}, recipients: [], leftOut: [], take: { kind: 'allowed' }, target: { kind: 'agent', identity: { pluginId: 'happier-agent-claude', localId: 'claude' } }, computer: { id: 'laptop', name: 'Laptop' } },
    start: { runsOn: { kind: 'known', computerId: 'laptop', computerName: 'Laptop' }, account: null } };
const OPEN: TaskPersonViewProps['open'] = { choose: async () => {}, take: async () => ({ kind: 'taken' }), state: READY };

/** The Task's page: the person's top, and the foot it hands its answer to. */
function Page(props: Readonly<{ person: PersonOnTask; former?: React.ReactNode; onAnswer?: (answer: TaskPersonAnswer) => Promise<boolean>;
    open?: Partial<TaskPersonViewProps['open']>; followers?: readonly TaskFollower[]; work?: Partial<TaskPersonViewProps['work']> }>) {
    const [foot, setFoot] = React.useState<React.ReactNode | null>(null);
    return <>
        <TaskPersonView person={props.person} name="Sam" title="Emails" serverId="home" face={() => null} viewerFace={() => null}
            agents={[{ agentId: 'claude', name: 'Claude' }]} agentId="claude" onAnswer={props.onAnswer ?? (async () => true)} onWrite={() => {}}
            open={{ ...OPEN, ...props.open }} followersOf={() => props.followers ?? []} work={{ ...WORK, ...props.work }}
            former={props.former} onFoot={setFoot} completion={<View testID="mark-as-done" />} otherwise={<View testID="agents-result" />} />
        {foot === null ? null : <View testID="page-foot">{foot}</View>}
    </>;
}

it('answers from the page’s foot with the line the person wrote, and says when that was not saved', async () => {
    const answers: TaskPersonAnswer[] = [];
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'sam' }}
        onAnswer={async answer => { answers.push(answer); return answers.length > 1; }} />);
    await act(async () => { screen.findByTestId('task-person:line')!.props.onChangeText('  On it by Friday  '); });

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:take'));
    expect(answers).toEqual([{ kind: 'take', line: 'On it by Friday', by: 'agent', agentId: 'claude' }]);
    expect(screen.getTextContent(screen.findByTestId('page-foot')!)).toContain(t('sessionWork.cameBack.person.notSaved'));

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:not-now'));
    expect(answers.at(-1)).toEqual({ kind: 'decline', line: 'On it by Friday' });
    expect(screen.getTextContent()).not.toContain(t('sessionWork.cameBack.person.notSaved'));
});

it('leaves the page’s foot free when there is nothing to answer', async () => {
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'sam' }} />);
    expect(screen.findByTestId('page-foot')).not.toBeNull();
    await screen.update(<Page person={{ kind: 'mine', accountId: 'sam' }} />);
    expect(screen.findByTestId('page-foot')).toBeNull();
});

it.each<Readonly<[PersonOnTask, 'mark-as-done' | 'agents-result', 'mark-as-done' | 'agents-result']>>([
    [{ kind: 'returned', accountId: 'sam', words: 'Both are written.', done: false, edition: { artifactId: 'page', bodyVersion: 2, title: 'Emails' } }, 'mark-as-done', 'agents-result'],
    [{ kind: 'waiting', accountId: 'sam' }, 'agents-result', 'mark-as-done'],
])('shows one thing to end the Task with: %o', async (person, shown, absent) => {
    const screen = await renderScreen(<Page person={person} />);
    expect(screen.findByTestId(shown)).not.toBeNull();
    expect(screen.findByTestId(absent)).toBeNull();
});

it('names who will read along before anything starts, then takes the Task in the open and says what stood in the way', async () => {
    const chosen: (string | null)[] = [], answers: TaskPersonAnswer[] = [], shared: unknown[] = [];
    const choose = async (agentId: string | null) => { chosen.push(agentId); };
    const take = vi.fn<TaskPersonViewProps['open']['take']>()
        .mockResolvedValueOnce({ kind: 'audienceChanged' })
        .mockResolvedValueOnce({ kind: 'notTaken', reason: 'version_conflict', session: SESSION });
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'nora' }} open={{ choose, take }} work={{ onSharing: session => { shared.push(session); } }}
        followers={[NORA, KIM]}
        onAnswer={async answer => { answers.push(answer); return true; }} />);
    expect(chosen).toEqual([null]);

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    expect(chosen.at(-1)).toBe('claude');
    expect(screen.getTextContent(screen.findByTestId('task-person:follower:kim')!)).toContain('No key yet');
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.shoulder', { count: 1, names: 'Nora' }));

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:take'));
    expect(screen.getTextContent(screen.findByTestId('task-person:failure')!)).toBe(t('sessionWork.cameBack.person.peopleChanged'));
    expect(screen.findByTestId('task-person:sharing')).toBeNull();

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:take'));
    expect(screen.getTextContent(screen.findByTestId('task-person:failure')!)).toBe(t('sessionWork.cameBack.person.notTakenShared'));
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:sharing'));
    expect(shared).toEqual([SESSION]);
    expect(answers).toEqual([]);
});

it.each<Readonly<[string, Partial<TaskPersonViewProps['open']>]>>([
    ['is still being read', { state: { kind: 'reading' } }],
    ['could not be read', { state: { kind: 'failed', reason: 'network' } }],
    ['has no computer', { state: { kind: 'noComputer', readiness: 'offline' as never } }],
])('takes nothing in the open while who follows %s', async (_, open) => {
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'nora' }} open={open} />);
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    expect(screen.findHostByTestId('task-person:take')!.props.disabled ?? screen.findHostByTestId('task-person:take')!.props['aria-disabled']).toBe(true);
});

it.each<Readonly<[string, SessionStartPreview['account'], string]>>([
    ['the person', { kind: 'ownSignIn', agentName: 'Claude', computerName: 'Laptop', agentTargetKey: 'claude', computerId: 'laptop' }, t('sessionWork.cameBack.person.where')],
    ['their Team', { kind: 'teamKey', teamId: 'team', keyId: 'key', teamName: 'Shop', keyName: 'Main' }, t('sessionWork.cameBack.person.whereTeamPays', { team: 'Shop' })],
    ['nobody yet, when that is decided at the start', { kind: 'decidedAtStart', by: 'accountSelection' }, t('sessionWork.cameBack.person.whereOnly')],
    ['nobody when the Team key cannot be read', { kind: 'unavailable' }, t('sessionWork.cameBack.person.whereOnly')],
])('names as payer %s', async (_, account, line) => {
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'nora' }} followers={[NORA]}
        open={{ state: { ...READY, start: { ...READY.start, account } } }} />);
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    expect(screen.getTextContent(screen.findByTestId('task-person:who')!).endsWith(line)).toBe(true);
});

it('brings back Everybody can follow with the next agent after by hand switched it off', async () => {
    const screen = await renderScreen(<Page person={{ kind: 'asked', accountId: 'nora' }} followers={[NORA]} />);
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    await act(async () => { screen.findByType<typeof DropdownMenu>(DropdownMenu).props.onSelect('hand'); });
    expect(screen.findByTestId('task-person:open-screen')).toBeNull();
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.byHandNobodyFollows'));
    await act(async () => { screen.findByType<typeof DropdownMenu>(DropdownMenu).props.onSelect('claude'); });
    expect(screen.findByTestId('task-person:open-screen')).not.toBeNull();
});

it('shows somebody else’s work as read along, and as closed with the reason while it can’t be opened', async () => {
    const opened: unknown[] = [];
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: false }}
        work={{ worker: { kind: 'open', session: SESSION }, onOpen: session => { opened.push(session); } }} />);
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:open-session'));
    expect(opened).toEqual([SESSION]);
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.youFollow'));
    expect(screen.findByTestId('task-person:more')).toBeNull();
    expect(screen.findByTestId('task-person:stop-sharing')).toBeNull();

    await screen.update(<Page person={{ kind: 'working', accountId: 'sam', mine: false }} work={{ worker: { kind: 'locked', session: SESSION } }} />);
    expect(screen.findByTestId('task-person:live-screen')).toBeNull();
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.youCantYet'));

    await screen.update(<Page person={{ kind: 'working', accountId: 'sam', mine: false }} work={{ worker: { kind: 'closed' } }} />);
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.onlyResult'));
});

it('names why their Session is closed to you only once that is known', async () => {
    const availability = 'encrypted_access_pending' as const;
    const reason = projectSessionBlockedSurfacePresentation({ kind: 'content_blocked', availability }, { collaborationAvailable: false }).title;
    const locked = createSessionFixture({ id: SESSION.sessionId, serverId: SESSION.serverId, encryptionMode: 'e2ee', encryptedContentAvailability: availability });
    const before = storage.getState().sessions;
    onTestFinished(() => storage.setState({ sessions: before }));
    publishAppliedActiveServerSnapshot({ serverId: SESSION.serverId, serverUrl: 'https://home.test', generation: 0 });
    storage.setState({ sessions: { [locked.id]: locked } });
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: false }} work={{ worker: { kind: 'locked', session: SESSION } }} />);
    expect(screen.getTextContent()).toContain(reason);

    await act(async () => storage.setState({ sessions: { [locked.id]: { ...locked, encryptedContentAvailability: undefined } } }));
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.youCantYet'));
    expect(screen.getTextContent()).not.toContain(reason);
});

it.each<Readonly<[string, readonly TaskFollower[], () => string]>>([
    ['everybody', [NORA], () => t('sessionWork.cameBack.person.everybodyHere')],
    ['some', [NORA, KIM], () => `${t('sessionWork.cameBack.person.canFollow', { count: 1, names: 'Nora' })} · ${t('sessionWork.cameBack.person.cantYet', { count: 1, names: 'Kim' })}`],
    ['some of many', [NORA, KIM, { ...NORA, key: 'lea' }, { ...NORA, key: 'ivo' }], () => t('sessionWork.cameBack.person.someFollow', { able: 3, all: 4 })],
    ['a Team without a share of its own', [{ ...NORA, key: 'team', shared: false, collective: true }], () => t('sessionWork.cameBack.person.notShared')],
    ['nobody yet', [KIM], () => t('sessionWork.cameBack.person.nobodyFollows')],
])('says who can follow your own part: %s', async (_, followers, line) => {
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }} work={{ worker: { kind: 'open', session: SESSION }, followers }} />);
    expect(screen.getTextContent(screen.findByTestId('task-person:followed')!)).toContain(line());
});

it('names who loses View before it stops sharing, offers it again, and says when a change did not go through', async () => {
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
    onTestFinished(() => confirm.mockRestore());
    const stop = vi.fn(async (_named: readonly PrincipalRefV1[]) => false), again = vi.fn(async () => true);
    const page = (followers: readonly TaskFollower[] | null) => <Page person={{ kind: 'working', accountId: 'sam', mine: true }}
        work={{ worker: { kind: 'open', session: SESSION }, followers, followersUnread: followers === null, losesView: followers ? [NORA_VIEW] : [], onStopSharing: stop, onShareAgain: again }} />;
    const screen = await renderScreen(page([NORA]));
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:stop-sharing'));
    expect(confirm.mock.calls[0]![2]?.people).toEqual([expect.objectContaining({ people: [expect.objectContaining({ id: 'nora', name: 'Nora' })] })]);
    expect(stop).not.toHaveBeenCalled();
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:stop-sharing'));
    expect(stop.mock.calls).toEqual([[[NORA_VIEW.principal]]]);
    expect(screen.findByTestId('task-person:sharing-failure')).not.toBeNull();
    // Offline who sees it can't be read again either.
    await screen.update(page(null));
    expect(screen.findByTestId('task-person:sharing-failure')).not.toBeNull();

    await screen.update(page([{ ...NORA, shared: false, cannot: 'Not shared' }]));
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.onlyYouSeeThis'));
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:share-again'));
    expect(again).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('task-person:sharing-failure')).toBeNull();
});

it('leads to the Share window when nobody who follows would lose View here', async () => {
    const shared: unknown[] = [];
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }}
        work={{ worker: { kind: 'open', session: SESSION }, followers: [NORA], onSharing: session => { shared.push(session); } }} />);
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.everybodyHere'));
    expect(screen.findByTestId('task-person:stop-sharing')).toBeNull();
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:sharing'));
    expect(shared).toEqual([SESSION]);
});

it.each<Readonly<[string, readonly TaskFollower[]]>>([
    ['nobody else is on the Task', []], ['the Task’s people were stopped', [{ ...NORA, shared: false, cannot: 'Not shared' }]],
])('says the Session is still shared with somebody outside the Task when %s', async (_, followers) => {
    const shared: unknown[] = [];
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }}
        work={{ worker: { kind: 'open', session: SESSION }, followers, sharedWithOthers: true, onSharing: session => { shared.push(session); } }} />);
    expect(screen.getTextContent(screen.findByTestId('task-person:followed')!)).toContain(t('sessionWork.cameBack.person.stillShared'));
    expect(screen.findByTestId('task-person:stop-sharing')).toBeNull();
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:sharing'));
    expect(shared).toEqual([SESSION]);
});

it.each<Readonly<[string, Partial<TaskPersonViewProps['work']>]>>([
    ['their own Session', { worker: { kind: 'unread', session: SESSION } }],
    ['the Task’s people', { worker: { kind: 'open', session: SESSION }, followersUnread: true }],
])('says nothing about who sees it and leads to the Share window while %s can’t be read', async (_, work) => {
    const shared: unknown[] = [];
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }}
        work={{ ...work, onSharing: session => { shared.push(session); } }} />);
    for (const words of [t('sessionWork.cameBack.person.onlyYouSee'), t('sessionWork.cameBack.person.onlyYouSeeThis'), t('sessionWork.cameBack.person.everybodyHere')]) {
        expect(screen.getTextContent()).not.toContain(words);
    }
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:sharing'));
    expect(shared).toEqual([SESSION]);
});

it.each(['unread', 'locked'] as const)('still names who can follow, with its Stop, while their own Session is %s', async kind => {
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }}
        work={{ worker: { kind, session: SESSION }, followers: [NORA], losesView: [NORA_VIEW] }} />);
    expect(screen.getTextContent(screen.findByTestId('task-person:followed')!)).toContain(t('sessionWork.cameBack.person.everybodyHere'));
    expect(screen.findByTestId('task-person:stop-sharing')).not.toBeNull();
});

it('doesn’t say only they see it while a Session of theirs from before may still be shared', async () => {
    const screen = await renderScreen(<Page person={{ kind: 'mine', accountId: 'sam' }} />);
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.person.onlyYouSee'));
    await screen.update(<Page person={{ kind: 'mine', accountId: 'sam' }} former={<View testID="former-session" />} />);
    expect(screen.getTextContent()).not.toContain(t('sessionWork.cameBack.person.onlyYouSee'));
    expect(screen.findAllByTestId('former-session')).toHaveLength(1);
    await screen.update(<Page person={{ kind: 'working', accountId: 'sam', mine: true }} former={<View testID="former-session" />} />);
    expect(screen.getTextContent()).not.toContain(t('sessionWork.cameBack.person.onlyYouSee'));
    await screen.update(<Page person={{ kind: 'waiting', accountId: 'sam' }} former={<View testID="former-session" />} />);
    expect(screen.findAllByTestId('former-session')).toHaveLength(1);
});

it('says whether the list of who follows is open', async () => {
    const screen = await renderScreen(<Page person={{ kind: 'working', accountId: 'sam', mine: true }} work={{ worker: { kind: 'unread', session: SESSION }, followers: [NORA] }} />);
    const followers = () => screen.findHostByTestId('task-person:followers')!;
    expect(followers().props['aria-expanded']).toBe(false);
    await pressTestInstanceAsync(followers());
    expect(followers().props['aria-expanded']).toBe(true);
});

it('names in the question before leaving only who can still follow', () => {
    expect(readLeaveSentence([NORA, KIM])).toBe(t('sessionWork.cameBack.person.leaveShared', { count: 1, names: 'Nora' }));
    expect(readLeaveSentence([{ ...NORA, shared: false }])).toBe(t('sessionWork.cameBack.person.leaveAlone'));
});

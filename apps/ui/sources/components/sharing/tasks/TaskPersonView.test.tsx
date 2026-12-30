import * as React from 'react';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import type { PersonOnTask } from './personOnTask';
import { TaskPersonView, type TaskPersonAnswer } from './TaskPersonView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

/** The Task's page: the person's top, and the foot it hands its answer to. */
function Page(props: Readonly<{ person: PersonOnTask; onAnswer?: (answer: TaskPersonAnswer) => Promise<boolean> }>) {
    const [foot, setFoot] = React.useState<React.ReactNode | null>(null);
    return <>
        <TaskPersonView person={props.person} name="Sam" serverId="home" face={() => null} viewerFace={() => null}
            agents={[{ agentId: 'claude', name: 'Claude' }]} agentId="claude" onAnswer={props.onAnswer ?? (async () => true)} onWrite={() => {}}
            onFoot={setFoot} completion={<View testID="mark-as-done" />} otherwise={<View testID="agents-result" />} />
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

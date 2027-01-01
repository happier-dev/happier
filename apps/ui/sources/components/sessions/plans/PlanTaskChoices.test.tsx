import { StyleSheet } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { PlanTaskChoices } from './PlanTaskChoices';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { await standardCleanup(); });

const DAY = 86_400_000;
const task = (taskId: string) => ({ ownerAccountId: 'me', taskId });

// The job's own field asks the same question from the Triage plugin; both speak as the Task lists do.
it('says where each Task stands in the words of the Task lists, and one press takes it', async () => {
    const onChoose = vi.fn();
    const now = Date.now();
    const screen = await renderScreen(<PlanTaskChoices serverId={null} testID="choice" onChoose={onChoose} choices={[
        { task: task('a'), title: 'Same title', facts: { state: 'started', updatedAt: now - 2 * 3_600_000, createdAt: now - 9 * DAY } },
        { task: task('b'), title: 'Same title', facts: { state: 'unstarted', updatedAt: now - DAY, createdAt: now - 9 * DAY } },
        { task: task('c'), title: 'Unread' },
        { task: task('d'), title: 'Same title', facts: { state: 'ready_for_review', updatedAt: now - DAY, createdAt: now - 9 * DAY } },
    ]} />);
    const label = (id: string) => screen.findByTestId(`choice:${id}`)!.props.accessibilityLabel;
    expect(label('a')).toBe('Same title, In progress · 2 hours ago');
    expect(label('b')).toBe('Same title, To do · yesterday');
    expect(label('c')).toBe('Unread');
    expect(label('d')).toBe('Same title, Ready for review · yesterday');
    // In the App's own font, also in a transcript that brings no presentation scope.
    const title = screen.findByTestId('choice:a')!.findAll(node => (node.type as unknown) === 'Text' && node.props.children === 'Same title')[0]!;
    expect(StyleSheet.flatten(title.props.style)).toMatchObject({ fontFamily: expect.stringMatching(/^Inter/) });
    await pressTestInstanceAsync(screen.findByTestId('choice:b')!);
    expect(onChoose).toHaveBeenCalledWith(task('b'));
});

it('shows when each was created where two would read the same', async () => {
    const now = Date.now();
    const screen = await renderScreen(<PlanTaskChoices serverId={null} testID="choice" onChoose={() => {}} choices={[3, 5].map(days => (
        { task: task(String(days)), title: 'Same title', facts: { state: 'unstarted' as const, updatedAt: now - DAY, createdAt: now - days * DAY } }))} />);
    const [first, second] = ['3', '5'].map(id => screen.findByTestId(`choice:${id}`)!.props.accessibilityLabel);
    expect(first).not.toBe(second);
});

it('shows a settled claim as Stopped and changes it when the same Session wakes', async () => {
    const now = Date.now();
    const publish = (seq: number, latestTurnStatus: 'completed' | 'in_progress') => {
        storage.getState().applySessions([createSessionFixture({
            id: 'claimer', serverId: 'home', seq, updatedAt: now + seq, active: true, activeAt: now + seq,
            latestTurnStatus, latestTurnStatusObservedAt: now + seq,
        })]);
    };
    await act(async () => publish(1, 'completed'));
    const screen = await renderScreen(<PlanTaskChoices serverId="home" testID="choice" onChoose={() => {}} choices={[
        { task: task('saved'), title: 'Saved task', facts: { state: 'started', claim: { sessionId: 'claimer' }, updatedAt: now, createdAt: now } },
    ]} />);
    const word = () => screen.findByTestId('choice:saved')!.props.accessibilityLabel;
    expect(word()).toContain(t('workStatus.pieces.stopped'));
    await act(async () => publish(2, 'in_progress'));
    expect(word()).toContain('In progress');
});

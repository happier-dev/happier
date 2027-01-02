import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { act, type ReactTestInstance } from 'react-test-renderer';

import type { ExperimentView } from './experimentView';

const bar = vi.hoisted(() => ({ getMerged: (): unknown => undefined }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock, createStackOptionsCapture } = await import('@/dev/testkit/mocks/router');
    const capture = createStackOptionsCapture();
    bar.getMerged = () => capture.getResolved();
    return createExpoRouterMock({ stackOptionsCapture: capture, pathname: '/projects/one/experiments' }).module;
});

describe('the page of one experiment', () => {
    it('shows the ideas by their kind, each new one after those that stand there, and marks the first ones', async () => {
        const { ExperimentPageSpecimen, EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentIdeaBoard } = await import('./ExperimentIdeaBoard');
        const page = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ideas_one" /></AppPaneProvider>);
        expect(page.findByTestId('experiment-ideas')).not.toBeNull();
        expect(page.getTextContent()).toContain('They are three times too wide');
        expect(page.findByTestId('experiment-path')).toBeNull();

        const all = EXPERIMENT_SCENES.ideas_all!.ideas!.found;
        const names = (screen: { root: ReactTestInstance }) => [...new Set(screen.root.findAll(({ props }) => props.testID === 'experiment-idea').map(({ props }) => props.accessibilityLabel as string))];
        const board = await renderScreen(<ExperimentIdeaBoard ideas={[all[0]!, all[4]!]} columns={4} />);
        // The Agent ranks the new one first; what stood there keeps its place.
        await board.update(<ExperimentIdeaBoard ideas={[all[8]!, all[4]!, all[0]!]} columns={4} />);
        expect(names(board)).toEqual(['First, Smaller pictures, They are three times too wide', 'Only this page’s code, It loads the whole shop', 'Our own font, It comes from another company']);
    });

    it('lists the ideas nobody tried, in the words of a running and of an ended experiment', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const read = async (scene: string) => (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} view="list" /></AppPaneProvider>)).getTextContent();
        expect(await read('ideas_left')).toMatch(/Still on the list\s+Our own font, No animation library/);
        expect(await read('ideas_never')).toMatch(/Never tried\s+Our own font, No animation library/);
        expect(await read('three_ended')).not.toContain('Never tried');
    });

    it('says that a faster try broke paying, and what still works', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ended" open="try-3" /></AppPaneProvider>);
        const text = screen.getTextContent();
        expect(text).toContain('Paying doesn’t work any more');
        expect(text).toContain('Two of five test payments were refused.');
        expect(text).toContain('Customers can still write to you');
    });

    it('says both numbers of a try that did not hold, wherever it stands', async () => {
        const { ExperimentPageSpecimen, EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const both = t('experiments.notHeld', { first: '1.8', again: '2.4 s' });
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="fell" open="try-8" /></AppPaneProvider>);
        expect(screen.getTextContent()).toContain(t('experiments.notHeldBody', { first: '1.8 s', again: '2.4 s' }));
        const phone = await renderScreen(<ExperimentLadder view={EXPERIMENT_SCENES.fell!} onOpen={() => {}} />);
        expect(phone.findByTestId('experiment-rung-try-8')?.props.accessibilityLabel).toBe(`Load only this page’s code, ${both}`);
        // The person kept this one all the same, so it isn't said to count for nothing.
        const kept = (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="kept_anyway" open="try-2" /></AppPaneProvider>)).getTextContent();
        expect(kept).toContain(both);
        expect(kept).not.toContain(t('experiments.notHeldBody', { first: '1.8 s', again: '2.4 s' }));
    });

    it('says how much slower a try was, and calls a number measured twice only once it was', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentTryDetails } = await import('./ExperimentTryDetails');
        const read = async (view: ExperimentView, open: string) => (await renderScreen(<ExperimentTryDetails view={view} openId={open} />)).getTextContent();
        const ended = EXPERIMENT_SCENES.ended!;
        expect(await read(ended, 'try-5')).toContain('0.3 s slower than before.');
        // A count is not slow: it says by how much it differs.
        expect(await read({ ...ended, measure: { ...ended.measure, isTime: false } }, 'try-5')).toContain(t('experiments.keptBody', { change: '+0.3 s' }));
        const twice = t('experiments.keptTwice', { change: '−0.2 s' });
        expect(await read(ended, 'try-8')).toContain(twice);
        expect(await read(EXPERIMENT_SCENES.again!, 'try-8')).not.toContain(twice);
    });

    it('shows the steps on a phone under the same head as its other views, and keeps the message field', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        const { Dimensions } = await import('react-native');
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        try {
            const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ended" /></AppPaneProvider>);
            const field = () => screen.root.findAll(({ props }) => props.testID === 'experiment-message.input')[0];
            await act(async () => field()!.props.onChangeText('Try the pictures again'));
            const select = (view: string) => act(async () => screen.findAllByType(SegmentedTabBar)[0]!.props.onSelectTab(view));
            await select('steps');
            expect(screen.findByTestId('experiment-ladder')).toBeNull();
            expect(screen.getTextContent()).toContain('1.8 instead of 3.4');
            expect(field()?.props.value).toBe('Try the pictures again');
            await select('path');
            expect(field()?.props.value).toBe('Try the pictures again');
        } finally {
            size.mockRestore();
        }
    });

    it('keeps the sign of something broken for a try that broke something, not for one that did not hold', async () => {
        const { ExperimentPageSpecimen, EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const { ExperimentTryDetails } = await import('./ExperimentTryDetails');
        const { ExperimentMiniPath } = await import('./ExperimentMiniPath');
        const { ExperimentTryList } = await import('./ExperimentTryList');
        const { StyleSheet } = await import('react-native');
        const fell = EXPERIMENT_SCENES.fell!;
        const BROKE = 'try-3', TIE = 'try-4', FELL = 'try-8';
        const colors = (root: ReactTestInstance | null) => [...new Set(root!.findAll(() => true).flatMap(({ props }) => {
            const { color, borderColor } = (StyleSheet.flatten(props.style) ?? {}) as { color?: unknown; borderColor?: unknown };
            return [color, borderColor].filter((entry) => typeof entry === 'string');
        }))].sort();
        for (const [shown, prefix] of [[<ExperimentTryList view={fell} openId={null} compact={false} onOpen={() => {}} />, 'experiment-row-'], [<ExperimentLadder view={fell} onOpen={() => {}} />, 'experiment-rung-']] as const) {
            const screen = await renderScreen(shown);
            const of = (id: string) => colors(screen.findByTestId(`${prefix}${id}`));
            expect(of(FELL), prefix).toEqual(of(TIE));
            expect(of(BROKE), prefix).not.toEqual(of(TIE));
        }
        const strokes = async (id: string) => (await renderScreen(<ExperimentMiniPath view={{ ...fell, tries: fell.tries.filter((item) => item.outcome === 'kept' || item.id === id) }} />))
            .root.findAll(({ props }) => props.r !== undefined).map(({ props }) => props.stroke);
        expect(await strokes(FELL)).toEqual(await strokes(TIE));
        expect(await strokes(BROKE)).not.toEqual(await strokes(TIE));
        const warnings = async (view: ExperimentView, open: string) => (await renderScreen(<ExperimentTryDetails view={view} openId={open} />)).root.findAll(({ props }) => props.name === 'warning-circle').length;
        expect(await warnings(fell, FELL)).toBe(0);
        expect(await warnings(fell, BROKE)).toBeGreaterThan(0);
        // Measured again, this one broke what must stay: that is more than a number that didn't hold.
        const brokeAgain: ExperimentView = { ...fell, tries: fell.tries.map((item) => item.id === FELL ? { ...item, reason: 'Paying broke', mustStay: [{ id: 'pay', name: 'Paying', state: 'broke' }] } : item) };
        expect(await warnings(brokeAgain, FELL)).toBeGreaterThan(0);
        // It can still be kept all the same.
        expect((await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="fell" open={FELL} /></AppPaneProvider>)).findByTestId('experiment-keep-anyway')).not.toBeNull();
    });

    it('says on the ladder by which number a try is still short of the aim', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const fell = EXPERIMENT_SCENES.fell!;
        const tie = fell.tries.find((item) => item.id === 'try-4')!;
        const line = async (item: typeof tie) => (await renderScreen(<ExperimentLadder view={{ ...fell, tries: fell.tries.map((entry) => entry.id === item.id ? item : entry) }} onOpen={() => {}} />))
            .findByTestId('experiment-rung-try-4')!.props.accessibilityLabel as string;
        const reason = 'It isn\u2019t under 1 second yet';
        expect(await line({ ...tie, reason })).toContain(fell.measure.format(tie.value!));
        expect(await line({ ...tie, reason })).toContain(reason);
        // Without a difference there is no number to say.
        expect(await line({ ...tie, reason: undefined })).not.toContain(fell.measure.format(tie.value!));
    });

    it('says of an opened try whether it was judged, was seen by too few or has no answer', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentTryDetails } = await import('./ExperimentTryDetails');
        // The first sign of an opened try is the one beside its verdict.
        const sign = async (view: ExperimentView, open: string) => (await renderScreen(<ExperimentTryDetails view={{ ...view, tries: view.tries.map((item) => ({ ...item, mustStay: [] })) }} openId={open} />)).root
            .findAll(({ props }) => ['check-circle', 'cloud-slash', 'minus-circle', 'warning-circle'].includes(props.name))[0]?.props;
        const fell = EXPERIMENT_SCENES.fell!;
        const [kept, tie, worse, didNotHold, broke, unmeasured] = [await sign(fell, 'try-1'), await sign(fell, 'try-4'), await sign(fell, 'try-5'), await sign(fell, 'try-8'), await sign(fell, 'try-3'), await sign(fell, 'try-7')];
        for (const over of [tie, worse, didNotHold, await sign(EXPERIMENT_SCENES.left_out!, 'try-2')]) {
            expect(over?.name).toBe('check-circle');
            expect(over?.color).not.toBe(unmeasured?.color);
            expect(over?.color).not.toBe(kept?.color);
        }
        expect([kept?.name, broke?.name, unmeasured?.name]).toEqual(['check-circle', 'warning-circle', 'minus-circle']);
        const visitors: ExperimentView = { ...fell, tries: [{ ...fell.tries[3]!, outcome: 'unresolved', verdict: { word: 'Too close to call' } }, { ...fell.tries[4]!, outcome: 'unresolved', verdict: { word: 'Too few', few: true } }, { ...fell.tries[5]!, outcome: 'unresolved' }] };
        expect([(await sign(visitors, 'try-4'))?.name, (await sign(visitors, 'try-5'))?.name, (await sign(visitors, 'try-6'))?.name]).toEqual(['check-circle', 'cloud-slash', 'minus-circle']);
    });

    it('heads an opened try that did not hold in two words', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentTryDetails } = await import('./ExperimentTryDetails');
        const text = (await renderScreen(<ExperimentTryDetails view={EXPERIMENT_SCENES.fell!} openId="try-8" />)).getTextContent();
        expect(text).toContain('Didn’t hold');
        expect(text).not.toContain('It didn’t hold');
    });

    it('marks how it ended: stopped, over at a limit, good enough, or not settled', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { EXPERIMENT_VISITOR_STATES } = await import('@/components/dev/experiments/ExperimentVisitorsSpecimen');
        const { ExperimentNow } = await import('./ExperimentNow');
        const sign = async (view: ExperimentView) => (await renderScreen(<ExperimentNow view={view} />)).root
            .findAll(({ props }) => ['check-circle', 'minus-circle', 'stop'].includes(props.name))[0]?.props;
        const limit = EXPERIMENT_SCENES.limit!;
        const reached = await sign({ ...limit, end: 'reached' });
        for (const end of ['tries', 'money', 'time', 'stuck', 'nothing_better'] as const) {
            const over = await sign({ ...limit, end });
            expect(over?.name, end).toBe('check-circle');
            expect(over?.color, end).not.toBe(reached?.color);
        }
        expect(reached?.name).toBe('check-circle');
        expect((await sign({ ...limit, end: 'stopped' }))?.name).toBe('stop');
        expect((await sign({ ...limit, end: 'failed' }))?.name).toBe('minus-circle');
        const visitors = (state: string): ExperimentView => ({ ...limit, end: 'stopped', visitors: { now: EXPERIMENT_VISITOR_STATES[state]!, rounds: [], pictures: {} } });
        expect((await sign(visitors('back')))?.name).toBe('stop');
        expect((await sign(visitors('released')))?.name).toBe('minus-circle');
    });

    it('asks for the next try while it runs, and for a message to the Agent once it is over', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentVisitorsSpecimen } = await import('@/components/dev/experiments/ExperimentVisitorsSpecimen');
        const asks = async (page: React.ReactElement) => (await renderScreen(<AppPaneProvider>{page}</AppPaneProvider>)).root.findAll(({ props }) => props.testID === 'experiment-message.input')[0]?.props.placeholder;
        expect(await asks(<ExperimentPageSpecimen scene="running" />)).toBe('Say something for the next try…');
        expect(await asks(<ExperimentPageSpecimen scene="fell" />)).toBe('Write to Claude…');
        expect(await asks(<ExperimentVisitorsSpecimen part="page" option="question" />)).toBe('Say something for the next round…');
        expect(await asks(<ExperimentVisitorsSpecimen part="page" option="ended" />)).toBe('Write to Claude…');
    });

    it('says only that a try was left out on a phone, without its number', async () => {
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const phone = await renderScreen(<ExperimentLadder view={EXPERIMENT_SCENES.left_out!} onOpen={() => {}} />);
        expect(phone.findByTestId('experiment-rung-try-2')?.props.accessibilityLabel).toBe(`Load the reviews later, ${t('experiments.outcomeLeftOut')}`);
    });

    it('asks whether to build on a better try, and hands over the answer once', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="asking" /></AppPaneProvider>);
        expect(screen.getTextContent()).toContain('Load the reviews later: 2.8 s, measured twice');
        expect(screen.findAllByTestId('experiment-finish')).toHaveLength(0);
        await screen.pressByTestIdAsync('experiment-leave-out');
        expect(screen.findByTestId('experiment-continue')?.props.disabled).toBe(true);
    });

    it('asks whether to go on after a try nobody could decide, and offers no way to leave it out', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="unresolved" /></AppPaneProvider>);
        expect(screen.findAllByTestId('experiment-leave-out')).toHaveLength(0);
        await screen.pressByTestIdAsync('experiment-finish');
        expect(screen.findByTestId('experiment-continue')?.props.disabled).toBe(true);
    });

    it('says that a version stayed because the person chose it, and does not offer it a second time', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="kept_anyway" open="try-2" /></AppPaneProvider>);
        expect(screen.getTextContent()).toContain('You chose');
        for (const id of ['experiment-measure-again', 'experiment-keep-remaining', 'experiment-keep-anyway']) expect(screen.findAllByTestId(id), id).toHaveLength(0);
    });

    it.each([1440, 390])('offers two ways on after the best one did not hold, going on first, at %i', async (width) => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { Dimensions } = await import('react-native');
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        try {
            const ways = async (scene: string) => (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} /></AppPaneProvider>)).findAllByType(RoundButton)
                .filter(({ props }) => /^experiment-(go-on|keep-remaining|measure-again)$/.test(props.testID)).map(({ props }) => [props.testID, props.title, props.display ?? 'default']);
            expect(await ways('nine_fell')).toEqual([
                ['experiment-go-on', t('experiments.goOnFrom', { value: '100 ms' }), 'default'],
                ['experiment-keep-remaining', t('experiments.keepValue', { value: '100 ms' }), 'secondary'],
            ]);
            // Versions side by side have no next round, so keeping is the main way on.
            expect(await ways('kept_fell')).toEqual([['experiment-keep-remaining', t('experiments.keepValue', { value: '2.0 s' }), 'default']]);
        } finally {
            size.mockRestore();
        }
    });

    it('says what the kept version takes on another computer, and draws nothing against the number from before', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const page = async (scene: string) => (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} /></AppPaneProvider>)).getTextContent();
        const moved = await page('moved');
        expect(moved).toContain(t('experiments.moved.other', { value: '2.6 s', there: '1.9 s', going: true }));
        expect(moved).toContain(t('experiments.moved.otherLine', { value: '2.6 s' }));
        expect(moved.split('1.9')).toHaveLength(2);
        expect(await page('moved_same')).toContain(t('experiments.moved.same', { value: '2.6 s', going: true }));
        expect(await page('moved_start')).toContain(t('experiments.moved.startLine', { value: '2.6 s' }));
        expect(await page('moved_unmeasured')).toContain(t('experiments.moved.unmeasured'));
    });

    it('lets the person say which version the others are measured against', async () => {
        const { ExperimentStartSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const screen = await renderScreen(<ExperimentStartSpecimen window="compare" />);
        expect(screen.getTextContent()).toContain('Compare them with');
        expect(screen.findByTestId('experiment-start-baseline')).not.toBeNull();
    });

    it('opens the Review of a version in its state, and asks for one only where there is none', async () => {
        const { ExperimentPage } = await import('./ExperimentPage');
        const { EXPERIMENT_SCENES, EXPERIMENT_REVIEWS } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const asked = vi.fn(); const opened = vi.fn();
        const page = (scene: string, openId?: string) => renderScreen(<AppPaneProvider><ExperimentPage view={EXPERIMENT_SCENES[scene]!} reviewByTry={EXPERIMENT_REVIEWS[scene]} initialOpenId={openId}
            steps={() => null} onBack={() => {}} onReview={asked} onOpenReviewHref={opened} /></AppPaneProvider>);
        const kept = await page('ended');
        await kept.pressByTestIdAsync('experiment-review');
        expect(asked).toHaveBeenCalledTimes(1);
        const running = await page('reviewing', 'try-1');
        expect(running.getTextContent()).toContain(t('experiments.reviewState.running'));
        expect(running.findByTestId('experiment-review')).toBeNull();
        await running.pressByTestIdAsync('experiment-review-state');
        expect(opened).toHaveBeenLastCalledWith(expect.stringContaining('review'), 'try-8');
        const [first, second, third] = EXPERIMENT_SCENES.compared_reviews!.tries;
        expect((await page('compared_reviews', first!.id)).getTextContent()).toContain(t('experiments.reviewState.completed'));
        // The best one is sent from the page itself, once.
        const asking = async (id: string) => (await page('compared_reviews', id)).getTextContent().split(t('experiments.review')).length - 1;
        expect(await asking(second!.id)).toBe(1);
        expect(await asking(third!.id)).toBe(2);
    });

    it('has a place for what goes on with what was kept, and none while nothing is', async () => {
        const { ExperimentPage } = await import('./ExperimentPage');
        const { View } = await import('react-native');
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const page = (scene: string, onReview?: () => void) => renderScreen(<AppPaneProvider><ExperimentPage view={EXPERIMENT_SCENES[scene]!} steps={() => null} onBack={() => {}} onReview={onReview}
            tellMe={<View testID="tell-me" />} /></AppPaneProvider>);
        expect((await page('ended', () => {})).findByTestId('tell-me')).not.toBeNull();
        expect((await page('ended')).findByTestId('tell-me')).not.toBeNull();
        // Nothing is kept while it runs, after it fell, and while nobody knows whether it holds.
        for (const scene of ['running', 'fell', 'unanswered', 'limit']) {
            if (EXPERIMENT_SCENES[scene]!.confirmed !== 'held') expect((await page(scene)).findByTestId('tell-me'), scene).toBeNull();
        }
    });

    it('offers another round where a limit came first, and none where it is good enough', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const text = async (scene: string) => (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} /></AppPaneProvider>)).getTextContent();
        expect(await text('limit')).toContain('Go on with 5 more');
        expect(await text('ended')).not.toContain('Go on with');
    });

    it('offers the best one and more tries after an early end, and keeps its reason', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const page = async (scene: string) => renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} /></AppPaneProvider>);
        const broke = await page('broke_off');
        for (const screen of [broke, await page('stopped')]) {
            expect(screen.findByTestId('experiment-keep')).not.toBeNull();
            expect(screen.findByTestId('experiment-more')).not.toBeNull();
            expect(screen.getTextContent()).toContain('2.8 s with “Load the reviews later”.');
            expect(screen.getTextContent()).not.toContain(t('experiments.endStays'));
        }
        expect(broke.getTextContent()).toContain(t('experiments.endFailed'));
        expect(broke.getTextContent()).toContain('This computer is offline.');
    });

    it('goes on again after what was kept could not be measured, and says that instead of a failure', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const page = async (scene: string) => (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene={scene} /></AppPaneProvider>));
        const screen = await page('start_unmeasured');
        expect(screen.getTextContent()).toContain(t('experiments.moved.unmeasured'));
        expect(screen.getTextContent()).not.toContain(t('experiments.endFailed'));
        expect(screen.findByTestId('experiment-more')).not.toBeNull();
        // The note about the other computer already says it there.
        const elsewhere = (await page('moved_unmeasured')).getTextContent();
        expect(elsewhere.split(t('experiments.moved.unmeasured'))).toHaveLength(2);
    });

    it('never says that nothing was better where a better version could not be kept', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const text = (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="compared_none" /></AppPaneProvider>)).getTextContent();
        expect(text).toContain(t('experiments.compareEndNotKept'));
        expect(text).toContain(t('experiments.compareTallyNotKept', { count: 2 }));
        expect(text).not.toContain(t('experiments.compareEndNone'));
    });

    it('asks nothing any more once the Run waits to stop', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="stopping" /></AppPaneProvider>);
        expect(screen.getTextContent()).toContain(t('workflows.run.stopWhenMachineReconnects', { machine: 'Shop computer' }));
        expect(screen.findAllByTestId('experiment-continue')).toHaveLength(0);
    });

    it('names the best version and what measuring it again said', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const text = (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ended" /></AppPaneProvider>)).getTextContent();
        expect(text).toContain('1.8 instead of 3.4 seconds');
        expect(text).toContain('Under 2 s');
        expect(text).toContain('measured twice');
    });

    it('opens the window with its options, and refuses a number that is already reached', async () => {
        const { ExperimentStartSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const screen = await renderScreen(<ExperimentStartSpecimen window="already" options />);
        expect(screen.getTextContent()).toContain('It’s at 3.4 seconds already.');
    });

    it('asks for everything where nothing is known yet', async () => {
        const { ExperimentStartSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const text = (await renderScreen(<ExperimentStartSpecimen window="open" />)).getTextContent();
        expect(text).toContain('What should get better?');
        expect(text).toContain('How it’s measured');
    });

    it('shows a proposal as its number, what is good enough, what must stay and how it is measured', async () => {
        const { ExperimentProposalSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const text = (await renderScreen(<ExperimentProposalSpecimen measured />)).getTextContent();
        for (const part of ['3.4', 'seconds', 'Under 2 seconds', 'All 214 tests pass']) expect(text).toContain(part);
        expect((await renderScreen(<ExperimentProposalSpecimen measured={false} />)).getTextContent()).toContain('is good enough');
    });

    it('puts the newest try first in the list of a phone, with what was measured so far', async () => {
        const { ExperimentTryList } = await import('./ExperimentTryList');
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const rows = async (compact: boolean) => (await renderScreen(<ExperimentTryList view={EXPERIMENT_SCENES.running!} openId={null} compact={compact} onOpen={() => {}} />)).getTextContent();
        const [phone, wide] = [await rows(true), await rows(false)];
        expect(phone.indexOf('Make every page in advance')).toBeLessThan(phone.indexOf('Send smaller pictures'));
        expect(wide.indexOf('Make every page in advance')).toBeGreaterThan(wide.indexOf('Send smaller pictures'));
        expect(phone).toContain('2.0 s');
    });

    it('keeps New on a phone, where the bar above belongs to the Project', async () => {
        const { Dimensions } = await import('react-native');
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        try {
            const { ExperimentsPage } = await import('./ExperimentsPage');
            const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
            const onNew = vi.fn();
            const screen = await renderScreen(<NavigationTitleChromeProvider showsTitle>
                <ExperimentsPage onOpen={() => {}} onNew={onNew} entries={[{ id: 'one', title: 'Product page', state: 'ended', withVisitors: false }]} />
            </NavigationTitleChromeProvider>);
            await screen.pressByTestIdAsync('experiments-new:header');
            expect(onNew).toHaveBeenCalledTimes(1);
        } finally {
            size.mockRestore();
        }
    });

    it('has one bar on a phone: its own, not the ordinary Run bar above it', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { Dimensions } = await import('react-native');
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="running" /></AppPaneProvider>);
        size.mockRestore();
        expect(bar.getMerged()).toMatchObject({ headerShown: false });
    });

    it('keeps the word for what an open try is while the experiment is paused, and its count', async () => {
        const { ExperimentPageSpecimen, EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const { describeExperimentTryHeader } = await import('./ExperimentTryDetails');
        const open = async (view?: string) => await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="three_making" paused view={view} /></AppPaneProvider>);
        const path = await open();
        await act(async () => { for (const box of path.root.findAll(({ type, props }) => typeof type === 'string' && props.testID === 'experiment-path')[0]!.findAll(({ type, props }) => typeof type === 'string' && props.onLayout))
            box.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 680, height: 600 } } }); });
        const list = await open('list');
        const making = { ...EXPERIMENT_SCENES.three_making!, paused: true };
        const phone = await renderScreen(<ExperimentLadder view={making} onOpen={() => {}} />);
        const resumed = await renderScreen(<ExperimentLadder view={{ ...making, resuming: true }} onOpen={() => {}} />);
        const made = t('experiments.sideBySide.beingMade');
        for (const id of ['try-1', 'try-2']) {
            expect.soft(path.findByTestId(`experiment-step-${id}`)?.props.accessibilityLabel).toContain(made);
            expect.soft(phone.findByTestId(`experiment-rung-${id}`)?.props.accessibilityLabel).toContain(made);
            expect.soft(describeExperimentTryHeader(making, id).subtitle).not.toContain(t('experiments.paused'));
            // Only the one that was resumed says so; the others beside it stay what they are.
            expect.soft(resumed.findByTestId(`experiment-rung-${id}`)?.props.accessibilityLabel).toContain(id === making.current!.id ? t('session.resuming') : made);
        }
        expect.soft(phone.getTextContent()).not.toContain(t('experiments.paused'));
        // In the list the try it stands at says "Paused", the others what they are; the line above says it of the experiment.
        expect.soft(list.getTextContent().split(t('experiments.paused'))).toHaveLength(3);
        expect.soft(list.getTextContent()).toContain(made);
        const readings = EXPERIMENT_SCENES.three_making!.current!.readingsTotal;
        expect(React.Children.count(path.findByTestId('experiment-readings')?.props.children)).toBe(readings);
    });

    it('goes on, stops and leads back to the Experiments in words beside an open try', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="running" paused /></AppPaneProvider>);
        const text = screen.getTextContent();
        for (const words of [t('experiments.resume'), t('experiments.stop'), t('experiments.crumb')]) expect(text).toContain(words);
        expect(screen.findByTestId('experiment-crumb')?.props.accessibilityRole).toBe('link');
        // What is open beside it is the try that runs, by its number.
        expect(text).toContain(t('experiments.tryRunning', { count: 6 }));
    });
});

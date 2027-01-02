// @vitest-environment jsdom
import * as React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createUnversionedReading, createVisitorChanges, createVisitorReading, createVisitorTestPart, createVisitorTestWay } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentTestReading, TestComparison } from './testReading';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { t } = await import('@/text');
const { TestNumbers } = await import('./TestNumbers');
const { TestLine } = await import('./TestLine');
const { testAnswer } = await import('./testReading');
const { TestVersionPane } = await import('./TestVersionPane');
const { VersionFigure } = await import('./VersionFigure');
const { testDayWords, testWeekdayWords } = await import('./testNow');

afterEach(() => standardCleanup());

const choices = createVisitorChanges()[1]!.environments[0]!.choices;
const common = { choices, replaced: false, days: 28, day: testDayWords, spokenDay: testWeekdayWords };
const words = (node: ReactTestInstance | string | null): string => node === null ? '' : typeof node === 'string' ? node : node.children.map(words).join('');
const show = (reading: DeploymentTestReading, over: boolean, behind?: React.ComponentProps<typeof TestNumbers>['behind']) =>
    renderScreen(<TestNumbers {...common} reading={reading} over={over} winnerId={over ? reading.comparison.keepVersion : null} {...(behind ? { behind } : {})} />);

describe('the numbers of a test', () => {
    it('shows one number at a time, and says which one decides', async () => {
        const screen = await show(createVisitorReading('one-winner'), true);
        expect(words(screen.findByTestId('visitor-test.goals'))).toContain(t('visitorVersions.byDayGiven'));
        expect(words(screen.findByTestId('visitor-test.value.b'))).toContain('5.0');
        await screen.pressByTestIdAsync('visitor-test.goal.loads');
        expect(words(screen.findByTestId('visitor-test.value.b'))).toContain(t('visitorVersions.fasterBy', { amount: '50 ms' }));
        expect(words(screen.findByTestId('visitor-test.goals'))).toContain(t('visitorVersions.lessIsBetter'));
    });

    it('waits for three days before a line, and names no numbers until then', async () => {
        const { comparison, measures } = createVisitorReading('collecting');
        const screen = await show({ measures, comparison: { ...comparison, cohorts: comparison.cohorts.slice(0, 2) } }, false);
        expect(words(screen.findByTestId('visitor-test.goals'))).toContain(t('visitorVersions.firstNumbers'));
        expect(screen.findByTestId('visitor-test.value.b')).toBeNull();
    });

    it('says of a limit whether it held, was broken or can’t be told', async () => {
        for (const [found, verdict] of [['one-winner', 'visitorVersions.stayedWithin'], ['limit-exceeded', 'visitorVersions.gotWorse'], ['limit-uncertain', 'visitorVersions.notRuledOut']] as const satisfies readonly (readonly [TestComparison['case'], string])[]) {
            const screen = await show(createVisitorReading(found), true);
            expect(words(screen.findByTestId('visitor-test.limits'))).toContain(t('visitorVersions.limitVerdict', { limit: t('visitorVersions.fewerVisitors', { amount: '0.5' }), verdict: t(verdict) }));
            standardCleanup();
        }
    });

    it('gives no number of a version few people had, and asks for what is pressed', async () => {
        const onKind = vi.fn(), onOpenProduct = vi.fn();
        const parts = { devices: createVisitorTestPart('device'), sources: createVisitorTestPart('referrer'), pages: { status: 'gone' as const, rows: [] } };
        const screen = await show(createVisitorReading('collecting'), false, { group: 'all', onGroup: () => {}, grouped: null, kinds: { devices: 'device', sources: 'referrer', pages: 'entry' }, onKind, parts, way: createVisitorTestWay(), onOpenProduct });
        const pinterest = screen.findByTestId('visitor-test.part.sources.row.pinterest.com');
        expect(words(pinterest)).toBe(`pinterest.com${'–'.repeat(choices.length)}`);
        await screen.pressByTestIdAsync('visitor-test.part.sources.row.pinterest.com');
        expect(onOpenProduct).toHaveBeenCalledWith({ kind: 'referrer', key: 'pinterest.com' });
        await screen.pressByTestIdAsync('visitor-test.part.devices:browser');
        expect(onKind).toHaveBeenCalledWith('devices', 'browser');
        expect(words(screen.findByTestId('visitor-test.part.pages'))).toContain(t('visitorVersions.partsGone'));
    });

    it('draws nothing over days nobody counted', async () => {
        const { comparison } = createVisitorReading('one-winner');
        const goal = comparison.goals[0]!, away = comparison.cohorts[12]!.at;
        const cohorts = comparison.cohorts.map((cohort) => cohort.at === away ? { ...cohort, evidence: 'unavailable' as const } : cohort);
        const lines = async (days: TestComparison['cohorts']) => {
            const screen = await renderScreen(<TestLine {...common} series={goal.series!} cohorts={days} kind="rate" unit="share" focusId="b" title="Sign-ups" />);
            await act(async () => { screen.findByTestId('visitor-test.line')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 300 } } }); });
            const drawn = screen.root.findAll((node) => typeof node.props.d === 'string' && node.props.fill === 'none' && typeof node.type !== 'string').length;
            const said = words(screen.findByTestId('visitor-test.line'));
            standardCleanup();
            return { drawn, said };
        };
        const whole = await lines(comparison.cohorts), broken = await lines(cohorts);
        expect(whole.drawn).toBeGreaterThan(0);
        expect(broken.drawn).toBe(whole.drawn * 2);
        expect([whole.said.includes(t('visitorVersions.nothingCame')), broken.said.includes(t('visitorVersions.nothingCame'))]).toEqual([false, true]);
    });

    it('says that amounts are missing where some came without one, and that nothing came only where nothing did', async () => {
        const counted = createVisitorReading('stopped'), goal = counted.comparison.goals[0]!, versionId = goal.versions[1]!.version;
        const reading = (kind: 'amount' | 'rate', n: number, unversionedEvents?: number): DeploymentTestReading => ({
            measures: { ...counted.measures, [goal.id]: { title: 'Order value', kind } },
            comparison: { ...counted.comparison, goals: [{ ...goal, unit: 'EUR', ...(unversionedEvents ? { unversionedEvents } : {}), versions: goal.versions.map((entry) => ({ ...entry, n, value: null, range: null })) }] } });
        const figure = async (...[read, over]: [DeploymentTestReading, boolean]) => {
            const said = (await renderScreen(<VersionFigure reading={read} versionId={versionId} widthPx={300} size="normal" winner={false} close={false} over={over} />)).getTextContent();
            standardCleanup();
            return said;
        };
        const missing = t('visitorVersions.amountsMissing'), none = t('visitorVersions.nothingCame'), notYet = t('visitorVersions.noNumbersYet');
        expect(await figure(reading('amount', 4), true)).toBe(missing);
        expect(await figure(reading('amount', 4), false)).toBe(missing);
        expect(await figure(reading('amount', 0), true)).toBe(none);
        expect(await figure(reading('amount', 0), false)).toBe(notYet);
        // Events that named no version have words of their own.
        expect(await figure(reading('amount', 4, 3), true)).toBe(none);
        const pane = await renderScreen(<TestVersionPane choices={choices} versionId={versionId} reading={reading('amount', 4)} over replaced={false} onSelect={() => {}} onClose={() => {}} />);
        expect(pane.getTextContent()).toContain(missing);
    });

    it('opens one version with its numbers beside today’s, and goes on to the next', async () => {
        const onSelect = vi.fn();
        const pane = (versionId: string) => renderScreen(<TestVersionPane choices={choices} versionId={versionId} reading={createVisitorReading('one-winner')} over replaced={false} onSelect={onSelect} onClose={() => {}} />);
        const screen = await pane('b');
        const said = words(screen.findByTestId('visitor-test.version-pane'));
        expect(said).toContain(t('visitorVersions.countRange', { count: '370', people: '7,397', low: '4.6', high: '5.5' }));
        expect(said).toContain('Put it in the basket7.07.8');
        // Its buttons are drawn, not spelled out.
        expect(said).not.toContain('arrow-');
        await screen.pressByTestIdAsync('visitor-test.version.next');
        expect(onSelect).toHaveBeenCalledWith(choices[3]!.id);
        standardCleanup();
        const last = await pane(choices[3]!.id);
        expect(last.findByTestId('visitor-test.version.next')!.props.disabled).toBe(true);
    });

    it('says of a goal and of a limit that its events came without a version, once the first days are over, and lets an agent look', async () => {
        const onAskAboutEvent = vi.fn();
        const page = (reading: DeploymentTestReading, over: boolean) => <TestNumbers {...common} reading={reading} over={over} winnerId={null} onAskAboutEvent={onAskAboutEvent} />;
        const goal = 'visitor-versions.note.unversioned.signup', limit = 'visitor-versions.note.unversioned.orders';
        const screen = await renderScreen(page(createUnversionedReading('signup', 3), true));
        expect(words(screen.findByTestId(goal))).toContain(t('visitorVersions.unversionedGoal', { count: 3 }));
        expect(screen.findByTestId(limit)).toBeNull();
        await screen.pressByTestIdAsync(`${goal}.action`);
        expect(onAskAboutEvent).toHaveBeenCalledWith('signup');
        await screen.pressByTestIdAsync('visitor-test.goal.loads');
        expect(screen.findByTestId(goal)).toBeNull();

        const running = createUnversionedReading('orders', 1, 'collecting');
        for (const [reading, over] of [[createUnversionedReading('orders', 1), true], [running, false]] as const) {
            await screen.update(page(reading, over));
            expect(words(screen.findByTestId(limit))).toContain(t('visitorVersions.unversionedLimit', { count: 1 }));
        }
        // Visitors who aren't in the test send events without a version too.
        await screen.update(page({ ...running, comparison: { ...running.comparison, cohorts: running.comparison.cohorts.slice(0, 2) } }, false));
        expect(screen.findByTestId(limit)).toBeNull();
    });

    it('names the event that couldn’t be counted in the answer, and offers no version', () => {
        const answer = testAnswer(createUnversionedReading('orders', 14), choices, testDayWords);
        expect(answer).toMatchObject({ keep: null, winner: false, description: t('visitorVersions.unversionedAnswer', { event: createUnversionedReading('orders', 14).measures.orders!.title, count: 14 }) });
    });

    it('says that a round kept nothing about who stood behind its numbers', async () => {
        const reading = createVisitorReading('one-winner');
        const screen = await renderScreen(<TestNumbers {...common} reading={reading} over winnerId="b" notKept />);
        expect(screen.getTextContent()).toContain(t('visitorVersions.behindNotKept'));
        expect(screen.findByTestId('visitor-test.part.devices')).toBeNull();
    });
});

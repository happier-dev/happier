// @vitest-environment jsdom
import * as React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createUncountedReading, createUnversionedReading, createVisitorChanges, createVisitorReading, createVisitorTestPart, createVisitorTestWay } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentTestReading, TestComparison } from './testReading';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { t } = await import('@/text');
const { TestNumbers } = await import('./TestNumbers');
const { TestLine } = await import('./TestLine');
const { testAnswer } = await import('./testReading');
const { TestVersionPane } = await import('./TestVersionPane');
const { VersionFigure } = await import('./VersionFigure');
const { VersionStrip } = await import('./VersionStrip');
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

    describe('people who couldn’t be counted', () => {
        const nobody = () => t('visitorVersions.nobodyCounted'), some = (count: number, people: string) => t('visitorVersions.someUncounted', { count, people });
        const figure = async (reading: DeploymentTestReading, over: boolean, versionId = 'b', props: Partial<React.ComponentProps<typeof VersionFigure>> = {}) => {
            const screen = await renderScreen(<VersionFigure reading={reading} versionId={versionId} widthPx={300} size="normal" winner={false} close={false} over={over} {...props} />);
            const said = screen.getTextContent(), spoken = screen.findByTestId(`visitor-test.figure.${versionId}`)?.props.accessibilityLabel ?? '';
            standardCleanup();
            return { said, spoken };
        };
        /** The main goal as another kind, with the same number for everybody. */
        const mainAs = (reading: DeploymentTestReading, kind: 'amount' | 'latency' | 'rate', unit: string, entry: Readonly<{ n?: number; value: number | null }>): DeploymentTestReading => ({
            measures: { ...reading.measures, signup: { title: 'Order value', kind } },
            comparison: { ...reading.comparison, goals: reading.comparison.goals.map((goal) => goal.id !== 'signup' ? goal : { ...goal, unit, versions: goal.versions.map((version) => ({ ...version, ...entry, range: null })) }) } });
        const assignNobody = (reading: DeploymentTestReading): DeploymentTestReading => ({ ...reading, comparison: { ...reading.comparison, versions: reading.comparison.versions.map((version) => ({ ...version, assigned: 0 })) } });

        it('keeps the number and says of how many it is missing, without a range', async () => {
            const over = createUncountedReading(['signup'], [0, 1, 1204, 0], 'stopped');
            for (const props of [{}, { widthPx: 100 }, { close: true }]) {
                const { said, spoken } = await figure(over, true, 'b', props);
                expect(said).toContain('5.0');
                expect(said).toContain(some(1204, '7,397'));
                expect(said).not.toContain(t('visitorVersions.resClose'));
                expect(said).not.toMatch(/4\.6|5\.5/);
                expect(spoken).toContain(some(1204, '7,397'));
            }
            const running = await figure(createUncountedReading(['signup'], [0, 0, 412, 0], 'collecting'), false);
            expect(running.said).toContain('4.5');
            expect(running.said).toContain(some(412, '2,367'));
            expect((await figure(over, true, 'a')).said).toContain(some(1, '7,397'));
            // The versions next to it are complete.
            expect((await figure(over, true, 'c')).said).not.toContain(some(0, '7,403'));
        });

        it('says it of an amount that has no number', async () => {
            const counted = createVisitorReading('stopped');
            for (const over of [true, false]) expect((await figure(mainAs(counted, 'amount', 'EUR', { n: 7395, value: null }), over)).said).toBe(some(2, '7,397'));
        });

        it('says that nobody could be counted only of a version somebody was given', async () => {
            const none = createUncountedReading(['signup'], [7403, 7397, 7397, 7403], 'stopped');
            for (const over of [true, false]) expect((await figure(none, over)).said).toBe(nobody());
            expect((await figure(assignNobody(none), true)).said).toBe(t('visitorVersions.nothingCame'));
            expect((await figure(assignNobody(none), false)).said).toBe(t('visitorVersions.noNumbersYet'));
        });

        it('leaves a complete number, a true zero and a speed as they are', async () => {
            const counted = createVisitorReading('stopped');
            expect((await figure(counted, true)).said).toContain(t('visitorVersions.countRange', { count: '370', people: '7,397', low: '4.6', high: '5.5' }));
            const zero = (await figure(mainAs(counted, 'rate', 'share', { value: 0 }), true)).said;
            expect(zero).toContain('0.0');
            expect(zero).toContain(t('visitorVersions.people', { people: '7,397' }));
            // Only those who did it have a time.
            expect((await figure(mainAs(counted, 'latency', 'ms', { n: 31, value: 340 }), true)).said).toContain(t('visitorVersions.people', { people: '31' }));
            expect((await figure(mainAs(counted, 'latency', 'ms', { n: 0, value: null }), true)).said).toBe(t('visitorVersions.nothingCame'));
        });

        it('leaves events that named no version their own words', async () => {
            const unversioned = createUnversionedReading('signup', 3);
            const reading = { ...unversioned, comparison: { ...unversioned.comparison, goals: unversioned.comparison.goals.map((goal) => ({ ...goal, versions: goal.versions.map((version) => ({ ...version, n: goal.id === 'signup' ? 0 : version.n })) })) } };
            expect((await figure(reading, true)).said).toBe(t('visitorVersions.nothingCame'));
            const screen = await show(reading, true);
            expect(screen.getTextContent()).toContain(t('visitorVersions.unversionedGoal', { count: 3 }));
            expect(screen.getTextContent()).not.toContain(nobody());
        });

        it('says it in the version’s own pane, of every goal and limit', async () => {
            const pane = async (reading: DeploymentTestReading, versionId: string) => {
                const said = words((await renderScreen(<TestVersionPane choices={choices} versionId={versionId} reading={reading} over replaced={false} onSelect={() => {}} onClose={() => {}} />)).findByTestId('visitor-test.version-pane'));
                standardCleanup();
                return said;
            };
            const reading = createUncountedReading(['signup', 'orders'], [0, 7397, 1204, 0]);
            expect(await pane(reading, 'a')).toContain(nobody());
            const incomplete = await pane(reading, 'b');
            expect(incomplete).toContain(`5.0${t('visitorVersions.ofHundredPlain')}${some(1204, '7,397')}`);
            // A row shows today's number too, so it speaks of both.
            expect(incomplete).toContain(some(1204, '14,800'));
            expect(await pane(reading, 'c')).not.toContain(some(1204, '7,397'));
        });

        it('says it under the number of the version it is about, and nothing of a complete one', async () => {
            const value = (screen: Awaited<ReturnType<typeof show>>, id: string) => words(screen.findByTestId(`visitor-test.value.${id}`));
            const whole = await show(createVisitorReading('missing-evidence'), true);
            const complete = { original: value(whole, 'original'), c: value(whole, 'c') };
            standardCleanup();
            const screen = await show(createUncountedReading(['signup', 'orders'], [0, 1, 1204, 0]), true);
            expect(value(screen, 'a')).toContain(some(1, '7,397'));
            expect(value(screen, 'b')).toContain(some(1204, '7,397'));
            expect({ original: value(screen, 'original'), c: value(screen, 'c') }).toEqual(complete);
            expect(screen.getTextContent(), 'not once more for all of them').not.toContain(some(1205, '29,600'));
            // Another goal is complete.
            await screen.pressByTestIdAsync('visitor-test.goal.loads');
            expect(value(screen, 'b')).not.toContain(some(1204, '7,397'));
        });

        it('says it in the row of goals of a pair somebody is missing in', async () => {
            const tabs = async (missing: readonly number[]) => {
                const screen = await show(createUncountedReading(['signup'], missing), true);
                const of = (id: string) => { const tab = screen.findByTestId(`visitor-test.goal.${id}`); return { said: words(tab), spoken: String(tab?.props.accessibilityLabel) }; };
                const seen = { signup: of('signup'), loads: of('loads') };
                standardCleanup();
                return seen;
            };
            const missing = await tabs([0, 0, 1204, 0]);
            expect(missing.signup.said).toContain(t('visitorVersions.notComplete'));
            expect(missing.signup.spoken).toContain(t('visitorVersions.notComplete'));
            for (const complete of [missing.loads, (await tabs([0, 0, 0, 0])).signup, (await tabs([0, 0, 0, 1204])).signup]) {
                expect(complete.said + complete.spoken).not.toContain(t('visitorVersions.notComplete'));
            }
        });

        it('says it below a limit, of each version that is incomplete', async () => {
            const limit = (screen: Awaited<ReturnType<typeof show>>, id: string) => words(screen.findByTestId(`visitor-test.limit.orders.uncounted.${id}`));
            const over = await show(createUncountedReading(['orders'], [3, 0, 1204, 0]), true);
            expect([limit(over, 'original'), limit(over, 'b')]).toEqual([`${t('visitorVersions.today')}${some(3, '7,403')}`, `B${some(1204, '7,397')}`]);
            expect(words(over.findByTestId('visitor-test.limits'))).not.toContain(some(1207, '14,800'));
            standardCleanup();
            const running = await show(createUncountedReading(['orders'], [0, 0, 412, 0], 'collecting'), false);
            expect(['original', 'a', 'b', 'c'].map((id) => limit(running, id))).toEqual(['', '', `B${some(412, '2,367')}`, '']);
        });

        it('says it once in the list, over all versions', async () => {
            const reading = createUncountedReading(['signup', 'orders'], [0, 1, 1204, 0]);
            const strip = async (read: DeploymentTestReading) => { const said = (await renderScreen(<VersionStrip choices={choices} reading={read} winnerId={null} />)).getTextContent(); standardCleanup(); return said; };
            expect(await strip(reading)).toContain(some(1205, '29,600'));
            expect(await strip(createUncountedReading(['signup'], [7403, 7397, 7397, 7403]))).toBe(nobody());
            expect(await strip(createVisitorReading('one-winner'))).not.toContain(some(1205, '29,600'));
        });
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

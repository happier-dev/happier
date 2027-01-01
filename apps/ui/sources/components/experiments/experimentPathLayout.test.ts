import { describe, expect, it } from 'vitest';

import { EXPERIMENT_PATH_METRICS, layoutExperimentPath } from './experimentPathLayout';
import type { ExperimentMeasure, ExperimentTry, ExperimentView } from './experimentView';

const measure = (overrides: Partial<ExperimentMeasure> = {}): ExperimentMeasure => ({
    lowerIsBetter: true, target: null, targetIncluded: false, aim: null, format: String, formatBare: String, formatSpelled: String,
    formatChange: (from, to) => String(to - from), formatTarget: String, ...overrides,
});
const attempt = (id: string, value: number | null, outcome: ExperimentTry['outcome'], baseId: string | null = null): ExperimentTry =>
    ({ id, order: 1, name: id, baseId, value, outcome, readings: [] });
const view = (tries: readonly ExperimentTry[], bestId: string | null, overrides: Partial<ExperimentView> = {}): ExperimentView => ({
    title: 'Page', measure: measure(), before: { value: 10, readings: [] }, tries, bestId, current: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null, ...overrides,
});
const size = { width: 900, height: 500, topRoom: 40 };

describe('layoutExperimentPath', () => {
    it.each([['a smaller number is better', true, [10, 8, 12]], ['a larger number is better', false, [10, 12, 8]]] as const)(
        'draws what is better higher and what is worse lower when %s', (_name, lowerIsBetter, [before, better, worse]) => {
            const layout = layoutExperimentPath(view([attempt('better', better, 'kept'), attempt('worse', worse, 'worse', 'better')], 'better',
                { measure: measure({ lowerIsBetter }), before: { value: before, readings: [] } }), size)!;
            const [start, step] = layout.steps;
            expect(step!.y).toBeLessThan(start!.y);
            expect(layout.posts[0]!.fromY).toBe(step!.y);
            expect(layout.posts[0]!.y).toBeGreaterThan(start!.y);
        });

    it('keeps the true height of a try that broke something, and gives none to one that was not measured', () => {
        const layout = layoutExperimentPath(view([attempt('broke', 5, 'broke'), attempt('unmeasured', null, 'unmeasured'), attempt('tie', 10, 'tie')], null), size)!;
        const [broke, unmeasured, tie] = layout.posts;
        expect(broke!.y).toBeLessThan(broke!.fromY);
        expect(unmeasured!.y).toBeNull();
        expect(tie!.y).toBe(tie!.fromY);
        expect(layout.steps).toHaveLength(1);
        expect(layout.steps[0]!.best).toBe(true);
    });

    it('stands a try that did not hold where it was measured first, and leaves its two numbers to its words', () => {
        const fell: ExperimentTry = { ...attempt('fell', 8.4, 'not_confirmed', 'kept'), readings: [{ label: 'with', value: 7, values: [7] }, { label: 'again', value: 8.4, values: [8.4] }] };
        const layout = layoutExperimentPath(view([attempt('kept', 8, 'kept'), fell], 'kept'), size)!;
        const [mark] = layout.posts;
        expect(mark!.y).toBeLessThan(mark!.fromY);
        expect(mark!.y).toBeGreaterThanOrEqual(size.topRoom);
        expect(mark!.value).toBeNull();
    });

    it('draws a near target to scale and leaves a far one to the edge instead of flattening the picture', () => {
        const tries = [attempt('one', 9, 'kept'), attempt('two', 8, 'kept', 'one')];
        expect(layoutExperimentPath(view(tries, 'two', { measure: measure({ target: 7 }) }), size)!.targetY).not.toBeNull();
        const far = layoutExperimentPath(view(tries, 'two', { measure: measure({ target: 0.1 }) }), size)!;
        expect(far.targetY).toBeNull();
        expect(far.targetReached).toBe(false);
        expect(far.steps.at(-1)!.y).toBe(layoutExperimentPath(view(tries, 'two'), size)!.steps.at(-1)!.y);
    });

    it('draws a number that only equals the target below its line unless the target itself is good enough', () => {
        const draw = (targetIncluded: boolean) => layoutExperimentPath(view([attempt('broke', 7, 'broke'), attempt('equal', 7, 'kept')], 'equal', { measure: measure({ target: 7, targetIncluded }) }), size)!;
        const open = draw(false);
        expect(open.steps.at(-1)!.y - EXPERIMENT_PATH_METRICS.depthY).toBeGreaterThan(open.targetY!);
        expect(open.posts[0]!.y).toBeGreaterThan(open.targetY!);
        expect(draw(true).steps.at(-1)!.y).toBe(open.targetY);
    });

    it('lets the words of a step reach to the first try that hangs below it, and keeps the figure of every step whole', () => {
        const tries = [attempt('one', 9, 'kept'), attempt('broke', 8, 'broke', 'one'), attempt('worse', 9.8, 'worse', 'one')];
        const [start, step] = layoutExperimentPath(view(tries, 'one'), size)!.steps;
        const worse = layoutExperimentPath(view(tries, 'one'), size)!.posts[1]!;
        expect(start!.ownWidth).toBe(start!.width);
        expect(step!.x + step!.ownWidth).toBeLessThan(worse.x + worse.width / 2);
        expect(step!.x + step!.ownWidth).toBeGreaterThan(worse.x - worse.width);
        const many = [attempt('one', 9, 'kept'), ...Array.from({ length: 10 }, (_, index) => attempt(`worse-${index}`, 9.8, 'worse', 'one'))];
        const narrow = layoutExperimentPath(view(many, 'one', { measure: measure({ formatChange: () => '-0.12 s' }) }), { ...size, width: 480 })!;
        expect(Math.min(...narrow.steps.map(({ ownWidth }) => ownWidth))).toBeGreaterThanOrEqual(77);
        expect(narrow.posts.at(-1)!.x + narrow.posts.at(-1)!.width).toBeLessThanOrEqual(480);
    });

    it('keeps a long figure whole, and stands the number of a try only where nothing else stands', () => {
        const words = measure({ format: (value) => `${value} ms`, formatChange: (from, to) => `−${from - to} ms` });
        const draw = (rest: readonly ExperimentTry[]) => layoutExperimentPath(view([attempt('kept', 42, 'kept'), attempt('worse', 100, 'worse', 'kept'), ...rest], 'kept',
            { measure: words, before: { value: 400, readings: [] } }), { ...size, width: 648 })!;
        const unmeasured = Array.from({ length: 10 }, (_, index) => attempt(`none-${index}`, null, 'unmeasured', 'kept'));
        const free = draw(unmeasured);
        expect(free.steps[1]!.ownWidth).toBeGreaterThanOrEqual(105);
        expect(free.posts.find(({ id }) => id === 'worse')!.value).toMatchObject({ text: '100 ms', side: 'right' });
        // Beside marks at every column there is no room for a number at its right, and the step's words or the mark before it are at its left.
        const crowded = draw(unmeasured.map((item) => ({ ...item, value: 100, outcome: 'worse' as const })));
        expect(crowded.posts.slice(0, -1).map(({ value }) => value)).toEqual(crowded.posts.slice(0, -1).map(() => null));
    });

    it('stands the number of a slower try below the words of its step when a better step follows', () => {
        const words = measure({ format: (value) => `${value} ms`, target: 30 });
        const draw = (slower: number) => layoutExperimentPath(view([attempt('slower', slower, 'worse'), attempt('better', 220, 'kept')], 'better',
            { measure: words, before: { value: 400, readings: [] } }), { width: 648, height: 640, topRoom: 44 })!;
        const far = draw(760);
        const [mark] = far.posts;
        expect(mark!.value).toMatchObject({ text: '760 ms', side: 'left' });
        expect(mark!.x + mark!.width / 2 - mark!.value!.width).toBeGreaterThan(far.steps[0]!.x);
        expect(mark!.y!).toBeGreaterThan(far.steps[0]!.y + EXPERIMENT_PATH_METRICS.wordsHeight);
        // Beside the words themselves there is no room for it.
        expect(draw(420).posts[0]!.value).toBeNull();
    });

    it('says the number of a try above its step in the open air, and keeps the words of the target clear of its mark', () => {
        const words = measure({ format: (value) => `${value} ms`, target: 50 });
        const drawn = layoutExperimentPath(view([attempt('quick', 42, 'unresolved')], null, { measure: words, before: { value: 400, readings: [] } }), { ...size, width: 648 })!;
        const [mark] = drawn.posts;
        const at = mark!.x + mark!.width / 2;
        expect(mark!.value).toMatchObject({ text: '42 ms', side: 'right' });
        expect(drawn.targetWords.every(([from, to]) => to < at || from > at + mark!.value!.width)).toBe(true);
        expect(drawn.targetWords.map(([from, to]) => to - from > 170)).toEqual([false, true]);
        expect(drawn.targetLines).toEqual([[0, expect.any(Number)]]);
    });

    it('keeps room below the ground only for words that are drawn there', () => {
        const some = layoutExperimentPath(view([attempt('worse', 11, 'worse')], null), size)!;
        const none = layoutExperimentPath(view([attempt('one', 9, 'kept')], 'one'), size)!;
        const many = layoutExperimentPath(view(Array.from({ length: 20 }, (_, index) => attempt(`worse-${index}`, 11, 'worse')), null), size)!;
        expect([some.dense, many.dense]).toEqual([false, true]);
        expect(none.groundY).toBeGreaterThan(some.groundY);
        expect(many.groundY).toBe(none.groundY);
    });

    it('has no path before the first measurement', () => {
        expect(layoutExperimentPath(view([], null, { before: { value: null, readings: [] } }), size)).toBeNull();
    });

    it('stands the words of good enough beside the picture of a step on that line, never behind it', () => {
        const asked = view([attempt('a', 75, 'unresolved'), attempt('b', 60, 'unresolved')], null, { measure: measure({ lowerIsBetter: false, target: 10, targetIncluded: true }), before: { value: 25, readings: [] } });
        const layout = layoutExperimentPath(asked, { ...size, pictureIds: ['before'] })!;
        const [picture] = layout.pictures;
        expect(picture!.y + picture!.height).toBeGreaterThan(layout.targetY! - 26);
        expect(layout.targetWords.some(([from, to]) => to - from > 200)).toBe(true);
        expect(layout.targetWords.every(([from, to]) => to <= picture!.x || from >= picture!.x + picture!.width)).toBe(true);
        const edge = layout.steps[0]!.x + layout.steps[0]!.width;
        expect(layout.targetWords.every(([from, to]) => to <= edge || from > edge)).toBe(true);
        // Far below the line a picture is in nobody's way.
        const early = { ...asked, before: { value: 3, readings: [] }, tries: [attempt('a', 5, 'unresolved')] };
        expect(layoutExperimentPath(early, { ...size, pictureIds: ['before'] })!.targetWords).toEqual(layoutExperimentPath(early, size)!.targetWords);
    });

    it('stands the versions of a round side by side in their order, the one being measured the widest', () => {
        const open = (order: number) => ({ id: `v${order}`, order, name: `v${order}`, baseId: null, stage: 'waiting' as const, readingsDone: 0, readingsTotal: 1, readings: [] });
        const { open: drawn, steps } = layoutExperimentPath(view([], null, { current: open(2), beside: [open(1), open(3)] }), size)!;
        expect(drawn.map(({ item }) => item.id)).toEqual(['v1', 'v2', 'v3']);
        expect(drawn[0]!.x).toBe(steps[0]!.width);
        expect(drawn[1]!.x).toBe(drawn[0]!.x + drawn[0]!.width);
        expect(drawn[1]!.width).toBeGreaterThan(drawn[0]!.width);
        expect(drawn[2]!.x + drawn[2]!.width).toBeLessThanOrEqual(size.width);
    });

    it('lifts what is being measured to its number so far, with a dot for every time, and leaves the ones that wait where they begin', () => {
        const open = (order: number, values: readonly number[] = []) => ({ id: `v${order}`, order, name: `v${order}`, baseId: null, stage: 'waiting' as const, readingsDone: values.length, readingsTotal: 5,
            readings: values.length ? [{ label: 'with' as const, values, value: values[0]! }] : [] });
        const draw = (versions: Partial<ExperimentView>) => layoutExperimentPath(view([], null, versions), size)!;
        const { open: [first, second], steps } = draw({ current: open(1, [8, 9]), beside: [open(2)] });
        expect([first!.value, second!.value]).toEqual([8, null]);
        expect(first!.y).toBeLessThan(steps[0]!.y);
        expect(second!.y).toBe(steps[0]!.y);
        expect(first!.dots).toHaveLength(2);
        expect(first!.dots[0]!.y).toBe(first!.y);
        expect(first!.dots[1]!.y).toBeGreaterThan(first!.y);
        // Worse than before it stands lower than what it began from.
        const { open: [worse], steps: [before] } = draw({ current: open(1, [14]) });
        expect(worse!.y).toBeGreaterThan(before!.y);
    });

    it('draws a changed target only over what it judges, and the one before over the rest', () => {
        const tries = [{ ...attempt('one', 8, 'kept'), order: 1 }, { ...attempt('two', 7.4, 'kept', 'one'), order: 2 }];
        const current = { id: 'three', order: 3, name: 'three', baseId: 'two', stage: 'making' as const, readingsDone: 0, readingsTotal: 1, readings: [] };
        const layout = layoutExperimentPath(view(tries, 'two', { current, measure: measure({ target: 6, targetBefore: { value: 7, order: 3 } }) }), size)!;
        expect(layout.targetY!).toBeLessThan(layout.earlier!.y);
        // The try that runs still ends by the one before; the new line stands over it, where the eye goes next.
        expect(layout.earlier!.until).toBe(layout.open[0]!.x);
        expect(layout.earlier!.lines[0]![0]).toBe(0);
        expect(Math.max(...layout.earlier!.lines.map(([, to]) => to))).toBe(layout.earlier!.until);
        expect(Math.min(...layout.targetLines.map(([from]) => from))).toBeGreaterThanOrEqual(layout.earlier!.until);
        expect(layoutExperimentPath(view(tries, 'two', { current, measure: measure({ target: 7 }) }), size)!.earlier).toBeNull();
    });

    it('keeps the words of an easier new target off the steps that already rise above it', () => {
        const tries = [{ ...attempt('one', 6, 'kept'), order: 1 }, { ...attempt('two', 5, 'kept', 'one'), order: 2 }];
        const current = { id: 'three', order: 3, name: 'three', baseId: 'two', stage: 'making' as const, readingsDone: 0, readingsTotal: 1, readings: [] };
        const draw = (target: number) => layoutExperimentPath(view(tries, 'two', { current, measure: measure({ target, targetBefore: { value: 4, order: 3 } }) }), size)!;
        const easier = draw(7);
        expect(easier.steps.at(-1)!.y).toBeLessThan(easier.targetY!);
        // The line doesn't cross the words of the try that runs.
        const { x, width } = easier.open[0]!;
        expect(easier.targetLines.every(([from, to]) => to <= x || from >= x + width)).toBe(true);
        expect(easier.earlier!.wordsFrom).toBeGreaterThanOrEqual(easier.earlier!.until);
        expect(draw(3).earlier!.wordsFrom).toBe(0);
    });

    it('gives a version beside the others the room of its number once it has one', () => {
        const open = (order: number, value?: number) => ({ id: `v${order}`, order, name: `v${order}`, baseId: null, stage: 'measured' as const, readingsDone: 1, readingsTotal: 1,
            readings: value === undefined ? [] : [{ label: 'with' as const, values: [value], value }] });
        const { open: [waits, current, measured] } = layoutExperimentPath(view([], null, { current: open(2, 8), beside: [open(1), open(3, 9)] }), size)!;
        expect(measured!.width).toBe(current!.width);
        expect(waits!.width).toBeLessThan(current!.width);
    });

    it('keeps the names of nine tries beside an open one', () => {
        const words = measure({ format: (value) => `${value} ms`, formatChange: (from, to) => `−${from - to} ms` });
        const tries = [attempt('best', 100, 'kept'), ...Array.from({ length: 8 }, (_, index) => attempt(`worse-${index}`, 760, 'worse', 'best'))];
        expect(layoutExperimentPath(view(tries, 'best', { measure: words, end: 'stopped', before: { value: 400, readings: [] } }), { ...size, width: 656 })!).toMatchObject({ dense: false, wordsHeight: EXPERIMENT_PATH_METRICS.wordsHeight });
    });

    it('gives a figure that is too long for its step a second line, and every other word its room below it', () => {
        const draw = (change: string) => layoutExperimentPath(view([attempt('better', 8, 'kept')], 'better', { end: 'reached', measure: measure({ formatChange: () => change }) }), { ...size, width: 500 })!;
        const short = draw('+58.78'), long = draw('+58.78 sign-ups a week');
        const words = (layout: typeof short) => layout.groundY - layout.steps[0]!.y;
        expect(words(short)).toBe(EXPERIMENT_PATH_METRICS.wordsHeight);
        expect(words(long)).toBeGreaterThan(words(short));
        expect(long.steps.at(-1)!.y).toBeGreaterThanOrEqual(size.topRoom);
    });
});

import { EXPERIMENT_BEFORE_ID, readExperimentBestValue, resolveExperimentStepId, type ExperimentTry, type ExperimentView } from './experimentView';

/** The path in px. A step is as high as what was measured, and up is always better, whatever is measured. */
export type ExperimentPathStep = Readonly<{
    id: string;
    x: number;
    width: number;
    /** The part its own words stand on; the rest carries what was tried from it. */
    ownWidth: number;
    y: number;
    item: ExperimentTry | null;
    best: boolean;
}>;
export type ExperimentPathPost = Readonly<{
    id: string;
    x: number;
    width: number;
    /** The height of the step it was tried from. */
    fromY: number;
    /** Null without a valid measurement: only its place and its reason. */
    y: number | null;
    item: ExperimentTry;
}>;
export type ExperimentPathLayout = Readonly<{
    groundY: number;
    steps: readonly ExperimentPathStep[];
    posts: readonly ExperimentPathPost[];
    current: Readonly<{ x: number; width: number; y: number }> | null;
    /** The line of good enough, or null when it is too far away to draw to scale. */
    targetY: number | null;
    /** Where the line is drawn: a step that rises above it carries words there. */
    targetLines: readonly (readonly [number, number])[];
    targetReached: boolean;
    /** Too many tries for words below the ground: they stay in the list and in the open try. */
    dense: boolean;
}>;

export const EXPERIMENT_PATH_METRICS = Object.freeze({
    wordsHeight: 84,
    captionsHeight: 84,
    depthX: 14,
    depthY: 9,
    minimumTopRoom: 44,
});

/** In a list: only what a step brought stands on it, and nothing below the ground. */
const SMALL = { wordsHeight: 74, captionsHeight: 2 } as const;
const STEP_UNITS = 1.55;
/** Room for what is still to come; versions side by side and an ended path have nothing to come. */
const MINIMUM_UNITS = 7.6;
const MINIMUM_UNITS_SETTLED = 4.6;
const DENSE_UNITS = 17;
/** A target further away than this many times what was gained would flatten the picture. */
const FAR_TARGET_RATIO = 2.4;
const BELOW_TARGET_PX = 5;

export function layoutExperimentPath(view: ExperimentView, size: Readonly<{ width: number; height: number; topRoom: number; small?: boolean }>): ExperimentPathLayout | null {
    const before = view.before.value;
    if (before === null || size.width <= 0 || size.height <= 0) return null;
    const direction = view.measure.lowerIsBetter ? -1 : 1;
    const gain = (value: number) => direction * (value - before);
    const best = readExperimentBestValue(view) ?? before;

    const groups: Array<{ id: string; item: ExperimentTry | null; value: number; posts: ExperimentTry[] }> = [{ id: EXPERIMENT_BEFORE_ID, item: null, value: before, posts: [] }];
    for (const item of view.tries) {
        if (item.value !== null && (item.outcome === 'kept' || (view.compared && item.outcome !== 'broke'))) groups.push({ id: item.id, item, value: item.value, posts: [] });
        else {
            const stepId = resolveExperimentStepId(view, item.baseId, (id) => groups.some((group) => group.id === id));
            groups.find((group) => group.id === stepId)!.posts.push(item);
        }
    }

    const gains = [0, ...view.tries.flatMap((item) => item.value === null ? [] : [gain(item.value)])];
    const lowest = Math.min(...gains);
    const highest = Math.max(...gains);
    const target = view.measure.target;
    const targetFar = target !== null && view.tries.length > 1 && highest > lowest
        && gain(target) - lowest > FAR_TARGET_RATIO * (highest - lowest);
    const top = target === null || targetFar ? highest : Math.max(highest, gain(target));
    const span = top - lowest || 1;

    const { depthX, depthY } = EXPERIMENT_PATH_METRICS;
    const { wordsHeight, captionsHeight } = size.small ? SMALL : EXPERIMENT_PATH_METRICS;
    const groundY = size.height - captionsHeight;
    const room = Math.max(0, groundY - wordsHeight - size.topRoom);
    const yOf = (value: number) => groundY - wordsHeight - room * Math.min(1, Math.max(0, (gain(value) - lowest) / span));

    const targetY = target === null || targetFar ? null : yOf(target);
    /** "Under 2 s" isn't reached by 2.0: what the evaluator doesn't call good enough stands visibly below the line. */
    const placeOf = (value: number) => {
        const y = yOf(value);
        const short = targetY !== null && (gain(value) < gain(target!) || value === target && !view.measure.targetIncluded);
        return short ? Math.max(y, targetY! + depthY + BELOW_TARGET_PX) : y;
    };

    const units = groups.reduce((sum, group) => sum + STEP_UNITS + group.posts.length, 0) + (view.current ? STEP_UNITS : 0);
    const unit = (size.width - depthX) / Math.max(units, view.compared || view.end !== null ? MINIMUM_UNITS_SETTLED : MINIMUM_UNITS);
    let x = 0;
    const steps: ExperimentPathStep[] = [];
    const posts: ExperimentPathPost[] = [];
    for (const group of groups) {
        const width = (STEP_UNITS + group.posts.length) * unit;
        const y = placeOf(group.value);
        steps.push({ id: group.id, x, width, ownWidth: STEP_UNITS * unit, y, item: group.item,
            best: view.bestId === null ? group.item === null : group.id === view.bestId });
        group.posts.forEach((item, index) => posts.push({ id: item.id, item, x: x + (STEP_UNITS + index) * unit, width: unit, fromY: y,
            y: item.value === null ? null : placeOf(item.value) }));
        x += width;
    }
    const targetLines: [number, number][] = [];
    let from = 0;
    for (const step of targetY === null ? [] : steps.filter(({ y }) => y < targetY - 1)) {
        if (step.x > from) targetLines.push([from, step.x]);
        from = step.x + step.width + depthX;
    }
    if (targetY !== null && from < size.width - depthX) targetLines.push([from, size.width - depthX]);
    return {
        groundY,
        steps,
        posts,
        current: view.current ? { x, width: STEP_UNITS * unit, y: placeOf(best) } : null,
        targetY,
        targetLines,
        targetReached: target !== null && view.reached,
        dense: size.small === true || units > DENSE_UNITS,
    };
}

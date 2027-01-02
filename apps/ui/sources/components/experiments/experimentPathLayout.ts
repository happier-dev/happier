import { EXPERIMENT_BEFORE_ID, listExperimentOpenTries, readExperimentBestValue, readExperimentNotHeld, readExperimentTryBase, readExperimentValueSoFar, resolveExperimentStepId, type ExperimentCurrentTry, type ExperimentTry, type ExperimentView } from './experimentView';

/** The path in px. A step is as high as what was measured, and up is always better, whatever is measured. */
export type ExperimentPathStep = Readonly<{
    id: string;
    x: number;
    width: number;
    /** The part its own words stand on: up to the first try that hangs below it. */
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
    /** Its number beside its mark, or null where the words of its step or a neighbour leave no room: the open try and the list say it. */
    value: Readonly<{ text: string; width: number; side: 'left' | 'right' }> | null;
    item: ExperimentTry;
}>;
export type ExperimentPathLayout = Readonly<{
    groundY: number;
    steps: readonly ExperimentPathStep[];
    /** Where Before stands while nobody has measured it: a place without a height. */
    unmeasured: ExperimentPathStep | null;
    posts: readonly ExperimentPathPost[];
    /** What is tried now, in its order; the others of its round are narrower. Once it was measured it stands as high as its number so far, with a dot for every time. */
    open: readonly Readonly<{ item: ExperimentCurrentTry; x: number; width: number; y: number; value: number | null; dots: readonly Readonly<{ x: number; y: number }>[] }>[];
    /** The line of good enough, or null when it is too far away to draw to scale. */
    targetY: number | null;
    /** Where the line is drawn: a step that rises above it carries words there. */
    targetLines: readonly (readonly [number, number])[];
    /** Where its words can stand over that line: beside a step, a mark and its number. */
    targetWords: readonly (readonly [number, number])[];
    targetReached: boolean;
    /** The line of what was good enough before, over the tries that were judged by it and are over, and where the new one begins. */
    earlier: Readonly<{ y: number; lines: readonly (readonly [number, number])[]; until: number; wordsFrom: number }> | null;
    /** What visitors saw, or what a try looks like, over the step of its version. */
    pictures: readonly Readonly<{ id: string; x: number; y: number; width: number; height: number }>[];
    /** Too many tries for words below the ground: they stay in the list and in the open try. */
    dense: boolean;
    /** How many lines may say what came of a try: a narrow column needs one more. */
    outcomeLines: number;
    /** The room of a step's own words: a figure that needs two lines has them. */
    wordsHeight: number;
}>;

export const EXPERIMENT_PATH_METRICS = Object.freeze({
    wordsHeight: 84,
    /** Three lines for its name, two for what came of it. */
    captionsHeight: 92,
    wordsInset: 12,
    depthX: 14,
    depthY: 9,
    minimumTopRoom: 44,
    markRadius: 7,
});

/** In a list: only what a step brought stands on it, and nothing below the ground. */
const SMALL = { wordsHeight: 74, captionsHeight: 2 } as const;
/** Under a page's ground without words: only the room to the dock. */
const BARE_GROUND_PX = 16;
const STEP_UNITS = 1.55;
/** A version that waits beside the one being measured carries only its name. */
const BESIDE_UNITS = 1.1;
/** From one dot to the next. */
const DOT_STEP_PX = 11;
/** Two marks beside each other stay apart. */
const MINIMUM_POST_PX = 24;
/** Room for what is still to come; versions side by side and an ended path have nothing to come. */
const MINIMUM_UNITS = 7.6;
const MINIMUM_UNITS_SETTLED = 4.6;
/** A narrower column can't hold the words of a try: about nine of them still have theirs beside an open one. */
const MINIMUM_CAPTION_PX = 54;
/** Below this what came of a try ("Better too, but not the best") needs a third line. */
const NARROW_CAPTION_PX = 96;
const CAPTION_LINE_PX = 16;
/** The figure of a step ("−0.2 s") is never cut: its widest character and the room at its sides. */
const FIGURE_CHARACTER_PX = 14;
const FIGURE_ROOM_PX = 14;
/** A space, a point or a comma is narrow. */
const FIGURE_NARROW_PX = 6;
const LONGEST_FIGURE_PX = 140;
/** A longer figure goes on in a second line. */
const FIGURE_LINE_PX = 28;
/** What words keep free before a hanging mark: half of it and a gap. */
const HANGING_MARK_ROOM_PX = 12;
/** Beside a mark stands its number: how far from the middle of the mark, and how wide it is. */
const VALUE_GAP_PX = 4;
const VALUE_CHARACTER_PX = 8;
const VALUE_INSETS_PX = 6;
const VALUE_LINE_PX = 16;
/** A target further away than this many times what was gained would flatten the picture. */
const FAR_TARGET_RATIO = 2.4;
/** A share of 100 visitors is never far away: its line stays longer, and with it how much is still to win. */
const FAR_VISITORS_RATIO = 4;
const BELOW_TARGET_PX = 5;
/** A new target is at least this long, also where no try follows on the path yet. */
const LATER_TARGET_PX = 48;
/** The words of the target stand in this line right over it. */
export const TARGET_WORDS_PX = 26;

/** What visitors saw stands on its step, in the proportions of a page; a step too narrow for it shows none. */
const PICTURE_WIDTH_PX = 92;
const PICTURE_MIN_WIDTH_PX = 60;
const PICTURE_RATIO = 320 / 236;
const PICTURE_LIFT_PX = 4;
/** The picture of a try stands on the edge of its step: a phone's page this high, a wide one as wide as what visitors saw. */
const TRY_PICTURE_HEIGHT_PX = 94;
const TRY_PICTURE_LIFT_PX = 2;
/** A longer page shows its top in this form. */
const TRY_PICTURE_MIN_RATIO = 0.64;
/** A step that can't give this share of its size shows none. */
const TRY_PICTURE_MIN_SHARE = 0.55;
/** Between a picture and a mark (with the ring of an open one), its line or its number. */
const TRY_PICTURE_GAP_PX = 6;

/** The small picture of a try, from its own proportions: never higher or wider than its place, and of a long page the top. */
export function experimentPictureTile(ratio: number, tallest: number = TRY_PICTURE_HEIGHT_PX, widest: number = PICTURE_WIDTH_PX): Readonly<{ width: number; height: number }> {
    const shape = Math.max(TRY_PICTURE_MIN_RATIO, ratio);
    const width = Math.min(widest, tallest * shape);
    return { width, height: width / shape };
}

/** One that didn't hold stands where it was measured first; its words say both numbers. */
const markValue = (item: ExperimentTry) => readExperimentNotHeld(item)?.first ?? item.value;
const figurePx = (text: string) => [...text].reduce((sum, character) => sum + (/[\s.,]/.test(character) ? FIGURE_NARROW_PX : FIGURE_CHARACTER_PX), 0);
const valueWidth = (text: string) => VALUE_INSETS_PX + VALUE_CHARACTER_PX * text.length;
/** The line of a number that hangs far enough down stands below the words of its step. */
const isBelowWords = (y: number, stepY: number, wordsHeight: number) => y - VALUE_LINE_PX / 2 >= stepY + wordsHeight;
const valueReach = (text: string) => EXPERIMENT_PATH_METRICS.markRadius + VALUE_GAP_PX + valueWidth(text);

export function layoutExperimentPath(view: ExperimentView, size: Readonly<{ width: number; height: number; topRoom: number; small?: boolean; pictureIds?: readonly string[];
    /** Width by height of each try's picture, and how wide the words of good enough are, which such a picture never takes the place of. */
    pictureRatios?: Readonly<Record<string, number>>; targetWidth?: number;
    /** Its steps already made room for the highest picture. */
    lowered?: boolean }>): ExperimentPathLayout | null {
    const before = view.before.value;
    if (size.width <= 0 || size.height <= 0) return null;
    if (before === null && (size.small || view.tries.length === 0 && view.current === null)) return null;
    const measured = view.tries.flatMap((item) => item.value === null ? [] : [item.value]);
    // Without a Before the first number there is carries the scale; without any number everything stands at one height.
    const start = before ?? measured[0] ?? 0;
    const direction = view.measure.lowerIsBetter ? -1 : 1;
    const gain = (value: number) => direction * (value - start);
    const best = readExperimentBestValue(view) ?? start;

    const groups: Array<{ id: string; item: ExperimentTry | null; value: number; posts: ExperimentTry[] }> = [{ id: EXPERIMENT_BEFORE_ID, item: null, value: start, posts: [] }];
    for (const item of view.tries) {
        if (item.value !== null && (item.outcome === 'kept' || (view.compared && item.outcome !== 'broke'))) groups.push({ id: item.id, item, value: item.value, posts: [] });
        else {
            const stepId = resolveExperimentStepId(view, item.baseId, (id) => groups.some((group) => group.id === id));
            groups.find((group) => group.id === stepId)!.posts.push(item);
        }
    }

    const marks = groups.flatMap((group) => group.posts.flatMap((item) => markValue(item) ?? []));
    /** Visitors decide on a number only at the end of their round. */
    const openTries = listExperimentOpenTries(view).map((item) => ({ item, value: view.visitors ? null : readExperimentValueSoFar(item) }));
    const gains = [0, ...[...measured, ...marks, ...openTries.flatMap(({ value }) => value ?? [])].map(gain)];
    const lowest = Math.min(...gains);
    const highest = Math.max(...gains);
    const target = view.measure.target;
    const targetFar = target !== null && (before === null && measured.length === 0 || view.tries.length > 1 && highest > lowest
        && gain(target) - lowest > (view.visitors ? FAR_VISITORS_RATIO : FAR_TARGET_RATIO) * (highest - lowest));
    const changed = targetFar || target === null || view.compared ? undefined : view.measure.targetBefore;
    const top = target === null || targetFar ? highest : Math.max(highest, gain(target), ...(changed ? [gain(changed.value)] : []));
    const span = top - lowest || 1;

    const { depthX, depthY } = EXPERIMENT_PATH_METRICS;

    /** In steps: one that waits carries only its name, and with a number it is as wide as any step. */
    const openWidth = ({ item, value }: (typeof openTries)[number]) => item === view.current || value !== null ? 1 : BESIDE_UNITS / STEP_UNITS;
    const openSteps = openTries.reduce((sum, place) => sum + openWidth(place), 0);
    const units = groups.reduce((sum, group) => sum + STEP_UNITS + group.posts.length, 0) + openSteps * STEP_UNITS;
    const evenUnit = (size.width - depthX) / Math.max(units, view.compared || view.end !== null ? MINIMUM_UNITS_SETTLED : MINIMUM_UNITS);
    // On a narrow page the steps keep room for their figure, and what didn't help shares the rest.
    const stepCount = groups.length + openSteps;
    const postCount = groups.reduce((sum, group) => sum + group.posts.length, 0);
    const figures = [...openTries.map(({ value }) => value === null ? '' : view.measure.format(value)), ...groups.map(({ item, value }) => {
        if (item === null && before === null) return '';
        const from = item ? readExperimentTryBase(view, item) : null;
        return from === null ? view.measure.format(value) : view.measure.formatChange(from, value);
    })];
    const longest = Math.max(...figures.map(figurePx));
    const figureWidth = FIGURE_ROOM_PX + Math.min(LONGEST_FIGURE_PX, longest);
    /** Where something was tried from every step, a figure reaches on to the first mark that hangs there. */
    const reach = openTries.length === 0 && groups.every((group) => group.posts.length > 0) ? Math.max(0, evenUnit / 2 - HANGING_MARK_ROOM_PX) : 0;
    const narrow = !size.small && postCount > 0 && STEP_UNITS * evenUnit + reach < figureWidth;
    const narrowPost = (size.width - depthX - stepCount * figureWidth) / Math.max(1, postCount);
    // A figure can go on in a second line, and the words below the ground can't: they go first.
    const keepsFigures = narrow && narrowPost >= (evenUnit >= MINIMUM_CAPTION_PX ? MINIMUM_CAPTION_PX : MINIMUM_POST_PX);
    const stepWidth = keepsFigures ? figureWidth : STEP_UNITS * evenUnit;
    const unit = keepsFigures ? narrowPost : evenUnit;
    const dense = size.small === true || (postCount > 0 && unit < MINIMUM_CAPTION_PX);
    const narrowWords = !dense && unit < NARROW_CAPTION_PX;
    const captionsHeight = size.small ? SMALL.captionsHeight : EXPERIMENT_PATH_METRICS.captionsHeight + (narrowWords ? CAPTION_LINE_PX : 0);
    const wordsHeight = size.small ? SMALL.wordsHeight : EXPERIMENT_PATH_METRICS.wordsHeight + (FIGURE_ROOM_PX + longest > stepWidth + (keepsFigures ? 0 : reach) ? FIGURE_LINE_PX : 0);
    const groundY = size.height - (size.small || (!dense && postCount > 0) ? captionsHeight : BARE_GROUND_PX);
    const room = Math.max(0, groundY - wordsHeight - size.topRoom);
    const yOf = (value: number) => groundY - wordsHeight - room * Math.min(1, Math.max(0, (gain(value) - lowest) / span));

    const targetY = target === null || targetFar ? null : yOf(target);
    /** "Under 2 s" isn't reached by 2.0: what the evaluator doesn't call good enough stands visibly below the line. */
    const placeOf = (value: number, order = 0) => {
        const y = yOf(value);
        const judgedBy = changed && order <= changed.order ? changed.value : target;
        const short = targetY !== null && (gain(value) < gain(judgedBy!) || value === judgedBy && !view.measure.targetIncluded);
        return short ? Math.max(y, yOf(judgedBy!) + depthY + BELOW_TARGET_PX) : y;
    };

    /** What hangs below its step or stands above it says its number where neither the step's words nor a neighbour's mark or number stand. */
    const placePosts = (items: readonly ExperimentTry[], startX: number, fromY: number, last: boolean) => {
        const drawn = items.flatMap((item, index) => {
            const value = markValue(item);
            return value === null ? [] : [{ index, center: startX + (index + 0.5) * unit, y: placeOf(value, item.order) }];
        });
        const own: ExperimentPathPost[] = [];
        items.forEach((item, index) => {
            const mark = drawn.find((other) => other.index === index);
            const text = size.small || !mark || readExperimentNotHeld(item) !== null || Math.abs(mark.y - fromY) < 1 ? null : view.visitors ? view.measure.formatBare(item.value!) : view.measure.format(item.value!);
            let value: ExperimentPathPost['value'] = null;
            if (mark && text !== null) {
                // A neighbour is in the way with its mark and with the line it hangs from.
                const near = drawn.filter(({ y }) => mark.y > Math.min(y, fromY) - VALUE_LINE_PX && mark.y < Math.max(y, fromY) + VALUE_LINE_PX);
                const next = near.find((other) => other.index > index);
                const before = near.filter((other) => other.index < index).at(-1);
                const beforeValue = before && own[before.index]!.value;
                // Above the step there is air on both sides: over its own words, and after the last one to the edge.
                const above = mark.y < fromY;
                const free = next ? next.center - EXPERIMENT_PATH_METRICS.markRadius : above && last ? size.width : startX + items.length * unit;
                const taken = before ? before.center + (beforeValue?.side === 'right' ? valueReach(beforeValue.text) : EXPERIMENT_PATH_METRICS.markRadius) : above || isBelowWords(mark.y, fromY, wordsHeight) ? startX - stepWidth : startX;
                const reach = valueReach(text);
                if (mark.center + reach <= free) value = { text, width: valueWidth(text), side: 'right' };
                else if (mark.center - reach >= taken) value = { text, width: valueWidth(text), side: 'left' };
            }
            own.push({ id: item.id, item, x: startX + index * unit, width: unit, fromY, y: mark?.y ?? null, value });
        });
        return own;
    };

    let x = 0;
    const steps: ExperimentPathStep[] = [];
    let unmeasured: ExperimentPathStep | null = null;
    const posts: ExperimentPathPost[] = [];
    for (const group of groups) {
        const width = stepWidth + group.posts.length * unit;
        const isUnmeasured = group.item === null && before === null;
        const y = isUnmeasured ? groundY - wordsHeight : placeOf(group.value, group.item?.order);
        const own = placePosts(group.posts, x + stepWidth, y, group === groups.at(-1) && !view.current);
        const hanging = own.find((post) => post.y !== null && post.y > y + 1);
        const wordsEnd = hanging ? hanging.x + hanging.width / 2 - (hanging.value?.side === 'left' && !isBelowWords(hanging.y!, y, wordsHeight) ? valueReach(hanging.value.text) : HANGING_MARK_ROOM_PX) - x : width;
        const step: ExperimentPathStep = { id: group.id, x, width, ownWidth: hanging ? Math.max(stepWidth, wordsEnd) : width, y, item: group.item,
            best: view.bestId === null ? group.item === null : group.id === view.bestId };
        if (isUnmeasured) unmeasured = step;
        else steps.push(step);
        posts.push(...own);
        x += width;
    }
    const openY = placeOf(best, view.tries.find((item) => item.id === view.bestId)?.order);
    const open = openTries.map(({ item, value }) => {
        const width = stepWidth * openWidth({ item, value });
        const times = value === null || size.small ? [] : item.readings.find((reading) => reading.label === 'with')!.values;
        const middle = x + width / 2;
        const place = { item, x, width, value, y: value === null ? openY : placeOf(value, item.order),
            dots: times.map((time, index) => ({ x: middle + (index - (Math.max(times.length, item.readingsTotal) - 1) / 2) * DOT_STEP_PX, y: placeOf(time, item.order) })) };
        x += width;
        return place;
    });
    /** A line of its height from one place to another, except where a step rises above it. */
    const lineOver = (y: number, start: number, end: number) => {
        const lines: [number, number][] = [];
        let from = start;
        for (const step of [...steps, ...open].filter((candidate) => candidate.y < y - 1 && candidate.x + candidate.width > start)) {
            if (Math.min(step.x, end) > from) lines.push([from, Math.min(step.x, end)]);
            from = step.x + step.width + depthX;
        }
        if (from < end) lines.push([from, end]);
        return lines;
    };
    const lastBefore = changed && Math.max(0, ...steps.filter(({ item }) => (item?.order ?? 0) <= changed.order).map((step) => step.x + stepWidth),
        ...posts.filter(({ item }) => item.order <= changed.order).map((post) => post.x + post.width));
    const until = lastBefore === undefined ? 0 : Math.min(lastBefore, size.width - depthX - LATER_TARGET_PX);
    const targetLines = targetY === null ? [] : lineOver(targetY, until, size.width - depthX);
    const earlier = changed ? { y: yOf(changed.value), lines: lineOver(yOf(changed.value), 0, until), until,
        wordsFrom: Math.max(0, ...steps.filter((step) => targetY !== null && step.y < targetY + TARGET_WORDS_PX / 2).map((step) => step.x + step.width + depthX)) } : null;
    const places = [...(unmeasured ? [unmeasured] : []), ...steps, ...open.map((place) => ({ ...place, id: place.item.id, ownWidth: place.width }))];
    let pictures = size.pictureRatios ? places.flatMap((step) => {
        const ratio = size.pictureRatios![step.id];
        if (ratio === undefined) return [];
        const tile = experimentPictureTile(ratio);
        const left = step.x + EXPERIMENT_PATH_METRICS.wordsInset;
        // What stands on the step or above it begins here; what hangs below it is in nobody's way.
        const taken = [
            ...posts.filter((post) => post.x >= step.x && post.x < step.x + step.width && post.y !== null && Math.min(post.y, post.fromY) - EXPERIMENT_PATH_METRICS.markRadius < step.y && post.y - EXPERIMENT_PATH_METRICS.markRadius < step.y)
                .map(({ x: start, width, value }) => start + width / 2 - (value?.side === 'left' ? valueReach(value.text) : EXPERIMENT_PATH_METRICS.markRadius)),
            ...(open.find(({ item }) => item.id === step.id)?.dots.filter((dot) => dot.y - DOT_STEP_PX / 2 < step.y).map((dot) => dot.x - DOT_STEP_PX / 2 + TRY_PICTURE_GAP_PX / 2) ?? []),
        ];
        const width = Math.min(tile.width, step.x + step.width - depthX - left, ...taken.map((edge) => edge - TRY_PICTURE_GAP_PX - left));
        const height = width * tile.height / tile.width;
        const y = step.y - TRY_PICTURE_LIFT_PX - height;
        return width < tile.width * TRY_PICTURE_MIN_SHARE ? [] : [{ id: step.id, x: left, y, width, height }];
    }) : places.flatMap((step) => {
        const width = Math.min(PICTURE_WIDTH_PX, step.ownWidth - EXPERIMENT_PATH_METRICS.wordsInset - depthX);
        const height = width / PICTURE_RATIO;
        return size.pictureIds?.includes(step.id) !== true || width < PICTURE_MIN_WIDTH_PX ? []
            : [{ id: step.id, x: step.x + EXPERIMENT_PATH_METRICS.wordsInset, y: step.y - PICTURE_LIFT_PX - height, width, height }];
    });
    if (size.pictureRatios) {
        // The highest step stands lower when its picture would reach out of the path; all steps keep their proportions.
        const highestPicture = pictures.reduce((lowestY, { y }) => Math.min(lowestY, y), Infinity);
        const rise = groundY - wordsHeight - Math.min(...places.map(({ y }) => y));
        if (highestPicture < TRY_PICTURE_GAP_PX && !size.lowered && rise > 0) return layoutExperimentPath(view, { ...size, lowered: true, topRoom: size.topRoom + 1 + (TRY_PICTURE_GAP_PX - highestPicture) * room / rise });
        pictures = pictures.filter(({ y }) => y >= 0);
    }
    const openWords: [number, number][] = [];
    for (const [start, end] of targetLines) {
        let free = start;
        for (const { x: left, width, y, fromY, value } of posts) {
            const center = left + width / 2;
            if (y === null || center < start || center > end || Math.min(y, fromY) > targetY! || Math.max(y, fromY) < targetY! - TARGET_WORDS_PX) continue;
            const beside = (side: 'left' | 'right') => value?.side === side ? valueReach(value.text) : EXPERIMENT_PATH_METRICS.markRadius;
            openWords.push([free, center - beside('left')]);
            free = center + beside('right');
        }
        openWords.push([free, end]);
    }
    const isAtTarget = (picture: (typeof pictures)[number]) => targetY !== null && picture.y < targetY && picture.y + picture.height > targetY - TARGET_WORDS_PX;
    const besidePictures = () => pictures.filter(isAtTarget).reduce((targetWords, picture) => {
        const step = steps.find(({ id }) => id === picture.id);
        // Beside the picture they stand on its step or behind it, never across its edge.
        const clear = [[0, picture.x], [picture.x + picture.width, step ? step.x + step.width : size.width], [step ? step.x + step.width + depthX : size.width, size.width]] as const;
        return targetWords.flatMap(([start, end]) => clear.flatMap(([from, to]): [number, number][] => Math.max(start, from) < Math.min(end, to) ? [[Math.max(start, from), Math.min(end, to)]] : []));
    }, openWords);
    let targetWords = besidePictures();
    const { targetWidth } = size;
    // The words of a new target stand beside its line; those of any other need one free piece of it.
    if (targetWidth !== undefined && (earlier || !targetWords.some(([from, to]) => to - from >= targetWidth))) {
        pictures = pictures.filter((picture) => !isAtTarget(picture) && (!earlier || targetY === null || picture.y >= targetY + TARGET_WORDS_PX / 2 || picture.y + picture.height <= targetY - TARGET_WORDS_PX));
        targetWords = besidePictures();
    }
    return {
        groundY,
        steps,
        unmeasured,
        posts,
        open,
        pictures,
        targetY,
        targetLines,
        targetWords,
        targetReached: target !== null && view.reached,
        earlier,
        dense,
        outcomeLines: narrowWords ? 3 : 2,
        wordsHeight,
    };
}

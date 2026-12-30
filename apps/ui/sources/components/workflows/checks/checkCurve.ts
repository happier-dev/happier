import type { CheckSide } from './viewCheck';

type Point = Readonly<{ x: number; y: number }>;

/** The values a check's page shows: the numbers and their limit, with room around them for the limit's name. Counts never open below zero. */
export function readCurveRange(values: readonly number[], limit: number | undefined): Readonly<{ min: number; max: number }> {
    const all = limit === undefined ? values : [...values, limit];
    const low = Math.min(...all);
    const high = Math.max(...all);
    const room = (high - low) * 0.7 || Math.abs(high) || 1;
    return { min: low >= 0 ? Math.max(0, low - room) : low - room, max: high + room };
}

/** Where a date is written: the first period, then weekly dates of a month, never closer together than `apart` periods. */
export function readCurveMarks(starts: readonly number[], daily: boolean, apart: number): readonly number[] {
    const marks: number[] = [];
    starts.forEach((at, index) => {
        const weekly = !daily || new Date(at).getUTCDate() % 7 === 1 && new Date(at).getUTCDate() < 29;
        if (index === 0 || (weekly && index - marks.at(-1)! >= apart)) marks.push(index);
    });
    return marks;
}

/** The stretches of the line beyond its limit, each closed along the limit from where the line crosses it to where it comes back. */
export function readCurveBeyondLimit(points: readonly Point[], limitY: number, side: CheckSide): readonly string[] {
    const beyond = ({ y }: Point) => side === 'below' ? y > limitY : y < limitY;
    const crossing = (from: Point, to: Point) => from.x + (to.x - from.x) * (limitY - from.y) / (to.y - from.y);
    const paths: string[] = [];
    let run: Point[] = [];
    points.forEach((point, index) => {
        if (!beyond(point)) return;
        const before = points[index - 1];
        const after = points[index + 1];
        if (!before || !beyond(before)) run = [{ x: before ? crossing(before, point) : point.x, y: limitY }];
        run.push(point);
        if (after && beyond(after)) return;
        run.push({ x: after ? crossing(point, after) : point.x, y: limitY });
        paths.push(`M${run.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`);
    });
    return paths;
}

const CLEAR_PX = 4;

/** Where the limit's name stands: on its own side at the left, at the right, across the line, or wherever the curve leaves room. */
export function placeLimitMark(points: readonly Point[], plot: Readonly<{ width: number; top: number; bottom: number }>, limitY: number,
    word: Readonly<{ width: number; height: number }>, side: CheckSide): Readonly<{ x: number; y: number; right: boolean }> {
    const end = Math.max(0, plot.width - word.width);
    // The dotted line runs on from the last number.
    const line = [...points, { x: plot.width, y: points.at(-1)!.y }];
    const own = side === 'below';
    const top = (under: boolean) => under ? limitY + CLEAR_PX : limitY - CLEAR_PX - word.height;
    const free = (x: number, under: boolean) => {
        const y = top(under);
        if (y < plot.top || y + word.height > plot.bottom) return false;
        const [left, right] = [x - CLEAR_PX, x + word.width + CLEAR_PX];
        return line.every((to, index) => {
            const from = line[index - 1];
            if (!from || to.x < left || from.x > right) return true;
            const at = (edge: number) => to.x === from.x ? to.y : from.y + (to.y - from.y) * (Math.min(to.x, Math.max(from.x, edge)) - from.x) / (to.x - from.x);
            return Math.max(at(left), at(right)) < y - CLEAR_PX || Math.min(at(left), at(right)) > y + word.height + CLEAR_PX;
        });
    };
    for (const x of [0, end]) for (const under of [own, !own]) if (free(x, under)) return { x, y: top(under), right: x === end && x > 0 };
    for (const under of [own, !own]) for (let x = 8; x < end; x += 8) if (free(x, under)) return { x, y: top(under), right: false };
    return { x: 0, y: top(own), right: false };
}

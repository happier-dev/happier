type Point = readonly [number, number];
type Drawing = ReadonlyArray<ReadonlyArray<Point>>;

export function normalizeDesignBuildDrawing(drawing: Drawing): Drawing {
    return drawing.flatMap(stroke => {
        const points: Point[] = [];
        for (const [x, y] of stroke) {
            const point: Point = [Math.round(x * 10_000), Math.round(y * 10_000)];
            const previous = points.at(-1);
            if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) >= 20) {
                points.push(point);
            }
        }
        return points.length ? [points.map(([x, y]): Point => [x / 10_000, y / 10_000])] : [];
    });
}

import type {
    CapacityBarProps, HappierSeries, HappierSeriesPoint, IntervalTimelineInterval, MetricProps, RankedRowsProps,
    TickRibbonTick,
} from '@happier-dev/plugin-ui/components';
import { evaluateInputPredicate, readInputPath } from '@happier-dev/protocol/inputs';
import { PluginWidgetMetricUnitV1Schema } from '@happier-dev/protocol/widgets';

import type { HomeWidgetSubject, HomeWidgetTemplateData, HomeWidgetUnit } from '../../../../activity/adapters/ios/widgets/homeWidgetData';

import type { PluginUiActionProjection } from './projection';

type Binding = NonNullable<PluginUiActionProjection['widgetMetric']>;
type MetricAction = PluginUiActionProjection & { widgetMetric: Binding };
type Point = Readonly<{ t: number; v: HappierSeriesPoint['y'] }>;
type MetricFacts = Pick<HomeWidgetSubject, 'data' | 'window' | 'unit' | 'recency' | 'state' | 'sensitive' | 'priorPeriods'>;

export function listPluginWidgetMetricActions(actionsById: Readonly<Record<string, PluginUiActionProjection>>): MetricAction[] {
    return Object.values(actionsById).filter((action): action is MetricAction => action.widgetMetric !== undefined && action.available !== false);
}

function finite(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function epoch(value: unknown): number | null {
    return finite(value) ?? (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/u.test(value) ? finite(Date.parse(value)) : null);
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function rows(data: unknown): readonly unknown[] {
    return Array.isArray(data) ? data : [];
}

function saidState<const T extends string>(value: unknown, states: readonly T[], fallback: T): T {
    return states.find((state) => value === state) ?? fallback;
}

function point(time: unknown, value: unknown): Point | null {
    const t = epoch(time);
    return t === null ? null : { t, v: finite(value) };
}

function compactPoints(input: readonly unknown[], read: (item: unknown) => Point | null): Point[] {
    const points = new Map<number, Point>();
    for (const item of input) {
        const projected = read(item);
        if (projected) points.set(projected.t, projected);
    }
    return [...points.values()].sort((a, b) => a.t - b.t);
}

function chartPoints(data: unknown): Point[] {
    const read = (entry: unknown) => {
        const x: keyof HappierSeriesPoint = 'x';
        const y: keyof HappierSeriesPoint = 'y';
        return point(readInputPath(entry, x), readInputPath(entry, y));
    };
    return compactPoints(rows(data), read);
}

function figureValue(data: unknown): number | null {
    const valueKey: keyof MetricProps = 'value';
    const value = data !== null && typeof data === 'object' ? readInputPath(data, valueKey) : data;
    if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/u.test(value)) return finite(Number(value));
    return finite(value);
}

function projectSeries(data: unknown, binding: Binding): HomeWidgetTemplateData | null {
    const raw = binding.points;
    const pointsKey: keyof HappierSeries = 'points';
    const labelKey: keyof HappierSeries = 'label';
    const series = raw ? [{ label: '', points: compactPoints(rows(data), (entry) => {
        const value = readInputPath(entry, raw.valuePath);
        return point(
            readInputPath(entry, raw.timePath),
            value ?? (raw.fallbackValuePath === undefined ? null : readInputPath(entry, raw.fallbackValuePath)),
        );
    }) }] : rows(data).map((entry) => ({
        label: text(readInputPath(entry, labelKey)),
        points: chartPoints(readInputPath(entry, pointsKey)),
    }));
    if (binding.template === 'bars') {
        const buckets = series[0]?.points ?? [];
        return buckets.some(({ v }) => v !== null && v >= 0) ? { template: 'bars', buckets } : null;
    }
    const usable = series.filter(({ points }) => points.length >= 2 && points.some(({ v }) => v !== null));
    if (usable.length === 0) {
        const onlyReading = series.length === 1 ? series[0]?.points.find(({ v }) => v !== null) : undefined;
        return onlyReading ? { template: 'figure', value: onlyReading.v } : null;
    }
    if (usable.length > 1) return {
        template: 'line', shape: 'level',
        rows: usable.map(({ label, points }) => ({ label, points, value: points.at(-1)?.v ?? null })),
    };
    const points = usable[0]!.points;
    const hourlyWeek = points.length > 60 && points.length <= 168
        && points.every(({ t }, index) => index === 0 || t - points[index - 1]!.t === 3_600_000);
    return { template: 'line', shape: 'level', points, hourlyWeek };
}

function projectBody(
    binding: Binding, data: unknown, window: HomeWidgetSubject['window'], asOf: number,
    compare: { value: number; label: string } | undefined,
): HomeWidgetTemplateData | null {
    switch (binding.template) {
        case 'figure': {
            const value = figureValue(data);
            return value === null ? null : { template: binding.template, value, compare };
        }
        case 'line':
        case 'bars':
            return projectSeries(data, binding);
        case 'meter': {
            const valueKey: keyof CapacityBarProps = 'value';
            const capacityKey: keyof CapacityBarProps = 'capacity';
            const used = finite(readInputPath(data, valueKey));
            const limit = finite(readInputPath(data, capacityKey));
            return used === null || limit === null || window.start >= window.end ? null : {
                template: binding.template, meter: { used, limit, start: window.start, resetAt: window.end },
            };
        }
        case 'steps': {
            const startKey: keyof IntervalTimelineInterval = 'start';
            const endKey: keyof IntervalTimelineInterval = 'end';
            const labelKey: keyof IntervalTimelineInterval = 'label';
            const steps = rows(data).map((entry) => ({
                name: text(readInputPath(entry, labelKey)),
                state: saidState(readInputPath(entry, 'state'), ['done', 'running', 'waiting', 'failed', 'skipped', 'pending'], 'pending'),
                startedAt: epoch(readInputPath(entry, startKey)) ?? undefined,
                endedAt: epoch(readInputPath(entry, endKey)) ?? undefined,
            }));
            return steps.length === 0 ? null : { template: binding.template, steps };
        }
        case 'status': {
            const atKey: keyof TickRibbonTick = 'at';
            const history = rows(Array.isArray(data) ? data : readInputPath(data, 'ticks')).flatMap((entry) => {
                const t = epoch(readInputPath(entry, atKey));
                return t === null ? [] : [{ t, state: saidState(readInputPath(entry, 'state'), ['ok', 'failed', 'running', 'none'], 'none') }];
            });
            const status = saidState(readInputPath(data, 'state'), ['ok', 'running', 'waiting', 'failed', 'unknown'], 'unknown');
            return status === 'unknown' && history.length === 0 ? null : {
                template: binding.template, status, history, detail: text(readInputPath(data, 'detail')),
                since: epoch(readInputPath(data, 'since')) ?? asOf,
            };
        }
        case 'list': {
            const labelKey: keyof RankedRowsProps['rows'][number] = 'label';
            const all = rows(data);
            return all.length === 0 ? null : {
                template: binding.template, count: { exact: all.length }, rows: all.map((entry) => ({
                    title: text(readInputPath(entry, labelKey)),
                    state: saidState(readInputPath(entry, 'state'), ['ok', 'running', 'waiting', 'failed', 'unknown'], 'unknown'),
                    since: epoch(readInputPath(entry, 'since')) ?? asOf,
                })),
            };
        }
    }
}

function projectUnit(unit: NonNullable<Binding['unit']> | undefined): HomeWidgetUnit {
    if (unit?.kind === 'rate') {
        const abbreviations = { second: 's', minute: 'min', hour: 'h' } as const;
        return { kind: 'rate', per: abbreviations[unit.per] };
    }
    return unit ?? { kind: 'count' };
}

/** Adapts an admitted Action result to the single App Group snapshot producer. */
export function projectPluginWidgetMetric(input: {
    action: Pick<PluginUiActionProjection, 'widgetMetric'>;
    result: unknown;
    now: number;
    state?: Exclude<HomeWidgetSubject['state'], 'ok' | 'empty'>;
}): MetricFacts | null {
    const { result, now } = input;
    const binding = input.action.widgetMetric;
    if (!binding) return null;
    const read = (path: string | undefined) => path === undefined ? undefined : readInputPath(result, path);
    const unit = projectUnit(binding.unit ?? PluginWidgetMetricUnitV1Schema.safeParse(read(binding.unitPath)).data);
    const data = binding.dataWhen && !evaluateInputPredicate(binding.dataWhen, result) ? undefined : read(binding.dataPath);
    const start = epoch(read(binding.window?.startPath));
    const end = epoch(read(binding.window?.endPath));
    const recency = epoch(read(binding.asOfPath)) ?? now;
    const window = start !== null && end !== null && start < end
        ? { start, end, label: '' } : { start: recency, end: recency, label: '' };
    const reference = read(binding.comparePath);
    const compared = figureValue(reference);
    const compare = compared === null ? undefined : { value: compared, label: text(readInputPath(reference, 'label')) };
    const body = projectBody(binding, data, window, recency, compare);
    return {
        data: body ?? { template: 'figure', value: null },
        window, recency, unit,
        state: input.state ?? (body === null ? 'empty' : 'ok'),
        sensitive: unit.kind === 'currency' || binding.sensitive === true || read(binding.sensitivePath) === true,
        priorPeriods: rows(read(binding.priorPeriodsPath)).flatMap((value) => {
            const number = finite(value);
            return number === null ? [] : [number];
        }),
    };
}

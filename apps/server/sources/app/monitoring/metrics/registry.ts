import type { Metric } from "prom-client";
import { Counter, Histogram, Registry } from "prom-client";

export const register = new Registry();

export function getOrCreateMetric<TMetric extends Metric>(
    name: string,
    createMetric: () => TMetric,
): TMetric {
    const existing = register.getSingleMetric(name);
    if (existing) {
        return existing as TMetric;
    }
    return createMetric();
}

export type FastCounterHandle = Readonly<{
    inc: (value?: number) => void;
}>;

export type FastHistogramHandle = Readonly<{
    observe: (value: number) => void;
}>;

type PromCounterBucketEntry = {
    value: number;
    labels: Readonly<Record<string, string | number>>;
};

type PromCounterInternals = {
    enableExemplars?: boolean;
    labelNames?: readonly string[];
    sortedLabelNames?: readonly string[];
    hashMap?: Record<string, PromCounterBucketEntry | undefined>;
};

type PromHistogramBucketEntry = {
    labels: Readonly<Record<string, string | number>>;
    bucketValues: Record<string, number>;
    sum: number;
    count: number;
};

type PromHistogramInternals = {
    enableExemplars?: boolean;
    labelNames?: readonly string[];
    sortedLabelNames?: readonly string[];
    upperBounds?: readonly number[];
    bucketValues?: Readonly<Record<string, number>>;
    hashMap?: Record<string, PromHistogramBucketEntry | undefined>;
};

type HistogramBucketPlan = Readonly<{
    boundCount: number;
    b0: number;
    b1: number;
    b2: number;
    b3: number;
    bLast: number;
    k0: string;
    k1: string;
    k2: string;
    k3: string;
    bounds: readonly number[];
    boundKeys: readonly string[];
    useBinary: boolean;
}>;

const histogramBucketPlanCache = new WeakMap<object, HistogramBucketPlan>();

function getHistogramBucketPlan(histogram: object, upperBounds: readonly number[]): HistogramBucketPlan {
    let plan = histogramBucketPlanCache.get(histogram);
    if (plan !== undefined) return plan;
    const boundCount = upperBounds.length;
    const bounds = upperBounds.slice();
    const boundKeys = bounds.map(String);
    plan = {
        boundCount,
        b0: boundCount > 0 ? bounds[0]! : Number.NEGATIVE_INFINITY,
        b1: boundCount > 1 ? bounds[1]! : Number.NEGATIVE_INFINITY,
        b2: boundCount > 2 ? bounds[2]! : Number.NEGATIVE_INFINITY,
        b3: boundCount > 3 ? bounds[3]! : Number.NEGATIVE_INFINITY,
        bLast: boundCount > 0 ? bounds[boundCount - 1]! : Number.NEGATIVE_INFINITY,
        k0: boundCount > 0 ? boundKeys[0]! : "",
        k1: boundCount > 1 ? boundKeys[1]! : "",
        k2: boundCount > 2 ? boundKeys[2]! : "",
        k3: boundCount > 3 ? boundKeys[3]! : "",
        bounds,
        boundKeys,
        useBinary: boundCount > 16,
    };
    histogramBucketPlanCache.set(histogram, plan);
    return plan;
}

function incrementHistogramBucket(
    plan: HistogramBucketPlan,
    bucketValues: Record<string, number>,
    value: number,
): void {
    const boundCount = plan.boundCount;
    if (boundCount === 0 || value > plan.bLast) return;
    if (value <= plan.b0) {
        bucketValues[plan.k0]! += 1;
        return;
    }
    if (boundCount > 1 && value <= plan.b1) {
        bucketValues[plan.k1]! += 1;
        return;
    }
    if (boundCount > 2 && value <= plan.b2) {
        bucketValues[plan.k2]! += 1;
        return;
    }
    if (boundCount > 3 && value <= plan.b3) {
        bucketValues[plan.k3]! += 1;
        return;
    }
    const bounds = plan.bounds;
    const boundKeys = plan.boundKeys;
    if (!plan.useBinary) {
        for (let i = 4; i < boundCount; i += 1) {
            if (value <= bounds[i]!) {
                bucketValues[boundKeys[i]!]! += 1;
                return;
            }
        }
        return;
    }
    let lo = 4;
    let hi = boundCount - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (value <= bounds[mid]!) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    bucketValues[boundKeys[lo]!]! += 1;
}

function computePromLabelHash(
    sortedLabelNames: readonly string[],
    labels: Readonly<Record<string, string | number>>,
): string {
    if (sortedLabelNames.length === 0) return "";
    let hash = "";
    for (let i = 0; i < sortedLabelNames.length; i += 1) {
        const key = sortedLabelNames[i]!;
        const value = labels[key];
        if (value !== undefined) {
            hash += `${key}:${value},`;
        }
    }
    return hash;
}

class BoundFastCounter implements FastCounterHandle {
    private readonly raw: PromCounterInternals;
    private readonly hash: string;
    private readonly frozenLabels: Readonly<Record<string, string | number>>;
    private lastHashMap: Record<string, PromCounterBucketEntry | undefined> | null = null;
    private entry: PromCounterBucketEntry | null = null;

    constructor(
        raw: PromCounterInternals,
        hash: string,
        frozenLabels: Readonly<Record<string, string | number>>,
    ) {
        this.raw = raw;
        this.hash = hash;
        this.frozenLabels = frozenLabels;
    }

    inc(value?: number): void {
        let delta = 1;
        if (value !== undefined) {
            if (value !== null) {
                if (!Number.isFinite(value)) {
                    throw new TypeError(`Value is not a valid number: ${String(value)}`);
                }
                if (value < 0) {
                    throw new Error("It is not possible to decrease a counter");
                }
                delta = value;
            }
        }
        const hashMap = this.raw.hashMap!;
        let entry = this.entry;
        if (hashMap !== this.lastHashMap || entry === null) {
            let existing = hashMap[this.hash];
            if (existing === undefined) {
                existing = { value: 0, labels: this.frozenLabels };
                hashMap[this.hash] = existing;
            }
            entry = existing;
            this.entry = existing;
            this.lastHashMap = hashMap;
        }
        entry.value += delta;
    }
}

class BoundFastHistogram implements FastHistogramHandle {
    private readonly raw: PromHistogramInternals;
    private readonly hash: string;
    private readonly frozenLabels: Readonly<Record<string, string | number>>;
    private readonly plan: HistogramBucketPlan;
    private readonly templateBucketValues: Readonly<Record<string, number>>;
    private lastHashMap: Record<string, PromHistogramBucketEntry | undefined> | null = null;
    private entry: PromHistogramBucketEntry | null = null;
    private bucketValues: Record<string, number> | null = null;

    constructor(
        raw: PromHistogramInternals,
        hash: string,
        frozenLabels: Readonly<Record<string, string | number>>,
        plan: HistogramBucketPlan,
        templateBucketValues: Readonly<Record<string, number>>,
    ) {
        this.raw = raw;
        this.hash = hash;
        this.frozenLabels = frozenLabels;
        this.plan = plan;
        this.templateBucketValues = templateBucketValues;
    }

    observe(value: number): void {
        if (!Number.isFinite(value)) {
            throw new TypeError(`Value is not a valid number: ${String(value)}`);
        }
        const hashMap = this.raw.hashMap!;
        let entry = this.entry;
        let bucketValues = this.bucketValues;
        if (hashMap !== this.lastHashMap || entry === null || bucketValues === null) {
            let existing = hashMap[this.hash];
            if (existing === undefined) {
                existing = {
                    labels: this.frozenLabels,
                    bucketValues: { ...this.templateBucketValues },
                    sum: 0,
                    count: 0,
                };
                hashMap[this.hash] = existing;
            }
            entry = existing;
            bucketValues = existing.bucketValues;
            this.entry = existing;
            this.bucketValues = bucketValues;
            this.lastHashMap = hashMap;
        }
        entry.sum += value;
        entry.count += 1;
        incrementHistogramBucket(this.plan, bucketValues, value);
    }
}

/**
 * Binds a Counter label tuple once and updates prom-client's hashMap directly on hot paths,
 * avoiding per-increment validateLabel (labelNames.includes), hashObject string concatenation,
 * and { labelHash } object allocation. Resyncs automatically after register.resetMetrics() and
 * fails closed to prom-client's native .labels() handle if internals ever differ.
 */
export function bindFastCounterLabels<T extends string>(
    counter: Counter<T>,
    labels: Partial<Record<T, string | number>>,
): FastCounterHandle {
    const fallback = counter.labels(labels);
    const raw = counter as unknown as PromCounterInternals;
    const defaultCounterInc = (Counter.prototype as unknown as { incWithoutExemplar?: unknown }).incWithoutExemplar;
    if (
        raw.enableExemplars === true
        || (defaultCounterInc !== undefined && (counter as unknown as { inc?: unknown }).inc !== defaultCounterInc)
        || !Array.isArray(raw.labelNames)
        || !Array.isArray(raw.sortedLabelNames)
        || raw.hashMap === null
        || typeof raw.hashMap !== "object"
    ) {
        return fallback;
    }
    const frozenLabels = Object.freeze({ ...labels }) as Readonly<Record<string, string | number>>;
    const hash = computePromLabelHash(raw.sortedLabelNames, frozenLabels);
    return new BoundFastCounter(raw, hash, frozenLabels);
}

/**
 * Binds a Histogram label tuple once and updates prom-client's hashMap/bucketValues directly
 * on hot paths, avoiding per-observation validateLabel (labelNames.includes), hashObject string
 * concatenation, { labels, value } allocation, and hasOwnProperty lookup. Resyncs automatically
 * after register.resetMetrics() and fails closed to .labels() if internals ever differ.
 */
export function bindFastHistogramLabels<T extends string>(
    histogram: Histogram<T>,
    labels: Partial<Record<T, string | number>>,
): FastHistogramHandle {
    const fallback = histogram.labels(labels);
    const raw = histogram as unknown as PromHistogramInternals;
    const defaultHistogramObserve = (Histogram.prototype as unknown as { observeWithoutExemplar?: unknown }).observeWithoutExemplar;
    if (
        raw.enableExemplars === true
        || (defaultHistogramObserve !== undefined && (histogram as unknown as { observe?: unknown }).observe !== defaultHistogramObserve)
        || !Array.isArray(raw.labelNames)
        || !Array.isArray(raw.sortedLabelNames)
        || !Array.isArray(raw.upperBounds)
        || raw.bucketValues === null
        || typeof raw.bucketValues !== "object"
        || raw.hashMap === null
        || typeof raw.hashMap !== "object"
    ) {
        return fallback;
    }
    const frozenLabels = Object.freeze({ ...labels }) as Readonly<Record<string, string | number>>;
    const hash = computePromLabelHash(raw.sortedLabelNames, frozenLabels);
    const plan = getHistogramBucketPlan(histogram, raw.upperBounds);
    return new BoundFastHistogram(raw, hash, frozenLabels, plan, raw.bucketValues);
}

/**
 * Installs a zero-allocation observe(value) fast path directly on an unlabeled Histogram
 * instance while keeping histogram.observe spyable and 100% compatible with resetMetrics().
 */
export function optimizeZeroLabelHistogram<T extends string>(histogram: Histogram<T>): Histogram<T> {
    const raw = histogram as unknown as PromHistogramInternals;
    if (
        raw.enableExemplars === true
        || !Array.isArray(raw.labelNames)
        || raw.labelNames.length !== 0
        || !Array.isArray(raw.upperBounds)
        || raw.bucketValues === null
        || typeof raw.bucketValues !== "object"
        || raw.hashMap === null
        || typeof raw.hashMap !== "object"
    ) {
        return histogram;
    }
    const origObserve = histogram.observe.bind(histogram) as (...args: unknown[]) => void;
    const emptyLabels: Readonly<Record<string, string | number>> = Object.freeze({});
    const plan = getHistogramBucketPlan(histogram, raw.upperBounds);
    const templateBucketValues = raw.bucketValues;
    let lastHashMap: Record<string, PromHistogramBucketEntry | undefined> | null = null;
    let entry: PromHistogramBucketEntry | null = null;
    let bucketValues: Record<string, number> | null = null;

    (histogram as unknown as { observe: (...args: unknown[]) => void }).observe = function observeZeroLabelFast(
        first?: unknown,
        second?: unknown,
    ): void {
        if (typeof first !== "number" || second !== undefined) {
            origObserve(first, second);
            return;
        }
        if (!Number.isFinite(first)) {
            throw new TypeError(`Value is not a valid number: ${String(first)}`);
        }
        const hashMap = raw.hashMap!;
        if (hashMap !== lastHashMap || entry === null || bucketValues === null) {
            let existing = hashMap[""];
            if (existing === undefined) {
                existing = {
                    labels: emptyLabels,
                    bucketValues: { ...templateBucketValues },
                    sum: 0,
                    count: 0,
                };
                hashMap[""] = existing;
            }
            entry = existing;
            bucketValues = existing.bucketValues;
            lastHashMap = hashMap;
        }
        entry.sum += first;
        entry.count += 1;
        incrementHistogramBucket(plan, bucketValues, first);
    };
    return histogram;
}

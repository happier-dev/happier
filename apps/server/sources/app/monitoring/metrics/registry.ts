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
    let lastHashMap: Record<string, PromCounterBucketEntry | undefined> | null = null;
    let entry: PromCounterBucketEntry | null = null;

    return {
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
            const hashMap = raw.hashMap!;
            if (hashMap !== lastHashMap || entry === null) {
                let existing = hashMap[hash];
                if (existing === undefined) {
                    existing = { value: 0, labels: frozenLabels };
                    hashMap[hash] = existing;
                }
                entry = existing;
                lastHashMap = hashMap;
            }
            entry.value += delta;
        },
    };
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
    const upperBounds = raw.upperBounds;
    const boundCount = upperBounds.length;
    const bounds = Float64Array.from(upperBounds);
    const boundKeys = upperBounds.map(String);
    const b0 = boundCount > 0 ? bounds[0]! : 0;
    const bLast = boundCount > 0 ? bounds[boundCount - 1]! : 0;
    const k0 = boundCount > 0 ? boundKeys[0]! : "";
    const lastIdx = boundCount - 1;
    const templateBucketValues = raw.bucketValues;
    let lastHashMap: Record<string, PromHistogramBucketEntry | undefined> | null = null;
    let entry: PromHistogramBucketEntry | null = null;
    let bucketValues: Record<string, number> | null = null;

    return {
        observe(value: number): void {
            if (!Number.isFinite(value)) {
                throw new TypeError(`Value is not a valid number: ${String(value)}`);
            }
            const hashMap = raw.hashMap!;
            if (hashMap !== lastHashMap || entry === null || bucketValues === null) {
                let existing = hashMap[hash];
                if (existing === undefined) {
                    existing = {
                        labels: frozenLabels,
                        bucketValues: { ...templateBucketValues },
                        sum: 0,
                        count: 0,
                    };
                    hashMap[hash] = existing;
                }
                entry = existing;
                bucketValues = existing.bucketValues;
                lastHashMap = hashMap;
            }
            entry.sum += value;
            entry.count += 1;
            if (boundCount === 0 || value > bLast) return;
            if (value <= b0) {
                bucketValues[k0]! += 1;
                return;
            }
            let lo = 1;
            let hi = lastIdx;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (value <= bounds[mid]!) {
                    hi = mid;
                } else {
                    lo = mid + 1;
                }
            }
            bucketValues[boundKeys[lo]!]! += 1;
        },
    };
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
    const upperBounds = raw.upperBounds;
    const boundCount = upperBounds.length;
    const bounds = Float64Array.from(upperBounds);
    const boundKeys = upperBounds.map(String);
    const b0 = boundCount > 0 ? bounds[0]! : 0;
    const bLast = boundCount > 0 ? bounds[boundCount - 1]! : 0;
    const k0 = boundCount > 0 ? boundKeys[0]! : "";
    const lastIdx = boundCount - 1;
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
        if (boundCount === 0 || first > bLast) return;
        if (first <= b0) {
            bucketValues[k0]! += 1;
            return;
        }
        let lo = 1;
        let hi = lastIdx;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (first <= bounds[mid]!) {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        bucketValues[boundKeys[lo]!]! += 1;
    };
    return histogram;
}

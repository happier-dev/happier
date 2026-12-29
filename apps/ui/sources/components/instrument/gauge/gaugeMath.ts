import type { TokenUsageTone } from '@/components/sessions/usage/tokenUsageTone';

/**
 * Pure gauge math. Every function carries a `'worklet'` directive so the same
 * canonical logic runs inside Reanimated worklets (fill sweeps, threshold
 * reactions) and on the JS thread.
 */

export type UsageTone = 'ok' | 'warn' | 'danger';

export const CONTEXT_USAGE_WARN_THRESHOLD_PCT = 85;
export const CONTEXT_USAGE_DANGER_THRESHOLD_PCT = 95;

/** Attention thresholds that fire a one-shot haptic tick + pulse when crossed upward. */
export const GAUGE_HAPTIC_THRESHOLDS_PCT = [75, 90] as const;

export function clampUsedPct(pct: number): number {
    'worklet';
    if (Number.isNaN(pct)) return 0;
    if (pct <= 0) return 0;
    if (pct >= 100) return 100;
    return pct;
}

export function resolveUsageTone(usedPct: number): UsageTone {
    'worklet';
    if (usedPct >= CONTEXT_USAGE_DANGER_THRESHOLD_PCT) return 'danger';
    if (usedPct >= CONTEXT_USAGE_WARN_THRESHOLD_PCT) return 'warn';
    return 'ok';
}

/** Bridge to the canonical `TokenUsageTone` vocabulary used by `resolveTokenUsageToneColor`. */
export function usageToneToTokenUsageTone(tone: UsageTone): TokenUsageTone {
    'worklet';
    if (tone === 'danger') return 'critical';
    if (tone === 'warn') return 'warning';
    return 'neutral';
}

export type RingGeometry = Readonly<{ radius: number; circumference: number }>;

export function ringGeometry(size: number, strokeWidth: number): RingGeometry {
    'worklet';
    const radius = (size - strokeWidth) / 2;
    return { radius, circumference: 2 * Math.PI * radius };
}

/** SVG dash offset for a used percentage: 0% → full offset (empty), 100% → 0 (full sweep). */
export function sweepDashOffset(circumference: number, usedPct: number): number {
    'worklet';
    return circumference * (1 - clampUsedPct(usedPct) / 100);
}

/**
 * Returns the HIGHEST haptic threshold crossed by an upward move from
 * `prevPct` to `nextPct`, or null when none was crossed (or moving down).
 */
export function crossedHapticThreshold(prevPct: number, nextPct: number): number | null {
    'worklet';
    if (nextPct <= prevPct) return null;
    let crossed: number | null = null;
    for (const threshold of GAUGE_HAPTIC_THRESHOLDS_PCT) {
        if (prevPct < threshold && nextPct >= threshold) crossed = threshold;
    }
    return crossed;
}

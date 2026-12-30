function stepDecimals(step: number): number {
    const text = String(step);
    const dot = text.indexOf('.');
    return dot === -1 ? 0 : text.length - dot - 1;
}

function roundToGridPrecision(value: number, min: number, step: number): number {
    return Number(value.toFixed(Math.max(stepDecimals(min), stepDecimals(step))));
}

export function snapToStep(raw: number, min: number, max: number, step: number): number {
    if (raw <= min) return min;
    if (raw >= max) return max;
    const snapped = min + Math.round((raw - min) / step) * step;
    return Math.min(max, Math.max(min, roundToGridPrecision(snapped, min, step)));
}

export function stepSliderValue(current: number, min: number, max: number, step: number, steps: number): number {
    if (current !== max || steps >= 0) return current + steps * step;

    // The upper endpoint can sit after the last grid value, less than one step away.
    const lastGridIndex = Math.floor((max - min) / step);
    const lastGridValue = roundToGridPrecision(min + lastGridIndex * step, min, step);
    const endpointIndex = lastGridValue < max ? lastGridIndex + 1 : lastGridIndex;
    return roundToGridPrecision(min + (endpointIndex + steps) * step, min, step);
}

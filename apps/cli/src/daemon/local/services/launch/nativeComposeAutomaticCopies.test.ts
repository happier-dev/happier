import { describe, expect, it } from 'vitest';

import { createNativeComposeCopyDecision } from './nativeComposeAutomaticCopies';

const rule = { least: 1, most: 4, targetCpu: 60 };
const minutes = (n: number) => n * 60_000;

describe('Automatic Compose copies', () => {
    it('adds the full CPU demand at once and requires consecutive calm samples to shrink', () => {
        const sample = createNativeComposeCopyDecision(rule);
        expect(sample(0, 2, 95)).toBe(4);
        expect(sample(minutes(1), 4, 25)).toBe(4);
        expect(sample(minutes(5), 4, 30)).toBe(4);
        expect(sample(minutes(5.5), 4, 60)).toBe(4);
        for (const minute of [6, 7, 8, 9, 10]) expect(sample(minutes(minute), 4, 20)).toBe(4);
        expect(sample(minutes(11), 4, 10)).toBe(1);
    });

    it('starts the calm window again after samples were unavailable', () => {
        const sample = createNativeComposeCopyDecision(rule);
        expect(sample(0, 4, 10)).toBe(4);
        expect(sample(minutes(6), 4, 10)).toBe(4);
        for (const minute of [7, 8, 9, 10]) expect(sample(minutes(minute), 4, 10)).toBe(4);
        expect(sample(minutes(11), 4, 10)).toBe(1);
    });

    it('waits five minutes before retrying an unhealthy addition', () => {
        const sample = createNativeComposeCopyDecision(rule);
        expect(sample(minutes(4), 1, 120, minutes(1))).toBe(1);
        expect(sample(minutes(6), 1, 120, minutes(1))).toBe(2);
    });
});

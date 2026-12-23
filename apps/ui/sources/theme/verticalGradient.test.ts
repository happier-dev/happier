import { describe, expect, it } from 'vitest';
import { createVerticalGradient, normalizeVerticalGradientColors } from './verticalGradient';

describe('vertical gradient orientation', () => {
    it('keeps the lightest endpoint at the top and retains authored alpha', () => {
        const descending = ['#ffffff20', '#777777', 'rgba(0, 0, 0, 0.9)'] as const;
        expect(createVerticalGradient(descending)).toEqual({
            colors: ['rgba(0, 0, 0, 0.9)', '#777777', '#ffffff20'],
            start: { x: 0.5, y: 1 }, end: { x: 0.5, y: 0 },
        });
        const ascending = ['#000000', '#ffffff'] as const;
        expect(normalizeVerticalGradientColors(ascending)).toBe(ascending);
        const unresolved = ['var(--surface)', '#ffffff'] as const;
        expect(normalizeVerticalGradientColors(unresolved)).toBe(unresolved);
        const transparent = ['#ffffff', 'transparent'] as const;
        expect(normalizeVerticalGradientColors(transparent)).toBe(transparent);
    });
});

import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { resolveUsageCostModeLabel, usageCostBasisChipLabel, usageCostBasisLabel } from './resolveUsageCostModeLabel';

describe('resolveUsageCostModeLabel', () => {
    it('returns Auto when only auto mode is available', () => {
        expect(resolveUsageCostModeLabel({
            availableCostModes: ['auto'],
            mode: 'auto',
        })).toBe('Auto');
    });

    it('returns the translated label for the requested non-auto mode', () => {
        expect(resolveUsageCostModeLabel({
            availableCostModes: ['auto', 'reported', 'estimated'],
            mode: 'reported',
        })).toBe('Reported');

        expect(resolveUsageCostModeLabel({
            availableCostModes: ['auto', 'reported', 'estimated'],
            mode: 'estimated',
        })).toBe('Estimated');

        expect(resolveUsageCostModeLabel({
            availableCostModes: ['auto', 'reported', 'api_equivalent'],
            mode: 'api_equivalent',
        })).toBe(t('usage.board.page.factApiEquivalent'));
    });

    it('names the basis chip with one short sentence-case word the page selector does not already say (82 #5)', () => {
        for (const kind of ['api_equivalent', 'invoice', 'reported', 'estimated', 'unpriced', 'mixed']) {
            const chip = usageCostBasisChipLabel(kind, false);
            expect(chip.charAt(0)).toBe(chip.charAt(0).toUpperCase());
            expect(chip.length).toBeLessThanOrEqual(usageCostBasisLabel(kind, false).length);
        }
        expect(usageCostBasisChipLabel('mixed', false)).not.toBe(usageCostBasisLabel('mixed', false));
    });
});

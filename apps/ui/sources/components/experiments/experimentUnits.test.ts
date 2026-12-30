import { describe, expect, it } from 'vitest';

import { createExperimentNumberFormat } from './experimentUnits';

describe('the numbers of an experiment', () => {
    it.each(['s', 'sec', 'seconds', ' Seconds '])('writes %j short beside a figure and in full inside a sentence', (unit) => {
        const { format, formatBare, formatSpelled } = createExperimentNumberFormat(unit);
        expect([format(3.4), formatBare(3.4), formatSpelled(3.4), formatSpelled(1)]).toEqual(['3.4 s', '3.4', '3.4 seconds', '1 second']);
    });

    it('keeps a unit of the person’s own as it was written', () => {
        expect(createExperimentNumberFormat('of 100').formatSpelled(7)).toBe('7 of 100');
        expect(createExperimentNumberFormat('%').format(7)).toBe('7%');
        expect(createExperimentNumberFormat(undefined).format(7)).toBe('7');
    });
});

import { describe, expect, it } from 'vitest';

import { buildSimpleScheduleCron, parseSimpleSchedule } from './triggerSchedule';

describe('ordinal monthly cron', () => {
    it.each(['0 9 * * 1#1', '45 16 * * 5L'])('round-trips %s', expression => {
        const schedule = parseSimpleSchedule(expression);
        if (schedule === null) throw new Error('Expected an editable monthly schedule');
        expect(buildSimpleScheduleCron(schedule)).toBe(expression);
        expect(buildSimpleScheduleCron({ ...schedule, minute: 30 })).toBe(expression.replace(/^\d+/, '30'));
    });

    it.each(['0 9 1-7 * 1', '0 9 * * 1#1,5L', '0 9 * 6 1#1'])('leaves %s as a custom expression', expression => {
        expect(parseSimpleSchedule(expression)).toBeNull();
    });
});

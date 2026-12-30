import { describe, expect, it } from 'vitest';

import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { t } from '@/text';

import { describeUsageLimitHelpers } from './usageLimitHelpers';

describe('describeUsageLimitHelpers', () => {
    it('names the lead and its limited helpers apart from those who go on', () => {
        const line = describeUsageLimitHelpers(stayInChargeWorkSources({ limited: true }).projection, 'claude')!;
        expect(line).toBe(`${t('stayInCharge.standsStill', { names: 'Claude, Page, and Checkout', count: 3 })} ${
            t('stayInCharge.goesOnWith', { names: 'Email, Codes, and Tests', count: 3, agent: 'Codex' })}`);
    });

    it('says nothing in a chat without helpers', () => {
        const { projection } = stayInChargeWorkSources({ limited: false });
        expect(describeUsageLimitHelpers({ ...projection, sessions: [] }, 'claude')).toBeNull();
    });
});

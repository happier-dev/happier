import { describe, expect, it } from 'vitest';

import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';

import { observeUsageLimitWentOn, readUsageLimitInterruptions } from './usageLimitWentOn';

const limited = stayInChargeWorkSources({ limited: true }).projection;
const free = stayInChargeWorkSources({ limited: false }).projection;
const held = limited.sessions.filter(item => item.usageLimit);
const rows: readonly WorkWentOnRow[] = held.map((item, index) => ({
    key: item.key, title: item.title, agentId: item.agentId, line: '', changed: index === 0 ? 'done' : 'refused', wentOn: 'pending',
}));
const lead = { limited: false, interruptedAtMs: null, atWork: true };
const before = readUsageLimitInterruptions(limited, null);
const wentOn = (projection: typeof limited) => observeUsageLimitWentOn({ rows, projection, before, lead }).map(row => row.wentOn);

describe('observeUsageLimitWentOn', () => {
    it('does not call an accepted change going on while the limit still holds the helper', () => {
        expect(wentOn(limited)).toEqual(['pending', 'pending']);
    });

    it('sees a changed helper at work again, never one whose change was refused', () => {
        expect(wentOn(free)).toEqual(['seen', 'pending']);
    });

    it('says a helper did not go on when it ran into a limit again after the change', () => {
        const again = { ...limited, sessions: limited.sessions.map(item => item.usageLimit
            ? { ...item, usageLimit: { ...item.usageLimit, interruptedAtMs: item.usageLimit.interruptedAtMs + 1 } } : item) };
        expect(wentOn(again)).toEqual(['not_seen', 'pending']);
    });
});

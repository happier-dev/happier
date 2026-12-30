import { describe, expect, it } from 'vitest';

import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';

import { observeUsageLimitWentOn, readUsageLimitStandstill } from './usageLimitWentOn';

const limited = stayInChargeWorkSources({ limited: true }).projection;
const free = stayInChargeWorkSources({ limited: false }).projection;
const held = limited.sessions.filter(item => item.usageLimit);
const rows: readonly WorkWentOnRow[] = held.map((item, index) => ({
    key: item.key, title: item.title, agentId: item.agentId, line: '', changed: index === 0 ? 'done' : 'refused', wentOn: 'pending',
}));
const lead = { limited: false, interruptedAtMs: null };
const turns = (turn: string) => new Map(held.map(item => [item.key, turn]));
const before = readUsageLimitStandstill(limited, null, turns('interrupted'));
const wentOn = (projection: typeof limited, turn = 'continued') => observeUsageLimitWentOn({ rows, projection, turns: turns(turn), before, lead }).map(row => row.wentOn);

describe('observeUsageLimitWentOn', () => {
    it('does not call an accepted change going on while the limit still holds the helper', () => {
        expect(wentOn(limited)).toEqual(['pending', 'pending']);
    });

    it('sees a changed helper at work again, never one whose change was refused', () => {
        expect(wentOn(free)).toEqual(['seen', 'pending']);
    });

    it('does not take a working status without a new turn for going on', () => {
        expect(wentOn(free, 'interrupted')).toEqual(['pending', 'pending']);
    });

    it('says a helper did not go on when it ran into a limit again after the change', () => {
        const again = { ...limited, sessions: limited.sessions.map(item => item.usageLimit
            ? { ...item, usageLimit: { ...item.usageLimit, interruptedAtMs: item.usageLimit.interruptedAtMs + 1 } } : item) };
        expect(wentOn(again)).toEqual(['not_seen', 'pending']);
    });

    it('never leaves "Not yet" beside what was seen, for the lead and for each helper', () => {
        const notYet: readonly WorkWentOnRow[] = ['lead', held[0]!.key].map(key => ({ key, title: key, agentId: null, line: 'Not yet', changed: 'done', wentOn: 'pending' }));
        const lines = (projection: typeof limited) => observeUsageLimitWentOn({ rows: notYet, projection, turns: new Map([...turns('continued'), ['lead', 'continued']]), before, lead })
            .map(row => row.line);
        expect(lines(free)).not.toContain('Not yet');
        const again = { ...limited, sessions: limited.sessions.map(item => item.usageLimit
            ? { ...item, usageLimit: { ...item.usageLimit, interruptedAtMs: item.usageLimit.interruptedAtMs + 1 } } : item) };
        expect(lines(again)[1]).toBe(again.sessions.find(item => item.key === held[0]!.key)!.status.word);
    });
});

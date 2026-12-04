import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { formatTokenCount } from '@/utils/format/usageNumbers';

import { usageAgentTitle } from '../usageLabels';
import { buildUsageRecapHeadline } from './buildUsageRecapHeadline';

// Lab urecap-M/Mp (USAGE-LAB-FIDELITY-1202, "urecap monthly" MISSING): the recap leads with one sentence of the period's
// measured facts. PLAN §4.7 `urecap`: no fabricated PR, streak or ranking history.
describe('buildUsageRecapHeadline', () => {
    const base = { period: 'Last 30 days', tokens: 712_000_000, mergedPrCount: 27, streakDays: 23,
        agents: [{ agentId: 'claude', tokens: 441_440_000 }, { agentId: 'codex', tokens: 270_560_000 }] };

    it('says the period, its tokens, the leading Agent share, merged PRs and the streak in one sentence', () => {
        const headline = buildUsageRecapHeadline(base)!;
        expect(headline.startsWith('Last 30 days')).toBe(true);
        expect(headline).toContain(t('usage.board.recap.tokensValue', { value: formatTokenCount(712_000_000) }));
        expect(headline).toContain(t('usage.board.recap.headlineLeadAgent', { share: '62%', agent: usageAgentTitle('claude') }));
        expect(headline).toContain(t('usage.board.recap.headlineMerged', { count: 27 }));
        expect(headline).toContain(t('usage.board.recap.headlineStreak', { count: 23 }));
    });

    it('reads a lower-bound streak as a clause of the Recap sentence', () => {
        expect(buildUsageRecapHeadline({ ...base, streakLowerBound: true })).toContain('a streak of at least 23 days');
    });

    it('leaves out every fact the read did not produce instead of inventing it', () => {
        const headline = buildUsageRecapHeadline({ ...base, mergedPrCount: null, streakDays: 1,
            agents: [{ agentId: 'codex', tokens: 712_000_000 }] })!;
        expect(headline).toContain(t('usage.board.recap.tokensValue', { value: formatTokenCount(712_000_000) }));
        // One Agent did all of it: no share clause; no PR read: no PR clause; one day is not a streak.
        expect(headline).not.toContain(usageAgentTitle('codex'));
        expect(headline).not.toMatch(/\bPRs?\b/);
        expect(headline).not.toContain(t('usage.board.recap.headlineStreak', { count: 1 }));
    });

    it('reads the streak with the article its number is spoken with', () => {
        expect(buildUsageRecapHeadline({ ...base, streakDays: 11 })).toContain('an 11-day streak');
        expect(buildUsageRecapHeadline({ ...base, streakDays: 8 })).toContain('an 8-day streak');
        expect(buildUsageRecapHeadline({ ...base, streakDays: 23 })).toContain('a 23-day streak');
        expect(buildUsageRecapHeadline({ ...base, streakDays: 110 })).toContain('a 110-day streak');
    });

    it('has no sentence when nothing was measured', () => {
        expect(buildUsageRecapHeadline({ period: 'Last 7 days', tokens: null, agents: [], mergedPrCount: null, streakDays: null })).toBeNull();
        expect(buildUsageRecapHeadline({ period: 'Last 7 days', tokens: 0, agents: [], mergedPrCount: 0, streakDays: 0 })).toBeNull();
    });
});

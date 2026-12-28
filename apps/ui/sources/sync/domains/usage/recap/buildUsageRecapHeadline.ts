import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { isUnattributedUsageAgentId } from '@happier-dev/protocol/usage/usageFormatting';
import { formatHappierDataShare } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';
import { formatTokenCount } from '@/utils/format/usageNumbers';
import { joinList } from '@/utils/text/joinList';

import { usageAgentTitle } from '../usageLabels';
import { qualifyUsageRecapTotal } from './buildUsageRecapCardModels';

export type UsageRecapHeadlineFacts = Readonly<{
    /** The shown period in the page's own words ("Last 30 days", "1–30 Sep"). */
    period: string;
    /** The period's measured tokens; null when they were not measured. */
    tokens: number | null;
    tokensQualifier?: string;
    /** Measured tokens per Agent in the same period. */
    agents: readonly Readonly<{ agentId: string; label?: string; tokens: number | null }>[];
    /** Merged PRs linked by exact evidence; null when the PR reads did not answer. */
    mergedPrCount: number | null;
    /** Consecutive days with recorded usage up to the period's end. */
    streakDays: number | null;
    streakLowerBound?: boolean;
}>;

/**
 * The Recap's one-sentence lead (lab urecap-M "September was your biggest month: 27 merged PRs, …"): the period, then
 * only the facts this read produced, in the reader's list form. A fact that was not measured is left out, never
 * estimated, and there is no ranking against months the read did not cover. Null when nothing was measured.
 */
export function buildUsageRecapHeadline(facts: UsageRecapHeadlineFacts): string | null {
    const clauses: string[] = [];
    if (facts.tokens !== null && facts.tokens > 0) {
        clauses.push(t('usage.board.recap.tokensValue', { value: qualifyUsageRecapTotal(formatTokenCount(facts.tokens), facts.tokensQualifier) }));
        // The leading Agent's share says something only when more than one Agent did measured work.
        const measured = facts.agents.flatMap(agent =>
            !isUnattributedUsageAgentId(agent.agentId) && agent.tokens !== null && agent.tokens > 0 ? [{ ...agent, tokens: agent.tokens }] : []);
        const lead = measured.reduce<(typeof measured)[number] | null>((best, agent) => best === null || agent.tokens > best.tokens ? agent : best, null);
        if (measured.length > 1 && lead !== null && lead.tokens < facts.tokens) {
            clauses.push(t('usage.board.recap.headlineLeadAgent', {
                share: formatHappierDataShare(lead.tokens / facts.tokens, getAppFormattingLocale()),
                agent: usageAgentTitle(lead.agentId, lead.label),
            }));
        }
    }
    if (facts.mergedPrCount !== null && facts.mergedPrCount > 0) {
        clauses.push(t('usage.board.recap.headlineMerged', { count: facts.mergedPrCount }));
    }
    // A single day is not a streak worth a clause; the streak highlight still shows it.
    if (facts.streakDays !== null && facts.streakDays > 1) {
        clauses.push(t(facts.streakLowerBound
            ? 'usage.board.recap.headlineBoundedStreak'
            : 'usage.board.recap.headlineStreak', { count: facts.streakDays })
            // "7-day" never breaks between its number and its unit on a phone (FO-DESIGN-GOV U-2).
            .replace(/(\d)([ -])/g, (_match, digit: string, gap: string) => `${digit}${gap === '-' ? '\u2011' : '\u00a0'}`));
    }
    return clauses.length === 0 ? null : t('usage.board.recap.headline', { period: facts.period, facts: joinList(clauses) });
}

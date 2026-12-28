import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { compareUsageMeasurementsDescending } from '@happier-dev/protocol/usage/usageAggregation';
import { formatUsageDurationCompact, formatUsageUtcOffset, isUnattributedUsageAgentId } from '@happier-dev/protocol/usage/usageFormatting';
import { formatUsageClockLabel } from '@/sync/api/account/formatUsageRhythmLabel';
import type { UsageRecapComposed } from '@happier-dev/protocol/usage/usageRecap';
import { formatHappierDataShare } from '@happier-dev/plugin-ui/presentation';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { t } from '@/text';
import type { UsageCacheSavingsViewModel } from '@/sync/api/account/usageAnalytics';
import { formatTokenCount, formatTokenCountLong } from '@/utils/format/usageNumbers';

import {
    buildUsageRecapCardModels,
    qualifyUsageRecapTotal,
    readUsageRecapTotals,
    type UsageRecapCardId,
    type UsageRecapCardModel,
    type UsageRecapCardVisualModel,
} from './buildUsageRecapCardModels';
import { usageAgentTitle } from '../usageLabels';

/**
 * Story-mode slide models. Reuses the canonical recap card models
 * (`buildUsageRecapCardModels`) for the four classic cards and appends the
 * cache-savings slide when measured. The private recap composition supplies
 * additional witnessed facts for the same shown query.
 *
 * A slide reads as one line of thought: its figure or name at display size, then one written sentence that
 * continues it, then (only where the Recap has one) a small line of evidence.
 */

export type RecapStorySlideId = UsageRecapCardId | 'cache' | 'agentMix' | 'work' | 'night' | 'parallel' | 'coach';

export type RecapStorySlideVisual =
    | Extract<UsageRecapCardVisualModel, { kind: 'activityMatrix' | 'rankBars' }>
    /** A measured part of a measured whole. */
    | Readonly<{ kind: 'share'; ratio: number }>
    /** One mark per counted thing. */
    | Readonly<{ kind: 'count'; count: number }>;

export type RecapStorySlide = Readonly<{
    id: RecapStorySlideId;
    label: string;
    /** The figure or the name, alone: its unit belongs to the sentence. */
    value: string;
    /** A lower bound's word ("at least"), set small with the display-size value. */
    qualifier?: string;
    sentence: string;
    note?: string;
    visual: RecapStorySlideVisual | null;
}>;

/** The Agents "tokens across …" names before the rest fold into a count. */
const SENTENCE_AGENT_LIMIT = 4;

function countSlide(id: RecapStorySlideId, label: string, count: number, sentence: string, note = ''): RecapStorySlide {
    return { id, label, value: formatTokenCountLong(count), sentence, ...(note ? { note } : {}), visual: null };
}

function measuredAgentTitles(recap: UsageRecapComposed | undefined): string[] {
    return [...recap?.facts.agentMix ?? []]
        .filter(row => !isUnattributedUsageAgentId(row.agentId) && row.tokens !== null && row.tokens > 0)
        .sort((left, right) => compareUsageMeasurementsDescending(left.tokens, right.tokens))
        .map(row => usageAgentTitle(row.agentId!));
}

function appendComposedSlides(slides: RecapStorySlide[], recap: UsageRecapComposed): void {
    const { agentMix, work, night, parallel, coach } = recap.facts;
    // A row without an id has its name withheld; only a recorded "unknown" id names no Agent.
    const agentCount = agentMix?.filter(row => row.tokens !== null && row.tokens > 0
        && !(row.agentId && isUnattributedUsageAgentId(row.agentId))).length ?? 0;
    if (agentCount > 0) {
        slides.push(countSlide('agentMix', t('usage.board.recap.field_agentMix'), agentCount,
            t('usage.board.recap.story.agents', { count: agentCount })));
    }
    if (work && work.linkedOutcomes > 0) {
        slides.push({ ...countSlide('work', t('usage.board.recap.field_work'), work.linkedOutcomes,
            t('usage.board.recap.story.work', { count: work.linkedOutcomes })), visual: { kind: 'count', count: work.linkedOutcomes } });
    }
    if (night && (night.observedBusyMs !== null || night.recordedActivityCount !== null)) {
        const window = t('usage.board.howYouWork.nightWindow', { start: formatUsageClockLabel(night.startHour),
            end: formatUsageClockLabel(night.endHour), offset: formatUsageUtcOffset(recap.period.timeZoneOffsetMinutes) });
        slides.push({ id: 'night', label: t('usage.board.recap.field_night'), visual: null,
            ...(night.recordedActivityCount !== null
                ? { value: formatTokenCountLong(night.recordedActivityCount), sentence: t('usage.board.recap.story.nightEvents', { window }) }
                : { value: formatUsageDurationCompact(night.observedBusyMs!, getAppFormattingLocale()),
                    sentence: t('usage.board.howYouWork.nightBusySub', { window }) }) });
    }
    if (parallel && parallel.maximumConcurrency > 0) {
        const coverage = recap.coverage.intervals;
        slides.push(countSlide('parallel', t('usage.board.howYouWork.peakParallel'), parallel.maximumConcurrency,
            t('usage.board.recap.story.parallel', { count: parallel.maximumConcurrency }),
            coverage?.status === 'partial' || coverage?.detailStatus === 'partial' ? t('usage.board.coach.coverage_partial') : ''));
    }
    if (coach) {
        const coverage = recap.coverage.coach;
        slides.push(countSlide('coach', t('usage.board.recap.field_coach'), coach.findings.length,
            t('usage.board.recap.story.coach', { count: coach.findings.length }),
            coverage?.currentness === 'stale' ? t('usage.board.coach.staleEvidence')
                : coverage?.findings.includes('partial') ? t('usage.board.coach.coverage_partial') : ''));
    }
}

function usageSlide(card: UsageRecapCardModel, input: BuildRecapStorySlidesInput): RecapStorySlide {
    const dollars = input.shareFields?.dollars !== false;
    const base = { id: card.id, label: card.label, value: card.value, visual: null, ...(card.qualifier ? { qualifier: card.qualifier } : {}) };
    if (input.filters.metric === 'cost' && dollars) {
        const totals = readUsageRecapTotals(input.viewModel);
        return { ...base, sentence: t('usage.board.recap.story.costFor', {
            tokens: qualifyUsageRecapTotal(formatTokenCount(totals.tokens), totals.tokensQualifier) }) };
    }
    const agents = input.shareFields?.names === false ? [] : measuredAgentTitles(input.recap);
    return { ...base,
        sentence: agents.length > 0 ? t('usage.board.recap.story.tokensAcross', { agents: formatAgentNameListFolded(agents, SENTENCE_AGENT_LIMIT) }) : t('usage.board.recap.story.tokens'),
        ...(dollars ? { note: card.subtitle } : {}) };
}

function streakSlide(card: UsageRecapCardModel): RecapStorySlide {
    const days = card.numericValue ?? null;
    const visual = card.visual?.kind === 'activityMatrix' ? card.visual : null;
    // With no witnessed streak the card's own line says so, and there is no count to continue.
    if (days === null) return { id: card.id, label: card.label, value: card.value, sentence: card.subtitle, visual };
    return { id: card.id, label: card.label, value: formatTokenCountLong(days), ...(card.qualifier ? { qualifier: card.qualifier } : {}),
        sentence: t('usage.board.recap.story.streak', { count: days }), note: card.subtitle, visual };
}

function modelSlide(card: UsageRecapCardModel): RecapStorySlide {
    const ratio = card.visual?.kind === 'progress' ? card.visual.ratio : null;
    if (card.value === t('usage.board.page.unattributed')) return { id: card.id, label: card.label, value: card.value, sentence: card.subtitle, visual: null };
    return { id: card.id, label: card.label, value: card.value, note: card.subtitle,
        sentence: ratio === null ? t('usage.board.recap.story.model')
            : t('usage.board.recap.story.modelShare', { share: formatHappierDataShare(ratio, getAppFormattingLocale()) }),
        visual: ratio === null ? null : { kind: 'share', ratio } };
}

function rhythmSlide(card: UsageRecapCardModel): RecapStorySlide {
    const visual = card.visual?.kind === 'rankBars' && card.visual.rows.length > 0 ? card.visual : null;
    return { id: card.id, label: card.label, value: card.value, sentence: visual ? t('usage.board.recap.story.rhythm') : card.subtitle, visual };
}

type BuildRecapStorySlidesInput = Parameters<typeof buildUsageRecapCardModels>[0] & Readonly<{
    cacheSavings: UsageCacheSavingsViewModel | null;
    recap?: UsageRecapComposed;
}>;

export function buildRecapStorySlides(input: BuildRecapStorySlidesInput): RecapStorySlide[] {
    const cards = buildUsageRecapCardModels(input);
    if (cards.length === 0) {
        return [];
    }

    const byId = new Map(cards.map((card) => [card.id, card]));
    const slides: RecapStorySlide[] = [];

    const usage = byId.get('usage');
    if (usage) slides.push(usageSlide(usage, input));
    const streak = byId.get('streak');
    if (streak) slides.push(streakSlide(streak));
    const model = byId.get('model');
    if (model) slides.push(modelSlide(model));
    if (input.cacheSavings && input.cacheSavings.cachedReadTokens !== null && input.cacheSavings.cachedReadTokens > 0) {
        slides.push({
            id: 'cache',
            label: t('usage.cacheSavings'),
            value: formatTokenCount(input.cacheSavings.cachedReadTokens),
            sentence: t('usage.board.recap.story.cache'),
            visual: null,
        });
    }
    const rhythm = byId.get('rhythm');
    if (rhythm) slides.push(rhythmSlide(rhythm));
    if (input.recap) appendComposedSlides(slides, input.recap);

    return slides;
}

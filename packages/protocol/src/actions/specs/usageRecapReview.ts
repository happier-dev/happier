import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { UsageRelativePeriodSchema } from '../../inputs/usageQuery.js';
import { USAGE_RECAP_FIELDS, USAGE_RECAP_SOURCE_SELECTIONS, UsageRecapDeliveryInputSchema, type UsageRecapField } from '../../usage/usageRecap.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { reviewLine } from './usageReviewLine.js';

const FACTS = USAGE_RECAP_FIELDS.filter((field): field is Exclude<UsageRecapField, 'names' | 'dollars'> => field !== 'names' && field !== 'dollars');
const FACT_LABELS = { tokens: 'Tokens', activeDays: 'Active days', streak: 'Streak', modelMix: 'Model mix', agentMix: 'Agent mix', cache: 'Cache',
  rhythm: 'Rhythm', parallel: 'Agent hours and parallel work', night: 'Night shift', work: 'Linked work', coach: 'Coach findings',
  highlights: 'Highlights' } satisfies Record<(typeof FACTS)[number], string>;

const recapReviewSchema = lazyZodSchema(() => z.strictObject({
  outcome: z.enum(['copy', 'save', 'share']),
  period: z.enum([...UsageRelativePeriodSchema.options, 'dates', 'profile']), fromAtMs: z.optional(z.number()), untilAtMs: z.optional(z.number()),
  shows: z.array(z.enum(FACTS)), costs: z.enum(['shown', 'hidden']), names: z.enum(['none', 'agents', 'models', 'agents_and_models']),
  usage: z.enum([...USAGE_RECAP_SOURCE_SELECTIONS, 'public_profile']), limited: z.optional(z.literal('filters')),
}));

/** Read from the admitted request the delivery itself uses, never from settings or a second Usage read. */
function projectRecapReview(raw: unknown): z.infer<typeof recapReviewSchema> {
  const request = UsageRecapDeliveryInputSchema.parse(raw);
  const selected = new Set<UsageRecapField>(request.selectedFields);
  // The image names Agents wherever it shows their mix, and models only when names are selected.
  const agents = selected.has('agentMix'); const models = selected.has('modelMix') && selected.has('names');
  const common = { outcome: request.intent, shows: FACTS.filter(field => selected.has(field)),
    costs: selected.has('dollars') ? 'shown' as const : 'hidden' as const,
    names: agents && models ? 'agents_and_models' as const : agents ? 'agents' as const : models ? 'models' as const : 'none' as const };
  if ('source' in request) return { ...common, period: 'profile', usage: 'public_profile' };
  const { period, agents: agentIds, machines, projects, session, modelIds, workspaceIds, backendModes } = request.query;
  return { ...common, usage: request.sourceSelection,
    period: period.relative ?? (period.startMs === undefined && period.endMs === undefined ? 'all' : 'dates'),
    ...(period.startMs === undefined ? {} : { fromAtMs: period.startMs }), ...(period.endMs === undefined ? {} : { untilAtMs: period.endMs }),
    ...([agentIds, machines, projects, session ?? [], modelIds, workspaceIds, backendModes].some(filter => filter.length > 0) ? { limited: 'filters' as const } : {}) };
}

export const usageRecapReview: NonNullable<PreNormalizedActionSpec['approvalPresentation']> = {
  inputSchema: recapReviewSchema, projectInput: projectRecapReview, retainInputOnSettlement: true,
  inputHints: { fields: [
    reviewLine('outcome', 'Image',
      ['copy', 'Copied to the clipboard of the device you approve on. It isn’t sent anywhere.', 'approvals.usageReview.recapCopies'],
      ['save', 'Saved as a file on the device you approve on. A phone asks where first.', 'approvals.usageReview.recapSaves'],
      ['share', 'Opens the share options of the device you approve on. The request doesn’t say who gets it; you choose there. Without share options, the image is downloaded.',
        'approvals.usageReview.recapShares']),
    reviewLine('period', 'Period', ['today', 'Today', 'usage.today'], ['7days', 'Last 7 days', 'usage.last7Days'], ['30days', 'Last 30 days', 'usage.last30Days'],
      ['90days', 'Last 90 days', 'usage.last90Days'], ['year', 'Last year', 'usage.lastYear'], ['all', 'All time', 'usage.allTime'],
      ['dates', 'The dates below', 'approvals.usageReview.recapDates'],
      ['profile', 'Not stated in the request. The image uses the period of your public profile.', 'approvals.usageReview.recapPeriodUnknown']),
    { path: 'fromAtMs', title: 'From', widget: 'number' },
    { path: 'untilAtMs', title: 'Until', widget: 'number' },
    reviewLine('costs', 'Costs', ['shown', 'Shown on the image', 'approvals.usageReview.recapCostsShown'], ['hidden', 'Not shown', 'approvals.usageReview.recapCostsHidden']),
    reviewLine('names', 'Names', ['none', 'None. Projects, people and accounts are never named.', 'approvals.usageReview.recapNamesNone'],
      ['agents', 'Agents. Projects, people and accounts are never named.', 'approvals.usageReview.recapNamesAgents'],
      ['models', 'AI models. Projects, people and accounts are never named.', 'approvals.usageReview.recapNamesModels'],
      ['agents_and_models', 'Agents and AI models. Projects, people and accounts are never named.', 'approvals.usageReview.recapNamesBoth']),
    { path: 'shows', title: 'Also shows', widget: 'multiselect',
      options: FACTS.map(value => ({ value, label: FACT_LABELS[value], labelKey: `usage.board.recap.field_${value}` })) },
    reviewLine('usage', 'Usage', ['whole_usage', 'Whole usage', 'usage.board.recap.source_whole_usage'], ['happier_only', 'Happier only', 'usage.board.recap.source_happier_only'],
      ['public_profile', 'What your public profile shows', 'approvals.usageReview.recapPublicUsage']),
    reviewLine('limited', 'Limited to', ['filters', 'Only part of your usage. The request filters it, and the image doesn’t say so.', 'approvals.usageReview.recapLimited']),
  ] },
};

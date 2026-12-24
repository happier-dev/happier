import * as React from 'react';
import type { UsageAccountingMetric } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageBuiltinWidgetIdV1, WidgetInstanceV1 } from '@happier-dev/protocol/widgets';

import type { WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import type { UsageRouteAllowance } from '../usageRouteParams';

import { USAGE_CALENDAR_ART_STYLES } from './usageRhythmStyle';

/**
 * What a Usage card's caption (the quiet line its frame shows by the title, under it on a phone) has to say, declared
 * once per widget, so the frame holds that line from the first paint only for a card that will fill it:
 * - `own`: the body always names what it shows in its own words ("Longest streak 6 days · active day = recorded usage").
 * - `scope`: it names only its own period or measure (`useUsageCardCaptionFacts`); a card that follows the page has
 *   nothing to say there, because the page's period chip and lens say it once.
 * - `none`: it never names anything.
 * A Style that draws a different body declares its own kind. Words only some facts carry (a basis, "so far") are not
 * declared: they land with the facts.
 */
export type UsageWidgetCaptionKind = 'own' | 'scope' | 'none';
type UsageWidgetCaptionDeclaration = UsageWidgetCaptionKind
  | Readonly<{ kind: UsageWidgetCaptionKind; styles: Readonly<Record<string, UsageWidgetCaptionKind>> }>;

const USAGE_WIDGET_CAPTION: Readonly<Record<UsageBuiltinWidgetIdV1, UsageWidgetCaptionDeclaration>> = {
  usage_daily: 'scope',
  usage_period_summary: 'scope',
  usage_cost_facts: 'scope',
  usage_flow: 'own',
  usage_efficiency: 'scope',
  usage_breakdowns: { kind: 'scope', styles: { crew: 'own' } },
  usage_capacity: 'own',
  usage_projections: 'own',
  usage_resets: 'own',
  usage_plan_fit: 'own',
  usage_project_ledger: { kind: 'own', styles: { workFlow: 'scope' } },
  usage_session_value: 'own',
  usage_outcomes: { kind: 'scope', styles: { shipped: 'own' } },
  usage_coach: 'own',
  usage_rhythm: { kind: 'own', styles: Object.fromEntries(USAGE_CALENDAR_ART_STYLES.map(style => [style, 'scope' as const])) },
  usage_parallel: 'own',
  // Its Tide Style names the encoding ("Input steering") in its own words.
  usage_human_loop: { kind: 'scope', styles: { tide: 'own' } },
  usage_night_shift: 'scope',
  usage_recap: 'own',
  usage_footprint: 'scope',
  usage_sources: 'none',
  usage_source_coverage: 'scope',
  usage_unpriced: 'scope',
  usage_score: 'own',
  usage_orbit: 'scope',
  usage_constellation: 'own',
  usage_planet: 'own',
  usage_run_length: 'own',
  usage_machines: 'scope',
  usage_projects: 'scope',
  usage_atmosphere: 'scope',
};

export function readUsageWidgetCaptionKind(id: UsageBuiltinWidgetIdV1, style: string | undefined): UsageWidgetCaptionKind {
  const declared = USAGE_WIDGET_CAPTION[id];
  if (typeof declared === 'string') return declared;
  return (style !== undefined && Object.hasOwn(declared.styles, style) ? declared.styles[style] : undefined) ?? declared.kind;
}

/** Whether the card's caption line has words before its facts arrive: its own, or a scope the page does not say. */
export function isUsageWidgetCaptionNamed(kind: UsageWidgetCaptionKind, scopeSaidByPage: boolean): boolean {
  return kind === 'own' || (kind === 'scope' && !scopeSaidByPage);
}

/**
 * The facts the Usage page already says once: the filter bar's period chip and Tokens | Cost lens, and, when the view
 * holds a card that leads with money, that card's basis chip. Mounted by the Usage page (`UsagePageCaptionHost`);
 * Home, boards and a share mount none, so their cards keep naming their scope.
 */
export type UsagePageCaptionFacts = Readonly<{ layoutId: string | null; allowance?: UsageRouteAllowance | null; periodKey: string | null; session: string | null;
  metric: UsageAccountingMetric | null; basisSaid: boolean }>;
export const UsagePageCaptionFactsContext = React.createContext<UsagePageCaptionFacts | null>(null);

/**
 * The one decision whether the Usage page already says a card's period and Session, read by the frame (to hold the
 * caption line from the first paint) and by the card (to leave both out of its words), so the two never disagree.
 * The page says them when its filter bar shows a period chip (a Session page shows none) and the card follows that
 * chip's period slot without pinning a Session of its own. A card pinned to its own period keeps naming it, even
 * when the value happens to match the chip, because it will not move with it.
 */
export function isUsageCardScopeSaidByPage(bindings: WidgetInstanceV1['bindings'], slots: WidgetSurfaceContext['slots'],
  page: UsagePageCaptionFacts | null): boolean {
  if (page?.periodKey == null) return false;
  const period = bindings.period ?? bindings['query.period'];
  if (period?.kind !== 'context') return false;
  const periodSlot = slots?.[period.slot];
  if (!periodSlot || (periodSlot.group ? periodSlot.groupAlias : period.slot) !== 'period') return false;

  const session = bindings.session ?? bindings['query.session'];
  if (session?.kind === 'value') return session.value == null;
  if (session?.kind !== 'context') return true;
  const sessionSlot = slots?.[session.slot];
  if (sessionSlot?.value == null) return true;
  return (sessionSlot.group ? sessionSlot.groupAlias : session.slot) === 'session';
}

/** What the card's frame decided with `isUsageCardScopeSaidByPage`; a card with no Usage frame names its scope. */
export const UsageCardScopeSaidContext = React.createContext(false);

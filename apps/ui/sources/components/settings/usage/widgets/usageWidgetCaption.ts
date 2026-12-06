import type { UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';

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
  usage_breakdowns: 'scope',
  usage_capacity: 'own',
  usage_projections: 'own',
  usage_resets: 'own',
  usage_plan_fit: 'own',
  usage_project_ledger: 'own',
  usage_session_value: 'own',
  usage_outcomes: { kind: 'scope', styles: { shipped: 'own' } },
  usage_coach: 'own',
  usage_rhythm: { kind: 'own', styles: Object.fromEntries(USAGE_CALENDAR_ART_STYLES.map(style => [style, 'scope' as const])) },
  usage_parallel: 'own',
  usage_human_loop: 'scope',
  usage_night_shift: 'scope',
  usage_recap: 'own',
  usage_footprint: 'scope',
  usage_sources: 'none',
  usage_source_coverage: 'scope',
  usage_unpriced: 'scope',
  usage_score: 'scope',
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
export function isUsageWidgetCaptionNamed(kind: UsageWidgetCaptionKind, followsPage: boolean): boolean {
  return kind === 'own' || (kind === 'scope' && !followsPage);
}

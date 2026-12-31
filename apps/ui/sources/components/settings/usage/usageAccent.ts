/**
 * THE single palette owner for every usage surface (R-DESIGN D-1).
 *
 * Binding design language (L4): "instruments, not dashboards" — near-monochrome
 * canvas with ONE signature accent (the theme `text.link` family). Categorical
 * distinction, where genuinely needed, is an ORDERED tonal ramp of that single
 * accent (opacity steps), never different hues. Meter bars are monochrome
 * neutrals; the accent is reserved for the row that MEANS something (the
 * leader, the current selection, the over-threshold value).
 *
 * Two governed exceptions (lab `kitcharts`, accepted in the widgets handoff §3.12):
 *  - the AGENT dimension draws each Agent in its own fixed identity hue, because Agents are the one
 *    dimension people already recognise by mark and colour across the app (`createUsageAgentSeriesColor`: the
 *    catalog hue, or the shared Agent display fallback hue (`createAgentDisplayColors`) for an Agent without one). Models,
 *    projects, machines and token kinds keep the accent ramp;
 *  - status is said with an icon and words, in the theme's status roles.
 *
 * Magnitude colors come from here; Agent identity hues come from the Agent catalog.
 * A per-section palette or a hue map for any
 * dimension other than Agent is a review-rejectable regression.
 */

import { createContext, useContext, useMemo, useRef } from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { createAgentDisplayColors, type AgentDisplayPopulationMember } from '@happier-dev/agents/presentation';
import { readUsageScopeOptions } from '@happier-dev/protocol/usage/usageFilterOptions';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { mixHappierColorOverPaper, resolveHappierSeriesRampColor, type UsageChartPaint } from '@happier-dev/plugin-ui/presentation';
import { getNeutralAgentIdentityColor, readAgentIdentityColor } from '@/agents/catalog/catalog';
import { agentIdFromEngineKey, resolveUsageMeasuredTokens } from '@/sync/api/account/usageAnalytics';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

type UsageAccentThemeSlice = Readonly<{
    colors: Readonly<{
        text: Readonly<{
            primary?: string;
            link: string;
            secondary: string;
        }>;
        /** The paper the ramp is mixed with; a slice without it keeps translucent steps. */
        surface?: Readonly<{ base: string }>;
    }>;
}>;

/** The neutral every folded "Other" series takes, in any dimension. */
export function usageOtherColor(theme: Readonly<{ dark: boolean }>): string {
    return getNeutralAgentIdentityColor(theme);
}

type UsageAgentColor = (agentId: string) => string;
const UsageAgentColorContext = createContext<UsageAgentColor | null>(null);
export const UsageAgentColorProvider = UsageAgentColorContext.Provider;

/** One member of a page's Agent population: its weight is its share of the page (tokens), larger first. */
export type UsageAgentPopulationMember = AgentDisplayPopulationMember;

/**
 * Assign the surface's hues once, before any chart or swatch reads them, in the page's RANK order: the largest share
 * first, canonical id as tie-break (USAGE-ACCEPT 1122 #2: in id order the leader of sixteen fell to the ink ramp). The
 * result depends on the population only, never on the order it is listed in; a bare id weighs nothing.
 */
export function createUsageAgentSeriesColor(
    theme: UsageAccentThemeSlice & Readonly<{ dark: boolean }>,
    population: Iterable<UsageAgentPopulationMember>,
): UsageAgentColor {
    const ink = theme.colors.text.primary ?? theme.colors.text.secondary;
    return createAgentDisplayColors({
        dark: theme.dark,
        population,
        identityColor: agentId => readAgentIdentityColor(theme, agentId),
        overflow: rank => resolveHappierSeriesRampColor(ink, theme.colors.surface?.base, rank),
    });
}

/** Publish the palette shared by a Usage view's chart bodies and filters. */
export function useUsageAgentSeriesColor(
    theme: UsageAccentThemeSlice & Readonly<{ dark: boolean }>,
    population: readonly UsageAgentPopulationMember[],
): UsageAgentColor {
    // Header and filter reads can replace an equal population. Keep those arrivals local
    // instead of publishing a new color function to every chart.
    const previousPopulation = useRef<readonly UsageAgentPopulationMember[] | undefined>(undefined);
    const retainedPopulation = retainDeep(previousPopulation.current, population);
    previousPopulation.current = retainedPopulation;
    return useMemo(() => createUsageAgentSeriesColor(theme, retainedPopulation), [theme, retainedPopulation]);
}

type UsageAccounting = NonNullable<UsageQueryResultSlice['accounting']>;
// One reading per admitted accounting response: a page choice that keeps the response (the cost basis) re-ranks from it
// without walking its rows again (the page's retained-rows contract).
const agentTokensByAccounting = new WeakMap<UsageAccounting, Readonly<{ breakdown: ReadonlyMap<string, number>; timeline: ReadonlyMap<string, number> }>>();
function accountingAgentTokens(accounting: UsageAccounting) {
  const known = agentTokensByAccounting.get(accounting);
  if (known) return known;
  const breakdown = new Map<string, number>();
  const timeline = new Map<string, number>();
  for (const entry of accounting.breakdowns?.agent ?? []) {
    breakdown.set(entry.key, (breakdown.get(entry.key) ?? 0) + (resolveUsageMeasuredTokens(entry.tokens).total ?? 0));
  }
  for (const bucket of accounting.engineTimeline ?? []) for (const leader of bucket.leaders) {
    const agentId = agentIdFromEngineKey(leader.key);
    timeline.set(agentId, (timeline.get(agentId) ?? 0) + (leader.tokens ? resolveUsageMeasuredTokens(leader.tokens).total ?? 0 : 0));
  }
  const read = { breakdown, timeline };
  agentTokensByAccounting.set(accounting, read);
  return read;
}

/**
 * Agents named by the admitted chart results, including charts sourced from Work detail, each weighted by its token
 * total in the accounting breakdown (the page's rank), so the leaders take the hues first.
 */
export function readUsageChartAgentIds(slices: readonly UsageQueryResultSlice[]): readonly Readonly<{ agentId: string; weight: number }>[] {
  const ids = new Set(readUsageScopeOptions(slices, 'agents').keys());
  const add = (id: string | null) => { if (id !== null) ids.add(id); };
  for (const slice of slices) {
    const work = slice.howYouWork;
    for (const row of work?.agentCalendar?.periodSummary.agents ?? []) add(row.agentId);
    for (const row of work?.intervals?.lanes ?? []) add(row.agentId);
    for (const row of work?.steering?.byAgent ?? []) add(row.agentId);
    for (const row of work?.runLengths?.byAgent ?? []) add(row.agentId);
    for (const edge of work?.collaboration?.edges ?? []) {
      add(edge.sourceAgentId);
      add(edge.targetAgentId);
    }
    if (slice.work) for (const row of slice.accounting?.contributions ?? []) add(row.agentId);
  }
  // The rank is the Agent's tokens on the page: its breakdown row where the query asks for one, its timeline leaders
  // (the Overview reads no Agent breakdown), or its calendar total (How you work reads neither). The largest reading
  // wins; none is added to another.
  const breakdown = new Map<string, number>();
  const timeline = new Map<string, number>();
  const calendar = new Map<string, number>();
  const addAll = (into: Map<string, number>, from: ReadonlyMap<string, number>) => {
    for (const [id, tokens] of from) into.set(id, (into.get(id) ?? 0) + tokens);
  };
  for (const slice of slices) {
    for (const row of slice.howYouWork?.agentCalendar?.periodSummary.agents ?? []) {
      if (row.agentId !== null) calendar.set(row.agentId, (calendar.get(row.agentId) ?? 0) + (row.metrics.tokens ?? 0));
    }
    if (slice.accounting) {
      const read = accountingAgentTokens(slice.accounting);
      addAll(breakdown, read.breakdown);
      addAll(timeline, read.timeline);
    }
  }
  const weights = new Map([...ids].map(id => [id, Math.max(breakdown.get(id) ?? 0, timeline.get(id) ?? 0, calendar.get(id) ?? 0)]));
  return [...ids].sort().map(agentId => ({ agentId, weight: weights.get(agentId) ?? 0 }));
}

/** Standalone widget results use the same assignment over their own admitted population. */
export function useUsageAgentColor(slice?: UsageQueryResultSlice | null): UsageAgentColor {
    const { theme } = useUnistyles();
    const shared = useContext(UsageAgentColorContext);
    return useMemo(() => shared ?? createUsageAgentSeriesColor(theme, slice ? readUsageChartAgentIds([slice]) : []), [shared, slice, theme]);
}

/** The one signature accent for usage surfaces. */
export function usageSignatureAccent(theme: UsageAccentThemeSlice): string {
    return theme.colors.text.link;
}

/** The paint the shared Usage chart bodies draw with: the signature accent on the card's paper, in the app's theme. */
export function useUsageChartPaint(): UsageChartPaint {
    const { theme } = useUnistyles();
    return useMemo(() => ({ accent: usageSignatureAccent(theme), paper: theme.colors.surface.base, dark: theme.dark }), [theme]);
}

/**
 * `#RRGGBB` → `rgba(...)` at the given alpha. Non-hex inputs (already-derived
 * rgba, platform-selected tokens) are returned unchanged rather than guessed.
 */
export function withUsageAccentAlpha(color: string, alpha: number): string {
    const hex = /^#([0-9a-fA-F]{6})$/.exec(color.trim());
    if (!hex) return color;
    const value = parseInt(hex[1]!, 16);
    const clamped = Math.max(0, Math.min(1, alpha));
    return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${clamped})`;
}

/**
 * Step `index` of the magnitude ramp. On a known paper the step is SOLID (the accent pre-mixed with
 * the paper), so stacked steps keep their order on glass and never show what is behind them.
 */
export function usageSeriesColor(theme: UsageAccentThemeSlice, index: number): string {
    return resolveHappierSeriesRampColor(usageSignatureAccent(theme), theme.colors.surface?.base, index);
}

/** The bar beside or under a Work row's amount: one light step of the accent on every row, so none reads as chosen (lab d2work `--uk-r3`). */
export function usageAmountBarFill(theme: UsageAccentThemeSlice): string {
    return usageSeriesColor(theme, 3);
}

/**
 * Meter/bar fill: monochrome neutral for ordinary rows; the signature accent
 * only for the row that carries meaning (leader / selected / over-threshold).
 */
export function usageMeterFill(theme: UsageAccentThemeSlice, emphasized: boolean): string {
    if (emphasized) return usageSignatureAccent(theme);
    // The ordinary bar is a light ink step on its paper (lab kitcharts `--uk-neu`), so the accent leader is what
    // the eye finds; secondary text ink read as a row of heavy grey bars beside it (R4).
    const { primary } = theme.colors.text;
    const paper = theme.colors.surface?.base;
    return (primary && paper ? mixHappierColorOverPaper(primary, paper, USAGE_METER_NEUTRAL_INK) : null) ?? theme.colors.text.secondary;
}

/** Lab kitcharts: `--uk-neu` is the text ink at 38% over the paper. */
const USAGE_METER_NEUTRAL_INK = 0.38;

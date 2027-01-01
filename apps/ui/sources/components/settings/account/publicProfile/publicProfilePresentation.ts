import * as React from 'react';
import { Platform } from 'react-native';
import type { HappierPublicProfileLabels, HappierPublicProfileUsageHost } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { readPublicProfileAgentPopulation, type PublicProfileSnapshotV1 } from '@happier-dev/protocol/account/publicProfile';
import type { PublicProfileContextV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { readBuiltinPublicPresentationInstanceV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';

import { describeBuiltinWidgetInstance, readWidgetDescriptor, resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import { usagePublicChartLabels } from '@/components/settings/usage/widgets/usageChartLabels';
import { createUsageAgentSeriesColor } from '@/components/settings/usage/usageAccent';
import { useUsageChartHost } from '@/components/settings/usage/widgets/usageChartHost';
import { formatUsageCalendarDate, formatUsageCalendarPeriod } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';
import type { PublicProfilePeriod } from './publicProfileDraft';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { openWithPlatform } from '@/utils/url/openExternalUrl';

/**
 * The page's labels; the title names the period the shown snapshot was prepared for. Until a snapshot exists, the
 * period line says why (`pendingLine`), once, for the whole page; the blocks keep their slots quietly.
 */
export function publicProfilePageLabels(context: PublicProfileContextV1, snapshot: PublicProfileSnapshotV1 | null,
  credit: string | null, chosenPeriod: PublicProfilePeriod, pendingLine?: string): HappierPublicProfileLabels {
  const period = snapshot?.period;
  const since = context.identity.sinceMs === undefined ? null : formatUsageCalendarDate(context.identity.sinceMs,
    period?.timeZoneOffsetMinutes ?? 0, { month: 'long', year: 'numeric' });
  const supporter = context.identity.supporter;
  const recurring = supporter?.recurring;
  const tenure = recurring ? t('publicIdentity.page.supportingForMonths', { count: recurring.months,
    since: formatUsageCalendarDate(recurring.sinceMonthMs, 0, { month: 'long', year: 'numeric' }) })
    : supporter?.sinceYear !== undefined ? t('publicIdentity.page.supporterSinceYear', { year: supporter.sinceYear }) : undefined;
  return {
    identityLine: [context.identity.name && context.handle ? `@${context.handle}` : null, context.service?.displayName ?? null,
      since ? t('publicIdentity.page.since', { date: since }) : null].filter(Boolean).join(' · '),
    ...(supporter ? { supporter: { label: t(supporter.contributor
      ? 'planSurface.contributorRingTitle' : 'publicIdentity.publicData.fields.supporter'), ...(tenure ? { tenure } : {}) } } : {}),
    periodTitle: formatUsageCalendarPeriod({ relative: chosenPeriod }),
    periodDetail: snapshot && period ? t('publicIdentity.page.periodDetail', { range: formatUsageCalendarPeriod(period),
      synced: formatRelativeTime(snapshot.computedAtMs) }) : pendingLine ?? '',
    // The name Edit's own frame gives the same widget.
    blockTitle: ({ title, presentation }) => {
      if (presentation.kind === 'declarative') return title;
      const instance = { ...readBuiltinPublicPresentationInstanceV1(presentation), displayName: title };
      const candidate = readWidgetDescriptor(null, instance.definition);
      return resolveWidgetInstanceTitle(instance, candidate && describeBuiltinWidgetInstance(candidate, instance));
    },
    emptyLayout: t('publicIdentity.page.empty'), footerNote: t('publicIdentity.page.footerNote'), report: t('publicIdentity.page.report'),
    madeWith: t('publicIdentity.page.madeWith'), inert: { success: t('publicIdentity.page.success'), warning: t('publicIdentity.page.warning'),
      error: t('publicIdentity.page.error'), incomplete: t('publicIdentity.page.incomplete') },
    ...(credit ? { heroCredit: credit } : {}),
  };
}

/** "happier.dev/@leeroy", "github.com/leeroy": the scheme adds nothing a person reads or types. */
export function publicProfileLinkLabel(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/** The visitor page's Agent colours for these published facts, so the owner preview draws what visitors will see. */
export function createPublicProfileAgentColor(
  theme: Parameters<typeof createUsageAgentSeriesColor>[0],
  facts: PublicProfileSnapshotV1['facts'],
): (agentId: string) => string {
  return createUsageAgentSeriesColor(theme, readPublicProfileAgentPopulation(facts));
}

/** The same chart host and wording as private Usage, read against the public snapshot's calendar and Agents. */
export function usePublicProfileUsageHost(serverId: string, snapshot: PublicProfileSnapshotV1 | null): HappierPublicProfileUsageHost {
  const { theme } = useUnistyles();
  const facts = snapshot?.facts ?? null;
  const agentColor = React.useMemo(() => facts ? createPublicProfileAgentColor(theme, facts) : undefined, [theme, facts]);
  const host = useUsageChartHost(serverId, agentColor);
  const period = snapshot?.period ?? null;
  const timeZoneOffsetMinutes = period?.timeZoneOffsetMinutes ?? 0;
  const periodLabel = period ? formatUsageCalendarPeriod(period) : '';
  return React.useMemo(() => ({
    paint: host.paint, agent: host.agent, renderPlanet: host.renderPlanet,
    openLink: Platform.OS === 'web' ? undefined : openWithPlatform,
    labels: usagePublicChartLabels({ timeZoneOffsetMinutes }, periodLabel),
  }), [host.paint, host.agent, host.renderPlanet, timeZoneOffsetMinutes, periodLabel]);
}

/**
 * Referrals as mounted: Google clicks from the site's Search Console report, Bing clicks from `seo/search/report`
 * when a Bing property is set, and AI and Social referrals from Hosted Analytics when the
 * site names a deployment environment. Each number keeps its source; a source that cannot answer says why.
 */
import * as React from 'react';
import { usePluginHostApi } from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoAgentIntent, SeoReport } from './model.js';
import { SeoReferrals, type SeoReferralColumn } from './Referrals.js';
import {
  measured,
  optionalFailure,
  unknown,
  type SeoMeasure,
} from './sources.js';
import { useSeoRead } from './useSeoRead.js';

const DAY = 86_400_000;
const WINDOW_DAYS = 28;
type DailyClicks = readonly Readonly<{ date: string; clicks: number }>[];

const sumDailyClicks = (daily: DailyClicks) =>
  daily.reduce<number | null>(
    (total, row) => (total ?? 0) + row.clicks,
    null,
  );

function sum(a: SeoMeasure, b: SeoMeasure): SeoMeasure {
  if (a.kind === 'measured' && b.kind === 'measured')
    return { kind: 'measured', value: a.value + b.value };
  return a.kind === 'measured' ? a : b;
}

export function SeoSiteReferrals(
  props: Readonly<{
    site: Site;
    now: number;
    /** The Search Console report the page already read; null while it loads or when none is connected. */
    report: SeoReport | null;
    onAgent: (intent: SeoAgentIntent) => void;
  }>,
) {
  const { site } = props;
  const host = usePluginHostApi();
  const today = Math.floor(props.now / DAY) * DAY;
  const until = today + DAY;
  const since = until - WINDOW_DAYS * DAY;
  const startDate = new Date(since).toISOString().slice(0, 10);
  const endDate = new Date(today).toISOString().slice(0, 10);
  const environmentId = site.environmentId ?? null;

  const [bingRead] = useSeoRead(
    site.bingProperty
      ? (signal) =>
          host.executeAction(
            { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.searchReport },
            { siteId: site.id, source: 'bing', startDate, endDate } as never,
            { signal },
          ) as Promise<{ daily: DailyClicks }>
      : null,
    [host, site.id, site.bingProperty, startDate, endDate],
  );
  const [channelRead] = useSeoRead(
    environmentId
      ? async (signal) => {
          const { result } = await host.executeAction(
            'deployments.environments.analytics.query',
            {
              operation: 'referralChannels',
              input: {
                serverId: site.serverId,
                environmentId,
                since,
                until,
              },
            },
            { signal },
          );
          if (!Array.isArray(result.rows) || 'hasMore' in result) {
            throw new Error('Hosted Analytics returned an unexpected referral result.');
          }
          // Referral channels are the Action's unpaginated row result.
          const rows = result.rows as Extract<typeof result, { rows: { channel: string }[] }>['rows'];
          return {
            ai: rows.find((row) => row.channel === 'ai_referrals')?.entries ?? 0,
            social: rows.find((row) => row.channel === 'social_referrals')?.entries ?? 0,
          };
        }
      : null,
    [host, site.serverId, environmentId, since, until],
    true,
  );
  const channels = !environmentId
    ? { kind: 'unavailable' as const, reason: 'notConnected' as const }
    : channelRead.kind === 'failed'
      ? optionalFailure({ code: channelRead.code })
      : channelRead;
  const analytics = (column: 'ai' | 'social'): SeoMeasure =>
    channels.kind === 'ready'
      ? { kind: 'measured', value: channels.value[column] }
      : channels.kind === 'unavailable'
        ? unknown('analytics', channels.reason)
        : unknown('analytics', 'noData');

  const google: SeoMeasure = !site.gscProperty
    ? unknown('gsc', 'notConnected')
    : props.report
      ? measured(sumDailyClicks(props.report.daily.filter((row) => row.date >= startDate && row.date <= endDate)), 'gsc')
      : unknown('gsc', 'noData');
  const bing: SeoMeasure = !site.bingProperty
    ? unknown('bing', 'notConnected')
    : bingRead.kind === 'ready'
      ? measured(sumDailyClicks(bingRead.value.daily), 'bing')
      : unknown('bing', bingRead.kind === 'failed' ? 'failed' : 'noData');
  // Sign-ups by channel need an attribution read Analytics does not publish yet: a dash, never 0.
  const signups =
    channels.kind === 'unavailable' && channels.reason === 'notInstalled'
      ? unknown('analytics', 'notInstalled')
      : unknown('analytics', 'noData');

  const columns: readonly SeoReferralColumn[] = [
    {
      id: 'organic',
      title: 'Organic search',
      line: 'Clicks from search results',
      total: sum(google, bing),
      unit: 'clicks',
      rows: [
        { name: 'Google', value: google },
        { name: 'Bing', value: bing },
      ],
      signups,
    },
    {
      id: 'ai',
      title: 'AI referrals',
      line: 'Visits from AI answers and assistants',
      total: analytics('ai'),
      unit: 'visits',
      rows: [],
      signups,
    },
    {
      id: 'social',
      title: 'Social referrals',
      line: 'Visits from posts and profiles',
      total: analytics('social'),
      unit: 'visits',
      rows: [],
      signups,
    },
  ];
  const addAnalytics = () =>
    props.onAgent({
      skill: 'seo-growth',
      title: 'Add Happier Analytics',
      prompt: `Use the seo-growth skill to add Happier Analytics to ${site.displayName} and link the site to its deployment environment.`,
    });

  return (
    <SeoReferrals
      columns={columns}
      posts={null}
      socialAvailable
      analyticsMissing={
        channels.kind === 'unavailable' && channels.reason === 'notInstalled'
      }
      onOpenPost={() => undefined}
      onAddAnalytics={addAnalytics}
    />
  );
}

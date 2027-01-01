/**
 * Referrals as mounted: Google clicks from the site's Search Console report, Bing clicks from `seo/search/report`
 * when a Bing property is set, and AI and Social referrals from product analytics when the
 * site names a deployment environment. Each number keeps its source; a source that cannot answer says why.
 */
import * as React from 'react';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { usePluginHostApi } from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SeoSiteBots } from './BotTraffic.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, socialPostsView, socialScheduledList } from '../seoActionIds.js';
import { useSeoReadRecovery } from './historyReads.js';
import { chartDays, type SeoAgentIntent, type SeoReport } from './model.js';
import { SeoReferrals, type SeoReferralColumn, type SeoReferralPost } from './Referrals.js';
import {
  isOne,
  measured,
  optionalFailure,
  unknown,
  type SeoMeasure,
} from './sources.js';
import { formatSeoWeekdayDay } from './seoIntlCache.js';
import { errorCode, seoFailure, useSeoRead, type Read, type SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

const DAY = 86_400_000;
const WINDOW_DAYS = 28;
const unavailableAnalytics = new Set([
  'events_disabled', 'action_disabled', 'unknown_action', 'plugin_action_unavailable', 'contributed_action_unavailable',
  'hosted_analytics_not_configured', 'hosted_analytics_not_included',
]);
type DailyClicks = readonly Readonly<{ date: string; clicks: number }>[];
type BingReferrals = Readonly<{ daily: DailyClicks }>;

function referralWindow(now: number) {
  const until = Math.floor(now / DAY) * DAY + DAY;
  return { since: until - WINDOW_DAYS * DAY, until };
}

export function useSeoBingReferrals(site: Site | undefined, now: number, inputs: Readonly<{
  active: boolean;
  searchRevision: number | null;
  placementRevision: number | undefined;
  readmission: number;
}>) {
  const host = usePluginHostApi();
  const { since, until } = referralWindow(now);
  const [read] = useSeoRead(
    site?.bingProperty
      ? (signal) => host.executeAction(
          { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.searchReport },
          { siteId: site.id, source: 'bing', startDate: new Date(since).toISOString().slice(0, 10),
            endDate: new Date(until - DAY).toISOString().slice(0, 10) } as never,
          { signal },
        ) as Promise<BingReferrals>
      : null,
    [host, site?.serverId, site?.id, site?.bingProperty, since, until,
      inputs.searchRevision, inputs.placementRevision, inputs.readmission],
    false,
    { active: inputs.active },
  );
  return read;
}

type NamedPost = Readonly<{ title: string; publishedAt: number | null }>;

/** What Social's own history says about these posts: their opening words and when they went out, by publication key. */
async function readSocialPosts(
  host: ReturnType<typeof usePluginHostApi>,
  keys: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, NamedPost>> {
  const wanted = new Set(keys);
  const found = new Map<string, NamedPost>();
  let cursor: string | null = null;
  do {
    const page = await host.executeAction(socialScheduledList, cursor === null ? {} : { cursor }, { signal }) as Readonly<{
      items: readonly Readonly<{
        publicToken?: string;
        parts: readonly Readonly<{ text: string }>[];
        outcome: Readonly<{ publishedAt?: number }> | null;
      }>[];
      nextCursor: string | null;
    }>;
    for (const post of page.items) {
      if (post.publicToken === undefined || !wanted.has(post.publicToken)) continue;
      found.set(post.publicToken, {
        title: post.parts[0]?.text.replace(/https?:\/\/\S+/gu, '').replace(/\s+/gu, ' ')
          .replace(/[\s:\u2013\u2014-]+$/u, '').trim() ?? '',
        publishedAt: post.outcome?.publishedAt ?? null,
      });
    }
    cursor = page.nextCursor;
  } while (cursor !== null && found.size < wanted.size);
  return found;
}

const sumClicks = (days: readonly Readonly<{ clicks: number | null }>[]) =>
  days.reduce<number | null>(
    (total, day) => day.clicks === null ? total : (total ?? 0) + day.clicks,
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
    bingRead: Read<BingReferrals>;
    onAgent: (intent: SeoAgentIntent) => void;
    onChooseGoal: () => void;
  }>,
) {
  const { text, locale } = useSeoWords();
  const { site, bingRead } = props;
  const host = usePluginHostApi();
  const { since, until } = referralWindow(props.now);
  const environmentId = site.environmentId ?? null;
  const goalEvent = site.conversionGoalEvent ?? null;
  const [openPostFailure, setOpenPostFailure] = React.useState<Readonly<{
    publicationKey: string; failure: SeoFailure;
  }>>();
  const openPost = (publicationKey: string) => {
    setOpenPostFailure(undefined);
    void host.openSurface(socialPostsView, { publicationKey }).catch((error: unknown) => {
      setOpenPostFailure({ publicationKey, failure: seoFailure(error, text) });
    });
  };

  const [channelRead, retryChannels] = useSeoRead(
    environmentId
      ? async (signal) => {
          const address = { serverId: site.serverId, environmentId };
          const read = deploymentProductAnalyticsReader(host, address, signal);
          const result = await read({ operation: 'referralChannels', input: {
            ...address, since, until, attribution: { goalEvents: goalEvent ? [goalEvent] : [] },
          } });
          const { rows, attribution } = TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.result.parse(result);
          const ai = rows.find(row => row.channel === 'ai_referrals')?.entries ?? 0;
          const social = rows.find(row => row.channel === 'social_referrals')?.entries ?? 0;
          const posts = attribution
            ? attribution.posts.map(post => ({
                targetKey: post.postKey,
                visits: measured(post.siteClicks, 'analytics'),
                signups: goalEvent
                  ? measured(post.goals.find(goal => goal.event === goalEvent)?.count ?? null, 'analytics')
                  : null,
              })) : null;
          return { ai, social, posts, hasMorePosts: attribution?.hasMorePosts === true };
        }
      : null,
    [host, site.serverId, environmentId, since, until, goalEvent],
    true,
  );
  useSeoReadRecovery(channelRead.kind === 'failed', retryChannels);
  const taggedPosts = channelRead.kind === 'ready' ? channelRead.value.posts : null;
  // Analytics counts by publication key; the post's words and date are Social's. Without them a row keeps its numbers.
  const [namesRead] = useSeoRead(
    taggedPosts?.length
      ? (signal) => readSocialPosts(host, taggedPosts.map(post => post.targetKey), signal)
      : null,
    [host, taggedPosts],
  );
  const posts = React.useMemo<readonly SeoReferralPost[] | null>(() => taggedPosts?.map((post) => {
    const named = namesRead.kind === 'ready' ? namesRead.value.get(post.targetKey) : undefined;
    return { ...post, title: named?.title ?? '',
      when: named?.publishedAt == null ? null : formatSeoWeekdayDay(named.publishedAt, locale) };
  }) ?? null, [taggedPosts, namesRead, locale]);
  const analyticsMissing = environmentId === null ||
    (channelRead.kind === 'failed' && unavailableAnalytics.has(channelRead.code));
  // A Collector can keep request traces with product events turned off.
  const showBots = !analyticsMissing || (channelRead.kind === 'failed' && channelRead.code === 'events_disabled');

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
      // Overview's own 28 days: the last ones Google has reported, which end a few days ago.
      ? measured(sumClicks(chartDays(props.report.daily, '28d')), 'gsc')
      : unknown('gsc', 'noData');
  const bing: SeoMeasure = !site.bingProperty
    ? unknown('bing', 'notConnected')
    : bingRead.kind === 'ready'
      ? measured(sumClicks(bingRead.value.daily), 'bing')
      : unknown('bing', bingRead.kind === 'failed' ? 'failed' : 'noData');
  // Sign-ups by channel need an attribution read Analytics does not publish yet: a dash, never 0.
  const signups =
    channels.kind === 'unavailable' && channels.reason === 'notInstalled'
      ? unknown('analytics', 'notInstalled')
      : unknown('analytics', 'noData');

  const clicks = sum(google, bing);
  const visitsUnit = (total: SeoMeasure) => isOne(total)
    ? text('plugins.seo.ui.visit2', 'visit') : text('plugins.seo.ui.visits2', 'visits');
  const columns: readonly SeoReferralColumn[] = [
    {
      id: 'organic',
      title: text('plugins.seo.ui.organicSearch', 'Organic search'),
      line: text('plugins.seo.ui.clicksFromSearchResults', 'Clicks from search results'),
      total: clicks,
      unit: isOne(clicks) ? text('plugins.seo.ui.click3', 'click') : text('plugins.seo.ui.clicks3', 'clicks'),
      rows: [
        { name: 'Google', value: google },
        { name: 'Bing', value: bing },
      ],
      signups,
    },
    {
      id: 'ai',
      title: text('plugins.seo.ui.aiReferrals', 'AI referrals'),
      line: text('plugins.seo.ui.visitsFromAiAnswersAnd', 'Visits from AI answers and assistants'),
      total: analytics('ai'),
      unit: visitsUnit(analytics('ai')),
      rows: [],
      signups,
    },
    {
      id: 'social',
      title: text('plugins.seo.ui.socialReferrals', 'Social referrals'),
      line: text('plugins.seo.ui.visitsFromPostsAndProfiles', 'Visits from posts and profiles'),
      total: analytics('social'),
      unit: visitsUnit(analytics('social')),
      rows: [],
      signups,
    },
  ];
  const addAnalytics = () =>
    props.onAgent({
      skill: 'seo-growth',
      title: text('plugins.seo.ui.addHappierAnalytics', 'Add Happier Analytics'),
      prompt: `Use the seo-growth skill to add Happier Analytics to ${site.displayName} and link the site to its deployment environment.`,
    });

  return (
    <SeoReferrals
      columns={analyticsMissing || channelRead.kind === 'loading' ? columns.slice(0, 1) : columns}
      posts={channels.kind === 'ready' ? posts : null}
      readingPosts={!analyticsMissing && (channelRead.kind === 'loading' || Boolean(taggedPosts?.length && namesRead.kind === 'loading'))}
      hasMorePosts={channels.kind === 'ready' && channels.value.hasMorePosts}
      openPostError={openPostFailure?.failure}
      retryOpenPost={openPostFailure ? () => openPost(openPostFailure.publicationKey) : undefined}
      analyticsMissing={analyticsMissing}
      analyticsFailure={channelRead.kind === 'failed' && !analyticsMissing ? channelRead.failure : undefined}
      retryAnalytics={retryChannels}
      goalEvent={goalEvent}
      onChooseGoal={channelRead.kind === 'ready' ? props.onChooseGoal : undefined}
      onOpenPost={openPost}
      onAddAnalytics={addAnalytics}
      bots={environmentId && showBots ? (
        <SeoSiteBots key={`${site.serverId}:${environmentId}`} address={{ serverId: site.serverId, environmentId }} since={since} until={until} />
      ) : null}
    />
  );
}

/**
 * Referrals as mounted: Google clicks from the site's Search Console report, Bing clicks from `seo/search/report`
 * when a Bing property is set, and AI and Social referrals from product analytics when the
 * site names a deployment environment. Each number keeps its source; a source that cannot answer says why.
 */
import * as React from 'react';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { usePluginHostApi, usePluginHostReadiness, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SeoSiteBots } from './BotTraffic.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, socialPostsView } from '../seoActionIds.js';
import type { SeoAgentIntent, SeoReport } from './model.js';
import { SeoReferrals, type SeoReferralColumn, type SeoReferralPost } from './Referrals.js';
import {
  measured,
  optionalFailure,
  unknown,
  type SeoMeasure,
} from './sources.js';
import { errorCode, seoFailure, useSeoRead, type SeoFailure } from './useSeoRead.js';
import { readSocialAvailability } from './socialAvailability.js';

const DAY = 86_400_000;
const WINDOW_DAYS = 28;
const unavailableAnalytics = new Set([
  'events_disabled', 'action_disabled', 'unknown_action', 'plugin_action_unavailable', 'contributed_action_unavailable',
  'hosted_analytics_not_configured', 'hosted_analytics_not_included',
]);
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
    /** When this Site's stored Search or Bing history last changed. */
    searchRevision: number | null;
    onAgent: (intent: SeoAgentIntent) => void;
    onChooseGoal: () => void;
  }>,
) {
  const text = usePluginTranslation();
  const { site } = props;
  const host = usePluginHostApi();
  const today = Math.floor(props.now / DAY) * DAY;
  const until = today + DAY;
  const since = until - WINDOW_DAYS * DAY;
  const startDate = new Date(since).toISOString().slice(0, 10);
  const endDate = new Date(today).toISOString().slice(0, 10);
  const environmentId = site.environmentId ?? null;
  const goalEvent = site.conversionGoalEvent ?? null;
  const [socialNavigationUnavailable, setSocialNavigationUnavailable] = React.useState(false);
  const [openPostError, setOpenPostError] = React.useState<SeoFailure>();
  const openPost = (publicationKey: string) => {
    setOpenPostError(undefined);
    void host.openSurface(socialPostsView, { publicationKey }).catch((error: unknown) => {
      if (errorCode(error) === 'unavailable') setSocialNavigationUnavailable(true);
      else setOpenPostError(seoFailure(error, text));
    });
  };

  const [bingRead] = useSeoRead(
    site.bingProperty
      ? (signal) =>
          host.executeAction(
            { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.searchReport },
            { siteId: site.id, source: 'bing', startDate, endDate } as never,
            { signal },
          ) as Promise<{ daily: DailyClicks }>
      : null,
    [host, site.id, site.bingProperty, startDate, endDate, props.searchRevision],
  );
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
          const posts: SeoReferralPost[] | null = attribution
            ? attribution.posts.map(post => ({
                targetKey: post.postKey,
                title: '',
                when: null,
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
  // The computer that keeps the events came back: read again what failed while it was away.
  const { revision } = usePluginHostReadiness();
  const channelsFailed = React.useRef(false);
  channelsFailed.current = channelRead.kind === 'failed';
  React.useEffect(() => {
    if (channelsFailed.current) retryChannels();
  }, [revision, retryChannels]);
  const analyticsMissing = environmentId === null ||
    (channelRead.kind === 'failed' && unavailableAnalytics.has(channelRead.code));
  // A Collector can keep request traces with product events turned off.
  const showBots = channelRead.kind === 'ready' || (channelRead.kind === 'failed' && channelRead.code === 'events_disabled');
  const hasTaggedPost = channelRead.kind === 'ready' && channelRead.value.posts?.some(post => post.targetKey !== null) === true;
  const [socialRead] = useSeoRead(
    hasTaggedPost ? signal => readSocialAvailability(host, signal) : null,
    [host, hasTaggedPost],
  );
  const socialAvailable = socialNavigationUnavailable || socialRead.kind === 'failed' ? false
    : socialRead.kind === 'ready' ? true : null;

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
      title: text('plugins.seo.ui.organicSearch', 'Organic search'),
      line: text('plugins.seo.ui.clicksFromSearchResults', 'Clicks from search results'),
      total: sum(google, bing),
      unit: text('plugins.seo.ui.clicks3', 'clicks'),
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
      unit: text('plugins.seo.ui.visits2', 'visits'),
      rows: [],
      signups,
    },
    {
      id: 'social',
      title: text('plugins.seo.ui.socialReferrals', 'Social referrals'),
      line: text('plugins.seo.ui.visitsFromPostsAndProfiles', 'Visits from posts and profiles'),
      total: analytics('social'),
      unit: text('plugins.seo.ui.visits2', 'visits'),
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
      posts={channels.kind === 'ready' ? channels.value.posts : null}
      hasMorePosts={channels.kind === 'ready' && channels.value.hasMorePosts}
      socialAvailable={socialAvailable}
      openPostError={openPostError}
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

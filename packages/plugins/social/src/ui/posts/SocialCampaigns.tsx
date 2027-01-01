import { useMemo, useState, type ReactElement } from 'react';
import {
  Button,
  Collection,
  FactStrip,
  Item,
  ItemGroup,
  Stack,
  SurfaceState,
  useHappierCollection,
  usePluginTranslation,
  type CollectionAnatomy,
} from '@happier-dev/plugin-ui';
import {
  formatSocialDateTime,
  projectSocialCampaigns,
  type SocialCampaign,
  type SocialOptionalPlugin,
  type SocialPublishedPost,
  type SocialQueuedPost,
} from '../model.js';
import { SocialDetailScroll, type SocialNetworkMark } from './PostDetail.js';
import {
  accountTitle,
  compactNumber,
  whenWords,
  type SocialClock,
  type SocialTranslate,
} from './postWords.js';

export type SocialCampaignIntents = Readonly<{
  /** Draft a new post for the campaign with an agent, which reads the campaign's Keyword Lists through SEO. */
  draftForCampaign: (campaign: SocialCampaign) => void;
  /** Read the open campaign's site visits; absent, the page shows the facts it was given. */
  renderMeasured?: (campaign: SocialCampaign, render: (campaign: SocialCampaign, reading: boolean) => ReactElement) => ReactElement;
}>;

export type SocialCampaignsProps = Readonly<{
  queue: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  clock: SocialClock;
  networkMark: SocialNetworkMark;
  narrow: boolean;
  /** Whether Happier SEO, the Keyword List owner, was discovered at runtime. */
  seo: SocialOptionalPlugin;
  intents: SocialCampaignIntents;
}>;

const MIN_LIST = 320;
const MIN_DETAIL = 440;

const CAMPAIGN_DAY_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
};

function dateRange(campaign: SocialCampaign, clock: SocialClock): string {
  const day = (at: number) =>
    formatSocialDateTime(clock.locale, clock.timeZone, 'campaignDay', CAMPAIGN_DAY_OPTIONS, at);
  return campaign.first === campaign.last
    ? day(campaign.first)
    : `${day(campaign.first)} – ${day(campaign.last)}`;
}

function postsLine(t: SocialTranslate, campaign: SocialCampaign): string {
  const total = campaign.scheduled.length + campaign.published.length;
  if (total === 1) return campaign.scheduled.length === 0 ? t('plugins.social.campaign.posts.endedOne', '1 post')
    : t('plugins.social.campaign.postsOne', '1 post · 1 scheduled');
  return campaign.scheduled.length === 0
    ? t('plugins.social.campaign.posts.ended', '{count} posts', {
        count: total,
      })
    : t(
        'plugins.social.campaign.posts',
        '{count} posts · {scheduled} scheduled',
        { count: total, scheduled: campaign.scheduled.length },
      );
}

/** Site clicks summed only over posts Analytics measured; any unmeasured post keeps the total from reading as complete. */
function siteTotal(
  campaign: SocialCampaign,
): Readonly<{ clicks: number; conversions: number | null; measured: number }> {
  let clicks = 0;
  let conversions: number | null = null;
  let measured = 0;
  for (const post of campaign.published) {
    if (post.site.status !== 'measured') continue;
    measured += 1;
    clicks += post.site.siteClicks;
    const count = post.site.goal?.count ?? post.site.signUps;
    if (count !== undefined) conversions = (conversions ?? 0) + count;
  }
  return { clicks, conversions, measured };
}

function CampaignDetail(
  props: Readonly<{
    campaign: SocialCampaign;
    /** The site numbers are still being read. */
    reading?: boolean;
    clock: SocialClock;
    mark: SocialNetworkMark;
    narrow: boolean;
    seo: SocialOptionalPlugin;
    intents: SocialCampaignIntents;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const { campaign, clock } = props;
  const site = siteTotal(campaign);
  const notMeasured = props.reading ? '\u2026' : t('plugins.social.metric.notMeasured', 'Not measured');
  const goalRequired = site.conversions === null && (site.measured > 0 || campaign.published.some(
    (post) => post.site.status === 'notMeasured' && post.site.reason === 'goalRequired',
  ));
  const goalMeasured = campaign.published.some(
    (post) => post.site.status === 'measured' && post.site.goal,
  );
  const anyAnalytics = campaign.published.some(
    (post) =>
      post.site.status === 'measured' || post.site.reason === 'noAttribution',
  );
  const unavailable = campaign.published.some((post) => post.site.status === 'notMeasured' && post.site.reason === 'unavailable');
  const siteDetail = props.reading
    ? undefined
    : site.measured === 0
      ? unavailable || goalRequired ? undefined : anyAnalytics
          ? t('plugins.social.metric.site.none', 'No tagged visits yet')
          : t('plugins.social.metric.site.missing', 'Analytics not connected')
      : site.measured < campaign.published.length
        ? t(
            'plugins.social.campaign.site.partial',
            '{measured} of {count} posts measured',
            { measured: site.measured, count: campaign.published.length },
          )
        : t('plugins.social.campaign.site.tagged', 'Tagged visits');
  return (
    <Stack gap="large" testID={`social.campaign.detail.${campaign.tag}`}>
      <FactStrip
        layout="columns"
        narrow={props.narrow}
        facts={[
          {
            key: 'posts',
            label: t('plugins.social.campaign.fact.posts', 'Posts'),
            value: String(
              campaign.scheduled.length + campaign.published.length,
            ),
            detail: t(
              'plugins.social.campaign.fact.posts.detail',
              '{published} out · {scheduled} scheduled',
              {
                published: campaign.published.length,
                scheduled: campaign.scheduled.length,
              },
            ),
          },
          {
            key: 'siteClicks',
            label: t('plugins.social.metric.siteClicks', 'Site clicks'),
            value:
              site.measured === 0
                ? notMeasured
                : compactNumber(site.clicks, clock.locale),
            ...(siteDetail ? { detail: siteDetail } : {}),
            testID: 'social.campaign.siteClicks',
          },
          {
            key: 'signUps',
            label: goalMeasured
              ? t('plugins.social.metric.conversions', 'Conversions')
              : t('plugins.social.metric.signUps', 'Sign-ups'),
            value:
              site.conversions === null
                ? notMeasured
                : compactNumber(site.conversions, clock.locale),
            detail: !props.reading && goalRequired ? t('plugins.social.metric.site.chooseGoal', 'Choose a goal') : siteDetail,
            testID: 'social.campaign.conversions',
          },
        ]}
      />
      <ItemGroup
        title={t('plugins.social.campaign.scheduled', 'Scheduled')}
        {...(campaign.scheduled.length === 0
          ? {
              description: t(
                'plugins.social.campaign.scheduled.none',
                'Nothing else is scheduled for this campaign.',
              ),
            }
          : {})}
        testID="social.campaign.scheduled"
      >
        {campaign.scheduled.map((post) => (
          <Item
            key={post.id}
            icon={props.mark(post.account.network, post.account.networkLabel)}
            title={post.parts[0]?.text ?? accountTitle(post.account)}
            titleNumberOfLines={1}
            subtitle={`${accountTitle(post.account)} · ${whenWords(t, post.scheduledAt, clock)}`}
            {...(post.attention === null
              ? {}
              : {
                  detail: t('plugins.social.queue.group.needsYou', 'Needs you'),
                  tone: 'warning' as const,
                })}
            testID={`social.campaign.post.${post.id}`}
          />
        ))}
      </ItemGroup>
      <ItemGroup
        title={t('plugins.social.campaign.published', 'Published')}
        description={
          campaign.published.length === 0
            ? t(
                'plugins.social.campaign.published.none',
                'Nothing from this campaign has gone out yet.',
              )
            : t(
                'plugins.social.campaign.published.description',
                'Site numbers come from Happier Analytics by the campaign tag; network numbers stay on each post.',
              )
        }
        testID="social.campaign.published"
      >
        {campaign.published.map((post) => (
          <Item
            key={post.recordId}
            icon={props.mark(post.account.network, post.account.networkLabel)}
            title={post.parts[0]?.text ?? accountTitle(post.account)}
            titleNumberOfLines={1}
            subtitle={accountTitle(post.account)}
            detail={
              post.site.status === 'measured'
                ? post.site.siteClicks === 1 ? t('plugins.social.campaign.post.clicksOne', '1 site click') : t(
                    'plugins.social.campaign.post.clicks',
                    '{count} site clicks',
                    {
                      count: compactNumber(post.site.siteClicks, clock.locale),
                    },
                  )
                : notMeasured
            }
            testID={`social.campaign.published.${post.recordId}`}
          />
        ))}
      </ItemGroup>
      <ItemGroup
        title={t('plugins.social.campaign.keywords', 'Keyword context')}
        description={
          props.seo === 'unavailable'
            ? t(
                'plugins.social.campaign.keywords.missing',
                'Happier SEO isn\u2019t installed, so drafts for this campaign use no Keyword Lists.',
              )
            : campaign.keywordListIds.length === 0
              ? t(
                  'plugins.social.campaign.keywords.none',
                  'No Keyword List is attached. Agents draft for it without one.',
                )
              : campaign.keywordListIds.length === 1
                ? t('plugins.social.campaign.keywords.attachedOne',
                    '1 Keyword List attached. Agents drafting for this campaign use its words and site links.')
              : t(
                  'plugins.social.campaign.keywords.attached',
                  '{count} Keyword Lists attached. Agents drafting for this campaign use their words and site links.',
                  { count: campaign.keywordListIds.length },
                )
        }
        testID="social.campaign.keywords"
      >
        <Item
          title={t(
            'plugins.social.campaign.draft',
            'Draft a post for this campaign',
          )}
          subtitle={t(
            'plugins.social.campaign.draft.description',
            'An agent writes it for your review, under your Approval settings.',
          )}
          accessory={
            <Button
              title={t(
                'plugins.social.action.draftWithAgent',
                'Draft with agent',
              )}
              variant="secondary"
              size="small"
              onPress={() => props.intents.draftForCampaign(campaign)}
              testID="social.campaign.draftWithAgent"
            />
          }
          accessoryWraps
        />
      </ItemGroup>
    </Stack>
  );
}

/**
 * Posts → Campaigns: a campaign is the tag on stored posts, so this page only groups what Social already holds:
 * running before ended, and for one campaign its totals, its scheduled and published posts and its Keyword Lists.
 */
export function SocialCampaigns(props: SocialCampaignsProps): ReactElement {
  const t = usePluginTranslation();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const campaigns = useMemo(
    () =>
      projectSocialCampaigns({
        queue: props.queue,
        published: props.published,
        now: props.clock.now,
      }),
    [props.clock.now, props.published, props.queue],
  );
  const groups = useMemo(
    () => ({
      axis: [
        {
          key: 'running',
          title: t('plugins.social.campaign.running', 'Running'),
        },
        { key: 'ended', title: t('plugins.social.campaign.ended', 'Ended') },
      ],
      groupOf: (campaign: SocialCampaign) => campaign.state,
    }),
    [t],
  );
  const model = useHappierCollection({
    items: campaigns,
    keyOf: (campaign) => campaign.tag,
    groups,
    selection: 'single',
    openKey,
    onOpenChange: setOpenKey,
  });
  const anatomy = useMemo<CollectionAnatomy<SocialCampaign>>(
    () => ({
      glyph: () => null,
      title: (campaign) => campaign.tag,
      titleMeta: (campaign) => dateRange(campaign, props.clock),
      description: (campaign) => postsLine(t, campaign),
      accessibilityLabel: (campaign) =>
        `${campaign.tag}, ${postsLine(t, campaign)}`,
      testID: (campaign) => `social.campaign.${campaign.tag}`,
      columnTitles: { title: t('plugins.social.column.campaign', 'Campaign') },
    }),
    [props.clock, t],
  );
  const byKey = useMemo(
    () => new Map(campaigns.map((campaign) => [campaign.tag, campaign])),
    [campaigns],
  );
  return (
    <Collection
      model={model}
      anatomy={anatomy}
      accessibilityLabel={t('plugins.social.campaigns', 'Campaigns')}
      presentation="list"
      detail="auto"
      minListWidth={MIN_LIST}
      minDetailWidth={MIN_DETAIL}
      preferredListRatio={0.4}
      testID="social.campaigns"
      detailHeader={(key) => {
        const campaign = byKey.get(String(key));
        return {
          title: campaign?.tag ?? '',
          ...(campaign
            ? {
                subtitle: `${dateRange(campaign, props.clock)} · ${postsLine(t, campaign)}`,
              }
            : {}),
        };
      }}
      renderDetail={(key) => {
        const campaign = byKey.get(String(key));
        if (campaign === undefined) return null;
        const detail = (measured: SocialCampaign, reading = false) => (
          <CampaignDetail
            campaign={measured}
            reading={reading}
            clock={props.clock}
            mark={props.networkMark}
            narrow={props.narrow}
            seo={props.seo}
            intents={props.intents}
          />
        );
        return <SocialDetailScroll key={campaign.tag}>{props.intents.renderMeasured
          ? props.intents.renderMeasured(campaign, detail)
          : detail(campaign)}</SocialDetailScroll>;
      }}
      empty={
        <SurfaceState
          kind="empty"
          placement="start"
          title={t('plugins.social.campaigns.empty', 'No campaigns yet')}
          description={t(
            'plugins.social.campaigns.empty.description',
            'Give posts a campaign tag when you write them. Everything tagged together shows up here with what it brought to the site.',
          )}
          testID="social.campaigns.empty"
        />
      }
    />
  );
}

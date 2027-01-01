import { useCallback, useLayoutEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  Badge,
  Button,
  Collection,
  CollectionToolbar,
  ContentInset,
  EmptyState,
  ErrorState,
  HappierStatusDot,
  Icon,
  LoadingState,
  PageHeader,
  resolveHappierViewportClass,
  Row,
  Screen,
  Stack,
  usePluginTheme,
  useSurfaceContext,
  SurfaceState,
  Tabs,
  Text,
  useCollectionConditionEditorLabels,
  useHappierCollection,
  usePluginTranslation,
  type CollectionAnatomy,
  type CollectionFilter,
  type CollectionProps,
  type ScreenProps,
} from '@happier-dev/plugin-ui';
import {
  accountKey,
  applySocialConditionEdit,
  countSocialNeedsYou,
  countUnansweredReplies,
  formatSocialDateTime,
  projectSocialCampaigns,
  socialCalendarDays,
  socialConditionRowId,
  socialPublishedMatches,
  socialQueueMatches,
  socialReplyMatches,
  SOCIAL_QUEUE_GROUPS,
  type SocialAccountFacts,
  type SocialCondition,
  type SocialCalendarEntry,
  type SocialFilterFieldId,
  type SocialInboxReadFailure,
  type SocialOptionalPlugin,
  type SocialPartFacts,
  type SocialPublishedPost,
  type SocialQueuedPost,
  type SocialReply,
} from '../model.js';
import {
  PublishedPostDetail,
  QueuedPostDetail,
  SocialDetailScroll,
  type SocialNetworkMark,
  type SocialPostIntents,
} from './PostDetail.js';
import { PagePostImages, PostImagesProvider, PostMediaStrip, usePagePostImages } from './postImages.js';
import type { SocialDraftEntry } from '../surfaceData.js';
import { SocialCalendar } from './SocialCalendar.js';
import { SocialCampaigns, type SocialCampaignIntents } from './SocialCampaigns.js';
import { SocialComposer, type SocialComposerIntents, type SocialComposerPosted, type SocialComposerProps, type SocialScheduleProject } from './SocialComposer.js';
import { SocialDrafts } from './SocialDrafts.js';
import {
  accountTitle,
  attentionWords,
  compactNumber,
  groupDays,
  groupTitle,
  whenWords,
  type SocialClock,
  type SocialTranslate,
  readableLinks,
} from './postWords.js';

export type SocialPostsTab = 'queue' | 'calendar' | 'campaigns' | 'published' | 'replies';
export const SOCIAL_POSTS_TABS: readonly SocialPostsTab[] = ['queue', 'calendar', 'campaigns', 'published', 'replies'];

/** The optional plugins Social reaches only through runtime Action discovery; absent ones degrade in place. */
export type SocialOptionalPlugins = Readonly<{
  design: SocialOptionalPlugin;
  seo: SocialOptionalPlugin;
  analytics: SocialOptionalPlugin;
}>;
const NO_OPTIONAL_PLUGINS: SocialOptionalPlugins = { design: 'unavailable', seo: 'unavailable', analytics: 'unavailable' };

export type SocialPostsPageProps = Readonly<{
  accounts: readonly SocialAccountFacts[];
  /** `projectSocialQueue`'s result: the page never re-decides a post's group or state. */
  queue: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  replyPublications?: readonly SocialPublishedPost[];
  recoverReplyRead?: (post: SocialPublishedPost, failure: SocialInboxReadFailure) => Promise<void>;
  clock: SocialClock;
  intents: SocialPostIntents;
  renderScheduledContext?: (post: SocialQueuedPost) => ReactNode;
  feedback?: ReactNode;
  /** What failed for a draft or a slot search: beside the open composer's send button, otherwise with the feedback. */
  composerFailure?: ReactNode;
  scheduleApprovalPending?: boolean;
  /** The network's mark, from the plugin's declared service marks; absent, cards name the network in words. */
  networkMark: SocialNetworkMark;
  initialTab?: SocialPostsTab;
  tab?: SocialPostsTab;
  initialPublicationKey?: string;
  onTabChange?: (tab: SocialPostsTab) => void;
  historyState?: ReactNode;
  accountsUnavailable?: boolean;
  repliesPaging?: Readonly<{
    hasMore: boolean;
    loading: boolean;
    loadMore: () => void;
  }>;
  initialConditions?: readonly SocialCondition[];
  /** Which optional plugins were discovered; absent, each reads as not installed. */
  plugins?: SocialOptionalPlugins;
  /** Present when the page can publish and schedule a new post itself: the header then offers New post. */
  composer?: Omit<SocialComposerIntents, 'close'>;
  onComposerChange?: (open: boolean) => void;
  /** The post whose detail is open, by its record; null once none is. */
  onOpenPost?: (recordId: string | null) => void;
  composerContextHost?: SocialComposerProps['contextHost'];
  onComposerClose?: () => void;
  campaignIntents?: SocialCampaignIntents;
  /** Open the composer first (a Session journey that asks for a new post). */
  initialCompose?: boolean;
  /** Images the opened composer starts with (Happier Design's Send to Social). */
  initialComposeMedia?: SocialComposerProps['initialMedia'];
  /** The post text the person typed before Design visual, handed back with the images. */
  initialComposeText?: string;
  /** The saved draft those images join. */
  initialComposeDraft?: SocialDraftEntry;
  /** Where that post is saved when it has no draft yet. */
  initialComposeDraftId?: string;
  /** Saved posts without a time, most recently changed first. */
  drafts?: readonly SocialDraftEntry[];
  /** Projects the composer can schedule from; absent, scheduling goes to a Session. */
  scheduleProjects?: readonly SocialScheduleProject[];
  accountProjects?: SocialComposerProps['accountProjects'];
  cloudSites?: SocialComposerProps['sites'];
}>;

/** What every tab reads besides the page's props: the one search and filter, and whether the page is a phone's width. */
type TabProps = SocialPostsPageProps &
  Readonly<{
    query: string;
    onQuery: (value: string) => void;
    conditions: readonly SocialCondition[];
    onConditions: (next: readonly SocialCondition[]) => void;
    /** A phone's width: lists lie flat (no card per item), details push, media sits full width. */
    narrow: boolean;
    onPlacement: (placement: DetailPlacement) => void;
    /** What the last request came to; the open post says it where it covers the page. */
    messages: ReactNode;
  }>;

type ScreenLayoutEvent = Parameters<NonNullable<ScreenProps['onLayout']>>[0];

const NO_CONDITIONS: readonly SocialCondition[] = Object.freeze([]);
/** A card's recovery buttons at normal text, so a card's footer line keeps its height. */
const RECOVERY_HEIGHT = 32;
const MIN_LIST = 360;
const MIN_DETAIL = 420;

type FilterModel = CollectionFilter['model'];
type FilterField = FilterModel['availableFields'][number];

function useSocialFilter(
  t: SocialTranslate,
  fields: readonly FilterField[],
  conditions: readonly SocialCondition[],
  onConditions: (next: readonly SocialCondition[]) => void,
): CollectionFilter {
  const labels = useCollectionConditionEditorLabels();
  return useMemo<CollectionFilter>(
    () => ({
      labels,
      model: {
        availableFields: fields,
        rows: conditions.flatMap((condition) => {
          const field = fields.find(
            (candidate) => candidate.id === condition.fieldId,
          );
          return field === undefined
            ? []
            : [
                {
                  id: socialConditionRowId(condition),
                  fieldId: condition.fieldId,
                  field,
                  operator: condition.operator,
                  values: condition.values,
                  available: true,
                },
              ];
        }),
      },
      onChange: (edit) =>
        onConditions(
          applySocialConditionEdit(
            conditions,
            edit.type === 'clear' || edit.type === 'remove'
              ? edit
              : {
                  ...edit,
                  condition: {
                    fieldId: edit.condition.fieldId as SocialFilterFieldId,
                    operator:
                      edit.condition.operator === 'is_not' ? 'is_not' : 'is',
                    values: edit.condition.values.filter(
                      (value): value is string => typeof value === 'string',
                    ),
                  },
                },
          ),
        ),
      doneLabel: t('plugins.social.filter.done', 'Show posts'),
      testID: 'social.filter',
    }),
    [conditions, fields, labels, onConditions, t],
  );
}

/** The filters open from the search field; a tab with nothing to narrow by offers none. */
function filterHeader(
  filter: CollectionFilter,
): NonNullable<CollectionProps<unknown>['header']> {
  return (slots) => (
    <CollectionToolbar
      slots={slots}
      {...(filter.model.availableFields.length > 0
        ? {
            refine: {
              label: filter.labels.title,
              activeCount: filter.model.rows.length,
              conditions: filter,
            },
          }
        : {})}
    />
  );
}

/** One account leaves nothing to narrow by, unless a condition from before is still in force and has to be cleared. */
function accountFields(
  t: SocialTranslate,
  accounts: readonly SocialAccountFacts[],
  conditions: readonly SocialCondition[],
): readonly FilterField[] {
  if (accounts.length <= 1 && !conditions.some(({ fieldId }) => fieldId === 'account')) return [];
  return [{
    id: 'account',
    label: t('plugins.social.filter.account', 'Account'),
    icon: 'mention',
    kind: 'set',
    operators: ['is', 'is_not'],
    valueOptions: accounts.map((account) => ({
      value: account.id,
      label: accountTitle(account),
    })),
  }];
}

/** A card's few lines of the post, read on without the post's own line breaks. */
const excerpt = (text: string | undefined): string => readableLinks(text ?? '').replace(/\s+/gu, ' ').trim();

const hasMedia = (parts: readonly SocialPartFacts[]): boolean => parts.some((part) => (part.media?.length ?? 0) > 0);

/** When a post goes out, at the end of its card's title line. */
function WhenMark(props: Readonly<{ value: string }>): ReactElement {
  return (
    <Row gap="xsmall" align="center">
      <Icon name="calendar" size="small" tone="secondary" />
      <Text variant="meta" tone="secondary" numberOfLines={1} value={props.value} />
    </Row>
  );
}

/** Where the open post stands: beside its list, or as a page of its own over it (a phone). */
type DetailPlacement = 'beside' | 'pushed' | 'closed';

function useReportOpenPost(recordId: string | null, onOpenPost: SocialPostsPageProps['onOpenPost']): void {
  useLayoutEffect(() => {
    onOpenPost?.(recordId);
    return () => onOpenPost?.(null);
  }, [onOpenPost, recordId]);
}

function PlacedDetail(props: Readonly<{
  recordId: string;
  onOpenPost: SocialPostsPageProps['onOpenPost'];
  pushed: boolean;
  images: ReturnType<typeof usePagePostImages>;
  onPlacement: (placement: DetailPlacement) => void;
  messages: ReactNode;
  children: ReactNode;
}>): ReactElement {
  const { onPlacement, pushed } = props;
  useReportOpenPost(props.recordId, props.onOpenPost);
  useLayoutEffect(() => {
    onPlacement(pushed ? 'pushed' : 'beside');
    return () => onPlacement('closed');
  }, [onPlacement, pushed]);
  return (
    <PagePostImages value={props.images}>
      <Stack grow gap={pushed && props.messages !== null ? "small" : "none"} style={{ minHeight: 0 }}>
        {pushed ? props.messages : null}
        {props.children}
      </Stack>
    </PagePostImages>
  );
}

/** A card's recovery, in the card: the one or two verbs its state offers (DESIGN "pair every state with its next action"). */
function recovery(
  t: SocialTranslate,
  post: SocialQueuedPost,
  intents: SocialPostIntents,
): ReactElement | null {
  switch (post.attention?.kind) {
    case 'missed':
      return (
        <Row gap="small">
          <Button
            title={t('plugins.social.action.postNow', 'Post now')}
            variant="secondary"
            size="small"
            onPress={() => intents.postNow(post)}
            testID={`social.post.${post.id}.postNow`}
          />
          {intents.saveScheduled ? null : <Button
            title={t('plugins.social.action.reschedule', 'Reschedule…')}
            variant="plain"
            size="small"
            onPress={() => intents.reschedule(post)}
            testID={`social.post.${post.id}.reschedule`}
          />}
        </Row>
      );
    case 'mediaMissing':
      return intents.saveScheduled ? null : (
        <Button
          title={t('plugins.social.action.relink', 'Relink file…')}
          variant="secondary"
          size="small"
          onPress={() => intents.relinkFile(post)}
          testID={`social.post.${post.id}.relink`}
        />
      );
    case 'notConfirmed':
      return post.attention.profileUrl ? (
        <Button
          title={t('plugins.social.action.verify', 'Verify on profile')}
          variant="secondary"
          size="small"
          onPress={() => intents.verifyOnProfile(post)}
          testID={`social.post.${post.id}.verify`}
        />
      ) : null;
    case 'partial':
      return (
        <Button
          title={t('plugins.social.action.postRest', 'Post the rest')}
          variant="secondary"
          size="small"
          onPress={() => intents.postTheRest(post)}
          testID={`social.post.${post.id}.postRest`}
        />
      );
    case 'failed':
    case undefined:
      return null;
  }
}

function QueueTab(props: TabProps): ReactElement {
  const images = usePagePostImages();
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const { clock, intents, networkMark } = props;
  const [selected, setSelected] = useState<SocialQueuedPost | null>(null);
  const byKey = useMemo(
    () => new Map(props.queue.map((post) => [post.id, post])),
    [props.queue],
  );
  const published = selected && !byKey.has(selected.id)
    ? props.published.find(post => post.recordId === selected.id) : undefined;
  const detailPost = (selected && byKey.get(selected.id)) || (published ? selected : null);
  const fields = useMemo<readonly FilterField[]>(
    () => [
      ...accountFields(t, props.accounts, props.conditions),
      {
        id: 'state',
        label: t('plugins.social.filter.state', 'State'),
        icon: 'attention',
        kind: 'domain' as const,
        operators: ['is', 'is_not'] as const,
        valueOptions: [
          {
            value: 'needsYou',
            label: t('plugins.social.queue.group.needsYou', 'Needs you'),
          },
          {
            value: 'scheduled',
            label: t('plugins.social.filter.state.scheduled', 'Scheduled'),
          },
        ],
      },
    ],
    [props.accounts, props.conditions, t],
  );
  const filter = useSocialFilter(
    t,
    fields,
    props.conditions,
    props.onConditions,
  );
  const groups = useMemo(
    () => ({
      axis: SOCIAL_QUEUE_GROUPS.map((key) => {
        const days = key === 'needsYou' ? undefined
          : groupDays(props.queue.filter((post) => post.group === key).map((post) => post.scheduledAt), clock);
        return {
          key,
          title: groupTitle(t, key),
          ...(days === undefined ? {} : { description: days }),
          ...(key === 'needsYou' ? { tone: 'attention' as const } : {}),
        };
      }),
      groupOf: (post: SocialQueuedPost) => post.group,
    }),
    [clock, props.queue, t],
  );
  const matches = useCallback(
    (post: SocialQueuedPost) =>
      socialQueueMatches(post, props.query, props.conditions),
    [props.conditions, props.query],
  );
  const model = useHappierCollection({
    items: props.queue,
    keyOf: (post) => post.id,
    groups,
    filter: matches,
    selection: 'single',
    openKey: detailPost?.id ?? null,
    onOpenChange: key => setSelected(key === null ? null : byKey.get(String(key)) ?? null),
  });
  const recovers = props.queue.some(post => recovery(t, post, intents) !== null);
  const anatomy = useMemo<CollectionAnatomy<SocialQueuedPost>>(
    () => ({
      // The mark itself, so a plugin with no mark for this network leaves the card no empty mark box.
      glyph: (post) => networkMark(post.account.network, post.account.networkLabel) ?? null,
      title: (post) => accountTitle(post.account),
      titleSuffix: (post) =>
        post.parts.length > 1 ? (
          <Badge>
            {t('plugins.social.thread.length', '{count} posts', {
              count: post.parts.length,
            })}
          </Badge>
        ) : null,
      titleMeta: (post) => <WhenMark value={whenWords(t, post.scheduledAt, clock)} />,
      description: (post) => post.parts[0]?.text ?? null,
      card: {
        description: (post) => (
          <Text
            variant="body"
            numberOfLines={2}
            value={excerpt(post.parts[0]?.text)}
            testID={`social.post.${post.id}.text`}
          />
        ),
        facts: (post) => {
          const words =
            post.attention === null
              ? null
              : attentionWords(
                  t,
                  post.attention,
                  post.scheduledAt,
                  clock,
                  post.account,
                  post.parts.length,
                );
          return words === null && !hasMedia(post.parts) ? null : (
            <Stack gap="small">
              <PostMediaStrip parts={post.parts}
                {...(post.attention?.kind === 'mediaMissing' ? { missingFile: post.attention.fileName } : {})} />
              {words === null ? null : (
                <Row gap="xsmall" align="center">
                  <HappierStatusDot
                    color={theme.colors[words.tone]}
                  />
                  <Text
                    variant="meta"
                    emphasis="medium"
                    tone={words.tone}
                    value={words.word}
                  />
                  <Text
                    variant="meta"
                    tone="secondary"
                    numberOfLines={1}
                    value={words.reason}
                  />
                </Row>
              )}
            </Stack>
          );
        },
        ...(recovers ? { footer: {
          placement: 'line' as const,
          render: (post: SocialQueuedPost) => recovery(t, post, intents),
          heightAtNormalText: RECOVERY_HEIGHT,
        } } : {}),
      },
      accessibilityLabel: (post) => {
        const words =
          post.attention === null
            ? null
            : attentionWords(
                t,
                post.attention,
                post.scheduledAt,
                clock,
                post.account,
                post.parts.length,
              );
        return [
          accountTitle(post.account),
          whenWords(t, post.scheduledAt, clock),
          words?.word,
          post.parts[0]?.text,
        ]
          .filter(Boolean)
          .join(', ');
      },
      testID: (post) => `social.post.${post.id}`,
      columnTitles: {
        title: t('plugins.social.column.post', 'Post'),
        titleMeta: t('plugins.social.column.when', 'Goes out'),
      },
    }),
    [clock, intents, networkMark, recovers, t, theme],
  );
  return (
    <Collection
      model={model}
      anatomy={anatomy}
      accessibilityLabel={t('plugins.social.queue', 'Queue')}
      presentation="board"
      boardLayout={props.narrow ? 'stackedFlat' : 'stacked'}
      detail="auto"
      minListWidth={MIN_LIST}
      minDetailWidth={MIN_DETAIL}
      preferredListRatio={0.45}
      testID="social.queue"
      header={filterHeader(filter)}
      headerInset
      search={{
        label: t('plugins.social.search', 'Search posts'),
        placeholder: t('plugins.social.search', 'Search posts'),
        value: props.query,
        onValueChange: props.onQuery,
        conditions: filter,
        testID: 'social.search',
      }}
      detailHeader={() => {
        const post = detailPost;
        const partCount = (published ?? post)?.parts.length ?? 0;
        return {
          title: post ? accountTitle(post.account) : '',
          ...(post ? { leading: networkMark(post.account.network, post.account.networkLabel) } : {}),
          subtitle:
            !post
              ? undefined
              : partCount > 1
                ? t(
                    'plugins.social.detail.thread.subtitle',
                    'A thread of {count} posts.',
                    { count: partCount },
                  )
                : t('plugins.social.detail.post.subtitle', 'One post.'),
        };
      }}
      renderDetail={(_key, { pushed }) => {
        const post = detailPost;
        return !post ? null : <PlacedDetail recordId={post.id} onOpenPost={props.onOpenPost} pushed={pushed} images={images} onPlacement={props.onPlacement} messages={props.messages}><SocialDetailScroll key={post.id}><QueuedPostDetail
          post={post}
          published={published}
          clock={clock}
          intents={intents}
          mark={networkMark}
          narrow={pushed && props.narrow}
          agentEdit={published ? undefined : props.renderScheduledContext?.(post)}
        /></SocialDetailScroll></PlacedDetail>;
      }}
      empty={
        <SurfaceState
          kind="empty"
          placement="start"
          title={
            props.queue.length === 0
              ? t('plugins.social.queue.empty', 'Nothing queued')
              : t('plugins.social.queue.noMatch', 'No posts match')
          }
          description={
            props.queue.length === 0
              ? t(
                  'plugins.social.queue.empty.description',
                  'Ask an agent to draft a post. Scheduled posts appear here until they go out.',
                )
              : t(
                  'plugins.social.queue.noMatch.description',
                  'Change the search or the filters to see more posts.',
                )
          }
          {...(props.queue.length === 0
            ? {
                action: {
                  label: t(
                    'plugins.social.action.draftWithAgent',
                    'Draft with agent',
                  ),
                  onPress: intents.draftWithAgent,
                },
              }
            : {})}
          testID="social.queue.empty"
        />
      }
    />
  );
}

function dayKey(at: number, clock: SocialClock): string {
  return String(socialCalendarDays(at, clock.now, clock.timeZone));
}

/** A published post's quiet facts: its two headline numbers and its replies, with the new ones said. */
function publishedFacts(t: SocialTranslate, post: SocialPublishedPost, locale: string): string {
  const waiting = post.replies.filter((reply) => reply.answered === false).length;
  const { views, likes } = post.metrics?.counts ?? {};
  const metrics = views === undefined || likes === undefined ? null
    : [
        views === 1 ? t('plugins.social.published.viewsOne', '1 view')
          : t('plugins.social.published.views', '{count} views', { count: compactNumber(views, locale) }),
        likes === 1 ? t('plugins.social.published.likesOne', '1 like')
          : t('plugins.social.published.likes', '{count} likes', { count: compactNumber(likes, locale) }),
      ].join(' · ');
  const replies = post.replies.length === 0 ? null
    : post.replies.length === 1
      ? waiting === 0 ? t('plugins.social.published.repliesOne', '1 reply') : t('plugins.social.published.repliesNewOne', '1 new reply')
    : waiting === 0
      ? t('plugins.social.published.replies', '{count} replies', { count: post.replies.length })
      : t('plugins.social.published.repliesNew', '{count} replies, {waiting} new', { count: post.replies.length, waiting });
  return [metrics, replies].filter(Boolean).join(' · ');
}

const PUBLISHED_GROUP_DAY_OPTIONS: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
};

const PUBLISHED_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
};

function PublishedTab(props: TabProps): ReactElement {
  const images = usePagePostImages();
  const t = usePluginTranslation();
  const { clock, intents, networkMark } = props;
  const [openKey, setOpenKey] = useState<string | null>();
  const initialPost = props.initialPublicationKey === undefined ? undefined
    : props.published.find(post => post.publicToken === props.initialPublicationKey);
  const fields = useMemo(
    () => accountFields(t, props.accounts, props.conditions),
    [props.accounts, props.conditions, t],
  );
  const filter = useSocialFilter(
    t,
    fields,
    props.conditions,
    props.onConditions,
  );
  const groups = useMemo(() => {
    const days = new Map<string, number>();
    for (const post of props.published) {
      const k = dayKey(post.publishedAt, clock);
      if (!days.has(k)) days.set(k, post.publishedAt);
    }
    return {
      axis: [...days]
        .sort((left, right) => right[1] - left[1])
        .map(([key, at]) => ({
          key,
          title: formatSocialDateTime(
            clock.locale,
            clock.timeZone,
            'publishedGroupDay',
            PUBLISHED_GROUP_DAY_OPTIONS,
            at,
          ),
        })),
      groupOf: (post: SocialPublishedPost) => dayKey(post.publishedAt, clock),
    };
  }, [clock, props.published]);
  const matches = useCallback(
    (post: SocialPublishedPost) =>
      socialPublishedMatches(post, props.query, props.conditions),
    [props.conditions, props.query],
  );
  const model = useHappierCollection({
    items: props.published,
    keyOf: (post) => post.recordId,
    groups,
    filter: matches,
    order: (left, right) => right.publishedAt - left.publishedAt,
    selection: 'single',
    openKey: openKey === undefined ? initialPost?.recordId ?? null : openKey,
    onOpenChange: setOpenKey,
  });
  const anatomy = useMemo<CollectionAnatomy<SocialPublishedPost>>(
    () => ({
      // The mark itself, so a plugin with no mark for this network leaves the card no empty mark box.
      glyph: (post) => networkMark(post.account.network, post.account.networkLabel) ?? null,
      title: (post) => accountTitle(post.account),
      titleSuffix: (post) =>
        post.parts.length > 1 ? (
          <Badge>
            {t('plugins.social.thread.length', '{count} posts', {
              count: post.parts.length,
            })}
          </Badge>
        ) : null,
      titleMeta: (post) =>
        formatSocialDateTime(
          clock.locale,
          clock.timeZone,
          'publishedTime',
          PUBLISHED_TIME_OPTIONS,
          post.publishedAt,
        ),
      description: (post) => post.parts[0]?.text ?? null,
      card: {
        description: (post) => (
          <Text
            variant="body"
            numberOfLines={2}
            value={excerpt(post.parts[0]?.text)}
          />
        ),
        facts: (post) => {
          const facts = publishedFacts(t, post, clock.locale);
          return facts === '' && !hasMedia(post.parts) ? null : (
            <Stack gap="small">
              <PostMediaStrip parts={post.parts} />
              {facts === '' ? null : <Text variant="meta" tone="secondary" numberOfLines={1} value={facts} />}
            </Stack>
          );
        },
      },
      accessibilityLabel: (post) =>
        [accountTitle(post.account), post.parts[0]?.text]
          .filter(Boolean)
          .join(', '),
      testID: (post) => `social.published.${post.id}`,
      columnTitles: { title: t('plugins.social.column.post', 'Post') },
    }),
    [clock, networkMark, t],
  );
  const byKey = useMemo(
    () => new Map(props.published.map((post) => [post.recordId, post])),
    [props.published],
  );
  return (
    <Collection
      model={model}
      anatomy={anatomy}
      accessibilityLabel={t('plugins.social.published', 'Published')}
      presentation="board"
      boardLayout={props.narrow ? 'stackedFlat' : 'stacked'}
      detail="auto"
      minListWidth={MIN_LIST}
      minDetailWidth={MIN_DETAIL}
      preferredListRatio={0.45}
      testID="social.published"
      header={filterHeader(filter)}
      headerInset
      search={{
        label: t('plugins.social.search.published', 'Search posts and replies'),
        placeholder: t(
          'plugins.social.search.published',
          'Search posts and replies',
        ),
        value: props.query,
        onValueChange: props.onQuery,
        conditions: filter,
        testID: 'social.search',
      }}
      detailHeader={(key) => {
        const post = byKey.get(String(key));
        return {
          title: post ? accountTitle(post.account) : '',
          ...(post ? { leading: networkMark(post.account.network, post.account.networkLabel) } : {}),
        };
      }}
      renderDetail={(key, { pushed }) => {
        const post = byKey.get(String(key));
        return post === undefined ? null : (
          <PlacedDetail recordId={post.recordId} onOpenPost={props.onOpenPost} pushed={pushed} images={images} onPlacement={props.onPlacement} messages={props.messages}>
            <SocialDetailScroll key={post.recordId}>
              <PublishedPostDetail post={post} clock={clock} intents={intents} mark={networkMark} narrow={pushed && props.narrow} />
            </SocialDetailScroll>
          </PlacedDetail>
        );
      }}
      empty={
        <SurfaceState
          kind="empty"
          placement="start"
          title={
            props.published.length === 0
              ? t('plugins.social.published.empty', 'Nothing published yet')
              : t('plugins.social.queue.noMatch', 'No posts match')
          }
          description={
            props.published.length === 0
              ? t(
                  'plugins.social.published.empty.description',
                  'Posts your agents send land here with their numbers and replies.',
                )
              : t(
                  'plugins.social.queue.noMatch.description',
                  'Change the search or the filters to see more posts.',
                )
          }
          testID="social.published.empty"
        />
      }
    />
  );
}

/** The Calendar with the pressed post opened under it, in the same detail the Queue and Published lists use. */
function CalendarTab(props: TabProps): ReactElement {
  const t = usePluginTranslation();
  const [selection, setSelection] = useState<{
    entry: SocialCalendarEntry; queued?: SocialQueuedPost; proposedDay?: string;
  } | null>(null);
  const select = (entry: SocialCalendarEntry, proposedDay?: string) => ({
    entry,
    queued: entry.kind === 'queued' ? props.queue.find(post => post.id === entry.postId) : undefined,
    proposedDay,
  });
  const open = selection?.entry;
  const currentQueued = open?.kind === 'queued' ? props.queue.find(post => post.id === open.postId) : undefined;
  const published = open && !currentQueued ? props.published.find(post => post.recordId === open.postId) : undefined;
  const queued = currentQueued ?? (published ? selection?.queued : undefined);
  useReportOpenPost(queued?.id ?? published?.recordId ?? null, props.onOpenPost);
  const page = (
    <Stack gap="large">
      <SocialCalendar
        accounts={props.accounts}
        queue={props.queue}
        published={props.published}
        clock={props.clock}
        networkMark={props.networkMark}
        narrow={props.narrow}
        selectedKey={open?.key ?? null}
        onOpen={(entry) => setSelection((current) => current?.entry.key === entry.key ? null : select(entry))}
        onProposeDate={props.intents.saveScheduled ? (entry, proposedDay) => setSelection(select(entry, proposedDay)) : undefined}
        historyState={props.historyState}
      />
      {queued || published ? (
        <Stack gap="small" testID="social.calendar.detail">
          <Row gap="small" align="center">
            <Stack grow>
              <Text variant="title" value={accountTitle((queued ?? published)!.account)} />
            </Stack>
            <Button title={t('plugins.social.calendar.close', 'Close')} variant="plain" size="small"
              onPress={() => setSelection(null)} testID="social.calendar.detail.close" />
          </Row>
          {queued ? <>
            {published ? null : props.renderScheduledContext?.(queued)}
            <QueuedPostDetail key={`${queued.id}:${selection?.proposedDay ?? ''}`} post={queued} published={published} clock={props.clock}
              intents={props.intents} mark={props.networkMark} narrow={props.narrow} proposedLocalDay={selection?.proposedDay} />
          </> : (
            <PublishedPostDetail key={published!.recordId} post={published!} clock={props.clock} intents={props.intents} mark={props.networkMark} narrow={props.narrow} />
          )}
        </Stack>
      ) : null}
    </Stack>
  );
  // Wider, the month grid keeps the page's whole width, which a scroll area would hold to the reading column.
  return props.narrow ? <SocialDetailScroll>{page}</SocialDetailScroll> : page;
}

type ReplyEntry = Readonly<{ reply: SocialReply; post: SocialPublishedPost }>;

const replyEntryKey = ({ post, reply }: ReplyEntry) =>
  JSON.stringify([post.recordId, reply.postId, reply.id]);

function RepliesTab(props: TabProps): ReactElement {
  const images = usePagePostImages();
  const t = usePluginTranslation();
  const { clock, intents, networkMark } = props;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const fields = useMemo(
    () => accountFields(t, props.accounts, props.conditions),
    [props.accounts, props.conditions, t],
  );
  const filter = useSocialFilter(
    t,
    fields,
    props.conditions,
    props.onConditions,
  );
  const publications = props.replyPublications ?? props.published;
  const entries = useMemo(
    () => publications.flatMap(post => post.replies.map(reply => ({ reply, post }))),
    [publications],
  );
  const readFailures = useMemo(
    () => publications.flatMap(post => (post.replyReadFailures ?? []).map(failure => ({ post, failure }))),
    [publications],
  );
  const matches = useCallback(
    (entry: ReplyEntry) =>
      socialReplyMatches(
        entry.reply,
        entry.post,
        props.query,
        props.conditions,
      ),
    [props.conditions, props.query],
  );
  const model = useHappierCollection({
    items: entries,
    keyOf: replyEntryKey,
    filter: matches,
    order: (left, right) =>
      Number(left.reply.answered === true) - Number(right.reply.answered === true) ||
      right.reply.at - left.reply.at,
    selection: 'single',
    openKey,
    onOpenChange: setOpenKey,
  });
  const anatomy = useMemo<CollectionAnatomy<ReplyEntry>>(
    () => ({
      // The mark itself, so a plugin with no mark for this network leaves the card no empty mark box.
      glyph: (entry) => networkMark(entry.post.account.network, entry.post.account.networkLabel) ?? null,
      title: (entry) => entry.reply.author.name,
      titleSuffix: (entry) => (
        <Text
          variant="meta"
          tone="secondary"
          value={entry.reply.author.handle}
        />
      ),
      byline: (entry) =>
        entry.reply.answered === true
          ? t('plugins.social.reply.answered', 'You replied')
          : t('plugins.social.reply.on', 'On \u201C{post}\u201D', {
              post: entry.reply.postText ?? entry.post.parts[0]?.text ?? '',
            }),
      description: (entry) => entry.reply.text,
      action: (entry) =>
        entry.reply.answered === true ? null : (
          <Button
            title={t(
              'plugins.social.action.replyWithAgent',
              'Reply with agent',
            )}
            variant="secondary"
            size="small"
            onPress={() => intents.replyWithAgent(entry.reply, entry.post)}
            testID={`social.reply.${entry.reply.id}.agent`}
          />
        ),
      accessibilityLabel: (entry) =>
        `${entry.reply.author.name}, ${entry.reply.text}`,
      testID: (entry) => `social.reply.${entry.reply.id}`,
      columnTitles: { title: t('plugins.social.column.reply', 'Reply') },
    }),
    [intents, networkMark, t],
  );
  const byKey = useMemo(
    () => new Map(entries.map((entry) => [replyEntryKey(entry), entry])),
    [entries],
  );
  if (entries.length === 0 && readFailures.length === 0 && props.repliesPaging?.loading) {
    return <LoadingState title={t('plugins.social.replies.loading', 'Reading replies')} />;
  }
  const loadMoreButton = props.repliesPaging?.hasMore ? (
    <Button
      title={t('plugins.social.replies.loadMore', 'Load more replies')}
      variant="secondary"
      size="small"
      disabled={props.repliesPaging.loading}
      onPress={props.repliesPaging.loadMore}
      testID="social.replies.loadMore"
    />
  ) : null;
  return (
    <Stack gap="medium" grow style={{ minHeight: 0 }}>
      <Collection
        model={model}
        anatomy={anatomy}
        accessibilityLabel={t('plugins.social.replies', 'Replies')}
        presentation="list"
        detail="auto"
        minListWidth={MIN_LIST}
        minDetailWidth={MIN_DETAIL}
        preferredListRatio={0.45}
        testID="social.replies"
        header={filterHeader(filter)}
        headerInset
        search={{
          label: t('plugins.social.search.replies', 'Search replies'),
          placeholder: t('plugins.social.search.replies', 'Search replies'),
          value: props.query,
          onValueChange: props.onQuery,
          conditions: filter,
          testID: 'social.search',
        }}
        detailHeader={(key) => ({
          title: byKey.get(String(key))?.reply.author.name ?? '',
        })}
        renderDetail={(key, { pushed }) => {
          const entry = byKey.get(String(key));
          return entry === undefined ? null : (
            <PlacedDetail recordId={entry.post.recordId} onOpenPost={props.onOpenPost} pushed={pushed} images={images} onPlacement={props.onPlacement} messages={props.messages}>
              <SocialDetailScroll key={entry.post.recordId}>
                <PublishedPostDetail
                  post={entry.post}
                  replyPostId={entry.reply.postId}
                  clock={clock}
                  intents={intents}
                  mark={networkMark}
                  narrow={pushed && props.narrow}
                />
              </SocialDetailScroll>
            </PlacedDetail>
          );
        }}
        empty={readFailures.length === 0 ? (
          <SurfaceState
            kind="empty"
            placement="start"
            title={t('plugins.social.replies.empty', 'No replies yet')}
            description={t(
              'plugins.social.replies.empty.description',
              'Replies to your posts gather here, across every account.',
            )}
            testID="social.replies.empty"
          />
        ) : null}
      />
      {readFailures.map(({ post, failure }) => {
        const key = JSON.stringify([post.recordId, failure.postId]);
        if (failure.code === 'unsupported_by_provider') {
          return <ErrorState key={key} layout="line" kind="unavailable"
            title={t('plugins.social.replies.scope', 'This connection cannot read comments. Open the post to see the conversation.')}
            action={<Button title={failure.postUrl} variant="plain" size="small" onPress={() => intents.openLink(failure.postUrl)} />} />;
        }
        const recover = props.recoverReplyRead;
        return <ErrorState key={key} layout="line"
          title={t('plugins.social.replies.error', 'Could not load replies')}
          description={failure.postUrl}
          onRetry={recover ? () => recover(post, failure) : undefined}
          retryLabel={failure.code === 'reconnect_required' ? t('plugins.social.settings.reconnect', 'Reconnect') : undefined} />;
      })}
      {loadMoreButton}
    </Stack>
  );
}

/**
 * Growth → Social → Posts (Growth Pack lab R3 `socialHub:unified`): the queue first, with what needs the person
 * leading, then what went out and what came back. One header, one tab strip, one search with its filter funnel; the
 * detail is the shared thread preview the Session approval card draws.
 */
export function SocialPostsPage(props: SocialPostsPageProps): ReactElement {
  const t = usePluginTranslation();
  const surface = useSurfaceContext();
  const [size, setSize] = useState<Readonly<{ width: number; height: number }> | null>(null);
  // Measured width decides; before the first measurement a phone platform stands in, so a phone never flashes cards.
  const compact = size === null
    ? surface.platform === 'ios' || surface.platform === 'android'
    : resolveHappierViewportClass(size) === 'compact';
  // The host's details pane narrows this page to a column: the queue beside an open post keeps its cards, and keeps
  // them until the closing pane has given the width back. A post over the page (a phone) is the page.
  const [beside, setBeside] = useState(false);
  const [pushed, setPushed] = useState(false);
  const onPlacement = useCallback((placement: DetailPlacement) => {
    setPushed(placement === 'pushed');
    if (placement !== 'closed') setBeside(placement === 'beside');
  }, []);
  const narrow = compact && !beside;
  const onLayout = useCallback((event: ScreenLayoutEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
  }, []);
  const [localTab, setLocalTab] = useState<SocialPostsTab>(props.initialTab ?? 'queue');
  const tab = props.tab ?? localTab;
  // What the open Composer started from; null while it is closed.
  const [composing, setComposing] = useState<Pick<SocialComposerProps, 'initialMedia' | 'initialText' | 'initialDraft' | 'slot'> | null>(() =>
    props.initialCompose === true && props.composer !== undefined ? {
      ...(props.initialComposeMedia ? { initialMedia: props.initialComposeMedia } : {}),
      ...(props.initialComposeText ? { initialText: props.initialComposeText } : {}),
      ...(props.initialComposeDraft ? { initialDraft: props.initialComposeDraft }
        : props.initialComposeDraftId ? { slot: { id: props.initialComposeDraftId } } : {}),
    } : null);
  const showComposer = (start: typeof composing) => {
    setComposing(start);
    props.onComposerChange?.(start !== null);
  };
  // The confirmation of the Composer's last settled submission, until the person moves on.
  const [posted, setPosted] = useState<SocialComposerPosted | null>(null);
  const plugins = props.plugins ?? NO_OPTIONAL_PLUGINS;
  const [query, setQuery] = useState('');
  const [conditions, setConditions] = useState<readonly SocialCondition[]>(
    props.initialConditions ?? NO_CONDITIONS,
  );
  const [previousTab, setPreviousTab] = useState(tab);
  if (previousTab !== tab) {
    // A filter belongs to the list it narrows.
    setPreviousTab(tab);
    setPosted(null);
    setConditions(NO_CONDITIONS);
    setQuery('');
  }
  const onTabChange = props.onTabChange;
  const controlled = props.tab !== undefined;
  const onTab = useCallback((next: string) => {
    const chosen = SOCIAL_POSTS_TABS.find(candidate => candidate === next);
    if (chosen === undefined) return;
    if (!controlled) setLocalTab(chosen);
    onTabChange?.(chosen);
  }, [controlled, onTabChange]);
  const queueEmpty = tab === 'queue' && props.queue.length === 0;
  const header = pushed ? null : (
    <PageHeader
      title={t('plugins.social.title', 'Social')}
      description={t(
        'plugins.social.description',
        'What your agents post, when it goes out, and what comes back.',
      )}
      // The empty queue's own state carries Draft with agent; the header never repeats it beside it.
      {...(props.accounts.length === 0
        ? {}
        : {
            actions: (
              <Row gap="small">
                {queueEmpty ? null : (
                  <Button
                    title={t(
                      'plugins.social.action.draftWithAgent',
                      'Draft with agent',
                    )}
                    variant="secondary"
                    onPress={props.intents.draftWithAgent}
                    testID="social.draft"
                  />
                )}
                {props.composer ? (
                  <Button
                    title={t('plugins.social.action.newPost', 'New post')}
                    // An empty queue has one filled button: the one in its own state, which says what to do first.
                    variant={queueEmpty && !props.historyState ? 'secondary' : 'primary'}
                    onPress={() => { setPosted(null); showComposer({}); }}
                    testID="social.newPost"
                  />
                ) : null}
              </Row>
            ),
          })}
    />
  );
  let connectionNotice: ReactElement | null = null;
  if (props.accounts.length === 0 && !props.accountsUnavailable) {
    const notice = {
      title: t('plugins.social.noAccount', 'Connect an account to post'),
      description: t(
        'plugins.social.noAccount.description',
        'Choose an account for publishing. You can set approval preferences in Action settings.',
      ),
      testID: 'social.noAccount',
    };
    const label = t('plugins.social.noAccount.action', 'Open Settings → Social');
    if (!composing && tab !== 'replies' && props.queue.length === 0 && props.published.length === 0 && !props.drafts?.length && !props.historyState) {
      return (
        <Screen testID="social.posts">
          {header}
          <EmptyState
            {...notice}
            layout="page"
            scene="firstRun"
            action={<Button title={label} onPress={() => props.intents.openSettings()} />}
          />
        </Screen>
      );
    }
    // One line: a filling state would push the tabs or the composer to the foot of the page.
    connectionNotice = <SurfaceState {...notice} kind="empty" size="line" action={{ label, onPress: () => props.intents.openSettings() }} />;
  }
  const needsYou = countSocialNeedsYou(props.queue);
  const unanswered = countUnansweredReplies(props.replyPublications ?? props.published);
  const messages = props.feedback || props.composerFailure ? <>{props.feedback}{props.composerFailure}</> : null;
  const shared = {
    ...props,
    // Taking a post back is moving on: "Scheduled 1 post." never stays above a queue without it.
    intents: { ...props.intents, cancel: (post: SocialQueuedPost) => { setPosted(null); props.intents.cancel(post); } },
    query,
    onQuery: setQuery,
    conditions,
    onConditions: setConditions,
    narrow,
    onPlacement,
    messages,
  };
  if (composing && props.composer) {
    const composer = props.composer;
    return (
      <Screen testID="social.posts" onLayout={onLayout}>
        <SocialComposer
          notices={<>{props.feedback}{connectionNotice}</>}
          submitFailure={props.composerFailure}
          scheduleApprovalPending={props.scheduleApprovalPending}
          accounts={props.accounts}
          campaigns={projectSocialCampaigns({ queue: props.queue, published: props.published, now: props.clock.now })}
          clock={props.clock}
          networkMark={props.networkMark}
          narrow={narrow}
          design={plugins.design}
          seo={plugins.seo}
          intents={{ ...composer, close: (result) => { showComposer(null); setPosted(result ?? null); props.onComposerClose?.(); } }}
          {...(props.composerContextHost ? { contextHost: props.composerContextHost } : {})}
          {...composing}
          {...(props.scheduleProjects ? { projects: props.scheduleProjects } : {})}
          {...(props.accountProjects === undefined ? {} : { accountProjects: props.accountProjects })}
          {...(props.cloudSites ? { sites: props.cloudSites } : {})}
        />
      </Screen>
    );
  }
  const draftStore = props.composer?.draftStore;
  const queuePanel = props.historyState ?? <QueueTab {...shared} />;
  const panel =
    tab === 'calendar' ? (
      <CalendarTab {...shared} />
    ) : tab === 'replies' ? (
      <RepliesTab {...shared} />
    ) : tab === 'queue' ? (draftStore && props.drafts ? (
      <Stack gap="medium" grow style={{ minHeight: 0 }}>
        {pushed ? null : <SocialDrafts drafts={props.drafts} accounts={props.accounts}
          onOpen={draft => { setPosted(null); showComposer({ initialDraft: draft }); }}
          write={draftStore.write} />}
        {queuePanel}
      </Stack>
    ) : queuePanel) : props.historyState ?? (tab === 'campaigns' ? (
      <SocialCampaigns
        queue={props.queue}
        published={props.published}
        clock={props.clock}
        networkMark={props.networkMark}
        narrow={narrow}
        seo={plugins.seo}
        intents={props.campaignIntents ?? { draftForCampaign: () => props.intents.draftWithAgent() }}
      />
    ) : (
      <PublishedTab {...shared} />
    ));
  return (
    <PostImagesProvider read={props.composer?.previewImage}>
    <Screen testID="social.posts" onLayout={onLayout}>
      {header}
      {pushed ? null : messages}
      {connectionNotice}
      {posted && !pushed ? (
        <ContentInset>
          <Stack gap="small" testID="social.posted">
            <Row gap="small" align="center">
              <Text
                variant="body"
                value={[
                  posted.published === 1 ? t('plugins.social.posted.nowOne', 'Posted to 1 account.') : posted.published > 1 ? t('plugins.social.posted.now', 'Posted to {count} accounts.', { count: posted.published }) : '',
                  posted.scheduled === 1 ? t('plugins.social.posted.scheduledOne', 'Scheduled 1 post.') : posted.scheduled > 1 ? t('plugins.social.posted.scheduled', 'Scheduled {count} posts.', { count: posted.scheduled }) : '',
                  posted.approvalRequested === 1 ? t('plugins.social.posted.approvalOne', 'Awaiting approval for 1 account.') : posted.approvalRequested > 1
                    ? t('plugins.social.posted.approval', 'Awaiting approval for {count} accounts.', { count: posted.approvalRequested }) : '',
                ].filter(Boolean).join(' ')}
              />
              {posted.published > 0 && tab !== 'published' ? (
                <Button title={t('plugins.social.posted.view', 'View posts')} variant="plain" size="small"
                  onPress={() => onTab('published')} testID="social.posted.view" />
              ) : null}
              {posted.scheduled > 0 && tab !== 'queue' ? (
                <Button title={t('plugins.social.posted.viewQueue', 'View queue')} variant="plain" size="small"
                  onPress={() => onTab('queue')} testID="social.posted.viewQueue" />
              ) : null}
            </Row>
            {posted.publications.map(({ account, posts, historyError }) => {
              // Everything else is under View posts; without its history row, this link is the only way back to the post.
              if (!historyError) return null;
              const first = posts?.[0];
              const key = accountKey(account.accountId, account.service.localId, account.service.pluginId);
              const facts = props.accounts.find(({ id, network, service }) => accountKey(id, network, service?.pluginId) === key);
              return (
                <Stack key={key} gap="small">
                  <Text variant="body" value={t('plugins.social.posted.historyUnsaved', 'History could not be saved for {account}.',
                    { account: facts ? accountTitle(facts) : account.accountId })} />
                  {first ? <Button title={first.url} variant="plain" size="small"
                    onPress={() => props.intents.openLink(first.url)} /> : null}
                </Stack>
              );
            })}
          </Stack>
        </ContentInset>
      ) : null}
      <Tabs
        tabList={pushed ? 'host' : 'shown'}
        value={tab}
        onValueChange={onTab}
        ariaLabel={t('plugins.social.tabs', 'Posts')}
        sharedPanel={panel}
        layout="fill"
        testID="social.tabs"
      >
        <Tabs.Item
          value="queue"
          title={t('plugins.social.tab.queue', 'Queue')}
          {...(props.queue.length === 0
            ? {}
            : {
                badge: String(props.queue.length),
                ...(needsYou > 0 ? { badgeTone: 'warning' as const } : {}),
              })}
        />
        <Tabs.Item
          value="calendar"
          title={t('plugins.social.tab.calendar', 'Calendar')}
        />
        <Tabs.Item
          value="campaigns"
          title={t('plugins.social.tab.campaigns', 'Campaigns')}
        />
        <Tabs.Item
          value="published"
          title={t('plugins.social.tab.published', 'Published')}
        />
        <Tabs.Item
          value="replies"
          title={t('plugins.social.tab.replies', 'Replies')}
          {...(unanswered === 0 ? {} : { badge: String(unanswered) })}
        />
      </Tabs>
    </Screen>
    </PostImagesProvider>
  );
}

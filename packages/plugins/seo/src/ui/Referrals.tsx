/**
 * Where visits come from: Organic search (Google and Bing, as each engine reports them), AI referrals and Social
 * referrals side by side, then Social referrals by post, each row opening its post. Every number keeps its source; one that a
 * missing plugin or unconnected source cannot supply says so in place and is never drawn as 0.
 */
import * as React from 'react';
import type { SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';
import { SECTION_INSET } from './parts.js';
import { inSentence, type SeoWords } from './words.js';
import {
  Action,
  Button,
  Collection,
  ContentInset,
  HappierChevron,
  ItemGroup,
  LoadingState,
  Row,
  Stack,
  Text,
  useHappierCollection,
  usePluginTheme,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui';
import {
  sourceSetup,
  formatPercent,
  isOne,
  measureText,
  rate,
  type SeoMeasure,
} from './sources.js';

export type SeoReferralColumn = Readonly<{
  id: 'organic' | 'ai' | 'social';
  title: string;
  line: string;
  total: SeoMeasure;
  unit: string;
  rows: readonly Readonly<{ name: string; value: SeoMeasure }>[];
  signups: SeoMeasure;
}>;

export type SeoReferralPost = Readonly<{
  /** Social's publication key; null for network visits with no tagged link. */
  targetKey: string | null;
  title: string;
  when: string | null;
  visits: SeoMeasure;
  /** Null while the site has no goal event to count. */
  signups: SeoMeasure | null;
}>;

export type SeoReferralsProps = Readonly<{
  columns: readonly SeoReferralColumn[];
  /** Null until a grouped per-post attribution read is available for this site. */
  posts: readonly SeoReferralPost[] | null;
  /** The posts' numbers or their words are still being read. */
  readingPosts?: boolean;
  hasMorePosts?: boolean;
  analyticsMissing: boolean;
  analyticsFailure?: SeoFailure;
  retryAnalytics?: () => void;
  goalEvent?: string | null;
  onChooseGoal?: () => void;
  openPostError?: SeoFailure;
  retryOpenPost?: () => void;
  onOpenPost: (targetKey: string) => void;
  onAddAnalytics: () => void;
  /** Bots that visited, once Analytics answers for this site. */
  bots?: React.ReactNode;
}>;

function goalLabel(goalEvent: string | null | undefined, one: boolean, { text }: SeoWords) {
  if (goalEvent) return one ? text('plugins.seo.ui.conversion', 'Conversion') : text('plugins.seo.ui.conversions', 'Conversions');
  return one ? text('plugins.seo.ui.signUp', 'Sign-up') : text('plugins.seo.ui.signUps', 'Sign-ups');
}

const goalsText = (count: SeoMeasure, goalEvent: string | null | undefined, words: SeoWords) =>
  `${measureText(count, words)} ${inSentence(goalLabel(goalEvent, isOne(count), words), words.locale)}`;

function Column(
  props: Readonly<{ column: SeoReferralColumn; goalEvent: string | null | undefined }>,
) {
  const words = useSeoWords();
  const { column } = props;
  const conversion = rate(column.signups, column.total);
  return (
    <Stack
      grow
      gap="small"
      style={{ flexBasis: 0, minWidth: 220 }}
      testID={`seo-referrals-${column.id}`}
    >
      <Stack gap="none">
        <Text variant="label" emphasis="semiBold" value={column.title} />
        <Text variant="meta" tone="secondary" value={column.line} />
      </Stack>
      {column.total.kind === 'measured' || column.rows.length === 0 ? (
        <Row gap="xsmall" align="baseline">
          <Text
            variant="title"
            value={measureText(column.total, words)}
            testID={`seo-referrals-${column.id}-total`}
          />
          {column.total.kind === 'measured' ? (
            <Text variant="meta" tone="secondary" value={column.unit} />
          ) : null}
        </Row>
      ) : null}
      {column.rows.map((row) => (
        <Row key={row.name} gap="medium">
          <Stack grow>
            <Text variant="meta" value={row.name} />
          </Stack>
          <Text
            variant="meta"
            tone="secondary"
            value={measureText(row.value, words)}
          />
        </Row>
      ))}
      <Text
        variant="meta"
        tone="secondary"
        value={
          column.signups.kind === 'measured'
            ? `${goalsText(column.signups, props.goalEvent, words)}${conversion.kind === 'measured' ? ` · ${formatPercent(conversion.value, words.locale)}` : ''}`
            : `${goalLabel(props.goalEvent, false, words)} ${measureText(column.signups, words)}`
        }
      />
    </Stack>
  );
}

const postKey = (post: SeoReferralPost) => post.targetKey ?? 'unlinked';

/** The posts as a table (lab `sposts`): what each brought, and the visits no tagged link accounts for. */
function ReferralPosts(props: Readonly<{
  posts: readonly SeoReferralPost[];
  goalEvent: string | null | undefined;
  /** Omitted while nothing can open a post. */
  onOpenPost?: (targetKey: string) => void;
}>) {
  const words = useSeoWords();
  const { text } = words;
  const { goalEvent, onOpenPost } = props;
  const theme = usePluginTheme();
  const model = useHappierCollection({
    items: props.posts,
    keyOf: postKey,
    openKey: null,
    onOpenChange: (key) => { if (key !== null) onOpenPost?.(key); },
  });
  const opens = React.useCallback((post: SeoReferralPost) => onOpenPost !== undefined && post.targetKey !== null, [onOpenPost]);
  const anatomy = React.useMemo<CollectionAnatomy<SeoReferralPost>>(() => {
    const title = (post: SeoReferralPost) => post.targetKey ? post.title || text('plugins.seo.ui.socialPost', 'Social post')
      : text('plugins.seo.ui.notLinkedToAPost', 'Not linked to a post');
    const visits = (post: SeoReferralPost) => isOne(post.visits)
      ? text('plugins.seo.ui.visit', '{count} visit', { count: measureText(post.visits, words) })
      : text('plugins.seo.ui.visits', '{count} visits', { count: measureText(post.visits, words) });
    const shareText = (post: SeoReferralPost) => {
      const share = post.signups ? rate(post.signups, post.visits) : null;
      return share?.kind === 'measured' ? formatPercent(share.value, words.locale) : null;
    };
    const figure = (
      key: string, name: string, priority: number, value: (post: SeoReferralPost) => string,
      look: (post: SeoReferralPost) => Pick<React.ComponentProps<typeof Text>, 'tone' | 'emphasis'> = () => ({}),
    ): CollectionField<SeoReferralPost> => ({
      key, title: name, minWidth: 88, priority, align: 'end',
      // Visits no link explains stand back as a whole row.
      render: (post) => <Text variant="body" value={value(post)} {...(post.targetKey === null ? { tone: 'secondary' as const } : look(post))} />,
    });
    return {
      glyph: () => null,
      loadingGlyph: false,
      title,
      titleTruncates: true,
      titleQuiet: (post) => post.targetKey === null,
      titleSuffix: (post) => post.targetKey ? post.when : text('plugins.seo.ui.aNetworkSentThemBut', 'A network sent them, but no tagged link says which post'),
      // Without its columns (a phone) the row says the same figures under its title.
      byline: (post, layout) => layout?.fieldColumns ? null
        : [post.when, visits(post), post.signups && goalsText(post.signups, goalEvent, words), post.signups?.kind === 'measured' && post.signups.value > 0 && shareText(post)].filter(Boolean).join(' · '),
      fields: [
        figure('visits', text('plugins.seo.ui.visitsColumn', 'Visits'), 3, (post) => measureText(post.visits, words)),
        // Nothing counts as a sign-up until the site has a goal.
        ...(props.posts.some((post) => post.signups !== null) ? [
          figure('signups', goalLabel(goalEvent, false, words), 2, (post) => post.signups ? measureText(post.signups, words) : '\u2014',
            (post) => post.signups?.kind === 'measured' && post.signups.value > 0 ? { tone: 'success', emphasis: 'semiBold' } : {}),
          figure('rate', text('plugins.seo.ui.rate', 'Rate'), 1, (post) => shareText(post) ?? '\u2014', () => ({ tone: 'secondary' })),
        ] : []),
      ],
      accessibilityLabel: (post) => [title(post), post.when, visits(post), post.signups && goalsText(post.signups, goalEvent, words)].filter(Boolean).join(', '),
      accessibilityHint: (post) => opens(post) ? text('plugins.seo.ui.openPost', 'Open post') : undefined,
      columnTitles: { title: text('plugins.seo.ui.post', 'Post') },
    };
  }, [goalEvent, opens, props.posts, text, words]);
  const useRowActions = React.useCallback((post: SeoReferralPost) => ({
    accessory: opens(post) ? <HappierChevron direction="right" color={theme.colors.secondaryText} /> : null,
  }), [opens, theme.colors.secondaryText]);
  return (
    <Collection
      testID="seo-referral-post-table"
      accessibilityLabel={text('plugins.seo.ui.socialReferralsByPost', 'Social referrals by post')}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="none"
      minListWidth={480}
      minDetailWidth={320}
      preferredListRatio={1}
      selection={{ isItemActivatable: opens }}
      useRowActions={useRowActions}
    />
  );
}

export function SeoReferrals(props: SeoReferralsProps) {
  const words = useSeoWords();
  const { text } = words;
  const table = !props.readingPosts && props.posts?.length ? (
    <ReferralPosts posts={props.posts} goalEvent={props.goalEvent} {...(props.analyticsMissing ? {} : { onOpenPost: props.onOpenPost })} />
  ) : null;
  const goal = props.onChooseGoal ? (
    <Row align="center" gap="small">
      {props.goalEvent ? <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.goalEvent', 'Goal event: {goalEvent}', { goalEvent: props.goalEvent })} /> : null}
      <Button title={props.goalEvent ? text('plugins.seo.ui.changeGoal', 'Change goal') : text('plugins.seo.ui.chooseAGoal', 'Choose a goal')} variant="secondary" size="small"
        onPress={props.onChooseGoal} />
    </Row>
  ) : null;
  return (
    <Stack gap="large" testID="seo-referrals">
      <ItemGroup
        title={text('plugins.seo.ui.whereVisitsComeFrom', 'Where visits come from')}
        description={props.columns.length > 1
          ? text('plugins.seo.ui.searchAiAnswersAndSocial', 'Search, AI answers and social, side by side for the last 28 days. Each number keeps its source.')
          : undefined}
      >
        <Row gap="large" wrap align="flex-start" style={SECTION_INSET}>
          {props.columns.map((column) => (
            <Column
              key={column.id}
              column={column}
              goalEvent={props.goalEvent}
            />
          ))}
        </Row>
      </ItemGroup>
      {props.analyticsFailure ? <Action.Failure execution={props.analyticsFailure} onRetry={props.retryAnalytics} /> : null}
      {props.bots}
      <Stack gap="small" testID="seo-referral-posts">
      <ItemGroup
        title={text('plugins.seo.ui.socialReferralsByPost', 'Social referrals by post')}
        description={
          props.analyticsMissing
            ? sourceSetup(text).analytics.line
            : text('plugins.seo.ui.visitsAndConversionsThatStarted', 'Visits and conversions that started from one of your posts.')
        }
        {...(table ? { surface: 'none' as const } : {})}
      >
        {props.analyticsMissing ? (
          <Row style={SECTION_INSET}>
            <Button title={sourceSetup(text).analytics.action} variant="secondary" size="small" onPress={props.onAddAnalytics} />
          </Row>
        ) : null}
        {goal && !table ? <Stack style={SECTION_INSET}>{goal}</Stack> : null}
        {props.openPostError ? <Action.Failure testID="seo-referral-open-post-failure" execution={props.openPostError} onRetry={props.retryOpenPost} /> : null}
        {props.readingPosts ? <LoadingState title={text('plugins.seo.ui.readingPosts', 'Reading posts')} rows={2} />
        : props.posts === null ? props.analyticsMissing ? null : (
          <Stack style={SECTION_INSET}>
            <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.visitsByPostAppearOnce', 'Visits by post appear once Social shares its publication links with Analytics.')} />
          </Stack>
        ) : props.posts?.length === 0 ? (
          <Stack style={SECTION_INSET}>
            <Text
              variant="meta"
              tone="secondary"
              value={text('plugins.seo.ui.noTaggedPostHasSent', 'No tagged post has sent a visit in this window.')}
            />
          </Stack>
        ) : null}
      </ItemGroup>
      {goal && table ? <ContentInset>{goal}</ContentInset> : null}
      {table}
      {props.hasMorePosts ? (
        <ContentInset>
          <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.moreTaggedPostsWereObserved', 'More tagged posts were observed in this window.')} />
        </ContentInset>
      ) : null}
      </Stack>
    </Stack>
  );
}

/**
 * Where visits come from: Organic search (Google and Bing, as each engine reports them), AI referrals and Social
 * referrals side by side, then Social referrals by post with Open post. Every number keeps its source; one that a
 * missing plugin or unconnected source cannot supply says so in place and is never drawn as 0.
 */
import type { ReactNode } from 'react';
import type { SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';
import { SECTION_INSET } from './parts.js';
import { inSentence } from './words.js';
import {
  Action,
  Button,
  Item,
  ItemGroup,
  Row,
  Stack,
  Text,
} from '@happier-dev/plugin-ui';
import {
  sourceSetup,
  formatPercent,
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
  hasMorePosts?: boolean;
  /** False when runtime discovery reports Social unavailable: totals stay, post links go. Null while nothing asked it. */
  socialAvailable: boolean | null;
  analyticsMissing: boolean;
  analyticsFailure?: SeoFailure;
  retryAnalytics?: () => void;
  goalEvent?: string | null;
  onChooseGoal?: () => void;
  openPostError?: SeoFailure;
  onOpenPost: (targetKey: string) => void;
  onAddAnalytics: () => void;
  /** Bots that visited, once Analytics answers for this site. */
  bots?: ReactNode;
}>;

function Column(
  props: Readonly<{ column: SeoReferralColumn; onAddAnalytics: () => void; conversionLabel: string }>,
) {
  const words = useSeoWords();
  const { text } = words;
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
      {column.total.kind === 'unknown' &&
      column.total.reason === 'notInstalled' ? (
        <Stack gap="xsmall" align="flex-start">
          <Text
            variant="meta"
            tone="secondary"
            value={sourceSetup(text).analytics.line}
          />
          <Button
            title={sourceSetup(text).analytics.action}
            variant="plain"
            size="small"
            onPress={props.onAddAnalytics}
          />
        </Stack>
      ) : (
        column.rows.map((row) => (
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
        ))
      )}
      <Text
        variant="meta"
        tone="secondary"
        value={
          column.signups.kind === 'measured'
            ? `${measureText(column.signups, words)} ${inSentence(props.conversionLabel, words.locale)}${conversion.kind === 'measured' ? ` · ${formatPercent(conversion.value)}` : ''}`
            : `${props.conversionLabel} ${measureText(column.signups, words)}`
        }
      />
    </Stack>
  );
}

export function SeoReferrals(props: SeoReferralsProps) {
  const words = useSeoWords();
  const { text } = words;
  const conversionLabel = props.goalEvent ? text('plugins.seo.ui.conversions', 'Conversions') : text('plugins.seo.ui.signUps', 'Sign-ups');
  return (
    <Stack gap="large" testID="seo-referrals">
      <ItemGroup
        title={text('plugins.seo.ui.whereVisitsComeFrom', 'Where visits come from')}
        description={props.columns.length > 1
          ? text('plugins.seo.ui.searchAiAnswersAndSocial', 'Search, AI answers and social, side by side. Each number keeps its source.')
          : undefined}
      >
        <Row gap="large" wrap align="flex-start" style={SECTION_INSET}>
          {props.columns.map((column) => (
            <Column
              key={column.id}
              column={column}
              onAddAnalytics={props.onAddAnalytics}
              conversionLabel={conversionLabel}
            />
          ))}
        </Row>
      </ItemGroup>
      {props.analyticsFailure ? <Action.Failure execution={props.analyticsFailure} onRetry={props.retryAnalytics} /> : null}
      {props.bots}
      <ItemGroup
        title={text('plugins.seo.ui.socialReferralsByPost', 'Social referrals by post')}
        description={
          props.analyticsMissing
            ? sourceSetup(text).analytics.line
            : props.socialAvailable === false
              ? sourceSetup(text).social.line
              : text('plugins.seo.ui.visitsAndConversionsThatStarted', 'Visits and conversions that started from one of your posts.')
        }
        testID="seo-referral-posts"
      >
        {props.onChooseGoal ? (
          <Row align="center" gap="small" style={SECTION_INSET}>
            {props.goalEvent ? <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.goalEvent', 'Goal event: {goalEvent}', { goalEvent: props.goalEvent })} /> : null}
            <Button title={props.goalEvent ? text('plugins.seo.ui.changeGoal', 'Change goal') : text('plugins.seo.ui.chooseAGoal', 'Choose a goal')} variant="secondary" size="small"
              onPress={props.onChooseGoal} />
          </Row>
        ) : null}
        {props.openPostError ? <Action.Failure execution={props.openPostError} /> : null}
        {props.posts === null ? (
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
        ) : (
          props.posts?.map((post) => (
            <Item
              key={post.targetKey ?? 'unlinked'}
              title={post.targetKey ? post.title || text('plugins.seo.ui.socialPost', 'Social post') : text('plugins.seo.ui.notLinkedToAPost', 'Not linked to a post')}
              subtitle={
                post.targetKey
                  ? [
                      post.when,
                      text('plugins.seo.ui.visits', '{count} visits', { count: measureText(post.visits, words) }),
                      post.signups && `${measureText(post.signups, words)} ${inSentence(conversionLabel, words.locale)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : text('plugins.seo.ui.aNetworkSentThemBut', 'A network sent them, but no tagged link says which post')
              }
              {...(post.targetKey && props.socialAvailable
                ? {
                    accessory: (
                      <Button
                        title={text('plugins.seo.ui.openPost', 'Open post')}
                        variant="secondary"
                        size="small"
                        onPress={() => props.onOpenPost(post.targetKey!)}
                      />
                    ),
                  }
                : {})}
            />
          ))
        )}
        {props.hasMorePosts ? (
          <Stack style={SECTION_INSET}>
            <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.moreTaggedPostsWereObserved', 'More tagged posts were observed in this window.')} />
          </Stack>
        ) : null}
      </ItemGroup>
    </Stack>
  );
}

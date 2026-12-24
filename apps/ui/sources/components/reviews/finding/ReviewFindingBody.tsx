import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { useWindowHeight } from '@/utils/platform/useWindowHeight';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierReviewFindingBody } from '@happier-dev/plugin-ui';
import type { HappierWorkHost } from '@happier-dev/plugin-ui/presentation';

import { parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewSeenBeforeResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Link } from '@/components/appShell/workspace/destinationRoute';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { resolveMarkdownEmphasisTextStyle } from '@/components/markdown/markdownEmphasis';
import { ReviewFindingPluginContent } from '@/components/reviews/plugins/ReviewPluginContent';
import { CodeBlockViewFrame } from '@/components/ui/code/blocks/CodeBlockViewFrame';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { DiffReviewCommentsViewer } from '@/components/ui/code/diff/reviewComments/DiffReviewCommentsViewer';
import type { ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useWorkTheme } from '@/components/work/workTheme';
import { Typography } from '@/constants/Typography';
import type { ReviewHistorySnapshot } from '@/sync/store/domains/reviews/history';
import { useArtifact } from '@/sync/store/hooks';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';


/** One reviewer that reported a finding, in the order they reported it. */
export type ReviewFindingReviewer = Readonly<{
  label: string;
  backendId: string;
}>;

export type ReviewFindingSeenBefore = Readonly<{
  history: Pick<ReviewHistorySnapshot, 'status' | 'error'> & Readonly<{ data: ReviewSeenBeforeResponseV1 | null }>;
  href: (match: ReviewSeenBeforeResponseV1['matches'][number]) => string;
  onRetry: () => void;
}>;

/**
 * The opened finding (Reviews lab round 11, merged B): why it matters, then the code with the
 * suggested fix applied as a diff, then how it was verified, then the conversation. The decision and
 * the title belong to the row that hosts this body; every host (Review, PR, Inbox, transcript page)
 * draws the same body.
 */
export function ReviewFindingBody(
  props: Readonly<{
    rowId: string;
    finding: ReviewFinding;
    /** The canonical comment's current explanation; finding evidence remains its original snapshot. */
    currentBodyMarkdown?: string;
    reviewContext?: Readonly<{ reviewId: string; commentId: string; serverId: string }>;
    seenBefore?: ReviewFindingSeenBefore;
    reviewers: readonly ReviewFindingReviewer[];
    /** A line between the cause and the code ("Updated after your question", why a decision can't be saved). */
    notice?: React.ReactNode;
    /** The questions and answers about this finding and the field for the next one. */
    conversation: React.ReactNode;
  }>,
) {
  const { finding } = props;
  const theme = useWorkTheme();
  return (
    <HappierReviewFindingBody
      rowId={props.rowId}
      finding={finding}
      currentBodyMarkdown={props.currentBodyMarkdown}
      theme={theme}
      host={FINDING_BODY_HOST}
      labels={{ where: t('runPage.review.where'), suggestedFix: t('reviewWalkthrough.detail.suggestedFix'),
        verification: t('runPage.review.howItWasVerified'), conversation: t('runPage.review.conversation') }}
      renderMarkdown={(markdown, _role, emphasis) => <MarkdownView markdown={markdown}
        textStyle={resolveMarkdownEmphasisTextStyle(emphasis) ?? styles.prose} />}
      renderWhere={() => <ReviewFindingWhere finding={finding} rowId={props.rowId} />}
      notice={props.notice}
      reviewers={props.reviewers.length > 0 ? <ReviewFindingReviewers reviewers={props.reviewers} /> : null}
      extensions={props.reviewContext && finding.extensions
        ? <ReviewFindingPluginContent {...props.reviewContext} extensions={finding.extensions} /> : null}
      seenBefore={props.seenBefore ? <ReviewFindingSeenBeforeHistory rowId={props.rowId} {...props.seenBefore} /> : null}
      conversation={props.conversation}
    />
  );
}

/** Core text keeps the incumbent body and label typography and selectable prose. */
const FINDING_BODY_HOST: HappierWorkHost = { Text: (props) => (
  <Text selectable variant={props.role === 'pageRowTitle' ? 'label' : 'body'}
    emphasis={props.strong ? 'semiBold' : undefined} accessibilityRole={props.accessibilityRole}
    testID={props.testID} style={props.style as StyleProp<TextStyle>}>{props.children}</Text>
) };

/**
 * "Seen before": the earlier Reviews this finding appeared in. It is a section only when it has one to name (or its
 * read failed, with Retry); a finding seen nowhere else, or still being looked up, draws no empty section.
 */
const seenBeforeMatchKeyExtractor = (match: Readonly<{ reviewId: string; commentId: string }>) =>
  `${match.reviewId}:${match.commentId}`;

function ReviewFindingSeenBeforeHistory(props: ReviewFindingSeenBefore & Readonly<{ rowId: string }>) {
  const { history, rowId, href } = props;
  const height = useWindowHeight();
  const matches = history.data?.matches.length ?? 0;
  const listStyle = React.useMemo(
    () => ({ height: Math.min(height, matches * PAGE_ROW_TOUCH_MIN_HEIGHT_PX) }),
    [height, matches],
  );
  const renderSeenBeforeItem = React.useCallback(
    ({ item: match }: Readonly<{ item: NonNullable<ReviewSeenBeforeResponseV1['matches']>[number] }>) => (
      <ReviewFindingSeenBeforeLink rowId={rowId} match={match} href={href(match)} />
    ),
    [href, rowId],
  );
  const retry = { testID: `review-finding-seen-retry:${rowId}`, label: t('common.retry'), onPress: props.onRetry };
  const failure = history.error ? resolveActionExecutionErrorMessage(history.error, t('common.error')) : null;
  if (matches === 0 && !failure) return null;
  return <View testID={`review-finding-seen:${rowId}`} style={styles.section}>
    <Text accessibilityRole="header" variant="label" emphasis="semiBold" style={styles.label}>
      {t('reviewWalkthrough.detail.seenBefore')}
    </Text>
    {failure ? history.data ? <SurfaceFreshnessLine reason={failure} action={retry} />
      : <SurfaceStateCard kind="error" size="line" title={failure} action={retry} /> : null}
    {history.data && history.data.matches.length > 0 ? <VirtualizedList
      testID={`review-finding-seen-matches:${rowId}`} data={history.data.matches}
      style={listStyle}
      estimatedItemSize={PAGE_ROW_TOUCH_MIN_HEIGHT_PX}
      keyExtractor={seenBeforeMatchKeyExtractor}
      renderItem={renderSeenBeforeItem} /> : null}
  </View>;
}

/** One earlier appearance, named by its Review ("Also in Fix settings modal remount · 1d ago") when this device holds it. */
function ReviewFindingSeenBeforeLink(props: Readonly<{ rowId: string; match: Readonly<{ reviewId: string; commentId: string; createdAt: number }>; href: string }>) {
  const title = useArtifact(props.match.reviewId)?.title?.trim() || null;
  // The words are app Text inside the router link: the link alone keeps the browser's default face and ink in dark mode.
  return <Link testID={`review-finding-seen-link:${props.rowId}:${props.match.commentId}`} href={props.href as never}>
    <Text style={styles.cause}>{t('reviewWalkthrough.alsoInReview', { title, time: formatShortRelativeTime(props.match.createdAt) })}</Text>
  </Link>;
}

/**
 * A reviewer often writes `@@` without line ranges, or leaves it out, which the diff parser can't place. The ranges are
 * then counted from the lines themselves and the numbers stay hidden, because the real ones are unknown. Null when the
 * patch changes nothing.
 */
function readFindingDiff(patch: string): Readonly<{ unifiedDiff: string; located: boolean }> | null {
  if (parseUnifiedDiffHunks(patch).some(hunk => hunk.firstChange >= 0)) return { unifiedDiff: patch, located: true };
  const bodies: string[][] = [[]];
  for (const line of patch.split('\n')) {
    if (/^\s*@@/.test(line)) bodies.push([]);
    else if (/^[ +-]/.test(line) && !/^(?:---|\+\+\+) \S/.test(line)) bodies.at(-1)!.push(line);
  }
  let oldStart = 1;
  let newStart = 1;
  const hunks = bodies.filter(lines => lines.some(line => !line.startsWith(' '))).map(lines => {
    const oldLines = lines.filter(line => !line.startsWith('+')).length;
    const newLines = lines.filter(line => !line.startsWith('-')).length;
    const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`;
    oldStart += oldLines;
    newStart += newLines;
    return [header, ...lines].join('\n');
  });
  return hunks.length > 0 ? { unifiedDiff: hunks.join('\n'), located: false } : null;
}

/**
 * Where: the flagged lines with the suggested fix applied, or the suggested fix in words. The place alone is already on
 * the finding's facts line, so a finding with neither draws no Where (U8 R4 C1).
 */
function ReviewFindingWhere(
  props: Readonly<{ finding: ReviewFinding; rowId: string }>,
) {
  const { finding } = props;
  const diff = React.useMemo(() => finding.patch ? readFindingDiff(finding.patch) : null, [finding.patch]);
  if (!diff && !finding.suggestion) return null;
  return (
    <View testID={`review-finding-where:${props.rowId}`} style={styles.section}>
      <Text
        accessibilityRole="header"
        variant="label"
        emphasis="semiBold"
        style={styles.label}
      >
        {/* A fix in words alone is titled as what it is; Where titles the patched code (U8 R5 C2). */}
        {diff ? t('runPage.review.where') : t('reviewWalkthrough.detail.suggestedFix')}
      </Text>
      {diff ? (
        <ReviewFindingCode unifiedDiff={diff.unifiedDiff} copyText={finding.patch} located={diff.located} path={finding.filePath ?? null} />
      ) : (
        <MarkdownView markdown={finding.suggestion!} textStyle={styles.prose} />
      )}
    </View>
  );
}

/**
 * A finding's code as its Where draws it: the file's name over numbered lines in the shared code frame. A captured
 * excerpt (no patch) passes its lines as context and names the lines the finding is about, which keep the
 * landed-line band (the no-Machine Changes excerpts).
 */
export function ReviewFindingCode(
  props: Readonly<{ unifiedDiff: string; path: string | null;
    /** What Copy takes, when it isn't the drawn diff. */
    copyText?: string;
    /** False when the diff doesn't know its place in the file, so no line numbers are drawn. */
    located?: boolean;
    highlightLineIds?: ReadonlySet<string>;
    reviewComments?: readonly ReviewCommentV1[]; reviewCommentSource?: ReviewCommentSource }>,
) {
  const { theme } = useUnistyles();
  const firstHighlight = props.highlightLineIds?.values().next().value;
  return (
    <CodeBlockViewFrame
      code={props.copyText ?? props.unifiedDiff}
      wrap
      showCopyButton
      headerLeft={
        props.path ? (
          <View style={styles.fileHead}>
            <Icon
              name="file"
              size={ICON_SIZE.xs}
              color={theme.colors.text.secondary}
            />
            <Text numberOfLines={1} style={styles.filePath}>
              {props.path}
            </Text>
          </View>
        ) : undefined
      }
      containerStyle={styles.code}
    >
      {props.path && props.reviewComments ? <DiffReviewCommentsViewer
        filePath={props.path}
        unifiedDiff={props.unifiedDiff}
        reviewComments={props.reviewComments}
        reviewCommentSource={props.reviewCommentSource}
        reviewCommentsEnabled={false}
        reviewCommentDrafts={NO_REVIEW_COMMENT_DRAFTS}
        virtualized={false}
        showLineNumbers
        showPrefix={props.highlightLineIds === undefined}
        wrapLines
        {...(firstHighlight === undefined ? {} : { highlightLineId: firstHighlight, highlightLineIds: props.highlightLineIds })}
      /> : <DiffViewer
        mode="unified"
        unifiedDiff={props.unifiedDiff}
        filePath={props.path}
        presentationStyleOverride="unified"
        virtualized={false}
        showLineNumbers={props.located !== false}
        lineInfoSeparators={props.located === false}
        showPrefix={props.highlightLineIds === undefined}
        wrapLines
        {...(firstHighlight === undefined ? {} : { highlightLineId: firstHighlight, highlightLineIds: props.highlightLineIds })}
      />}
    </CodeBlockViewFrame>
  );
}

const NO_REVIEW_COMMENT_DRAFTS = [] as const;

/** "Claude found it · Codex agrees": who reported the finding, first reporter first. */
function ReviewFindingReviewers(
  props: Readonly<{ reviewers: readonly ReviewFindingReviewer[] }>,
) {
  const { theme } = useUnistyles();
  if (props.reviewers.length === 0) return null;
  return (
    <View style={styles.reviewers}>
      {props.reviewers.map((reviewer, index) => (
        <View key={`${reviewer.backendId}:${index}`} style={styles.reviewer}>
          {hasAgentIconMark(reviewer.backendId, theme) ? (
            <AgentIcon agentId={reviewer.backendId} size={ICON_SIZE.xs} />
          ) : null}
          <Text style={styles.reviewerText}>
            {index === 0
              ? t('runPage.review.foundIt', { reviewer: reviewer.label })
              : t('runPage.review.agrees', { reviewer: reviewer.label })}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  cause: {
    color: theme.colors.text.secondary,
    ...Typography.variant('body'),
  },
  section: {
    gap: theme.space.s10,
  },
  label: {
    color: theme.colors.text.primary,
  },
  prose: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
  },
  code: {
    alignSelf: 'stretch',
  },
  fileHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
    flexShrink: 1,
  },
  filePath: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  reviewers: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: theme.space.s16,
    rowGap: theme.space.s4,
  },
  reviewer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  reviewerText: {
    color: theme.colors.text.secondary,
    ...Typography.variant('body'),
  },
}));

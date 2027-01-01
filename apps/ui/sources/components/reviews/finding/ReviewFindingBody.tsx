import Color from 'color';
import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { useWindowHeight } from '@/utils/platform/useWindowHeight';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierReviewFindingBody, type HappierReviewFindingBodyProps } from '@happier-dev/plugin-ui';
import type { HappierWorkHost } from '@happier-dev/plugin-ui/presentation';

import { parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewSeenBeforeResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Link, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { resolveReviewCommentSnapshot } from '@/components/reviews/content';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { resolveMarkdownEmphasisTextStyle } from '@/components/markdown/markdownEmphasis';
import type { ReviewFindingCheckView } from '@/components/reviews/detail/reviewFindingCheckWords';
import { ReviewFindingPluginContent } from '@/components/reviews/plugins/ReviewPluginContent';
import { CodeBlockViewFrame } from '@/components/ui/code/blocks/CodeBlockViewFrame';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { CodeLinesView } from '@/components/ui/code/view/CodeLinesView';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { DiffReviewCommentsViewer } from '@/components/ui/code/diff/reviewComments/DiffReviewCommentsViewer';
import type { ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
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


import { ReviewFindingCheck, ReviewFindingCheckPicture } from './ReviewFindingCheck';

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

/** The finding's parts for a page that places them itself; `null` where it has nothing for one. */
export type ReviewFindingParts = Parameters<NonNullable<HappierReviewFindingBodyProps['arrange']>>[0] & Readonly<{
  /** The lines it is about, with the proposed change applied, bare on whatever they stand on. */
  code: React.ReactNode;
  /** What came out when the finding was tried, for the place that leads the page; `verified` then leaves it out. */
  picture: React.ReactNode;
  /** The proposed change in words. */
  fix: React.ReactNode;
  notice: React.ReactNode;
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
    /** How the opened round knows it (`presentReviewFindingCheck`); absent when nobody said. */
    check?: ReviewFindingCheckView | null;
    /** The finding's stored comment: the code captured with it stands in for a patch it doesn't propose. */
    excerptOf?: ReviewCommentV1;
    /** A line between the cause and the code ("Updated after your question", why a decision can't be saved). */
    notice?: React.ReactNode;
    /** The questions and answers about this finding and the field for the next one. */
    conversation: React.ReactNode;
    /** A page that places the parts itself (one finding on a card); absent, they stand in one column. */
    arrange?: (parts: ReviewFindingParts) => React.ReactNode;
  }>,
) {
  const { finding, arrange, check } = props;
  const theme = useWorkTheme();
  const code = useFindingCode(finding, props.excerptOf);
  const picture = check?.kind === 'tried' ? check.picture : null;
  const passage = props.excerptOf?.anchor.kind === 'doc_passage' ? props.excerptOf.anchor.passage : null;
  return (
    <HappierReviewFindingBody
      rowId={props.rowId}
      finding={finding}
      currentBodyMarkdown={props.currentBodyMarkdown}
      theme={theme}
      host={FINDING_BODY_HOST}
      labels={{ where: t('runPage.review.where'), suggestedFix: t('reviewWalkthrough.detail.suggestedFix'),
        verification: t('runPage.review.howItWasVerified'), conversation: t('runPage.review.conversation') }}
      renderMarkdown={(markdown, role, emphasis) => <MarkdownView markdown={markdown}
        textStyle={arrange ? role === 'verification' ? styles.quietProse : styles.about : resolveMarkdownEmphasisTextStyle(emphasis) ?? styles.prose} />}
      renderWhere={() => <ReviewFindingWhere finding={finding} rowId={props.rowId} code={code} />}
      renderVerified={check ? evidence => <ReviewFindingCheck check={check}
        picture={picture && !arrange ? <ReviewFindingCheckPicture picture={picture} role="page" /> : null}>{evidence}</ReviewFindingCheck> : undefined}
      arrange={arrange ? parts => arrange({ ...parts, picture: picture ? <ReviewFindingCheckPicture picture={picture} role="lead" /> : null, verified: check ? parts.verified : finding.evidence ? <ReviewFindingHow evidence={finding.evidence} /> : null, code: code ? <ReviewFindingCodeLines {...code} /> : null, notice: props.notice ?? null,
        fix: finding.suggestion && !finding.patch ? <MarkdownView markdown={finding.suggestion} textStyle={styles.quietProse} /> : null }) : undefined}
      notice={passage ? <><DocumentFindingExcerpt passage={passage} />{props.notice}</> : props.notice}
      reviewers={props.reviewers.length > 0 ? <ReviewFindingReviewers reviewers={props.reviewers} /> : null}
      extensions={props.reviewContext && finding.extensions
        ? <ReviewFindingPluginContent {...props.reviewContext} extensions={finding.extensions} /> : null}
      seenBefore={props.seenBefore && (props.seenBefore.history.error || props.seenBefore.history.data?.matches.length) ? <ReviewFindingSeenBeforeHistory rowId={props.rowId} {...props.seenBefore} /> : null}
      conversation={props.conversation}
    />
  );
}

/** A card says how the finding is known in its first line, and under it only what more there is to say. */
function ReviewFindingHow({ evidence }: Readonly<{ evidence: string }>) {
  const [first, rest] = splitFirstSentence(evidence);
  const { theme } = useUnistyles();
  return <View style={styles.evidence}>
    <Icon name="eye" size={ICON_SIZE.md} color={theme.colors.text.primary} />
    <View style={styles.evidenceWords}>
    <View testID="review-finding-how"><MarkdownView markdown={first} textStyle={styles.how} /></View>
    {rest ? <View testID="review-finding-how-more"><MarkdownView markdown={rest} textStyle={styles.quietProse} /></View> : null}
    </View>
  </View>;
}

/** The first sentence without its full stop, and the rest. Text that opens as a block (a list, a quote, code) stays whole. */
function splitFirstSentence(markdown: string): readonly [string, string] {
  const text = markdown.trim();
  if (/^(?:[-*+>#|]|```|~~~|\d+[.)]\s)/.test(text)) return [text, ''];
  const end = /\n|[.!?]\s+(?=[^a-z\s])|[\u3002\uFF01\uFF1F]/.exec(text);
  const first = end ? text.slice(0, end.index + (end[0] === '\n' ? 0 : 1)) : text;
  return [first.trimEnd().replace(/(?<![.])[.\u3002]$/, ''), end ? text.slice(end.index + end[0].length).trim() : ''];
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

type FindingCode = Readonly<{ unifiedDiff: string; path: string | null; located: boolean; highlightLineIds?: ReadonlySet<string> }>;

/** The code a finding is shown with: its proposed patch, or the lines captured with it. */
function useFindingCode(finding: ReviewFinding, excerptOf: ReviewCommentV1 | undefined): FindingCode | null {
  return React.useMemo(() => {
    const diff = finding.patch ? readFindingDiff(finding.patch) : null;
    if (diff) return { ...diff, path: finding.filePath ?? null };
    return excerptOf ? readFindingExcerpt(excerptOf)?.code ?? null : null;
  }, [excerptOf, finding.filePath, finding.patch]);
}

/**
 * Where: the flagged lines with the suggested fix applied, or the suggested fix in words. The place alone is already on
 * the finding's facts line, so a finding with neither draws no Where (U8 R4 C1). Code captured at that place leads the
 * words of a fix, under its file's name alone.
 */
function ReviewFindingWhere(
  props: Readonly<{ finding: ReviewFinding; rowId: string; code: FindingCode | null }>,
) {
  const { code, finding } = props;
  const diff = code && !code.highlightLineIds ? code : null;
  const excerpt = !diff && code ? <ReviewFindingCode {...code} /> : null;
  if (!diff && !finding.suggestion) return excerpt;
  const fix = (
    <View testID={`review-finding-where:${props.rowId}`} style={styles.section}>
      <Text
        accessibilityRole="header"
        variant="label"
        emphasis="semiBold"
        style={styles.label}
      >
        {/* The code is the finding's proposed patch, not the reviewed change. */}
        {t('reviewWalkthrough.detail.suggestedFix')}
      </Text>
      {diff ? (
        <ReviewFindingCode {...diff} copyText={finding.patch} />
      ) : (
        <MarkdownView markdown={finding.suggestion!} textStyle={styles.prose} />
      )}
    </View>
  );
  return <>{excerpt}{fix}</>;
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
        showLineNumbers={props.located !== false}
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

/** The code captured with a finding, or null when no lines were kept. */
function readFindingExcerpt(comment: ReviewCommentV1): Readonly<{ code: FindingCode; fromFile: boolean }> | null {
  const { anchor } = comment;
  const path = 'filePath' in anchor ? anchor.filePath : null;
  const line = anchor.kind === 'line' ? anchor.line : 'startLine' in anchor ? anchor.startLine : null;
  const text = resolveReviewCommentSnapshot(comment.snapshot);
  if (text?.kind !== 'text') return null;
  // The computer cuts a finding's excerpt from one side of the file, so its lines follow each other. Lines a person
  // picked in the changes can mix added and deleted ones, and then no single numbering is right.
  const fromFile = text.source === 'workingTree';
  return { code: { ...capturedExcerpt(text, path, line), path, located: line !== null && (fromFile || comment.finding !== undefined) }, fromFile };
}

/**
 * A finding's lines without the frame, for a card whose upper half they fill: the file's name, then the lines as the
 * code view draws them, on the ground they stand on. `place` stands at the end of the file's row.
 */
export function ReviewFindingCodeLines(props: FindingCode & Readonly<{ place?: string }>) {
  const lines = React.useMemo(() => buildCodeLinesFromUnifiedDiff({ unifiedDiff: props.unifiedDiff, hideFilePrelude: true })
    // Captured lines are the file's own, not a change to it.
    .flatMap(line => line.kind === 'header' ? [] : [props.highlightLineIds ? { ...line, kind: 'file' as const } : line]), [props.highlightLineIds, props.unifiedDiff]);
  return <View style={styles.bareCode}>
    {props.path ? <View style={styles.bareFile}>
      <Text numberOfLines={1} accessibilityLabel={props.path} style={styles.filePath}>{props.path.split(/[\\/]/).at(-1)}</Text>
      {props.place ? <Text variant="body" style={styles.barePlace}>{props.place}</Text> : null}
    </View> : null}
    <CodeLinesView lines={lines} wrapLines virtualized={false} showLineNumbers={props.located} singleLineNumber showPrefix={props.highlightLineIds === undefined}
      highlightLineIds={props.highlightLineIds} />
  </View>;
}

/** A finding's own lines at a glance, for a card too small to read code on; draws nothing when no lines were kept. */
export function ReviewFindingCodeCorner(props: Readonly<{ finding: ReviewFinding; excerptOf?: ReviewCommentV1 }>) {
  const code = useFindingCode(props.finding, props.excerptOf);
  const lines = React.useMemo(() => {
    if (!code) return [];
    const all = buildCodeLinesFromUnifiedDiff({ unifiedDiff: code.unifiedDiff, hideFilePrelude: true }).filter(line => line.kind !== 'header');
    const own = all.filter(line => code.highlightLineIds ? code.highlightLineIds.has(line.id) : line.kind === 'remove');
    return (own.length > 0 ? own : all).slice(0, CORNER_LINES);
  }, [code]);
  if (!code || lines.length === 0) return null;
  return <View style={styles.corner}>
    {code.path ? <Text numberOfLines={1} style={styles.filePath}>{code.path.split(/[\\/]/).at(-1)}</Text> : null}
    {lines.map(line => <Text key={line.id} variant="micro" numberOfLines={1} style={styles.cornerLine}>{line.renderCodeText.trim()}</Text>)}
  </View>;
}

const CORNER_LINES = 3;

/** The captured code with the finding under its line. Draws nothing when no lines were kept. */
export function ReviewFindingExcerpt({ comment }: Readonly<{ comment: ReviewCommentV1 }>) {
  const excerpt = React.useMemo(() => readFindingExcerpt(comment), [comment]);
  const comments = React.useMemo(() => [comment], [comment]);
  if (comment.anchor.kind === 'doc_passage') return <DocumentFindingExcerpt passage={comment.anchor.passage} />;
  if (!excerpt) return null;
  return <ReviewFindingCode {...excerpt.code} reviewComments={comments} reviewCommentSource={excerpt.fromFile ? 'file' : 'diff'} />;
}

/** What a finding about a Document is about: its sentence as it was read, marked among the words beside it. */
function DocumentFindingExcerpt({ passage }: Readonly<{ passage: DocPassageRefV1 }>) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { ref, revision } = passage;
  return (
    <View testID="review-finding-passage" style={styles.passage}>
      <Text style={styles.passageWords}>
        {passage.prefix}
        <Text style={{ color: theme.colors.text.primary, backgroundColor: Color(theme.colors.state.warning.border).alpha(0.28).rgb().string() }}>{passage.quote}</Text>
        {passage.suffix}
      </Text>
      <View style={styles.passageLink}>
        <TextLinkButton testID="review-finding-passage:open" size="meta" label={t('documentReview.see', { version: revision.bodyVersion })}
          onPress={() => router.push(artifactViewRoute(ref.artifactId, { serverId: ref.serverId, bodyVersion: revision.bodyVersion }) as never)} />
      </View>
    </View>
  );
}

/**
 * A captured excerpt as the finding's Where draws code: its lines numbered from where they sit in the file (the
 * numbers are drawn only when the excerpt knows them), the lines the finding is about banded. The lines go in as one context hunk under the file's diff header; a row's id
 * is `c:<raw line index>`, so the excerpt's first line follows the two file lines and the hunk header.
 */
function capturedExcerpt(snapshot: Readonly<{ beforeContext: readonly string[]; selectedLines: readonly string[]; afterContext: readonly string[] }>,
  path: string | null, startLine: number | null) {
  const lines = [...snapshot.beforeContext, ...snapshot.selectedLines, ...snapshot.afterContext];
  const first = Math.max(1, (startLine ?? 1) - snapshot.beforeContext.length);
  const file = path ?? 'excerpt';
  const header = [`--- a/${file}`, `+++ b/${file}`, `@@ -${first},${lines.length} +${first},${lines.length} @@`];
  const unifiedDiff = [...header, ...lines.map(text => ` ${text}`)].join('\n');
  const highlightLineIds = new Set(snapshot.selectedLines.map((_, index) => `c:${header.length + snapshot.beforeContext.length + index}`));
  return { unifiedDiff, highlightLineIds };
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
  passage: { gap: theme.space.s8, marginTop: theme.space.s8, paddingLeft: theme.space.s12, borderLeftWidth: 2, borderLeftColor: theme.colors.border.default },
  passageWords: { color: theme.colors.text.secondary },
  passageLink: { alignItems: 'flex-start' },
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
  // On a card the words under the title are its one paragraph, and what stands beside them is quieter still.
  about: { ...Typography.variant('heading', 'regular'), color: theme.colors.text.secondary },
  how: { ...Typography.variant('body', 'medium'), color: theme.colors.text.primary },
  quietProse: { ...Typography.variant('body'), color: theme.colors.text.secondary },
  evidence: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
  evidenceWords: { flex: 1, minWidth: 0 },
  bareCode: { alignSelf: 'stretch', gap: theme.space.s6, paddingVertical: theme.space.s8 },
  corner: { gap: theme.space.s2, minHeight: 72, justifyContent: 'center', paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s10, backgroundColor: theme.colors.surface.inset },
  cornerLine: { ...Typography.mono(), color: theme.colors.text.primary },
  bareFile: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8, paddingHorizontal: theme.space.s12 },
  barePlace: { flexShrink: 0, color: theme.colors.text.secondary },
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

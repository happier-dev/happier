import * as React from 'react';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { presentDiffHunkKeep } from '@/components/ui/code/diff/hunks/diffHunkKeepLabels';
import { Platform, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DiffViewerHunks } from '@/components/ui/code/diff/diffViewerTypes';
import { DiffHunkRowRegistryContext, useDiffHunkReadingLine } from '@/components/ui/code/diff/hunks/diffHunkReadingLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { FloatingChromeClearanceReservedContext } from '@/components/ui/layout/useFloatingChromeClearance';
import { ReviewBar } from '@/components/workspaces/scm/review/hunkReview/ReviewBar';
import { ReviewStrip } from '@/components/workspaces/scm/review/hunkReview/ReviewStrip';
import { ScmFileViewedMark } from '@/components/sessions/files/comparison/ScmFileViewedMark';
import { useReviewKeyboard } from '@/components/workspaces/scm/review/hunkReview/useReviewKeyboard';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { ImageCompare } from '@/components/workspaces/scm/review/imageCompare/ImageCompare';
import { useImageCompare } from '@/components/workspaces/scm/review/imageCompare/useImageCompare';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { FileReadAskControls } from '@/components/workspaces/files/file/FileReadAskControls';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { ScmDiffArea } from '@happier-dev/protocol/scm';
import type { ReviewUnit } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { t } from '@/text';
import {
  type FileChangesReview,
  type FileChangesScopeKind,
} from './useFileChangesReview';

function baseName(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * The review strip / Changes scope row for the File page notice slot (lab ade-shell RV2, CK1).
 * On phones the review bar carries the counter and per-change actions.
 */
export function FileChangesStrip(
  props: Readonly<{ review: FileChangesReview }>,
) {
  const { review } = props;
  const phone = useDeviceType() === 'phone';
  const strip = review.controller.strip;
  const scope = {
    tabs: review.scopeTabs,
    active: review.scopeKind,
    onSelect: review.selectScope,
  };
  // A pull request's own Viewed (GitHub) is this file's mark; its files-left count waits for the source's answer.
  const fileViewed = review.controller.fileViewed;
  const sourceViewed = strip.fileReviewKind === 'sourceViewed' && fileViewed;
  const complete =
    strip.fileComplete && review.status === 'ready'
      ? {
          filesLeft: strip.fileCountsKnown ? strip.filesLeft : 0,
          nextFileName: strip.nextFile ? baseName(strip.nextFile) : null,
          onNextFile: strip.nextFile || strip.canLoadNextFile ? review.controller.nextFile : undefined,
        }
      : null;
  return (
    <ReviewStrip<FileChangesScopeKind>
      testID="file-changes-strip"
      compact={phone}
      scope={scope}
      current={strip.current}
      total={review.status === 'ready' ? strip.total : 0}
      onPrevious={strip.total > 0 ? review.controller.previous : undefined}
      onNext={strip.total > 0 ? review.controller.next : undefined}
      onKeepAll={strip.canKeepAll ? review.controller.keepAll : undefined}
      onResetReview={review.status === 'ready' && strip.fileReviewKind === 'local' ? review.controller.reset : undefined}
      resetReviewDisabled={!strip.canResetReview}
      complete={complete}
      fileMark={sourceViewed && review.controller.cursor ? (
        <ScmFileViewedMark source={sourceViewed} path={review.controller.cursor.path}
          setFileViewed={review.controller.setFileViewed} />
      ) : null}
    />
  );
}

export type FileChangesAsk = Readonly<{ scopeId: string; scope: WorkspaceScopeBase; filePath: string; sessionId: string | null; active: boolean;
  rootRef?: React.RefObject<View | null>;
  /** Touch hosts: the diff rows' own selection (web reads the DOM selection). */
  lineRange?: React.ComponentProps<typeof FileReadAskControls>['lineRange'];
  onCommentRange?: React.ComponentProps<typeof FileReadAskControls>['onCommentRange'];
  onPhoneBarShownChange?: React.ComponentProps<typeof FileReadAskControls>['onPhoneBarShownChange'];
}>;

export type FileChangesDiffSurface = Readonly<{
  unifiedDiff: string;
  hunks: DiffViewerHunks;
  reviewUnits: readonly ReviewUnit[];
  scrollToLineId?: string;
  /** Native phones: the page's diff scroll events, so the bar follows the reading line. */
  onScroll?: () => void;
  /** Phones: content above the diff's first line, in the diff's own scroller (an SVG's image compare), so the page has one scroll. */
  leadingContent?: React.ReactNode;
}>;

/**
 * The Changes body: the scope's diff with per-change rows, its loading / empty / error states and,
 * on phones, the review bar. The page supplies the diff surface it already owns (find, comments,
 * line selection) through `children`; this region only decides what that surface shows.
 */
export function FileChangesBody(
  props: Readonly<{
    review: FileChangesReview;
    /** Front-most review surface: the one that answers J/K/R/D. */
    keyboardActive: boolean;
    containsFocus?: () => boolean;
    /** Image and SVG files compare as images instead of the text diff. */
    image?: Readonly<{ scope: WorkspaceScopeBase; filePath: string; area?: ScmDiffArea; signature?: string | null; previousPath?: string | null; liveChangeKind?: string | null }> | null;
    /** The shared selection toolbar over the diff (web): the pane scope and Session Ask writes to. */
    ask?: FileChangesAsk | null;
    /** What floats over the end of a phone's page: the picture comparison scrolls clear of it (the text diff is the page's own surface). */
    bottomInset?: number;
    children: (surface: FileChangesDiffSurface) => React.ReactNode;
  }>,
) {
  const { review } = props;
  const ownDiffRootRef = React.useRef<View | null>(null);
  const diffRootRef = props.ask?.rootRef ?? ownDiffRootRef;
  const phone = useDeviceType() === 'phone';
  useReviewKeyboard(review.keyboard, {
    active: props.keyboardActive && review.status === 'ready',
    containsFocus: props.containsFocus,
  });
  const strip = review.controller.strip;
  // The review bar ends the diff and clears the chrome under it, so nothing above it makes that room again.
  const chromeReserved = React.useContext(FloatingChromeClearanceReservedContext) || (phone && strip.total > 0);
  // Phones: the bar acts on the change crossing the reading line (P5 §3.11), through the one review cursor.
  const readingLine = useDiffHunkReadingLine({
    enabled: phone && review.status === 'ready' && strip.total > 0,
    rootRef: diffRootRef,
    revealKey: review.controller.revealHunk?.key ?? null,
    keys: review.reviewUnits.map((unit) => unit.key),
    onRead: review.controller.followReadingLine,
  });
  // With leading content (the compare), the page opens at its top: the arrival reveal of the first change
  // waits until the review moves (Next, Previous, Keep), so the wells are what you see first.
  // The arrival reveal is the first change (the cursor's default); any other reveal is a move.
  const revealKey = review.controller.revealHunk?.key ?? null;
  const firstKey = review.reviewUnits[0]?.key ?? null;
  const [reviewMoved, setReviewMoved] = React.useState(false);
  React.useEffect(() => {
    if (!reviewMoved && revealKey !== null && revealKey !== firstKey) setReviewMoved(true);
  }, [firstKey, revealKey, reviewMoved]);
  // The one text region: a text file's diff, or an SVG's source changes under its image compare.
  const textRegion = (unifiedDiff: string, leadingContent?: React.ReactNode) => (
    <View ref={diffRootRef} collapsable={false} style={styles.body}
      onTouchStart={phone && Platform.OS !== 'web' ? readingLine.onTouchStart : undefined}>
      <DiffHunkRowRegistryContext.Provider value={phone ? readingLine.registry : null}>
        <FloatingChromeClearanceReservedContext.Provider value={chromeReserved}>{props.children({
          unifiedDiff,
          hunks: review.hunks,
          reviewUnits: review.reviewUnits,
          scrollToLineId: leadingContent && !reviewMoved ? undefined : review.scrollToLineId,
          ...(phone && Platform.OS !== 'web' ? { onScroll: readingLine.onScroll } : {}),
          ...(leadingContent ? { leadingContent } : {}),
        })}</FloatingChromeClearanceReservedContext.Provider>
      </DiffHunkRowRegistryContext.Provider>
      {props.ask && (Platform.OS === 'web' || props.ask.lineRange) ? (
        <FileReadAskControls rootRef={diffRootRef} mode="diff" scopeId={props.ask.scopeId} scope={props.ask.scope}
          filePath={props.ask.filePath} text={unifiedDiff} sessionId={props.ask.sessionId} active={props.ask.active}
          onCommentRange={props.ask.onCommentRange} onPhoneBarShownChange={props.ask.onPhoneBarShownChange}
          lineRange={props.ask.lineRange} />
      ) : null}
      {phone && strip.total > 0 ? (
        <ReviewBar
          testID="file-review-bar"
          current={strip.current}
          total={strip.total}
          onPrevious={review.controller.previous}
          onNext={review.controller.next}
          onKeep={review.controller.keepCurrentAndAdvance}
          keepDisabledReason={review.controller.keepDisabledReason}
          // A kept current change reads "Kept" (pressing it lets go, as on the row); a Review's change, "Mark reviewed".
          keepLabel={presentDiffHunkKeep(review.hunks, Boolean(review.controller.currentHunk
            && review.hunks.stateOf?.(review.controller.currentHunk) === 'kept')).title}
          onDiscard={review.controller.discardCurrent}
          discardDisabledReason={review.discardDisabledReason}
          complete={
            strip.fileComplete
              ? {
                  ...(strip.fileReviewKind === 'sourceViewed' ? { title: t('hunkReview.viewed') } : {}),
                  nextFileName: strip.nextFile
                    ? baseName(strip.nextFile)
                    : null,
                  onNextFile: strip.nextFile || strip.canLoadNextFile
                    ? review.controller.nextFile
                    : undefined,
                }
              : null
          }
        />
      ) : null}
    </View>
  );
  const retainedFailure = review.error && review.status !== 'error' ? (
    <SurfaceFreshnessLine testID="file-changes-stale" reason={review.error} tone="warning"
      action={{ label: t('common.retry'), onPress: review.refresh }} />
  ) : null;
  if (review.noSessionStart) {
    const labelOf = (id: FileChangesScopeKind) => review.scopeTabs.find((tab) => tab.id === id)?.label ?? null;
    const uncommitted = labelOf('workingTree');
    return (
      <>
      {retainedFailure}
      <SurfaceStateCard
        testID="file-changes-no-session-start"
        kind="empty"
        size="line"
        title={t('hunkReview.noSessionStart')}
        reason={uncommitted ? t('hunkReview.noSessionStartNext', { turn: labelOf('turn'), uncommitted }) : null}
      />
      </>
    );
  }
  const viewer = props.image ? resolveFileViewerKind({ path: props.image.filePath }) : null;
  if (props.image && viewer && (viewer.kind === 'image' || viewer.kind === 'svg') && review.status !== 'loading' && review.status !== 'error') {
    const imageCompare = (
      <FileChangesImageCompare review={review} scope={props.image.scope} filePath={props.image.filePath}
        area={props.image.area} signature={props.image.signature} previousPath={props.image.previousPath} liveChangeKind={props.image.liveChangeKind} />
    );
    // Phones (lab RV1vp): Before over After, then the source changes, in one scroll. The wells lead the
    // diff inside its own scroller, so they scroll away and the changes get the screen.
    if (phone && viewer.kind === 'svg' && review.status === 'ready' && review.unifiedDiff) {
      return <>{retainedFailure}{textRegion(review.unifiedDiff, imageCompare)}</>;
    }
    return (
      <View style={styles.body}>
        {retainedFailure}
        {/* Stacked on a phone, two pictures can be taller than the page. */}
        {phone ? <ScrollView style={styles.body} testID="file-changes-image-scroll" contentContainerStyle={{ paddingBottom: props.bottomInset }}>{imageCompare}</ScrollView> : imageCompare}
        {viewer.kind === 'svg' && review.status === 'ready' && review.unifiedDiff ? textRegion(review.unifiedDiff) : null}
      </View>
    );
  }

  if (review.status === 'loading') {
    return (
      <SurfaceStateCard
        testID="file-changes-loading"
        kind="loading"
        size="line"
        title={t('common.loading')}
      />
    );
  }
  if (review.status === 'error') {
    return (
      <SurfaceStateCard
        testID="file-changes-error"
        diagnosticCode={review.failure?.errorCode}
        diagnosticDetail={review.failure ? formatActionFailureDetails({ code: review.failure.errorCode,
          failureCause: review.failure.failureCause,
          context: review.failure.requestId ? { requestId: review.failure.requestId } : undefined }) : undefined}
        kind="error"
        size="line"
        title={review.error ?? t('hunkReview.noticeUnavailable')}
        action={{ label: t('common.retry'), onPress: review.refresh }}
      />
    );
  }
  if (review.status === 'empty' || !review.unifiedDiff) {
    const turnScope =
      review.scopeKind === 'turn' &&
      review.scopeTabs.some((tab) => tab.id === 'session');
    return (
      <>
      {retainedFailure}
      <SurfaceStateCard
        testID="file-changes-empty"
        kind="empty"
        size="line"
        title={
          turnScope ? t('hunkReview.noTurnChanges') : t('hunkReview.noChanges')
        }
        {...(turnScope
          ? {
              action: {
                label: t('hunkReview.showSession'),
                onPress: () => review.selectScope('session'),
              },
            }
          : {})}
      />
      </>
    );
  }
  return <>{retainedFailure}{textRegion(review.unifiedDiff)}</>;
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
    minHeight: 0,
  },
});

/**
 * The whole Changes region as the File page places it in its body slot: the review strip under the
 * page's notices, then the scope's diff (supplied by the page through `children`) and, on phones,
 * the review bar. The page owns the one `useFileChangesReview` (its menu reads the same review).
 */
export function FileChangesSection(props: Readonly<{
    review: FileChangesReview;
    scope: WorkspaceScopeBase;
    filePath: string;
    keyboardActive: boolean;
    containsFocus?: () => boolean;
    area: ScmDiffArea;
    signature?: string | null;
    previousPath?: string | null;
    liveChangeKind?: string | null;
    /** Mounts the shared selection toolbar (Ask · Comment · Copy) over the diff; the page's pane scope and Session. */
    ask?: Pick<FileChangesAsk, 'scopeId' | 'sessionId' | 'active' | 'lineRange' | 'onCommentRange' | 'onPhoneBarShownChange' | 'rootRef'>;
    bottomInset?: number;
    children: (surface: FileChangesDiffSurface) => React.ReactNode;
}>) {
    const { review, keyboardActive, containsFocus, children, liveChangeKind } = props;
    const { theme } = useUnistyles();
    return (
        <View testID="file-changes-section" style={sectionStyles.section}>
            <View style={[sectionStyles.stripRow, { borderBottomColor: theme.colors.border.subtle }]}>
                <FileChangesStrip review={review} />
            </View>
            <FileChangesBody review={review} keyboardActive={keyboardActive} containsFocus={containsFocus} bottomInset={props.bottomInset}
        image={{ scope: props.scope, filePath: props.filePath, area: props.area, signature: props.signature, previousPath: props.previousPath, liveChangeKind }}
        ask={props.ask ? { ...props.ask, scope: props.scope, filePath: props.filePath } : null}>
                {children}
            </FileChangesBody>
        </View>
    );
}

const sectionStyles = StyleSheet.create({
    section: {
        flex: 1,
        minHeight: 0,
    },
    stripRow: {
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
});


/** Changes of an image or SVG file: the visual compare (files lab RV1), bytes from the pinned revisions. */
function FileChangesImageCompare(props: Readonly<{ review: FileChangesReview; scope: WorkspaceScopeBase; filePath: string;
    area?: ScmDiffArea; signature?: string | null; previousPath?: string | null; liveChangeKind?: string | null; }>) {
    const { review } = props;
    const viewer = resolveFileViewerKind({ path: props.filePath });
    const captured = review.capturedFile && review.comparison
        ? { kind: 'captured' as const, file: review.capturedFile, comparisonId: review.comparison.id } : null;
    const compare = useImageCompare({
        enabled: review.live || captured !== null,
        scope: props.scope,
        filePath: props.filePath,
        source: captured ?? { kind: 'workingTree', changeKind: props.liveChangeKind ?? 'modified', area: props.area ?? 'both', signature: props.signature, previousPath: props.previousPath },
    });
    const stage = useMediaStage();
    const openStage = (side: 'before' | 'after') => {
      const index = side === 'before' ? compare.beforeGalleryIndex : compare.afterGalleryIndex;
      if (index !== null) stage.open(compare.gallery, index);
    };
    const turn = review.turnNumber !== null ? t('hunkReview.turn', { turn: review.turnNumber }) : null;
    return (
        <ImageCompare
            testID="file-changes-image-compare"
            filePath={props.filePath}
            kind={viewer.kind === 'svg' ? 'svg' : 'image'}
            alphaCapable={viewer.alphaCapable}
            before={compare.before}
            after={compare.after}
            beforePreviewInput={compare.beforePreviewInput}
            afterPreviewInput={compare.afterPreviewInput}
            onRetry={compare.retry}
            onOpenStage={compare.gallery.length > 0 ? openStage : undefined}
            beforeLabel={review.live ? 'HEAD' : review.scopeKind === 'turn' && turn ? turn : undefined}
                    />
    );
}

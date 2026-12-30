import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ScmComparisonMoreMenu } from '@/components/sessions/files/comparison/ScmComparisonMoreMenu';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  SegmentedTabBar,
  type SegmentedTab,
} from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { t } from '@/text';

export type ReviewStripScope<T extends string = string> = Readonly<{
  tabs: ReadonlyArray<SegmentedTab<T>>;
  active: T;
  onSelect: (id: T) => void;
}>;

export type ReviewStripProps<T extends string = string> = Readonly<{
  scope?: ReviewStripScope<T> | null;
  /** Quiet context beside the scope, e.g. the turn's time. */
  scopeDetail?: string | null;
  /** The current change within this file (0 when none) and the file's change count. */
  current: number;
  total: number;
  onPrevious?: () => void;
  onNext?: () => void;
  onKeepAll?: () => void;
  keepAllDisabledReason?: string | null;
  onResetReview?: () => void;
  resetReviewDisabled?: boolean;
  /** The file is done: the strip becomes its completion line. */
  complete?: Readonly<{
    /** The checkout's changed files not yet reviewed; other files' changes are not counted. */
    filesLeft: number;
    nextFileName?: string | null;
    onNextFile?: () => void;
  }> | null;
  /**
   * The source's own file-level mark (GitHub Viewed): it stays at the strip's end in every state, so the
   * control never moves under the pointer. With it, completion is said beside it (files left, Next file)
   * rather than by replacing the strip. Phones keep it beside the scope.
   */
  fileMark?: React.ReactNode;
  /** On phones the review bar carries the counter and per-change actions. */
  compact?: boolean;
  testID?: string;
}>;

/**
 * The review strip under the File page header (lab ade-shell RV2): scope, "2 of 7 changes", ↑ ↓,
 * Keep all; once every change in the file is kept it reads "All changes in this file reviewed ·
 * 3 files left · Next file name". One quiet line; where the pane is too narrow for it, the counter and
 * actions take a second line under the scope. The page supplies dividers.
 */
export function ReviewStrip<T extends string>(props: ReviewStripProps<T>) {
  const { theme } = useUnistyles();
  const previousLabel = useKeyboardShortcutLabel('review.change.previous');
  const nextLabel = useKeyboardShortcutLabel('review.change.next');
  const nextFileLabel = useKeyboardShortcutLabel('review.file.next');
  // The hairline parts two groups on one line; a group that starts its own line has nothing before it to part from.
  const [actionsWrapped, setActionsWrapped] = React.useState(false);
  const onActionsLayout = React.useCallback((event: LayoutChangeEvent) => {
    setActionsWrapped(event.nativeEvent.layout.x <= STRIP_START_PX);
  }, []);
  const withKey = (label: string, key: string | undefined) =>
    key ? `${label} (${key})` : label;
  const scope =
    props.scope && props.scope.tabs.length > 1 ? (
      <SegmentedTabBar
        tabs={props.scope.tabs}
        activeTabId={props.scope.active}
        onSelectTab={props.scope.onSelect}
        compact
        segmentSizing="content"
        accessibilityLabel={t('hunkReview.scopeA11y')}
        testIDPrefix="file-changes-scope"
      />
    ) : null;

  const menu = props.onResetReview ? (
    <ScmComparisonMoreMenu
      testID="review-strip-more"
      accessibilityLabel={t('hunkReview.reviewActions')}
      interactiveTargetGapPx={theme.space.s8}
      sections={[{
        id: 'review',
        items: [{
          id: 'reset',
          testID: 'review-strip-reset-review',
          title: t('hunkReview.resetReview'),
          disabled: props.resetReviewDisabled,
        }],
        onSelect: props.onResetReview,
      }]}
    />
  ) : null;

  if (props.compact) {
    if (props.fileMark || menu) {
      return (
        <View testID={props.testID} style={[styles.compact, styles.compactRow]}>
          {scope}
          <View style={styles.grow} />
          {props.fileMark}
          {menu}
        </View>
      );
    }
    return scope ? (
      <View testID={props.testID} style={styles.compact}>
        {scope}
      </View>
    ) : null;
  }

  const nextFile = props.complete?.onNextFile ? (
    <View style={styles.next}>
      {props.complete.nextFileName ? (
        <Text
          variant="meta"
          numberOfLines={1}
          style={{ color: theme.colors.text.secondary, flexShrink: 0 }}
        >
          {t('hunkReview.nextFile')}
        </Text>
      ) : null}
      <View style={styles.nextName}>
        <TextLinkButton
          testID="review-strip-next-file"
          label={props.complete.nextFileName ?? t('hunkReview.nextFile')}
          onPress={props.complete.onNextFile}
        />
      </View>
      <IconButton
        testID="review-strip-next-file-arrow"
        accessibilityLabel={withKey(t('hunkReview.nextFile'), nextFileLabel)}
        tooltip={withKey(t('hunkReview.nextFile'), nextFileLabel)}
        iconName="caret-down"
        variant="plain"
        size={26}
        iconSize={ICON_SIZE.xs}
        // The link beside it never reaches sideways; the arrow takes half of the gap between them.
        interactiveTargetEdgesPx={{ leading: theme.space.s6 / 2 }}
        onPress={props.complete.onNextFile}
      />
    </View>
  ) : null;

  if (props.complete && !props.fileMark) {
    return (
      <View
        testID={props.testID}
        accessibilityRole={menu ? 'toolbar' : 'summary'}
        style={styles.strip}
      >
        <View style={styles.group}>
          <Icon
            name="check-circle"
            size={ICON_SIZE.sm}
            color={theme.colors.state.success.foreground}
          />
          <Text
            variant="meta"
            emphasis="semiBold"
            numberOfLines={1}
            style={{ color: theme.colors.text.primary, flexShrink: 1 }}
          >
            {t('hunkReview.fileReviewed')}
          </Text>
          {props.complete.filesLeft > 0 ? (
            <Text
              testID="review-strip-files-left"
              variant="meta"
              numberOfLines={1}
              style={[styles.tabular, { color: theme.colors.text.tertiary, flexShrink: 0 }]}
            >
              {`· ${t('hunkReview.filesLeft', { count: props.complete.filesLeft })}`}
            </Text>
          ) : null}
        </View>
        <View style={styles.grow} />
        {nextFile}
        {menu}
      </View>
    );
  }

  const divided = scope !== null && props.total > 0;
  return (
    <View
      testID={props.testID}
      accessibilityRole="toolbar"
      style={[styles.strip, divided ? styles.stripDivided : null]}
    >
      {scope || props.scopeDetail ? (
        <View style={styles.group}>
          {scope}
          {props.scopeDetail ? (
            <Text
              variant="meta"
              numberOfLines={1}
              style={{ color: theme.colors.text.tertiary, flexShrink: 1 }}
            >
              {props.scopeDetail}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View testID={props.testID ? `${props.testID}-actions` : undefined} onLayout={onActionsLayout} style={styles.actions}>
        {divided && !actionsWrapped ? (
          <View
            style={[
              styles.divider,
              { backgroundColor: theme.colors.border.subtle },
            ]}
          />
        ) : null}
        {props.total > 0 ? (
          <View style={styles.counter}>
            <Text
              variant="meta"
              numberOfLines={1}
              accessibilityLiveRegion="polite"
              style={{ color: theme.colors.text.secondary, flexShrink: 1 }}
            >
              <Text
                variant="meta"
                emphasis="semiBold"
                style={[styles.tabular, { color: theme.colors.text.primary }]}
              >
                {t('hunkReview.counter', {
                  current: props.current,
                  total: props.total,
                })}
              </Text>
              {` ${t('hunkReview.changes', { total: props.total })}`}
            </Text>
            <IconButton
              testID="review-strip-previous"
              accessibilityLabel={withKey(
                t('hunkReview.previousChange'),
                previousLabel,
              )}
              tooltip={withKey(t('hunkReview.previousChange'), previousLabel)}
              iconName="caret-up"
              variant="plain"
              size={26}
              iconSize={ICON_SIZE.xs}
              interactiveTargetGapPx={theme.space.s2}
              disabled={!props.onPrevious}
              onPress={() => props.onPrevious?.()}
            />
            <IconButton
              testID="review-strip-next"
              accessibilityLabel={withKey(t('hunkReview.nextChange'), nextLabel)}
              tooltip={withKey(t('hunkReview.nextChange'), nextLabel)}
              iconName="caret-down"
              variant="plain"
              size={26}
              iconSize={ICON_SIZE.xs}
              interactiveTargetGapPx={theme.space.s2}
              disabled={!props.onNext}
              onPress={() => props.onNext?.()}
            />
          </View>
        ) : null}
        <View style={styles.grow} />
        {props.fileMark && props.complete ? (
          <>
            {props.complete.filesLeft > 0 ? (
              <Text
                testID="review-strip-files-left"
                variant="meta"
                numberOfLines={1}
                style={[styles.tabular, { color: theme.colors.text.tertiary }]}
              >
                {t('hunkReview.filesLeft', { count: props.complete.filesLeft })}
              </Text>
            ) : null}
            {nextFile}
          </>
        ) : null}
        {props.fileMark ?? null}
        {props.onKeepAll && props.total > 0 ? (
          <RoundButton
            testID="review-strip-keep-all"
            size="mini"
            display="secondary"
            title={t('hunkReview.keepAll')}
            disabled={Boolean(props.keepAllDisabledReason)}
            accessibilityHint={props.keepAllDisabledReason ?? undefined}
            onPress={props.onKeepAll}
          />
        ) : null}
        {menu}
      </View>
    </View>
  );
}

/** The strip's leading inset: a group that starts here starts its own line. */
const STRIP_START_PX = 16;

const styles = StyleSheet.create((theme) => ({
  strip: {
    minHeight: 40,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s8,
    rowGap: theme.space.s4,
    paddingLeft: STRIP_START_PX,
    paddingRight: theme.space.s12,
    paddingVertical: theme.space.s4,
  },
  /** The divider and its room on either side. */
  stripDivided: {
    columnGap: theme.space.s8 * 2 + StyleSheet.hairlineWidth,
  },
  compact: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s8,
    alignItems: 'flex-start',
  },
  compactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  /** What names the strip (the scope, or what is done): one unit, giving up width before it leaves the pane. */
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    maxWidth: '100%',
    flexShrink: 1,
    minWidth: 0,
  },
  /** The counter and the file's actions: beside the scope while both fit, else on the line under it. */
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    maxWidth: '100%',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  counter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s2,
    maxWidth: '100%',
  },
  next: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
  },
  /** A long file name wraps; the words beside it and the arrow keep their room. */
  nextName: {
    flexShrink: 1,
    minWidth: 0,
  },
  divider: {
    // Out of the flow, so showing it never decides whether the two groups share a line.
    position: 'absolute',
    left: -theme.space.s8 - StyleSheet.hairlineWidth,
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  grow: {
    flex: 1,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
}));

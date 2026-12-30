import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { formatHappierDiffStat, HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewChangeType } from '@happier-dev/protocol/reviews/reviewStart';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/**
 * The change areas a start offers. The action's `all` reviews the same changes as `uncommitted`, so it is not a
 * choice of its own.
 */
export type ReviewStartChangeArea = Exclude<ReviewChangeType, 'all'>;

/** Each change area `review.start` can review, in the words of the Review start (lab `start-sheet`, "What to review"). */
const SUBJECT_COPY = {
  uncommitted: {
    icon: 'git-diff',
    title: 'reviewWalkthrough.start.subjectPending',
    line: 'reviewWalkthrough.start.subjectPendingLine',
  },
  committed: {
    icon: 'stack',
    title: 'reviewWalkthrough.start.subjectStaged',
    line: 'reviewWalkthrough.start.subjectStagedLine',
  },
} as const satisfies Record<
  ReviewStartChangeArea,
  Readonly<{ icon: string; title: string; line: string }>
>;

/**
 * A change area, a branch's own commits (lab `start-branch`), the changes since a commit the person names, or the
 * comparison already captured in Changes.
 */
export type ReviewStartSubjectValue = ReviewStartChangeArea | 'branch' | 'commit' | 'captured';
type SubjectItem = DropdownMenuItem & Readonly<{ id: ReviewStartSubjectValue }>;

/** What one change area holds now: its changed files and lines. */
export type ReviewStartSubjectChanges = Readonly<{ files: number; added: number; removed: number }>;

export type ReviewStartSubjectProps = Readonly<{
  /** The change areas the start offers, in the order its action spec lists them. */
  options: readonly ReviewStartChangeArea[];
  /** A branch review, when the start has a checkout: offered after the change areas, its head named once known. */
  branch?: Readonly<{ head: string | null }> | null;
  /** The changes compared with a commit the person names (plan 04 §D), offered after the branch. */
  commit?: boolean;
  /**
   * The comparison captured in Changes that this start reviews: its scope line and detail (the file count) stand in
   * the field itself. It is the start's whole subject, so the field is read-only rather than a one-row menu.
   */
  captured?: Readonly<{ label: string; detail?: string | null }> | null;
  value: ReviewStartSubjectValue;
  onChange: (value: ReviewStartSubjectValue) => void;
  /** What each change area holds, once the checkout's changes are read: said beside its name ("9 files · +118 −21"). */
  changes?: Partial<Record<ReviewStartChangeArea, ReviewStartSubjectChanges>> | null;
  /** The base the chosen area is compared with, when the action asks for one. */
  children?: React.ReactNode;
  /** Nobody reads the changes, testers only try them: the field asks what to try. */
  onlyTried?: boolean;
  disabled?: boolean;
}>;

/** "9 files · +118 −21": an area's count of changed files and its lines. */
function formatChanges(changes: ReviewStartSubjectChanges | undefined): string | null {
  if (!changes || changes.files <= 0) return null;
  const lines = formatHappierDiffStat(changes.added, changes.removed);
  return [t('files.sourceControlStatus.changedFilesLabel', { count: changes.files }),
    [lines.added, lines.removed].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}

/**
 * "What to review", first in the start sheet: one field naming the chosen area and what it holds, which opens the
 * areas (lab r16 `review-subj`, phone `review-p`). Presentation only; the host owns the draft field it writes.
 */
export function ReviewStartSubject(props: ReviewStartSubjectProps) {
  const { onChange, changes } = props;
  const label = props.onlyTried ? t('reviewWalkthrough.start.tryIt.whatToTry') : t('agentStart.chips.scope');
  const offersBranch = props.branch != null;
  const offersCommit = props.commit === true;
  const branchHead = props.branch?.head ?? null;
  const captured = props.captured ?? null;
  const items = React.useMemo<readonly SubjectItem[]>(() => captured ? [{
    id: 'captured',
    testID: 'review-start-subject:captured',
    title: captured.label,
    icon: <Icon name="git-diff" size={ICON_SIZE.sm} />,
    checked: props.value === 'captured',
  }] : [
    ...props.options.map((value): SubjectItem => {
      const fact = formatChanges(changes?.[value]);
      return {
        id: value,
        testID: `review-start-subject:${value}`,
        title: t(SUBJECT_COPY[value].title),
        subtitle: t(SUBJECT_COPY[value].line),
        icon: <Icon name={SUBJECT_COPY[value].icon} size={ICON_SIZE.sm} />,
        ...(fact ? { rightElement: <Text variant="meta" style={styles.fact} numberOfLines={1}>{fact}</Text> } : {}),
        checked: value === props.value,
      };
    }),
    ...(offersBranch ? [{
      id: 'branch' as const,
      testID: 'review-start-subject:branch',
      title: t('reviewWalkthrough.start.subjectBranch'),
      subtitle: props.value === 'branch' && branchHead ? branchHead : t('reviewWalkthrough.start.subjectBranchLine'),
      icon: <Icon name="git-branch" size={ICON_SIZE.sm} />,
      checked: props.value === 'branch',
    }] : []),
    ...(offersCommit ? [{
      id: 'commit' as const,
      testID: 'review-start-subject:commit',
      title: t('reviewWalkthrough.start.subjectBaseCommit'),
      subtitle: t('reviewWalkthrough.start.subjectBaseCommitLine'),
      icon: <Icon name="git-commit" size={ICON_SIZE.sm} />,
      checked: props.value === 'commit',
    }] : []),
  ], [branchHead, captured, changes, offersBranch, offersCommit, props.options, props.value]);
  const chosen = items.find(item => item.id === props.value);
  const select = React.useCallback((id: string) => {
    const item = items.find(option => option.id === id);
    if (!item || item.id === 'captured') return false;
    onChange(item.id);
    return true;
  }, [items, onChange]);
  useCurrentUiContextLocalCommands(props.disabled || captured ? [] : [{
    key: 'review.start.comparison.subject',
    title: label,
    description: 'review.start.comparison.subject — Choose an offered comparison with {value: string}.',
    invoke: input => isJsonObject(input) && typeof input.value === 'string' && select(input.value),
  }]);
  return (
    <View testID="review-start-subject" style={styles.root}>
      <FlowSelectField
        testID="review-start-subject-field"
        label={label}
        items={items}
        selectedId={props.value}
        value={chosen?.title ?? label}
        prompt={chosen === undefined}
        leading={chosen?.icon}
        fact={captured ? captured.detail ?? null : props.value === 'branch' ? branchHead
          : props.value === 'commit' || props.value === 'captured' ? null
          : formatChanges(changes?.[props.value])}
        disabled={props.disabled}
        readOnly={captured !== null}
        onSelect={select}
      />
      {/* The chosen branch's base, or the commit compared with, stands on the sheet's one edge with the steps below. */}
      <HappierBodyEdgeContext.Provider value>{props.children}</HappierBodyEdgeContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8, paddingBottom: theme.space.s12 },
  fact: { color: theme.colors.text.tertiary },
}));

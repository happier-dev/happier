import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_PAGE_METRICS,
  HappierComposerChip,
  resolveHappierFocusRingVisible,
} from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { StartEllipsisText } from '@/components/ui/text/StartEllipsisText';
import { Typography } from '@/constants/Typography';
import { renderWorkflowCardFieldRow } from '@/components/workflows/editor/workflowCardFieldRow';

/**
 * What a sentence chip is (lab round 1116c "Grammar"): `option` a chosen value (bordered), `placeholder` a
 * missing one ("choose a Machine"), `step` one step (filled while selected), `add` a quiet add ("or…",
 * "Add another step", "Workflow options"), `verb` what a one-step sentence does ("run a command"): filled, with the
 * sentence's only caret (lab builder D10).
 */
export type WorkflowSentenceChipKind =
  | 'option'
  | 'placeholder'
  | 'step'
  | 'add'
  | 'verb';

export type WorkflowSentenceChipProps = Readonly<{
  kind: WorkflowSentenceChipKind;
  label: string;
  /** Keep the end of a path visible when the chip is narrow. */
  labelIsPath?: boolean;
  /** The field the chip changes, for its accessible name ("Machine: MacBook Pro"). */
  title?: string;
  icon?: IconName;
  /** A contributed mark (an Agent's brand) instead of a glyph. */
  mark?: React.ReactNode;
  /** A path or an identifier, set in the code face. */
  mono?: boolean;
  /** Selected (a step) or showing its card or menu (an add chip). */
  selected?: boolean;
  open?: boolean;
  /** The value has a problem its status line explains: a warning (dot) or an error border. */
  tone?: 'warning' | 'danger';
  /** A trigger that is turned off reads struck through (lab Q2). */
  struck?: boolean;
  disabled?: boolean;
  /**
   * Draws the caret after an `option`: a choice set among ordinary words (the composer's Automations sentence, "Run
   * this prompt [every weekday ⌄]"), where nothing else marks it as one you can change. A `verb` always has it.
   */
  caret?: boolean;
  /** A condition reads in full: it wraps where a name would end in an ellipsis. */
  wraps?: boolean;
  hasPopup?: 'menu' | 'dialog' | 'listbox';
  accessibilityHint?: string;
  /**
   * Absent: the chip is the sentence at static props (a workflow card's preview, scene 8 D4): drawn the same, never a
   * control, so the card stays the one press target and the card's name covers it for assistive tech.
   */
  onPress?: () => void;
  /**
   * `compact`: the card's smaller sentence (lab `.lw-sent`), at the meta size. The editor keeps the reading size.
   * `title`: the sentence is a flow sheet's own question, so its choices read at the title's size.
   */
  size?: 'compact' | 'title';
  anchorRef?: React.Ref<View>;
  testID?: string;
}>;

/**
 * One chip of the workflow's sentence: the composer chip's shell at the page's control height. Each owner
 * (the trigger, placement and Result pickers, the step list) draws its trigger with it; the picker and the
 * write stay that owner's.
 */
export const WorkflowSentenceChip = React.memo(function WorkflowSentenceChip(
  props: WorkflowSentenceChipProps,
) {
  const { theme } = useUnistyles();
  const rows = React.useContext(WorkflowSentenceRowsContext);
  const inRowControl = React.useContext(WorkflowSentenceRowControlContext);
  const quiet = props.kind === 'add' || props.kind === 'placeholder';
  const filled =
    props.kind === 'verb' ||
    (props.selected === true && (props.kind === 'step' || props.kind === 'add'));
  const ink =
    quiet && !filled ? theme.colors.text.tertiary : theme.colors.text.primary;
  const borderColor =
    props.tone === 'danger'
      ? theme.colors.state.danger.foreground
      : props.tone === 'warning'
        ? theme.colors.state.warning.foreground
        : props.open === true
          ? theme.colors.text.primary
          : props.kind === 'verb'
            ? 'transparent'
            : props.kind === 'option' || filled
              ? theme.colors.border.strong
              : props.kind === 'add'
                ? 'transparent'
                : theme.colors.border.default;
  const glyph =
    props.mark ??
    (props.icon === undefined ? null : (
      <Icon
        name={props.icon}
        size={props.size === 'compact' ? ICON_SIZE.xxs : ICON_SIZE.xs}
        color={
          quiet && !filled
            ? theme.colors.text.tertiary
            : theme.colors.text.secondary
        }
      />
    ));
  const compact = props.size === 'compact';
  const title = props.size === 'title';
  const labelStyle = [
    styles.label,
    compact ? styles.compactLabel : null,
    title ? styles.titleLabel : null,
    props.mono ? styles.mono : null,
    filled && !title && (props.kind === 'step' || props.kind === 'verb')
      ? compact ? styles.compactSelectedLabel : styles.selectedLabel
      : null,
    quiet && !filled ? compact ? styles.compactQuietLabel : styles.quietLabel : null,
    { color: props.struck ? theme.colors.text.tertiary : ink },
    props.struck ? styles.struck : null,
  ];
  if (props.onPress === undefined) {
    return (
      <View testID={props.testID} accessible={false} importantForAccessibility="no-hide-descendants"
        style={[styles.chip, styles.anchor, compact ? styles.compactChip : null, { borderColor, borderWidth: 1 },
          filled ? { backgroundColor: theme.colors.surface.selected } : null]}>
        {glyph}
        <Text numberOfLines={1} style={labelStyle}>{props.label}</Text>
      </View>
    );
  }
  return (
    <View ref={props.anchorRef} collapsable={false}
      // As labelled rows, an add chip on its own row ("or…", "Add a first step") hangs out by its unbordered
      // content inset, so its glyph stands on the label edge with the row labels (lab 1116c pop-v-*-390).
      style={rows && !inRowControl && props.kind === 'add' ? styles.anchorOnLabelEdge : styles.anchor}>
      <HappierComposerChip
        testID={props.testID}
        accessibilityLabel={
          props.title === undefined
            ? props.label
            : `${props.title}: ${props.label}`
        }
        {...(props.accessibilityHint === undefined
          ? {}
          : { accessibilityHint: props.accessibilityHint })}
        {...(props.hasPopup === undefined ? {} : { hasPopup: props.hasPopup })}
        {...(props.kind === 'step'
          ? { expressesSelection: true, selected: props.selected === true }
          : {})}
        accessibilityState={
          props.hasPopup === undefined
            ? undefined
            : { expanded: props.open === true }
        }
        disabled={props.disabled}
        onPress={props.onPress}
        style={(pressed, focused) => [
          styles.chip,
          props.wraps ? styles.wrappingChip : null,
          compact ? styles.compactChip : null,
          title ? styles.titleChip : null,
          { borderColor, borderWidth: props.open === true ? 1.5 : 1 },
          filled ? { backgroundColor: theme.colors.surface.selected } : null,
          pressed ? { backgroundColor: theme.colors.surface.pressed } : null,
          focusRingStyle({
            focused: resolveHappierFocusRingVisible(focused),
            color: theme.colors.border.focus,
          }),
        ]}
      >
        {glyph}
        {props.labelIsPath
          ? <StartEllipsisText style={labelStyle}>{props.label}</StartEllipsisText>
          : <Text numberOfLines={props.wraps ? undefined : 1} style={labelStyle}>{props.label}</Text>}
        {props.kind === 'verb' || props.caret === true ? (
          <Icon
            name="caret-down"
            size={ICON_SIZE.xs}
            color={theme.colors.text.secondary}
          />
        ) : null}
        {props.tone === 'warning' ? (
          <View
            style={[
              styles.dot,
              { backgroundColor: theme.colors.state.warning.foreground },
            ]}
          />
        ) : null}
      </HappierComposerChip>
    </View>
  );
});

/** A sentence that is its window's own title: the chips stand in its lines, so the lines leave them room. */
export function WorkflowSentenceTitle(props: Readonly<{ children: React.ReactNode }>) {
  return <Text style={styles.sentenceTitle}>{props.children}</Text>;
}

/** A word of the sentence: copy, never a control. It wraps together with the chip it introduces. */
export function WorkflowSentenceWord(
  props: Readonly<{ children: string; testID?: string; size?: 'compact' }>,
) {
  return (
    <Text testID={props.testID} style={props.size === 'compact' ? styles.compactWord : styles.word}>
      {props.children}
    </Text>
  );
}

/**
 * Whether the sentence lays its slots out as labelled rows: a phone's sheet (05 S3) reads When, Then, Machine
 * and Folder down the label track instead of wrapping prose. Wide hosts keep the prose.
 */
export const WorkflowSentenceRowsContext = React.createContext(false);
/** The clause stands under a heading that already says "When", so it starts without the word. */
export const WorkflowSentenceWhenHeadingContext = React.createContext(false);
/** Inside a labelled row's control column: its chips stay on that column. */
const WorkflowSentenceRowControlContext = React.createContext(false);

/**
 * A word and the chip it introduces, kept on one line so no "in" is stranded at a line's end. As labelled rows
 * the slot takes its own row on the card label track's owner, named by `rowLabel`.
 */
export function WorkflowSentenceUnit(
  props: Readonly<{ word?: string; rowLabel?: string; children: React.ReactNode }>,
) {
  const rows = React.useContext(WorkflowSentenceRowsContext);
  if (rows && props.rowLabel !== undefined) {
    return (
      <View style={styles.row}>
        {renderWorkflowCardFieldRow(props.rowLabel, props.rowLabel, (
          <WorkflowSentenceRowControlContext.Provider value>{props.children}</WorkflowSentenceRowControlContext.Provider>
        ))}
      </View>
    );
  }
  return (
    <View style={styles.unit}>
      {props.word === undefined ? null : <WorkflowSentenceWord>{props.word}</WorkflowSentenceWord>}
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Beside its clause word ("if", "then") a long chip gives way and ellipsizes, never running past the line.
  anchor: {
    maxWidth: '100%',
    flexShrink: 1,
    minWidth: 0,
  },
  // The chip's horizontal padding plus its (transparent) 1 px border.
  // Its own row, so no 100% cap: the menu wrapper around it is sized to the chip's margin box, which the
  // negative margin makes 11 px narrower than the chip, and a 100% cap clipped "or…" to "o." by exactly that.
  anchorOnLabelEdge: {
    marginLeft: -(theme.space.s10 + 1),
    flexShrink: 0,
    minWidth: 0,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    height: HAPPIER_PAGE_METRICS.controlHeightPx,
    borderRadius: HAPPIER_PAGE_METRICS.controlHeightPx / 2,
    paddingHorizontal: theme.space.s10,
    maxWidth: '100%',
    minWidth: 0,
  },
  wrappingChip: {
    height: 'auto',
    minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
    paddingVertical: theme.space.s4,
  },
  // The sentence reads at the reading size (lab round 1116c `.svl`); paths stay in the code face at meta.
  label: {
    ...Typography.variant('reading', 'medium'),
    flexShrink: 1,
    minWidth: 0,
  },
  selectedLabel: {
    ...Typography.variant('reading', 'semiBold'),
  },
  quietLabel: {
    ...Typography.variant('reading'),
  },
  // The card's sentence: a meta-size pill, half the control height's rhythm (lab `.lw-sc`).
  compactChip: {
    height: theme.space.s20 + theme.space.s2,
    borderRadius: (theme.space.s20 + theme.space.s2) / 2,
    paddingHorizontal: theme.space.s8,
    gap: theme.space.s4,
  },
  titleChip: {
    height: 'auto',
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.space.s10,
  },
  sentenceTitle: {
    ...Typography.variant('display'),
    lineHeight: 44,
    color: theme.colors.text.primary,
  },
  titleLabel: {
    ...Typography.variant('display'),
  },
  compactLabel: {
    ...Typography.variant('meta'),
  },
  compactSelectedLabel: {
    ...Typography.variant('meta', 'semiBold'),
  },
  compactQuietLabel: {
    ...Typography.variant('meta'),
  },
  mono: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
  },
  struck: {
    textDecorationLine: 'line-through',
  },
  dot: {
    width: theme.space.s6,
    height: theme.space.s6,
    borderRadius: theme.space.s6 / 2,
  },
  word: {
    ...Typography.variant('reading'),
    color: theme.colors.text.secondary,
  },
  compactWord: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  row: {
    width: '100%',
  },
  unit: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    maxWidth: '100%',
    minWidth: 0,
  },
}));

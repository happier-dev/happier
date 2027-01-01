import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierItemGroupBehavior,
  HappierPressable,
  useHappierItemGroupItemBehavior,
} from '@happier-dev/plugin-ui/presentation';

import { Typography } from '@/constants/Typography';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { ToolFindText } from '../core/ToolFindText';

export type AskUserQuestionChoice = Readonly<{
  label: string;
  description: string;
  /** A kept picture beside the choice, with the agent's one line saying what it shows. */
  picture?: Readonly<{ description: string }>;
}>;

export type QuestionOwnRow = Readonly<{ choiceIndex: number; row: React.ReactNode }>;

type ChoicesProps = Readonly<{
  questionIndex: number;
  questionLabel: string;
  choices: readonly AskUserQuestionChoice[];
  /** One of a single answer's choices as a row of its own above the others, where the person does more than choose. */
  ownRow?: QuestionOwnRow | null;
  multiSelect: boolean;
  selected: ReadonlySet<number>;
  /** The choice the agent recommends, marked beside its label; never chosen for the person. */
  recommendedIndex: number | null;
  /** An answer that was given: the chosen ones stand out, the others step back. */
  recorded?: boolean;
  /** The question leads its own page: each choice is a card, and a check at its end marks the one that counts. */
  prominent?: boolean;
  /** The choices a correction replaces, struck through where they are no longer chosen. */
  replaced?: ReadonlySet<number>;
  canInteract: boolean;
  messageId?: string;
  /** "Other", the last choice: the person's own words, written where `onWrite` leads. */
  other?: Readonly<{
    selected: boolean;
    description: string;
    onChoose(): void;
    /** A press, not an arrow key passing by: the writing place takes the focus. */
    onWrite(): void;
  }>;
  /** Draws a choice's picture above it; the choices then stand beside each other so they compare. */
  renderPicture?(choiceIndex: number): React.ReactNode;
  /** One question among several in a window: two choices a line, each with its mark at the end. */
  paired?: boolean;
  onToggle(choiceIndex: number): void;
  /** Enter on a chosen answer: sends it when the form is complete; false leaves the key to the choice. */
  onSubmitKey(): boolean;
  /** The first choice is the answer control a pending-prompt landing focuses. */
  firstChoiceRef?: (node: unknown) => void;
}>;

type ChoiceProps = Readonly<{
  questionIndex: number;
  choiceIndex: number | 'other';
  choice: AskUserQuestionChoice;
  multiSelect: boolean;
  selected: boolean;
  recommended: boolean;
  recorded: boolean;
  prominent: boolean;
  replaced: boolean;
  canInteract: boolean;
  messageId?: string;
  /** Any choice of this question has a picture: this one is a tile in the row of them. */
  tiled: boolean;
  picture?: React.ReactNode;
  /** Two a line, or one where its words or picture need the width. */
  paired?: 'half' | 'whole';
  /** Its description stands on the label's line. */
  beside: boolean;
  /** Takes the question whether this row has room for that. */
  addRow?(fits: () => boolean): () => void;
  onPress(): void;
  onWrite?(): void;
  onSubmitKey(): boolean;
  focusRef?: (node: unknown) => void;
  /** Read by the radio group owner, which projects each radio child. */
  accessibilityRole: 'radio' | 'checkbox';
  disabled: boolean;
  itemGroupRadioIndex?: number;
}>;

/**
 * One question's choices. A single answer is a radio group on the shared roving owner (arrows move and choose,
 * Tab leaves the group); several answers are checkboxes on the page's Tab order. Enter on a chosen answer sends
 * the form when every question has its answer, as a form's own radio or checkbox does. Keys act only while a
 * choice has focus, so typing in the composer is never read here.
 */
export function AskUserQuestionChoices(props: ChoicesProps) {
  const { choices, multiSelect, ownRow } = props;
  const firstIndex = ownRow?.choiceIndex === 0 ? 1 : 0;
  const [beside, setBeside] = React.useState(false);
  const rowsThatFit = React.useRef(new Set<() => boolean>()).current;
  const addRow = React.useCallback((fits: () => boolean) => {
    rowsThatFit.add(fits);
    return () => { rowsThatFit.delete(fits); };
  }, [rowsThatFit]);
  const place = React.useCallback(() => { setBeside([...rowsThatFit].every(fits => fits())); }, [rowsThatFit]);
  const phone = useDeviceType() === 'phone';
  const paired = !props.paired ? undefined : choices.some((choice) => (phone
    ? choice.picture !== undefined || choice.description !== '' || choice.label.length > 24
    : choice.label.length > 56 || choice.description.length > 90)) ? 'whole' as const : 'half' as const;
  // What a choice means stands beside it where every choice of the question has room for that on its one line,
  // else below each of them, as on a phone (lab story 5 and story 6).
  const plain = !phone && !paired && !props.prominent;
  const tiled = props.renderPicture !== undefined && choices.some((choice) => choice.picture !== undefined);
  const measured = plain && !tiled;
  React.useLayoutEffect(() => { if (measured) place(); }, [measured, place, choices, props.recommendedIndex, props.other?.description]);
  const rendered = choices.flatMap((choice, choiceIndex) => choiceIndex === ownRow?.choiceIndex ? [] : [
    <AskUserQuestionChoiceRow
      key={choiceIndex}
      accessibilityRole={multiSelect ? 'checkbox' : 'radio'}
      disabled={!props.canInteract}
      questionIndex={props.questionIndex}
      choiceIndex={choiceIndex}
      choice={choice}
      multiSelect={multiSelect}
      selected={props.selected.has(choiceIndex)}
      recommended={props.recommendedIndex === choiceIndex}
      recorded={props.recorded === true}
      prominent={props.prominent === true}
      replaced={props.replaced?.has(choiceIndex) === true && !props.selected.has(choiceIndex)}
      canInteract={props.canInteract}
      messageId={props.messageId}
      tiled={tiled}
      picture={choice.picture ? props.renderPicture?.(choiceIndex) : undefined}
      paired={paired}
      beside={measured && beside}
      addRow={measured ? addRow : undefined}
      onPress={() => props.onToggle(choiceIndex)}
      onSubmitKey={props.onSubmitKey}
      focusRef={choiceIndex === firstIndex ? props.firstChoiceRef : undefined}
    />,
  ]);
  const { other } = props;
  if (other) {
    rendered.push(
      <AskUserQuestionChoiceRow
        key="other"
        accessibilityRole={multiSelect ? 'checkbox' : 'radio'}
        disabled={!props.canInteract}
        questionIndex={props.questionIndex}
        choiceIndex="other"
        choice={{ label: t('tools.askUserQuestion.other'), description: other.description }}
        multiSelect={multiSelect}
        selected={other.selected}
        recommended={false}
        recorded={false}
        prominent={false}
        replaced={false}
        canInteract={props.canInteract}
        tiled={false}
        beside={measured && beside}
        addRow={measured ? addRow : undefined}
        onPress={other.onChoose}
        onWrite={other.onWrite}
        onSubmitKey={props.onSubmitKey}
      />,
    );
  }
  if (paired && multiSelect) return <View style={styles.pairs}>{rendered}</View>;
  if (multiSelect) return tiled || props.prominent ? <View style={[tiled ? styles.tiles : null, props.prominent && styles.cards]}>{rendered}</View> : <View onLayout={measured ? place : undefined}>{rendered}</View>;
  return <>
    {ownRow?.row}
    <HappierItemGroupBehavior
      accessibilityRole="radiogroup"
      accessibilityLabel={props.questionLabel}
      selectableItemCount={rendered.length}
      renderContent={(projected) => (
        <View
          role="radiogroup"
          accessibilityLabel={props.questionLabel}
          onLayout={measured ? place : undefined}
          style={paired ? styles.pairs : [tiled ? styles.tiles : null, props.prominent && styles.cards]}
        >
          {projected}
        </View>
      )}
    >
      {rendered}
    </HappierItemGroupBehavior>
  </>;
}

function AskUserQuestionChoiceRow(props: ChoiceProps) {
  const { theme } = useUnistyles();
  const groupItem = useHappierItemGroupItemBehavior({
    role: props.multiSelect ? undefined : 'radio',
    itemGroupRadioIndex: props.itemGroupRadioIndex,
    disabled: props.disabled,
  });
  const { targetRef } = groupItem;
  const { focusRef } = props;
  const controlRef = React.useCallback(
    (node: Parameters<typeof targetRef>[0]) => {
      targetRef(node);
      focusRef?.(node);
    },
    [focusRef, targetRef],
  );
  const onKeyDown = (key: string) => {
    if (key === 'Enter' && props.selected && props.onSubmitKey()) return true;
    return groupItem.onKeyDown(key);
  };
  const { selected, prominent, paired } = props;
  // A choice stands on the card itself, without a box of its own.
  const bare = !prominent && !paired && !props.tiled;
  const tiled = props.tiled && !paired;
  const beside = bare && props.beside;
  const contentRef = React.useRef<View>(null);
  const labelRef = React.useRef<View>(null);
  const descriptionRef = React.useRef<View>(null);
  const { addRow } = props;
  React.useLayoutEffect(() => addRow?.(() => {
    const [content, label, description] = [contentRef, labelRef, descriptionRef].map(ref => readWidth(ref.current));
    return !descriptionRef.current || content! > 0 && label! + BESIDE_GAP + description! <= content!;
  }), [addRow]);
  const dimmed = !props.canInteract && !(props.recorded && selected);
  const control = (
    <HappierPressable
      testID={`ask-user-question.option:${props.questionIndex}:${props.choiceIndex}`}
      controlRef={controlRef}
      accessibilityRole={props.multiSelect ? 'checkbox' : 'radio'}
      accessibilityLabel={[
        props.choice.label,
        props.recommended ? t('tools.askUserQuestion.suggested') : '',
        props.choice.description.trim(),
        props.choice.picture?.description.trim() ?? '',
      ].filter(Boolean).join(', ')}
      checked={selected}
      disabled={props.disabled}
      tabIndex={
        Platform.OS === 'web' && groupItem.grouped
          ? groupItem.tabStopIndex === props.itemGroupRadioIndex
            ? 0
            : -1
          : undefined
      }
      onKeyDown={onKeyDown}
      // The choice rows sit close: each hit area stays on its own row.
      hitReach={{ top: 0, bottom: 0 }}
      onPress={props.onWrite ? () => { props.onPress(); props.onWrite?.(); } : props.onPress}
      style={({ pressed, hovered }) => [
        styles.optionButton,
        tiled && styles.optionButtonInTile,
        bare && styles.bare,
        beside ? styles.bareBeside : bare && !props.choice.description && styles.bareLabelOnly,
        bare && props.choiceIndex === 'other' && styles.bareOther,
        bare && props.canInteract && (hovered || pressed) && styles.bareActive,
        prominent && !tiled && styles.card,
        prominent && !tiled && selected && styles.cardSelected,
        paired && styles.pair,
        paired && selected && styles.pairSelected,
        props.recorded && dimmed && !props.replaced && styles.optionButtonDisabled,
        pressed && props.canInteract && !bare && styles.optionButtonPressed,
      ]}
    >
      {paired ? props.picture ? <View style={styles.pairPicture}>{props.picture}</View> : null : prominent ? null : props.multiSelect ? (
        <View
          style={[
            styles.mark, styles.markInRow, styles.check,
            selected && styles.checkSelected,
            !props.canInteract && !props.recorded && styles.markerDisabled,
          ]}
        >
          {selected ? (
            <Icon name="check" size={12} color={theme.colors.surface.base} />
          ) : null}
        </View>
      ) : (
        <View
          style={[
            styles.mark, styles.markInRow,
            selected && styles.markSelected,
            !props.canInteract && !props.recorded && styles.markerDisabled,
          ]}
        />
      )}
      <View ref={contentRef} style={[styles.optionContent, beside && styles.contentBeside]}>
        <View ref={labelRef} style={[styles.optionLabelRow, bare && styles.asWideAsItsWords]}>
          <ToolFindText
            messageId={props.choiceIndex === 'other' ? undefined : props.messageId}
            blockId={`tool-question-${props.questionIndex}-option-${props.choiceIndex}-label`}
            text={props.choice.label}
            style={[styles.optionLabel, bare && styles.bareLabel, paired && styles.pairLabel, prominent && styles.cardLabel, props.replaced && styles.optionLabelReplaced]}
          />
          {props.recommended ? (
            <Text
              testID={`ask-user-question.recommended:${props.questionIndex}:${props.choiceIndex}`}
              style={styles.recommendedTag}
            >
              {t('tools.askUserQuestion.suggested')}
            </Text>
          ) : null}
        </View>
        {props.choice.description ? (
          <View ref={descriptionRef} style={bare && styles.asWideAsItsWords}>
            <ToolFindText
              messageId={props.choiceIndex === 'other' ? undefined : props.messageId}
              blockId={`tool-question-${props.questionIndex}-option-${props.choiceIndex}-description`}
              text={props.choice.description}
              style={styles.optionDescription}
            />
          </View>
        ) : null}
      </View>
      {paired ? props.multiSelect
        ? <View style={[styles.mark, styles.check, selected && styles.checkSelected]}>{selected ? <Icon name="check" size={12} color={theme.colors.surface.base} /> : null}</View>
        : <View style={[styles.mark, selected && styles.markSelected]} /> : null}
      {prominent ? <View style={styles.cardMark}>{selected ? <Icon name="check-circle" size={18} color={theme.colors.text.primary} /> : null}</View> : null}
    </HappierPressable>
  );
  if (paired) return <View style={paired === 'half' ? styles.pairHalf : styles.pairWhole}>{control}</View>;
  if (!tiled) return control;
  return (
    <View
      style={[
        styles.tile,
        selected && styles.optionButtonSelected,
        prominent && styles.cardTile,
        prominent && selected && styles.cardTileSelected,
      ]}
    >
      {props.picture}
      {control}
    </View>
  );
}

const BESIDE_GAP = 10;

/** Read in the commit itself, so the choices never show one way and then the other. */
function readWidth(node: View | null): number {
  const element = node as unknown as { getBoundingClientRect?: () => { width: number } } | null;
  return Math.ceil(element?.getBoundingClientRect?.().width ?? 0);
}

const styles = StyleSheet.create((theme) => ({
  // Choices with pictures stand beside each other while each keeps a readable width, else under each other.
  tiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s8,
  },
  tile: {
    flexGrow: 1,
    // Lab story 6: two stand beside each other on a phone too.
    flexBasis: 160,
    minWidth: 0,
    overflow: 'hidden',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
  },
  // Lab `.os6`: an answer on its own page.
  cards: {
    gap: theme.space.s8,
  },
  card: {
    alignItems: 'center',
    gap: theme.space.s12,
    paddingVertical: 10,
    paddingHorizontal: 13,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    boxShadow: `inset 0 0 0 1px ${theme.colors.border.default}`,
  },
  cardSelected: {
    borderColor: theme.colors.text.primary,
    boxShadow: 'none',
  },
  cardTile: {
    borderRadius: 13,
    backgroundColor: 'transparent',
  },
  cardTileSelected: {
    borderColor: theme.colors.text.primary,
    boxShadow: `0 0 0 1px ${theme.colors.text.primary}`,
  },
  cardLabel: {
    ...Typography.variant('body', 'medium'),
  },
  cardMark: {
    width: 18,
    height: 18,
  },
  // Lab `.i6-c` (story 6, "Answer together"): a grid of two, each cell keeping half of the 8px between them.
  pairs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    margin: -4,
  },
  pairHalf: { width: '50%', padding: 4 },
  pairWhole: { width: '100%', padding: 4 },
  pair: {
    flexGrow: 1,
    alignItems: 'center',
    gap: 11,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 0,
    backgroundColor: theme.colors.surface.base,
    boxShadow: `inset 0 0 0 1px ${theme.colors.border.default}`,
  },
  pairSelected: { boxShadow: `inset 0 0 0 1.5px ${theme.colors.text.primary}` },
  pairPicture: { width: 34, height: 44, borderRadius: 6, overflow: 'hidden', justifyContent: 'center' },
  pairLabel: { ...Typography.variant('body', 'medium') },
  // Lab `.rad`: an open ring that fills from its edge.
  mark: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.75, borderColor: theme.colors.text.tertiary },
  markInRow: { marginTop: 1 },
  markSelected: { borderWidth: 5.5, borderColor: theme.colors.text.primary },
  check: { borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  checkSelected: { borderColor: theme.colors.text.primary, backgroundColor: theme.colors.text.primary },
  // Lab `.opt`: the mark stands on the card's text edge, and the row's fill reaches past it.
  bare: {
    borderWidth: 0,
    borderRadius: 9,
    gap: theme.space.s12,
    paddingVertical: { xs: 7, md: 9 },
    paddingHorizontal: theme.space.s8,
    marginHorizontal: -theme.space.s8,
  },
  // Lab `.dk .bc .opt`: one line each, 36 tall.
  bareBeside: { paddingVertical: theme.space.s8, minHeight: 36 },
  contentBeside: { flexDirection: 'row', alignItems: 'baseline', columnGap: BESIDE_GAP },
  asWideAsItsWords: { alignSelf: 'flex-start', flexShrink: 0, maxWidth: '100%' },
  bareLabelOnly: { paddingVertical: theme.space.s12 },
  // Under choices with pictures it takes a line of its own.
  bareOther: { flexGrow: 1 },
  bareActive: { backgroundColor: theme.colors.surface.pressedOverlay },
  bareLabel: { ...Typography.variant('label', 'medium') },
  optionButtonInTile: {
    borderWidth: 0,
    borderRadius: 0,
  },
  optionButton: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s12,
    borderRadius: 8,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    gap: theme.space.s10,
    // Lab `.q-opt`: a choice row is designed 44 tall (min-height), not a target-derived floor.
    minHeight: 44,
  },
  optionButtonSelected: {
    backgroundColor: theme.colors.surface.inset,
    borderColor: theme.colors.radio.active,
  },
  // Someone who can't answer still reads the choices: only their mark dims.
  optionButtonDisabled: {
    opacity: 0.6,
  },
  markerDisabled: {
    opacity: 0.6,
  },
  optionButtonPressed: {
    opacity: 0.7,
  },
  optionContent: {
    flex: 1,
  },
  // The label and its quiet "Suggested" share one baseline (lab bots-next-1126 Questions, `.op .l em`).
  optionLabelRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: theme.space.s6,
  },
  optionLabel: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
  optionLabelReplaced: {
    color: theme.colors.text.secondary,
    textDecorationLine: 'line-through',
  },
  recommendedTag: {
    ...Typography.variant('micro'),
    color: theme.colors.text.secondary,
  },
  optionDescription: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
}));

import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import { Typography } from '@/constants/Typography';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { ToolFindText } from '../core/ToolFindText';
import { AskUserQuestionChoices, type QuestionOwnRow } from './AskUserQuestionChoices';
import type { Question, QuestionArtifactReference } from './askUserQuestionContent';
import { clearQuestionSelection, editFreeformAnswer, resolveFreeformAnswer, toggleQuestionOption } from './questionAnswers';
import type { QuestionFormState } from './useQuestionForm';

const NO_SELECTION: ReadonlySet<number> = new Set();
const NO_SUBMIT = () => false;

/** The window's own title is the question (Answer together with one of them): it isn't said twice. */
export const QuestionTitleAbove = React.createContext(false);

/** Where the one question's own words are written, when not under its choices: the card's foot or the message field. */
export type OwnAnswerPlace = Readonly<{
  place: 'foot' | 'message';
  /** Words stand there now. */
  typed?: boolean;
  /** "Other" stands as the last choice and leads there. */
  write?(): void;
}>;

type QuestionDraft = Pick<QuestionFormState, 'selections' | 'freeformAnswers' | 'notes'>;

type QuestionFieldsProps = Readonly<{
  /** Why the person is asked and it wasn't answered for them (`leftToYou`): one line under the question. */
  leftToYou?: string | null;
  questions: readonly Question[];
  form: QuestionFormState;
  canInteract: boolean;
  messageId?: string;
  /** The choice the agent recommends; never chosen for the person. */
  recommended?: Readonly<{ questionIndex: number; optionIndex: number }> | null;
  onChange?(produce: (current: QuestionFormState) => QuestionFormState): void;
  /** A field the person changed themselves, before `onChange`: a page no longer writes into it. */
  onPersonEdit?(questionIndex: number, field: 'values' | 'freeText' | 'note'): void;
  /** Enter on a chosen answer or in a one-line typed answer; false leaves the key to the field. */
  onSubmitKey?(): boolean;
  ownAnswer?: OwnAnswerPlace;
  /** The first question's choice that is a row of its own, above the others (`QuestionProjectKeyRow`). */
  ownRow?: QuestionOwnRow | null;
  /** The card draws the note beside its buttons (`QuestionNoteField`). */
  noteInFoot?: boolean;
  primaryAnswerRef?: (node: unknown) => void;
  /** An answer that was given: the chosen one stands out and nothing can be pressed. */
  recorded?: boolean;
  /** The question leads its own page rather than a card. */
  prominent?: boolean;
  /** One question among several in a window (Answer together): its asker stands above it, its choices two a line. */
  listed?: boolean;
  /** The "…" of a card without a head: at the end of the question's own line. */
  titleAction?: React.ReactNode;
  renderAfterFields?(questionIndex: number): React.ReactNode;
  /** Draws a kept picture; without it a question keeps its words and choices. */
  renderPicture?(picture: QuestionArtifactReference, role: 'choice' | 'subject' | 'evidence', testID: string): React.ReactNode;
  /** The agent's small page for a question that has one, above the answer it stands for. */
  renderPage?(question: Question, questionIndex: number): React.ReactNode;
  /** What the page shows now, offered below an answer the person changed themselves. */
  renderHeldProposal?(question: Question, questionIndex: number): React.ReactNode;
  /** The answer this one replaces, struck through where it differs. */
  replaced?: QuestionDraft | null;
}>;

/** What the person adds to the answer of a small page, in one line beside the buttons that send it. */
export function QuestionNoteField(props: Readonly<{
  form: QuestionFormState;
  questionIndex: number;
  canInteract: boolean;
  onChange(produce: (current: QuestionFormState) => QuestionFormState): void;
  onPersonEdit(questionIndex: number, field: 'note'): void;
}>) {
  const { questionIndex } = props;
  return (
    <View style={styles.footNote} onTouchStart={(event) => event.stopPropagation()}>
      <FieldTextInput
        testID={`ask-user-question.note:${questionIndex}`}
        value={props.form.notes.get(questionIndex) ?? ''}
        onChangeText={(text) => {
          props.onPersonEdit(questionIndex, 'note');
          props.onChange(current => ({ ...current, notes: new Map(current.notes).set(questionIndex, text) }));
        }}
        placeholder={t('tools.askUserQuestion.pageNotePlaceholder')}
        accessibilityLabel={t('tools.askUserQuestion.pageNotePlaceholder')}
        editable={props.canInteract}
      />
    </View>
  );
}

/** Whether the person's own words need no more than the one line of the card's foot. */
export function answerFitsFoot(question: Question): boolean {
  return !question.isSecret && !question.page && (question.options.length === 0 || Boolean(question.freeform))
    && question.freeform?.inputMode !== 'multiLine';
}

/** The one line that answers in the person's own words, beside the button that sends it (lab story 6, a Project's Overview). */
export const QuestionOwnAnswerField = React.forwardRef<React.ComponentRef<typeof FieldTextInput>, Readonly<{
  form: QuestionFormState;
  question: Question;
  canInteract: boolean;
  placeholder: string;
  onChange(produce: (current: QuestionFormState) => QuestionFormState): void;
  onSubmitKey(): boolean;
}>>(function QuestionOwnAnswerField(props, ref) {
  const { question } = props;
  const { rt } = useUnistyles();
  return (
    <HappierFieldBoxHeightScope heightPx={rt.breakpoint === 'xs' || rt.breakpoint === 'sm' ? 36 : 38}>
    <View style={styles.footAnswer} onTouchStart={(event) => event.stopPropagation()}>
      <FieldTextInput
        ref={ref}
        testID="ask-user-question.freeform:0"
        value={props.form.freeformAnswers.get(0) ?? question.freeform?.initialValue ?? ''}
        onChangeText={(text) => props.onChange(current => editFreeformAnswer(current, question, 0, text))}
        onSubmitEditing={() => { props.onSubmitKey(); }}
        placeholder={question.freeform?.placeholder ?? props.placeholder}
        accessibilityLabel={`${t('tools.askUserQuestion.writeAnswer')}: ${resolveQuestionAccessibilityLabel(question)}`}
        accessibilityHint={question.freeform?.description}
        editable={props.canInteract}
      />
    </View>
    </HappierFieldBoxHeightScope>
  );
});

/** The name a question's controls carry, so each answer is reachable with its question. */
function resolveQuestionAccessibilityLabel(question: Question): string {
  return question.header ? `${question.header}: ${question.question}` : question.question;
}

/** The questions with their choices, typed answers and notes: one drawing for asking, correcting and reading back. */
export function QuestionFields(props: QuestionFieldsProps) {
  const { form, canInteract, messageId, recommended, onChange, recorded = false, replaced, renderPicture } = props;
  const { theme } = useUnistyles();
  const titleAbove = React.useContext(QuestionTitleAbove);
  const onSubmitKey = props.onSubmitKey ?? NO_SUBMIT;
  const [otherChosen, setOtherChosen] = React.useState(false);
  return (
    <>
      {props.questions.map((question, qIndex) => {
        const options = Array.isArray(question.options) ? question.options : [];
        const questionLabel = resolveQuestionAccessibilityLabel(question);
        const typed = recorded && !question.isSecret ? resolveFreeformAnswer(question, qIndex, form.freeformAnswers).value : '';
        const replacedTyped = replaced && !question.isSecret ? resolveFreeformAnswer(question, qIndex, replaced.freeformAnswers).value : '';
        const note = recorded && !question.isSecret ? form.notes.get(qIndex)?.trim() ?? '' : '';
        const own = qIndex === 0 ? props.ownAnswer : undefined;
        const writeOther = !recorded && !question.page && options.length > 0 && question.freeform ? own?.write : undefined;
        const ownWords = resolveFreeformAnswer(question, qIndex, form.freeformAnswers).value;
        const otherSelected = writeOther !== undefined && (question.multiSelect || !form.selections.get(qIndex)?.size)
          && (otherChosen || ownWords.length > 0 || own?.typed === true);
        // Its field is always in sight: here, unless it stands in the foot or is the message field. Words kept from
        // another place stay here too.
        const typedHere = !recorded && (options.length === 0 || Boolean(question.freeform))
          && (!own || own.place === 'message' && ownWords.length > 0);
        // A picture and the sentence about it are one piece of evidence: they stand together below the question.
        const evidence = question.picture !== undefined && Boolean(question.description) && !props.listed && !props.prominent;
        const typedField = (
            <View>
              <View style={props.listed ? styles.fieldListed : null}>
              <TextInput
                testID={`ask-user-question.freeform:${qIndex}`}
                ref={qIndex === 0 && options.length === 0 && canInteract ? props.primaryAnswerRef : undefined}
                style={[styles.input, props.listed && styles.inputListed]}
                value={form.freeformAnswers.get(qIndex) ?? question.freeform?.initialValue ?? ''}
                onChangeText={(text) => {
                  props.onPersonEdit?.(qIndex, 'freeText');
                  onChange?.(current => editFreeformAnswer(current, question, qIndex, text));
                }}
                onTouchStart={(event) => event.stopPropagation()}
                placeholder={question.freeform?.placeholder ?? t(question.isSecret ? 'tools.askUserQuestion.secretPlaceholder'
                  : options.length > 0 ? 'tools.askUserQuestion.replyInOwnWords' : 'tools.askUserQuestion.otherPlaceholder')}
                placeholderTextColor={theme.colors.text.secondary}
                secureTextEntry={question.isSecret}
                multiline={!question.isSecret && question.freeform?.inputMode === 'multiLine'}
                onSubmitEditing={question.freeform?.inputMode === 'multiLine' ? undefined : () => { onSubmitKey(); }}
                editable={canInteract}
                accessibilityLabel={questionLabel}
                accessibilityHint={question.freeform?.description ?? question.description}
                accessibilityState={{ disabled: !canInteract }}
                autoCapitalize="none"
                autoCorrect={false}
              />
              </View>
              {question.freeform?.description && !writeOther ? (
                <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-freeform-description`} text={question.freeform.description} style={styles.freeformDescription} />
              ) : null}
            </View>
        );
        const prompt = <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-prompt`} text={question.question} style={[styles.questionText, question.page && styles.questionTextOverPage, props.prominent && styles.questionTextProminent, props.listed && styles.questionTextListed]} />;
        const withAction = (title: React.ReactNode) => qIndex === 0 && props.titleAction ? (
          <View style={styles.titleRow}><View style={styles.titleWords}>{title}</View><View style={styles.titleAction}>{props.titleAction}</View></View>
        ) : title;
        const picture = question.picture ? renderPicture?.(question.picture, evidence ? 'evidence' : 'subject', `ask-user-question.picture:${qIndex}`) : null;
        return (
          <View
            key={`${question.answerKey}:${qIndex}`}
            testID={`ask-user-question.question:${qIndex}`}
            style={[styles.question, question.picture && !evidence && styles.questionWithPicture]}
            role="group"
            accessibilityLabel={questionLabel}
          >
            {question.header && !props.listed ? (
              <View style={styles.header}>
                <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-header`} text={question.header} style={styles.headerText} />
              </View>
            ) : null}
            {evidence && !titleAbove ? withAction(prompt) : null}
            {(evidence ? (words: React.ReactNode) => words : withAction)(<View style={evidence ? styles.evidence : question.picture ? styles.wordsBesidePicture : null}>
              {evidence ? picture : null}
              <View style={evidence ? styles.evidenceWords : question.picture ? styles.words : styles.wordsAlone}>
                {titleAbove || evidence ? null : prompt}
                {question.description ? (
                  <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-description`} text={question.description} style={[styles.description, question.page && styles.descriptionOverPage]} />
                ) : null}
                {qIndex === 0 && props.leftToYou ? <Text testID="ask-user-question.left-to-you" style={styles.description}>{props.leftToYou}</Text> : null}
              </View>
              {evidence ? null : picture}
            </View>)}
            {question.page && !recorded ? (
              <>
                {props.renderPage?.(question, qIndex)}
                <Text variant="meta" style={styles.answerLabel}>{t('tools.askUserQuestion.yourAnswer')}</Text>
              </>
            ) : null}
            <View style={[styles.answers, question.picture && !evidence && styles.answersBesidePicture, props.listed && styles.answersListed]}>
              {options.length > 0 ? (
                <AskUserQuestionChoices
                  questionIndex={qIndex}
                  questionLabel={questionLabel}
                  choices={options}
                  ownRow={qIndex === 0 ? props.ownRow : null}
                  multiSelect={question.multiSelect}
                  selected={form.selections.get(qIndex) ?? NO_SELECTION}
                  recorded={recorded}
                  prominent={props.prominent}
                  replaced={replaced?.selections.get(qIndex)}
                  recommendedIndex={recommended?.questionIndex === qIndex ? recommended.optionIndex : null}
                  canInteract={canInteract}
                  paired={props.listed}
                  messageId={messageId}
                  renderPicture={renderPicture ? (oIndex) => {
                    const picture = question.options[oIndex]?.picture;
                    return picture ? renderPicture(picture, 'choice', `ask-user-question.picture:${qIndex}:${oIndex}`) : null;
                  } : undefined}
                  onToggle={(oIndex) => {
                    if (!question.multiSelect) setOtherChosen(false);
                    props.onPersonEdit?.(qIndex, 'values');
                    onChange?.(current => toggleQuestionOption(current, qIndex, oIndex, question.multiSelect));
                  }}
                  other={writeOther ? {
                    selected: otherSelected,
                    description: own?.place === 'message' && otherSelected ? t('tools.askUserQuestion.otherInMessageField')
                      : question.freeform?.description ?? t('tools.askUserQuestion.otherDescription'),
                    onChoose: () => {
                      const leaves = question.multiSelect && otherSelected;
                      setOtherChosen(!leaves);
                      if (leaves) onChange?.(current => editFreeformAnswer(current, question, qIndex, ''));
                      else if (!question.multiSelect) onChange?.(current => clearQuestionSelection(current, qIndex));
                    },
                    onWrite: () => {
                      if (question.multiSelect && otherSelected) return;
                      writeOther();
                    },
                  } : undefined}
                  onSubmitKey={onSubmitKey}
                  firstChoiceRef={qIndex === 0 && canInteract ? props.primaryAnswerRef : undefined}
                />
              ) : null}
              {replacedTyped && (recorded ? replacedTyped !== typed : true) ? (
                <Text testID={`ask-user-question.replaced:${qIndex}`} selectable style={[styles.typed, styles.typedReplaced]}>{replacedTyped}</Text>
              ) : null}
              {recorded && typed ? (
                <Text testID={`ask-user-question.typed:${qIndex}`} selectable style={styles.typed}>{typed}</Text>
              ) : null}
              {/* The typed answer is the last choice, below the ones it stands in for. */}
              {!recorded && question.page && options.length === 0 && !question.isSecret ? (
                <View onTouchStart={(event) => event.stopPropagation()}>
                  <FieldTextInput
                    testID={`ask-user-question.freeform:${qIndex}`}
                    ref={qIndex === 0 && canInteract ? props.primaryAnswerRef : undefined}
                    value={form.freeformAnswers.get(qIndex) ?? question.freeform?.initialValue ?? ''}
                    onChangeText={(text) => {
                      props.onPersonEdit?.(qIndex, 'freeText');
                      onChange?.(current => editFreeformAnswer(current, question, qIndex, text));
                    }}
                    placeholder={question.freeform?.placeholder ?? t('tools.askUserQuestion.otherPlaceholder')}
                    multiline
                    minLines={1}
                    growWithText
                    strong
                    editable={canInteract}
                    accessibilityLabel={questionLabel}
                    accessibilityHint={question.freeform?.description ?? question.description}
                  />
                </View>
              ) : typedHere ? typedField : null}
            </View>
            {question.page && !recorded ? props.renderHeldProposal?.(question, qIndex) : null}
            {recorded && note ? <Text selectable style={styles.description}>{note}</Text> : null}
            {!recorded && question.canonical && question.allowNote && !props.noteInFoot ? question.page && !question.isSecret && onChange ? (
              <View style={styles.pageNote}>
                <QuestionNoteField form={form} questionIndex={qIndex} canInteract={canInteract} onChange={onChange}
                  onPersonEdit={(index, field) => props.onPersonEdit?.(index, field)} />
              </View>
            ) : (
              <TextInput
                testID={`ask-user-question.note:${qIndex}`}
                style={styles.input}
                value={form.notes.get(qIndex) ?? ''}
                onChangeText={(text) => {
                  props.onPersonEdit?.(qIndex, 'note');
                  onChange?.(current => ({ ...current, notes: new Map(current.notes).set(qIndex, text) }));
                }}
                onTouchStart={(event) => event.stopPropagation()}
                placeholder={t('tools.askUserQuestion.notePlaceholder')}
                placeholderTextColor={theme.colors.text.secondary}
                secureTextEntry={question.isSecret}
                multiline={!question.isSecret}
                editable={canInteract}
                accessibilityLabel={t('tools.askUserQuestion.notePlaceholder')}
                accessibilityState={{ disabled: !canInteract }}
              />
            ) : null}
            {props.renderAfterFields?.(qIndex)}
          </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  question: {
    gap: theme.space.s8,
  },
  header: {
    alignSelf: 'flex-start',
  },
  headerText: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
  },
  // The question is what the person answers: it reads as the card's heading (lab session-orchestration A1).
  questionText: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
    marginBottom: -theme.space.s2,
    // Two short lines instead of one long line and a last word (lab story 6).
    ...(Platform.OS === 'web' ? ({ textWrap: 'balance' } as object) : null),
  },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
  titleWords: { flex: 1, minWidth: 0 },
  // The button's room reaches past the line it stands on.
  titleAction: { marginTop: -theme.space.s6, marginRight: -theme.space.s8, marginBottom: -theme.space.s6 },
  wordsAlone: {
    gap: theme.space.s8,
  },
  // Lab `.q.hasart`: the picture stands beside the words, and below them where only its line can be shown.
  wordsBesidePicture: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    columnGap: theme.space.s16,
    rowGap: theme.space.s8,
  },
  words: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 180,
    gap: theme.space.s8,
  },
  // Lab `.ev1` (story 5): the picture leads its sentence, above the choices.
  evidence: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s14,
    rowGap: theme.space.s8,
  },
  evidenceWords: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    gap: theme.space.s8,
  },
  // Lab `.pq6`: the words lead straight into the page.
  questionTextOverPage: {
    marginBottom: -6,
  },
  // Lab `.i6-t h3`: 10 to its choices, the section's own 8 included.
  questionTextListed: {
    marginBottom: 2,
  },
  answersListed: {
    gap: theme.space.s8,
  },
  // Lab `.i6-say .fld` and `.i6-sq > .fld`: the same field as the one above the questions.
  inputListed: {
    minHeight: 42,
    borderRadius: 11,
    paddingVertical: theme.space.s10,
    backgroundColor: 'transparent',
  },
  // On a window's material an input takes the material's tint; like the choices above it, this one is paper.
  fieldListed: {
    borderRadius: 11,
    backgroundColor: theme.colors.surface.base,
  },
  questionTextProminent: {
    ...Typography.default('semiBold'),
    fontSize: 19,
    lineHeight: 26,
    letterSpacing: -0.35,
    marginBottom: 6,
  },
  description: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    marginTop: theme.space.s2,
  },
  descriptionOverPage: {
    fontSize: 15,
    lineHeight: 21,
  },
  answerLabel: {
    color: theme.colors.text.secondary,
    marginTop: theme.space.s6,
    marginBottom: -4,
  },
  pageNote: {
    flexDirection: 'row',
  },
  // Lab `.fo6`: beside the buttons, and on a phone above them.
  footNote: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: { xs: '100%', md: 160 },
    minWidth: 0,
  },
  footAnswer: {
    flexGrow: 1,
    flexShrink: 1,
    // Beside two buttons in a narrow card it keeps a width one can write in.
    flexBasis: 180,
    minWidth: 0,
  },
  answers: {
    gap: theme.space.s4,
  },
  // The picture's height, so a question of few words ends below it.
  questionWithPicture: {
    minHeight: { xs: 0, md: 90 },
  },
  answersBesidePicture: {
    marginRight: { xs: 0, md: 136 },
  },
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    borderRadius: 8,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s12,
    fontSize: 14,
    color: theme.colors.text.primary,
    backgroundColor: theme.colors.surface.base,
    // Lab `.q-field` (coordination-v3 c3-q.css): the field is 40 tall, a touch target is its hit area.
    minHeight: 40,
  },
  typed: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
    borderWidth: 1,
    borderColor: theme.colors.radio.active,
    borderRadius: 8,
    backgroundColor: theme.colors.surface.inset,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s12,
  },
  typedReplaced: {
    color: theme.colors.text.secondary,
    textDecorationLine: 'line-through',
    borderColor: theme.colors.border.default,
    backgroundColor: 'transparent',
  },
  freeformDescription: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    marginTop: theme.space.s6,
    marginLeft: theme.space.s2,
  },
}));

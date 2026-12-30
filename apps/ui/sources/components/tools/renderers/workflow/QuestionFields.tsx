import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { ToolFindText } from '../core/ToolFindText';
import { AskUserQuestionChoices } from './AskUserQuestionChoices';
import type { Question, QuestionArtifactReference } from './askUserQuestionContent';
import { editFreeformAnswer, resolveFreeformAnswer, toggleQuestionOption } from './questionAnswers';
import type { QuestionFormState } from './useQuestionForm';

const NO_SELECTION: ReadonlySet<number> = new Set();
const NO_SUBMIT = () => false;

type QuestionDraft = Pick<QuestionFormState, 'selections' | 'freeformAnswers' | 'notes'>;

type QuestionFieldsProps = Readonly<{
  questions: readonly Question[];
  form: QuestionFormState;
  canInteract: boolean;
  inTray?: boolean;
  messageId?: string;
  /** The choice the agent recommends; never chosen for the person. */
  recommended?: Readonly<{ questionIndex: number; optionIndex: number }> | null;
  onChange?(produce: (current: QuestionFormState) => QuestionFormState): void;
  /** A field the person changed themselves, before `onChange`: a page no longer writes into it. */
  onPersonEdit?(questionIndex: number, field: 'values' | 'freeText' | 'note'): void;
  /** Enter on a chosen answer or in a one-line typed answer; false leaves the key to the field. */
  onSubmitKey?(): boolean;
  primaryAnswerRef?: (node: unknown) => void;
  /** An answer that was given: the chosen one stands out and nothing can be pressed. */
  recorded?: boolean;
  /** The question leads its own page rather than a card. */
  prominent?: boolean;
  renderAfterFields?(questionIndex: number): React.ReactNode;
  /** Draws a kept picture; without it a question keeps its words and choices. */
  renderPicture?(picture: QuestionArtifactReference, role: 'choice' | 'subject', testID: string): React.ReactNode;
  /** The agent's small page for a question that has one, above the answer it stands for. */
  renderPage?(question: Question, questionIndex: number): React.ReactNode;
  /** What the page shows now, offered below an answer the person changed themselves. */
  renderHeldProposal?(question: Question, questionIndex: number): React.ReactNode;
  /** The answer this one replaces, struck through where it differs. */
  replaced?: QuestionDraft | null;
}>;

/** The name a question's controls carry, so each answer is reachable with its question. */
function resolveQuestionAccessibilityLabel(question: Question): string {
  return question.header ? `${question.header}: ${question.question}` : question.question;
}

/** The questions with their choices, typed answers and notes: one drawing for asking, correcting and reading back. */
export function QuestionFields(props: QuestionFieldsProps) {
  const { form, canInteract, messageId, recommended, onChange, recorded = false, replaced, renderPicture } = props;
  const { theme } = useUnistyles();
  const onSubmitKey = props.onSubmitKey ?? NO_SUBMIT;
  return (
    <>
      {props.questions.map((question, qIndex) => {
        const options = Array.isArray(question.options) ? question.options : [];
        const questionLabel = resolveQuestionAccessibilityLabel(question);
        const typed = recorded && !question.isSecret ? resolveFreeformAnswer(question, qIndex, form.freeformAnswers).value : '';
        const replacedTyped = replaced && !question.isSecret ? resolveFreeformAnswer(question, qIndex, replaced.freeformAnswers).value : '';
        const note = recorded && !question.isSecret ? form.notes.get(qIndex)?.trim() ?? '' : '';
        return (
          <View
            key={`${question.answerKey}:${qIndex}`}
            testID={`ask-user-question.question:${qIndex}`}
            style={styles.question}
            role="group"
            accessibilityLabel={questionLabel}
          >
            {question.header ? (
              <View style={styles.header}>
                <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-header`} text={question.header} style={styles.headerText} />
              </View>
            ) : null}
            <View style={question.picture ? styles.wordsBesidePicture : null}>
              <View style={question.picture ? styles.words : styles.wordsAlone}>
                <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-prompt`} text={question.question} style={[styles.questionText, question.page && styles.questionTextOverPage, props.prominent && styles.questionTextProminent]} />
                {question.description ? (
                  <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-description`} text={question.description} style={[styles.description, question.page && styles.descriptionOverPage]} />
                ) : null}
              </View>
              {question.picture ? renderPicture?.(question.picture, 'subject', `ask-user-question.picture:${qIndex}`) : null}
            </View>
            {question.page && !recorded ? (
              <>
                {props.renderPage?.(question, qIndex)}
                <Text variant="meta" style={styles.answerLabel}>{t('tools.askUserQuestion.yourAnswer')}</Text>
              </>
            ) : null}
            <View style={styles.answers}>
              {options.length > 0 ? (
                <AskUserQuestionChoices
                  questionIndex={qIndex}
                  questionLabel={questionLabel}
                  choices={options}
                  multiSelect={question.multiSelect}
                  selected={form.selections.get(qIndex) ?? NO_SELECTION}
                  recorded={recorded}
                  prominent={props.prominent}
                  replaced={replaced?.selections.get(qIndex)}
                  recommendedIndex={recommended?.questionIndex === qIndex ? recommended.optionIndex : null}
                  canInteract={canInteract}
                  inTray={props.inTray === true}
                  messageId={messageId}
                  renderPicture={renderPicture ? (oIndex) => {
                    const picture = question.options[oIndex]?.picture;
                    return picture ? renderPicture(picture, 'choice', `ask-user-question.picture:${qIndex}:${oIndex}`) : null;
                  } : undefined}
                  onToggle={(oIndex) => {
                    props.onPersonEdit?.(qIndex, 'values');
                    onChange?.(current => toggleQuestionOption(current, qIndex, oIndex, question.multiSelect));
                  }}
                  onSubmitKey={onSubmitKey}
                  firstChoiceRef={qIndex === 0 && !question.freeform && canInteract ? props.primaryAnswerRef : undefined}
                />
              ) : null}
              {replacedTyped && (recorded ? replacedTyped !== typed : true) ? (
                <Text testID={`ask-user-question.replaced:${qIndex}`} selectable style={[styles.typed, styles.typedReplaced]}>{replacedTyped}</Text>
              ) : null}
              {recorded && typed ? (
                <Text testID={`ask-user-question.typed:${qIndex}`} selectable style={styles.typed}>{typed}</Text>
              ) : null}
              {/* The typed answer is the last choice, below the ones it stands in for. */}
              {!recorded && (options.length === 0 || question.freeform) ? (
                <View>
                  <TextInput
                    testID={`ask-user-question.freeform:${qIndex}`}
                    ref={qIndex === 0 && canInteract ? props.primaryAnswerRef : undefined}
                    style={[styles.input, question.page && styles.inputUnderPage]}
                    value={form.freeformAnswers.get(qIndex) ?? question.freeform?.initialValue ?? ''}
                    onChangeText={(text) => {
                      props.onPersonEdit?.(qIndex, 'freeText');
                      onChange?.(current => editFreeformAnswer(current, question, qIndex, text));
                    }}
                    onTouchStart={(event) => event.stopPropagation()}
                    placeholder={question.freeform?.placeholder ?? t(question.isSecret ? 'tools.askUserQuestion.secretPlaceholder' : 'tools.askUserQuestion.otherPlaceholder')}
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
                  {question.freeform?.description ? (
                    <ToolFindText messageId={messageId} blockId={`tool-question-${qIndex}-freeform-description`} text={question.freeform.description} style={styles.freeformDescription} />
                  ) : null}
                </View>
              ) : null}
            </View>
            {question.page && !recorded ? props.renderHeldProposal?.(question, qIndex) : null}
            {recorded && note ? <Text selectable style={styles.description}>{note}</Text> : null}
            {!recorded && question.canonical && question.allowNote ? (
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
    marginBottom: theme.space.s8,
  },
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
  // Lab `.pq6`: the words lead straight into the page.
  questionTextOverPage: {
    marginBottom: -6,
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
  answers: {
    gap: theme.space.s4,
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
  // Lab `.an6`: what would be sent reads as the answer, not as one more field to fill in.
  inputUnderPage: {
    ...Typography.default('semiBold'),
    fontSize: 15,
    lineHeight: 21,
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

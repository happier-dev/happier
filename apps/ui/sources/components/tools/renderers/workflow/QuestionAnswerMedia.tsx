import * as React from 'react';

import type { Question, QuestionArtifactReference } from './askUserQuestionContent';
import { resolveFreeformAnswer } from './questionAnswers';
import { QuestionHeldProposal, QuestionPageCard } from './QuestionPageCard';
import { QuestionPageFrame } from './QuestionPageFrame';
import type { QuestionPageProposal } from './questionPageProposal';
import { QuestionPicture } from './QuestionPicture';
import { useQuestionArtifactImage } from './useQuestionArtifactImage';
import type { QuestionFormState } from './useQuestionForm';

/** A picture the agent kept, read from its own Home. */
export function QuestionKeptPicture(props: Readonly<{
  serverId: string | undefined;
  picture: QuestionArtifactReference;
  role: 'choice' | 'subject' | 'evidence' | 'mark';
  testID: string;
}>) {
  const image = useQuestionArtifactImage(props.serverId, props.picture);
  return (
    <QuestionPicture
      role={props.role}
      testID={props.testID}
      picture={{ description: props.picture.description, phase: image.phase, uri: image.uri ?? null }}
    />
  );
}

/** What this question's fields hold now, in the page's own terms. */
function readProposal(form: QuestionFormState, question: Question, index: number): QuestionPageProposal {
  const values = [...(form.selections.get(index) ?? [])].flatMap((option) => question.options[option]?.answerValue ?? []);
  // A secret stays between the person and the field; the page never gets it.
  const freeText = question.freeform && !question.isSecret ? resolveFreeformAnswer(question, index, form.freeformAnswers).value : undefined;
  const note = question.isSecret ? undefined : form.notes.get(index);
  return {
    ...(values.length > 0 ? { values } : {}),
    ...(freeText !== undefined && (freeText || form.freeformAnswers.has(index)) ? { freeText } : {}),
    ...(note ? { note } : {}),
  };
}

function clearAnswer(form: QuestionFormState, index: number): QuestionFormState {
  const without = <T,>(map: ReadonlyMap<number, T>): ReadonlyMap<number, T> => new Map([...map].filter(([key]) => key !== index));
  return {
    ...form,
    selections: without(form.selections),
    freeformAnswers: without(form.freeformAnswers),
    notes: without(form.notes),
    ...(form.heldProposal ? { heldProposal: without(form.heldProposal) } : {}),
    ...(form.personEdits ? { personEdits: without(form.personEdits) } : {}),
  };
}

/** The agent's page for one question. It starts from the answer already in the fields, so reopening shows it again. */
export function QuestionAnswerPage(props: Readonly<{
  sessionId: string;
  serverId: string;
  question: Question;
  page: QuestionArtifactReference;
  agentName: string | null;
  questionIndex: number;
  form: QuestionFormState;
  onProposal(question: Question, questionIndex: number, proposal: QuestionPageProposal): boolean;
  onChange(produce: (current: QuestionFormState) => QuestionFormState): void;
}>) {
  const { page, question, questionIndex, form, onProposal } = props;
  const [height, setHeight] = React.useState<number | null>(null);
  const [phase, setPhase] = React.useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [start, setStart] = React.useState(() => ({ attempt: 0, answer: readProposal(form, question, questionIndex) }));
  const answered = Object.keys(readProposal(form, question, questionIndex)).length > 0;
  const propose = React.useCallback(
    (proposal: QuestionPageProposal) => onProposal(question, questionIndex, proposal),
    [onProposal, question, questionIndex],
  );
  return (
    <QuestionPageCard
      description={page.description}
      agentName={props.agentName}
      phase={phase}
      height={height}
      onReset={answered ? () => {
        props.onChange((current) => clearAnswer(current, questionIndex));
        setStart((current) => ({ attempt: current.attempt + 1, answer: {} }));
      } : undefined}
    >
      <QuestionPageFrame
        key={start.attempt}
        sessionId={props.sessionId}
        serverId={props.serverId}
        questionKey={question.answerKey}
        title={question.question}
        page={page}
        isSecret={question.isSecret}
        initial={{
          ...start.answer,
          choices: question.options.map((option) => ({ id: option.answerValue, label: option.label })),
        }}
        onProposal={propose}
        onHeight={setHeight}
        onPhaseChange={setPhase}
      />
    </QuestionPageCard>
  );
}

/** The page's newer suggestion, in words, beside the answer the person wrote. */
export function QuestionHeldAnswer(props: Readonly<{
  question: Question;
  proposal: QuestionPageProposal;
  onTake(): void;
}>) {
  const labels = (props.proposal.values ?? []).map((id) => props.question.options.find((option) => option.answerValue === id)?.label ?? id);
  const answer = [labels.join(', '), props.proposal.freeText, props.proposal.note].filter(Boolean).join(' · ');
  return <QuestionHeldProposal answer={answer} onTake={props.onTake} />;
}

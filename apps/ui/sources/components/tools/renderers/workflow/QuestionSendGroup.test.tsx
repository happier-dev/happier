import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Text } from '@/components/ui/text/Text';
import { renderScreen, standardCleanup } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(standardCleanup);

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  });
});

const { InlineQuestionSet, QuestionGroupAsker, QuestionSendBar, QuestionSendGroup, ReadyQuestionEntry, useInlineQuestionSendGroup, useQuestionFootNote } =
  await import('./QuestionSendGroup');

function question(id: string) {
  return { id, label: id, send: vi.fn(async () => 'sent' as const) };
}

describe('QuestionSendGroup', () => {
  it('publishes a sibling before the batch settles and retries only a rejected answer', async () => {
    const first = question('q1');
    let reject!: (error: Error) => void;
    const second = {
      ...question('q2'),
      send: vi.fn()
        .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
        .mockResolvedValueOnce('sent'),
    };
    const screen = await renderScreen(
      <QuestionSendGroup>
        <ReadyQuestionEntry question={first} ready />
        <ReadyQuestionEntry question={second} ready />
      </QuestionSendGroup>,
    );
    const send = () => screen.findByTestId('question-group-send')?.props.onPress();
    await act(async () => { send(); });
    const earlyResult = screen.findByTestId('question-group-result:q1');
    expect(earlyResult).toBeTruthy();
    await act(async () => { reject(new Error('Home unavailable')); });
    expect(screen.getTextContent()).toContain('Home unavailable');
    await act(async () => { send(); });
    expect(screen.findByTestId('question-group-result:q1')).toBeTruthy();
    expect(screen.findByTestId('question-group-result:q2')).toBeTruthy();
    expect(first.send).toHaveBeenCalledOnce();
    expect(second.send).toHaveBeenCalledTimes(2);
  });

  it('can send a ready question after the editor leaves and forgets a withdrawn occurrence', async () => {
    const detached = question('q1');
    let withdraw: (() => void) | undefined;
    const first = { ...detached, sendDetached: detached.send, watchWithdrawal(listener: () => void) {
      withdraw = listener;
      return () => { withdraw = undefined; };
    } };
    const removed = question('q2');
    let remove: (() => void) | undefined;
    const second = { ...removed, sendDetached: removed.send, watchWithdrawal(listener: () => void) {
      remove = listener;
      return () => { remove = undefined; };
    } };
    const host = (show: boolean) => <QuestionSendGroup>
      {show ? <><ReadyQuestionEntry question={first} ready /><ReadyQuestionEntry question={second} ready /></> : null}
    </QuestionSendGroup>;
    const screen = await renderScreen(host(true));
    await screen.update(host(false));
    await act(async () => { remove?.(); });
    await screen.pressByTestIdAsync('question-group-send');
    expect(screen.findByTestId('question-group-result:q1')).toBeTruthy();
    expect(detached.send).toHaveBeenCalledOnce();
    expect(removed.send).not.toHaveBeenCalled();
    await screen.unmount();
    expect(withdraw).toBeUndefined();
  });

  it('restores a lone composer reply when the group keeps a question whose editor already left', async () => {
    const first = { ...question('q1'), replyFromComposer: vi.fn(async () => 'sent' as const) };
    let kept!: (result: 'waiting') => void;
    const second = {
      ...question('q2'),
      send: vi.fn(() => new Promise<'waiting'>(resolve => { kept = resolve; })),
      sendDetached: vi.fn(async () => 'waiting' as const),
      watchWithdrawal: () => () => {},
    };
    let readComposerReplyId!: () => string | null;
    function Tray({ showSecond }: { showSecond: boolean }) {
      const group = useInlineQuestionSendGroup(true)!;
      readComposerReplyId = group.readComposerReplyId;
      return <>
        <InlineQuestionSet group={group} single={!showSecond} onResults={() => {}}>
          <ReadyQuestionEntry question={first} ready={false} />
          {showSecond ? <ReadyQuestionEntry question={second} ready /> : null}
        </InlineQuestionSet>
        <QuestionSendBar group={group} chrome="inline" />
      </>;
    }
    const screen = await renderScreen(<Tray showSecond />);
    await screen.pressByTestIdAsync('question-group-send');
    await screen.update(<Tray showSecond={false} />);
    await act(async () => kept('waiting'));

    expect(readComposerReplyId()).toBe('q1');
    expect(screen.getTextContent()).toContain('sessionWork.needsYou.answered:{"answered":0,"total":1}');
    expect(second.send).toHaveBeenCalledOnce();
    expect(second.sendDetached).not.toHaveBeenCalled();
  });

  it('counts every grouped question and sends only the answered ones', async () => {
    const first = question('q1');
    const second = question('q2');
    let answerSecond: (ready: boolean) => void = () => {};
    function Group() {
      const [secondReady, setSecondReady] = React.useState(false);
      answerSecond = setSecondReady;
      return (
        <QuestionSendGroup>
          <ReadyQuestionEntry question={first} ready />
          <ReadyQuestionEntry question={second} ready={secondReady} />
        </QuestionSendGroup>
      );
    }
    const screen = await renderScreen(<Group />);
    expect(screen.findByTestId('question-group-progress')).toBeTruthy();
    expect(screen.getTextContent()).toContain(
      'sessionWork.needsYou.answered:{"answered":1,"total":2}',
    );
    expect(screen.getTextContent()).toContain(
      'sessionWork.questions.send:{"count":1}',
    );

    await act(async () => answerSecond(true));
    expect(screen.getTextContent()).toContain(
      'sessionWork.needsYou.answered:{"answered":2,"total":2}',
    );
    await screen.pressByTestIdAsync('question-group-send');
    expect(first.send).toHaveBeenCalledTimes(1);
    expect(second.send).toHaveBeenCalledTimes(1);
  });

  it('heads the outcomes with how many landed and names each asker apart from its question', async () => {
    const changed = { id: 'q2', label: 'Install track?', send: vi.fn(async () => 'replaced' as const) };
    const screen = await renderScreen(
      <QuestionSendGroup>
        <QuestionGroupAsker.Provider value="Release notes">
          <ReadyQuestionEntry question={{ ...question('q1'), label: 'Mention it?' }} ready />
        </QuestionGroupAsker.Provider>
        <ReadyQuestionEntry question={changed} ready />
      </QuestionSendGroup>,
    );
    await screen.pressByTestIdAsync('question-group-send');
    expect(screen.findByTestId('question-group-summary')?.props.children).toBe(
      'sessionWork.questions.sentSome:{"sent":1,"total":2}',
    );
    const sent = screen.findByTestId('question-group-result:q1');
    expect(sent).toBeTruthy();
    const text = screen.getTextContent();
    expect(text).toContain('Mention it?');
    expect(text).toContain('Release notes');
    expect(text).not.toContain('Release notes · Mention it?');
  });

  it('claims nothing about an answer that waits for the computer, and still moves on', async () => {
    const moveOn = vi.fn();
    const waits = (id: string) => ({ id, label: `Waits ${id}`, moveOn, send: vi.fn(async () => 'waiting' as const) });
    const set = (questions: ReadonlyArray<React.ComponentProps<typeof ReadyQuestionEntry>['question']>) => (
      <QuestionSendGroup>{questions.map(entry => <ReadyQuestionEntry key={entry.id} question={entry} ready />)}</QuestionSendGroup>
    );
    const mixed = await renderScreen(set([waits('q1'), { ...question('q2'), label: 'Went out' },
      { id: 'q3', label: 'Broke', send: async () => ({ failure: 'Home unavailable' }) }]));
    await mixed.pressByTestIdAsync('question-group-send');
    // One question speaks for its own waiting answer; the outcomes are the other two.
    expect(mixed.findByTestId('question-group-summary')?.props.children).toBe('sessionWork.questions.sentSome:{"sent":1,"total":2}');
    expect(mixed.findByTestId('question-group-result:q1')).toBeNull();
    expect(mixed.getTextContent()).toContain('Home unavailable');
    await mixed.unmount();

    const all = await renderScreen(set([waits('q4'), waits('q5')]));
    await all.pressByTestIdAsync('question-group-send');
    expect(all.findByTestId('question-group-results')).toBeNull();
    expect(moveOn).toHaveBeenCalledOnce();
  });

  it('moves on after each settled set while the group remains mounted', async () => {
    const firstMoveOn = vi.fn();
    const laterMoveOn = vi.fn();
    const firstSet = [question('q1'), question('q2')].map(entry => ({ ...entry, moveOn: firstMoveOn }));
    const laterSet = [question('q3'), question('q4')].map(entry => ({ ...entry, moveOn: laterMoveOn }));
    function workGroup(questions: ReadonlyArray<(typeof firstSet)[number]>) {
      return (
        <QuestionSendGroup>
          {questions.map(entry => <ReadyQuestionEntry key={entry.id} question={entry} ready />)}
        </QuestionSendGroup>
      );
    }

    const screen = await renderScreen(workGroup(firstSet));
    await screen.pressByTestIdAsync('question-group-send');
    expect(screen.findByTestId('question-group-summary')?.props.children).toBe(
      'sessionWork.questions.sentAll:{"count":2}',
    );
    expect(firstMoveOn).toHaveBeenCalledOnce();

    // Work keeps this provider mounted when the section is empty, then shows the later questions in it.
    await screen.update(workGroup([]));
    await screen.update(workGroup(laterSet));
    await screen.pressByTestIdAsync('question-group-send');
    expect(screen.findByTestId('question-group-result:q4')).toBeTruthy();
    expect(laterMoveOn).toHaveBeenCalledOnce();
    expect(firstMoveOn).toHaveBeenCalledOnce();
  });

  it('shows no send bar while nothing is answered', async () => {
    const screen = await renderScreen(
      <QuestionSendGroup>
        <ReadyQuestionEntry question={question('q1')} ready={false} />
      </QuestionSendGroup>,
    );
    expect(screen.findByTestId('question-group-send')).toBeNull();
  });

  it('tells the tray about an outcome again once it has its place, and leaves later layouts alone', async () => {
    const failing = { id: 'q1', label: 'Choose a destination', send: async () => ({ failure: 'Home unavailable' }) };
    const onResults = vi.fn();
    function Tray() {
      const group = useInlineQuestionSendGroup(true);
      if (!group) return null;
      return (
        <>
          <InlineQuestionSet group={group} single={false} onResults={onResults}>
            <ReadyQuestionEntry question={failing} ready />
          </InlineQuestionSet>
          <QuestionSendBar group={group} chrome="inline" />
        </>
      );
    }
    const screen = await renderScreen(<Tray />);
    await screen.pressByTestIdAsync('question-group-send');
    // A phone lays the new row out after the update: a scroll before that ends above it.
    const layOut = () => act(async () => { screen.findByTestId('question-group-results')?.props.onLayout?.(); });
    onResults.mockClear();
    await layOut();
    expect(onResults.mock.calls).toEqual([[false]]);
    await layOut();
    expect(onResults).toHaveBeenCalledOnce();
  });

  it('keeps only the readiness count when the inline tray sent no answers', async () => {
    const first = { id: 'q1', label: 'Choose a destination', send: async () => ({ failure: 'Home unavailable' }) };
    const second = question('q2');
    function Tray() {
      const group = useInlineQuestionSendGroup(true);
      if (!group) return null;
      return (
        <>
          <InlineQuestionSet group={group} single={false} onResults={() => {}}>
            <ReadyQuestionEntry question={first} ready />
            <ReadyQuestionEntry question={second} ready={false} />
          </InlineQuestionSet>
          <QuestionSendBar group={group} chrome="inline" />
        </>
      );
    }

    const screen = await renderScreen(<Tray />);
    await screen.pressByTestIdAsync('question-group-send');

    expect(screen.findByTestId('question-group-summary')).toBeNull();
    expect(screen.getTextContent()).toContain('Home unavailable');
    expect(screen.getTextContent()).toContain('sessionWork.needsYou.answered:{"answered":1,"total":2}');
  });

  it("shows the only question's note beside the Send as it is typed, and takes it away with the question", async () => {
    function Note({ text }: { text: string }) {
      const note = React.useMemo(() => <Text testID="note">{text}</Text>, [text]);
      useQuestionFootNote(note);
      return null;
    }
    function Tray({ text }: { text: string | null }) {
      const group = useInlineQuestionSendGroup(true);
      if (!group) return null;
      return (
        <>
          <InlineQuestionSet group={group} single onResults={() => {}}>
            {text === null ? null : <Note text={text} />}
          </InlineQuestionSet>
          <QuestionSendBar group={group} chrome="inline" single questionCount={1} />
        </>
      );
    }

    const screen = await renderScreen(<Tray text="Bigger" />);
    expect(screen.getTextContent()).toContain('Bigger');
    await screen.update(<Tray text="Bigger, please" />);
    expect(screen.getTextContent()).toContain('Bigger, please');
    await screen.update(<Tray text={null} />);
    expect(screen.findByTestId('note')).toBeNull();
  });
});

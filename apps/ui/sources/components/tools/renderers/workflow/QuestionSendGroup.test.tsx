import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

const { InlineQuestionSet, QuestionGroupAsker, QuestionSendBar, QuestionSendGroup, ReadyQuestionEntry, useInlineQuestionSendGroup } =
  await import('./QuestionSendGroup');

function question(id: string) {
  return { id, label: id, send: vi.fn(async () => 'sent' as const) };
}

describe('QuestionSendGroup', () => {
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
});

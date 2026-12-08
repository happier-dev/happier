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

const { QuestionGroupAsker, QuestionSendGroup, ReadyQuestionEntry } =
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

  it('says every answer was sent when all land', async () => {
    const screen = await renderScreen(
      <QuestionSendGroup>
        <ReadyQuestionEntry question={question('q1')} ready />
        <ReadyQuestionEntry question={question('q2')} ready />
      </QuestionSendGroup>,
    );
    await screen.pressByTestIdAsync('question-group-send');
    expect(screen.findByTestId('question-group-summary')?.props.children).toBe(
      'sessionWork.questions.sentAll:{"count":2}',
    );
  });

  it('shows no send bar while nothing is answered', async () => {
    const screen = await renderScreen(
      <QuestionSendGroup>
        <ReadyQuestionEntry question={question('q1')} ready={false} />
      </QuestionSendGroup>,
    );
    expect(screen.findByTestId('question-group-send')).toBeNull();
  });
});

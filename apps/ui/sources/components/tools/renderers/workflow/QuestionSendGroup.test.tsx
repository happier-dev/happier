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

const { QuestionSendGroup, ReadyQuestionEntry } =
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

  it('shows no send bar while nothing is answered', async () => {
    const screen = await renderScreen(
      <QuestionSendGroup>
        <ReadyQuestionEntry question={question('q1')} ready={false} />
      </QuestionSendGroup>,
    );
    expect(screen.findByTestId('question-group-send')).toBeNull();
  });
});

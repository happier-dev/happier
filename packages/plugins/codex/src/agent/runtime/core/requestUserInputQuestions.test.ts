import { describe, expect, it } from 'vitest';

import { readCodexAsyncUserInputItem } from './requestUserInputQuestions.js';

describe('readCodexAsyncUserInputItem', () => {
  it('preserves more than 32 suggested options and options longer than 512 UTF-8 bytes without silent truncation', () => {
    const longOption = `option-${'x'.repeat(700)}`;
    const options = [
      longOption,
      ...Array.from({ length: 40 }, (_, index) => `choice-${index + 1}`),
    ];

    const parsed = readCodexAsyncUserInputItem({
      type: 'agent_message',
      delivery: 'async',
      id: 'item-1',
      questions: [{ title: 'Pick one', options }],
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.questions[0]!.options).toHaveLength(41);
    expect(parsed!.questions[0]!.options[0]).toBe(longOption);
  });
});

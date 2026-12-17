import { describe, expect, it } from 'vitest';

import {
  clearForkInitialPromptV1,
  readForkInitialPromptV1,
} from './forkInitialPromptV1';

describe('forkInitialPromptV1', () => {
  it('preserves exact prompt text while still rejecting blank prompts', () => {
    const prompt = {
      v: 1 as const,
      text: '  first line\nsecond line  ',
      createdAtMs: 1,
      sourceMessageId: 'm1',
    };
    const metadata = { path: '/repo', host: 'test', forkInitialPromptV1: prompt };
    expect(readForkInitialPromptV1(metadata)).toEqual(prompt);
    expect(readForkInitialPromptV1({
      ...metadata,
      forkInitialPromptV1: { ...prompt, text: '   \n\t  ' },
    })).toBeNull();
  });

  it('clears the stored prompt marker without disturbing other metadata', () => {
    const metadata = {
      path: '/repo',
      host: 'test',
      forkInitialPromptV1: {
        v: 1 as const,
        text: 'hello',
        createdAtMs: 1,
      },
    };

    expect(clearForkInitialPromptV1({ metadata })).toEqual({ path: '/repo', host: 'test' });
  });
});

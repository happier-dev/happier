import { describe, expect, it } from 'vitest';

import { makeHappierAuthoredPromptTextInertForSession } from './happierAuthoredPromptText';

describe('makeHappierAuthoredPromptTextInertForSession', () => {
  it('keeps built-in and advertised commands inert for an agent that runs them anywhere, and leaves paths alone', () => {
    expect(makeHappierAuthoredPromptTextInertForSession(
      'Run /goal then /my-skill and keep /tmp/x',
      { flavor: 'antigravity', slashCommands: ['plan', '/my-skill'] },
    )).toBe('Run /⁠goal then /⁠my-skill and keep /tmp/x');
  });

  it('keeps exact bytes for an agent that only runs a command opening the prompt', () => {
    expect(makeHappierAuthoredPromptTextInertForSession('Run /goal', { flavor: 'claude' })).toBe('Run /goal');
    expect(makeHappierAuthoredPromptTextInertForSession('Run /goal', null)).toBe('Run /goal');
  });
});

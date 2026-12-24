import { describe, expect, it } from 'vitest';

import { coerceSessionUserPromptV1 } from '../messages/coerceSessionUserPromptV1.js';
import { SESSION_OPEN_REQUEST_V1, isSessionOpenRequestV1 } from './sessionOpenRequestV1.js';

describe('a Resume without a message', () => {
  it('is never read as a prompt, and a message is never read as one', () => {
    expect(isSessionOpenRequestV1(JSON.parse(JSON.stringify(SESSION_OPEN_REQUEST_V1)))).toBe(true);
    expect(coerceSessionUserPromptV1(SESSION_OPEN_REQUEST_V1)).toBeNull();
    expect(isSessionOpenRequestV1({ role: 'user', content: { type: 'text', text: 'go on' } })).toBe(false);
  });

  it('names nothing: one that carries a choice is not a Resume', () => {
    for (const extra of [{ meta: { model: 'other' } }, { directory: '/elsewhere' }]) {
      expect(isSessionOpenRequestV1({ ...SESSION_OPEN_REQUEST_V1, ...extra })).toBe(false);
    }
  });
});

import { describe, expect, it } from 'vitest';

import {
  buildAuthEnvUnexpandedErrorMessage,
  findUnexpandedAuthEnvironmentReferences,
} from './authEnvValidation';

describe('findUnexpandedAuthEnvironmentReferences', () => {
  it('reports the distinct unresolved names only for selected Agent credentials', () => {
    const missing = new Map([
      ['ANTHROPIC_API_KEY', ['CLAUDE_SECRET', 'CLAUDE_SECRET']],
      ['CODEX_API_KEY', ['CODEX_SECRET']],
      ['ACME_API_KEY', ['ACME_SECRET', 'ACME_TENANT']],
    ]);
    expect(findUnexpandedAuthEnvironmentReferences(missing, [
      'ANTHROPIC_API_KEY', 'ACME_API_KEY', 'OPENAI_API_KEY',
    ])).toEqual([
      'ACME_API_KEY references ${ACME_SECRET} which is not defined',
      'ACME_API_KEY references ${ACME_TENANT} which is not defined',
      'ANTHROPIC_API_KEY references ${CLAUDE_SECRET} which is not defined',
    ]);
  });
});

describe('buildAuthEnvUnexpandedErrorMessage', () => {
  it('formats a stable user-facing error message', () => {
    const message = buildAuthEnvUnexpandedErrorMessage([
      'OPENAI_API_KEY references ${OPENAI_KEY} which is not defined',
      'ANTHROPIC_AUTH_TOKEN references ${ANTHROPIC_TOKEN} which is not defined',
    ]);

    expect(message).toContain('Authentication will fail');
    expect(message).toContain('OPENAI_API_KEY references ${OPENAI_KEY} which is not defined');
    expect(message).toContain('ANTHROPIC_AUTH_TOKEN references ${ANTHROPIC_TOKEN} which is not defined');
    expect(message).toContain("daemon's environment");
  });
});

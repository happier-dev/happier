import { describe, expect, it } from 'vitest';

import { COPILOT_AUTH_ENV_VARS } from './copilotAuth.js';

describe('Copilot auth descriptor', () => {
  it('declares Copilot\'s native GitHub token variables', () => {
    expect(COPILOT_AUTH_ENV_VARS).toEqual(['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']);
  });
});

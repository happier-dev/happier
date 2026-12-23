import { describe, expect, it } from 'vitest';

import { resolvePiSessionRuntimePreferences } from './launchEnvironment.js';

describe('resolvePiSessionRuntimePreferences', () => {
  it('preserves the provider offline policy in the child launch environment', () => {
    expect(resolvePiSessionRuntimePreferences({ environment: { PI_OFFLINE: '1' } }))
      .toMatchObject({ environmentVariables: { PI_OFFLINE: '1' } });
    expect(resolvePiSessionRuntimePreferences({ environment: { PI_OFFLINE: undefined } }))
      .toMatchObject({ unsetEnvironmentVariables: ['PI_OFFLINE'] });
  });
  it('passes the native DeepSeek credential into the Pi launch environment', () => {
    expect(resolvePiSessionRuntimePreferences({ environment: { DEEPSEEK_API_KEY: 'deepseek-fixture' } }))
      .toMatchObject({ environmentVariables: { DEEPSEEK_API_KEY: 'deepseek-fixture' } });
  });

  it('lets the Pi Agent setting override the shared ambient vendor key', () => {
    expect(resolvePiSessionRuntimePreferences({
      settings: { piAgentDir: '~/isolated/pi' },
      environment: {
        HOME: '/home/alice',
        PI_CODING_AGENT_DIR: '/ambient/shared',
      },
    })).toMatchObject({
      environmentVariables: { PI_CODING_AGENT_DIR: '/home/alice/isolated/pi' },
    });
  });
});

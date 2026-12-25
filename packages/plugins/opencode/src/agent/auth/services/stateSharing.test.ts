import { describe, expect, it } from 'vitest';

import { OPEN_CODE_AUTH_SERVICE_SHARING_DESCRIPTOR } from './stateSharing.js';

describe('OPEN_CODE_AUTH_SERVICE_SHARING_DESCRIPTOR', () => {
  it('declares the strict Agent launch descriptor without a routing provider id', () => {
    expect(OPEN_CODE_AUTH_SERVICE_SHARING_DESCRIPTOR).toEqual({
      nativeHome: { environmentKey: 'XDG_DATA_HOME', defaultRelativePath: '.local/share',
        // A guest on a shared Machine reads neither the owner's home nor the project's own OpenCode configuration.
        requesterEnvironment: {
          paths: { HOME: '.', USERPROFILE: '.', XDG_CONFIG_HOME: 'opencode-config' },
          values: { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1' },
          projectFile: { environmentKey: 'OPENCODE_CONFIG', names: ['opencode.jsonc', 'opencode.json'] },
          npmInstallFolder: 'opencode-config/opencode',
        } },
      providerSupportStatus: 'supported',
      config: {
        supported: false,
        modes: ['isolated'],
        entries: [],
        unavailableReason: 'not_implemented',
      },
      state: {
        supported: true,
        modes: ['isolated', 'shared'],
        entries: [{ path: 'opencode/opencode.db', mode: 'linked' }],
        sharedStatePrivacyRiskAcknowledgementRequired: true,
        symlinkUnavailableDegradePolicy: 'block_continuity',
      },
      authIsolation: {
        mode: 'process_env',
        secretEntries: ['OPENCODE_AUTH_CONTENT', 'opencode/auth.json'],
      },
    });
    expect(OPEN_CODE_AUTH_SERVICE_SHARING_DESCRIPTOR).not.toHaveProperty('providerId');
  });
});

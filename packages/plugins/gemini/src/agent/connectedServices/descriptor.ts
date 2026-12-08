import type { AgentConnectedAccountStateSharingDescriptorV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY } from '../utils/configPaths.js';

export const geminiConnectedServiceStateSharingDescriptor = Object.freeze({
  nativeHome: { environmentKey: 'GEMINI_CLI_HOME', defaultRelativePath: '.', sourceEnvironmentKey: GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY },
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
    entries: [
      { path: '.gemini/tmp', mode: 'linked', createIfMissing: 'directory' },
      { path: '.gemini/projects.json', mode: 'linked' },
    ],
    sharedStatePrivacyRiskAcknowledgementRequired: true,
    symlinkUnavailableDegradePolicy: 'block_continuity',
  },
  authIsolation: {
    mode: 'process_env',
    secretEntries: [
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GOOGLE_GENAI_USE_VERTEXAI',
      'GOOGLE_CLOUD_PROJECT',
      'GOOGLE_CLOUD_LOCATION',
    ],
  },
} satisfies AgentConnectedAccountStateSharingDescriptorV1);

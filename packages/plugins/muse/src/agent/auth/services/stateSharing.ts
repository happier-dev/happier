import { MUSE_FILE_CREDENTIALS, MUSE_NATIVE_HOME } from '../../../connectedAccounts/declarations.js';

export const museStateSharingDescriptor = {
  nativeHome: { ...MUSE_NATIVE_HOME, requesterEnvironment: { values: MUSE_FILE_CREDENTIALS } },
  providerId: 'muse', providerSupportStatus: 'supported',
  config: {
    supported: true, modes: ['linked', 'copied', 'isolated'],
    entries: [
      { path: 'muse/settings.json', mode: 'linked_or_copied' },
      { path: 'muse/trust.json', mode: 'linked_or_copied' },
    ],
  },
  state: {
    supported: false, modes: ['isolated'], entries: [],
    symlinkUnavailableDegradePolicy: 'block_continuity',
  },
  authIsolation: { mode: 'materialized_home', secretEntries: ['muse/auth.json'] },
} as const;

export const OPEN_CODE_CONFIG_HOME_RELATIVE_PATH = 'opencode-config';

export const OPEN_CODE_AUTH_SERVICE_SHARING_DESCRIPTOR = Object.freeze({
  nativeHome: {
    environmentKey: 'XDG_DATA_HOME',
    defaultRelativePath: '.local/share',
    requesterEnvironment: {
      paths: {
        XDG_CONFIG_HOME: OPEN_CODE_CONFIG_HOME_RELATIVE_PATH,
        // OpenCode also reads ~/.opencode independently of XDG_CONFIG_HOME.
        HOME: '.',
        USERPROFILE: '.',
      },
      values: {
        // OpenCode searches every parent folder up to the root, so it would load
        // the computer owner's private settings. The project's own file is named below.
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_CONFIG_PROJECT_DISABLE: '1',
        OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
      },
      projectFile: { environmentKey: 'OPENCODE_CONFIG', names: ['opencode.jsonc', 'opencode.json'] },
      // OpenCode installs its plugin package beside its settings.
      npmInstallFolder: `${OPEN_CODE_CONFIG_HOME_RELATIVE_PATH}/opencode`,
    },
  },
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
} as const);

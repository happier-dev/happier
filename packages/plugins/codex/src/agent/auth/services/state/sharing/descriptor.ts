const sqliteHomeConfig = { entry: 'config.toml', key: 'sqlite_home' } as const;

export const codexStateSharingDescriptor = {
  providerId: 'codex',
  providerSupportStatus: 'supported',
  config: {
    supported: true,
    modes: ['linked', 'copied', 'isolated'],
    entries: [
      { path: sqliteHomeConfig.entry, mode: 'force_copied' },
      { path: 'environments.toml', mode: 'linked_or_copied' },
      { path: 'hooks.json', mode: 'force_copied' },
      { path: 'AGENTS.md', mode: 'linked_or_copied' },
      { path: 'AGENTS.override.md', mode: 'linked_or_copied' },
      { path: 'instructions.md', mode: 'linked_or_copied' },
      { path: 'prompts', mode: 'linked_or_copied' },
      { path: 'plugins', mode: 'linked_or_copied' },
      { path: 'agents', mode: 'linked_or_copied' },
      { path: 'skills', mode: 'linked_or_copied' },
      { path: 'rules', mode: 'linked_or_copied' },
    ],
  },
  state: {
    supported: true,
    modes: ['isolated', 'shared'],
    rootEnvironmentKey: 'CODEX_SQLITE_HOME',
    rootConfig: sqliteHomeConfig,
    entries: [
      { path: 'sessions', mode: 'linked', createIfMissing: 'directory' },
      { path: 'archived_sessions', mode: 'linked', createIfMissing: 'directory' },
      { path: 'session_index.jsonl', mode: 'linked' },
      { path: 'history.jsonl', mode: 'linked' },
      { path: 'memories', mode: 'linked' },
    ],
    sharedStatePrivacyRiskAcknowledgementRequired: true,
    symlinkUnavailableDegradePolicy: 'degrade_to_isolated',
  },
  authIsolation: {
    mode: 'materialized_home',
    secretEntries: ['auth.json', 'accounts'],
  },
  transforms: [
    {
      entry: sqliteHomeConfig.entry,
      kind: 'rewrite_toml',
      spec: {
        setStringValues: {
          cli_auth_credentials_store: 'file',
        },
        // The state-sharing environment supplies the root for this home.
        removeKeyPaths: [[sqliteHomeConfig.key]],
        preserveTableEntries: [{
          tablePath: ['hooks', 'state'],
          keyPrefixEntry: 'hooks.json',
          keyPrefixSuffix: ':',
          rebaseSourceKeys: true,
        }, {
          tablePath: ['hooks', 'state'],
          keyPrefixEntry: 'config.toml',
          keyPrefixSuffix: ':',
          rebaseSourceKeys: true,
        }],
      },
    },
  ],
} as const;

import type { ConnectedServiceStateSharingDescriptor } from '@/backends/types';

export const agyConnectedServiceStateSharingDescriptor = {
  providerId: 'agy',
  providerSupportStatus: 'supported',
  config: {
    supported: true,
    modes: ['linked', 'copied', 'isolated'],
    // agy reads global rules from both the profile root and config/, and every other global
    // customization (skills, rules, subagents, plugins, their manifests and plugin enablement in
    // config.json) from config/. config/projects is left private: it holds the account's project.
    entries: [
      { path: 'AGENTS.md', mode: 'linked_or_copied' },
      { path: 'GEMINI.md', mode: 'linked_or_copied' },
      { path: 'config/AGENTS.md', mode: 'linked_or_copied' },
      { path: 'config/GEMINI.md', mode: 'linked_or_copied' },
      { path: 'config/rules', mode: 'linked_or_copied' },
      { path: 'config/skills', mode: 'linked_or_copied' },
      { path: 'antigravity-cli/skills', mode: 'linked_or_copied' },
      { path: 'config/agents', mode: 'linked_or_copied' },
      { path: 'config/plugins', mode: 'linked_or_copied' },
      { path: 'config/skills.json', mode: 'linked_or_copied' },
      { path: 'config/rules.json', mode: 'linked_or_copied' },
      { path: 'config/agents.json', mode: 'linked_or_copied' },
      { path: 'config/plugins.json', mode: 'linked_or_copied' },
      { path: 'config/config.json', mode: 'linked_or_copied' },
      { path: 'config/hooks.json', mode: 'linked_or_copied' },
      { path: 'config/mcp_config.json', mode: 'linked_or_copied' },
    ],
  },
  state: {
    supported: true,
    modes: ['isolated', 'shared'],
    entries: [
      { path: 'antigravity-cli/conversations', mode: 'linked' },
      { path: 'antigravity-cli/brain', mode: 'linked' },
      // Conversation titles live here; without it a shared conversation lists under another title.
      { path: 'antigravity-cli/annotations', mode: 'linked' },
    ],
    sharedStatePrivacyRiskAcknowledgementRequired: true,
    symlinkUnavailableDegradePolicy: 'block_continuity',
  },
  authIsolation: {
    mode: 'materialized_home',
    secretEntries: ['antigravity-cli/antigravity-oauth-token'],
  },
} satisfies ConnectedServiceStateSharingDescriptor;

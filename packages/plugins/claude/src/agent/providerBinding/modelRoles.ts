import type { AgentProviderRequirementsV1 } from '@happier-dev/plugin-sdk/providers';

/** Shared by the portable declaration and the native binding adapter. */
export const CLAUDE_PROVIDER_MODEL_ROLES = [
  { id: 'fast', title: { key: 'plugins.claude.text.fast', fallback: 'Fast' } },
  { id: 'default', title: { key: 'plugins.claude.text.default', fallback: 'Default' } },
  { id: 'strongest', title: { key: 'plugins.claude.text.strongest', fallback: 'Strongest' } },
] satisfies NonNullable<AgentProviderRequirementsV1['modelRoles']>;

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

// agy 1.5.18 always advertises default, accept-edits and plan; auto only on eligible accounts.
// It has no read-only or bypass mode: read-only keeps its asking mode, and yolo takes the most
// permissive advertised mode while the provider-enforced handler approves the remaining prompts.
// Default takes the asking mode too, over a person's own choice inside agy; without it agy keeps its own.
export const ANTIGRAVITY_PERMISSION_MODE_MAPPING = {
  default: ['default'],
  'read-only': 'default',
  'safe-yolo': ['auto', 'accept-edits'],
  yolo: ['auto', 'accept-edits'],
  plan: 'plan',
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

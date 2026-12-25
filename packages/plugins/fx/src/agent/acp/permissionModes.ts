import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

// A fresh FX profile opens in `auto`. FX persists native mode switches without
// distinguishing who chose them, so use that fresh mode for Default.
export const FX_PERMISSION_MODE_MAPPING = {
  default: 'auto',
  'read-only': 'ask',
  plan: 'ask',
  'safe-yolo': 'auto',
  yolo: 'auto',
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

// FX opens in the mode it used last, so every permission names one. It has no
// mode of its own for Plan. `full-access` skips FX's safety review and is never one.
export const FX_PERMISSION_MODE_MAPPING = {
  default: 'ask',
  'read-only': 'ask',
  plan: 'ask',
  'safe-yolo': 'auto',
  yolo: 'auto',
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

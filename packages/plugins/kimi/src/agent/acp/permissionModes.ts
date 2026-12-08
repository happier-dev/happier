import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

export const KIMI_BUILD_MODE_ID = 'default';

// Kimi's YOLO still asks about sensitive actions. Auto is the unattended
// mode, with native denials. Missing optional modes fall back to manual.
export const KIMI_PERMISSION_MODE_MAPPING = {
  default: KIMI_BUILD_MODE_ID,
  'read-only': KIMI_BUILD_MODE_ID,
  'safe-yolo': ['yolo', KIMI_BUILD_MODE_ID],
  yolo: ['auto', KIMI_BUILD_MODE_ID],
  plan: KIMI_BUILD_MODE_ID,
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

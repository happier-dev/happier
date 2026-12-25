import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

/** Droid's own mode that asks before it changes something. */
export const DROID_ASK_MODE_ID = 'normal';

// Droid 1.40.0 opens and reloads ACP conversations in `auto-medium`.
// Older versions or company policy can offer fewer modes.
export const DROID_PERMISSION_MODE_MAPPING = {
  default: ['auto-medium', 'auto-low'],
  'read-only': DROID_ASK_MODE_ID,
  'safe-yolo': ['auto-low', DROID_ASK_MODE_ID],
  yolo: ['auto-high', 'auto-medium', 'auto-low'],
  plan: 'spec',
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

/** Droid's own mode that asks before it changes something. */
export const DROID_ASK_MODE_ID = 'normal';

// Droid 1.40.0 opens and reloads every ACP conversation in `auto-medium`, so an
// unmapped permission would let it act without asking. A Droid that lacks a mode
// (an older version, a company's limit) runs in the next one that asks more.
export const DROID_PERMISSION_MODE_MAPPING = {
  default: DROID_ASK_MODE_ID,
  'read-only': DROID_ASK_MODE_ID,
  'safe-yolo': ['auto-low', DROID_ASK_MODE_ID],
  yolo: ['auto-high', 'auto-medium', 'auto-low'],
  plan: 'spec',
} satisfies AgentAcpRuntimeDefinition['permissionModeMapping'];

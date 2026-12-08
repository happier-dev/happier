import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { AGENT_DEFINITION } from '../definition.js';
import { KIMI_BUILD_MODE_ID } from './permissionModes.js';
import { isKimiAcpReleaseAtLeast } from './version.js';

export const KIMI_ACP_COMMAND = Object.freeze({ toolId: 'kimi-cli', args: Object.freeze(['acp']) });
const KIMI_BUILD_MODE_IDS = [KIMI_BUILD_MODE_ID];
const KIMI_WORKFLOW_MODE_IDS = [...KIMI_BUILD_MODE_IDS, ...AGENT_DEFINITION.sessionModeDescriptor.agentModeIds];

export function resolveKimiSessionModeIds(version: string | undefined): readonly string[] {
  return isKimiAcpReleaseAtLeast(version, '2.9.0') ? KIMI_WORKFLOW_MODE_IDS : KIMI_BUILD_MODE_IDS;
}

export const KIMI_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  catalogs: Object.freeze({ kind: 'acp' as const, command: KIMI_ACP_COMMAND, resolveSessionModeIds: resolveKimiSessionModeIds }),
} satisfies AgentPreflightSessionControlsContributionV1);

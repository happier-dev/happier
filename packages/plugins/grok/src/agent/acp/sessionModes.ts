import { isRecord } from '@happier-dev/plugin-sdk';
import { compareVersions, type AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { GROK_ASK_MODE, GROK_BUILD_MODE, GROK_PLAN_MODE } from '../definition.js';

export const GROK_SESSION_MODES_WHEN_OMITTED = {
  buildModeId: GROK_BUILD_MODE.id,
  availableModes: [GROK_BUILD_MODE, GROK_PLAN_MODE, GROK_ASK_MODE],
  supports(metadata) {
    if (!isRecord(metadata) || metadata.grokShell !== true) return false;
    const version = metadata.agentVersion;
    return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) && compareVersions(version, '2.0.15') >= 0;
  },
} satisfies NonNullable<AgentAcpRuntimeOptions['sessionModesWhenOmitted']>;

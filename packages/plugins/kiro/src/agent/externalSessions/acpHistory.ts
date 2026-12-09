import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';

import { KIRO_ACP_COMMAND } from '../acp/preflight.js';
import { KIRO_LOCAL_ACP_SOURCE_KIND } from './sourceKinds.js';

export const KIRO_LOCAL_ACP_HISTORY = Object.freeze({
  sourceKind: KIRO_LOCAL_ACP_SOURCE_KIND,
  transport: {
    kind: 'stdio',
    executable: { kind: 'systemTool', id: KIRO_ACP_COMMAND.toolId },
    args: [...KIRO_ACP_COMMAND.args, '--agent-engine=v3', '--workspace-trust=untrusted'],
  },
  requestMetadata: { kiro: { sessionSource: 'local' } },
  acceptsListedSession(metadata) {
    return isRecord(metadata?.kiro) && metadata.kiro.source === 'local';
  },
  emptyConfigDirectoryEnvKey: 'KIRO_AGENT_CONFIG_DIR',
} satisfies NonNullable<AgentExternalSessionsContribution['acpHistory']>);

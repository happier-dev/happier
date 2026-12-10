import { getAgentCore } from '@happier-dev/agents/manifest';

import type { BundledAgentId } from './registryCore';

export function buildAgentSessionStorageUiConfig(params: Readonly<{ agentId: BundledAgentId }>) {
    return getAgentCore(params.agentId).sessionStorage;
}

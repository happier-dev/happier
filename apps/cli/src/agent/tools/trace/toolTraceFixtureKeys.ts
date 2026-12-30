import {
    areSameAgentRoutingIdentityV1,
    resolveBundledAgentRoutingIdForContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contributionIdentity';

import { getToolTraceSourceKey, type ToolTraceSource, type ToolTraceProtocol } from './toolTraceEvent';

export function getLegacyToolTraceSource(event: ToolTraceSource): { protocol: ToolTraceProtocol; provider?: string } | null {
    if (event.v === 1) return event;
    const provider = resolveBundledAgentRoutingIdForContributionIdentityV1(event.source.agent);
    if (!provider) return null;
    if (event.source.protocol === 'acp') return { protocol: 'acp', provider };
    if (areSameAgentRoutingIdentityV1(provider, 'claude')) return { protocol: 'claude', provider };
    if (areSameAgentRoutingIdentityV1(provider, 'codex')) return { protocol: 'codex', provider };
    return null;
}

export function getToolTraceFixtureBaseKeys(event: ToolTraceSource, kind: string): [qualified: string] | [qualified: string, legacy: string] {
    const qualified = `${getToolTraceSourceKey(event)}/${kind}`;
    const legacy = event.v === 2 ? getLegacyToolTraceSource(event) : null;
    return legacy ? [qualified, `${legacy.protocol}/${legacy.provider}/${kind}`] : [qualified];
}

export function readToolTraceFixtureKeySuffix(key: string, baseKey: string): string | null {
    if (key === baseKey) return '';
    return key.startsWith(`${baseKey}/`) ? key.slice(baseKey.length + 1) : null;
}

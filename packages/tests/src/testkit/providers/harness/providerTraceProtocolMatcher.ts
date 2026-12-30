import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import { getLegacyToolTraceSource } from '../../../../../../apps/cli/src/agent/tools/trace/toolTraceFixtureKeys';
import type { ProviderTraceEvent, ProviderUnderTest } from '../types';
import type { ProviderId, ProviderProtocol } from '../types';

type ProviderTraceProtocolMatcherInput = {
    providerId: ProviderId;
    providerProtocol: ProviderProtocol;
    eventProtocol: string | null | undefined;
};

export function providerTraceProtocolMatches(params: ProviderTraceProtocolMatcherInput): boolean {
    if (typeof params.eventProtocol !== 'string' || params.eventProtocol.length === 0) {
        return false;
    }
    if (params.eventProtocol === params.providerProtocol) {
        return true;
    }
    if (areSameAgentRoutingIdentityV1(params.providerId, 'codex')) {
        return params.eventProtocol === 'acp' || params.eventProtocol === 'codex';
    }
    return false;
}

export function providerTraceSourceMatches(
    event: ProviderTraceEvent,
    provider: Pick<ProviderUnderTest, 'id' | 'traceProvider' | 'protocol'>,
): boolean {
    const source = getLegacyToolTraceSource(event);
    return !!source?.provider
        && areSameAgentRoutingIdentityV1(source.provider, provider.traceProvider)
        && providerTraceProtocolMatches({
            providerId: provider.id,
            providerProtocol: provider.protocol,
            eventProtocol: source.protocol,
        });
}

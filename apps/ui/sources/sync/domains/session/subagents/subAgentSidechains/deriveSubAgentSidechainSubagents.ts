import type { Message } from '@happier-dev/session-core/messages';
import { deriveSubAgentSidechainSubagents as deriveChildren, type SessionOwnWorkEnd, type SessionSubagent } from '@happier-dev/session-core/transcript';

import { resolveSubAgentSidechainProviderLabel } from './resolveSubAgentSidechainProviderLabel';

export function deriveSubAgentSidechainSubagents(params: Readonly<{
    messages: readonly Message[];
    flavor?: string | null;
    excludedSidechainIds?: ReadonlySet<string>;
    ownWorkEnd?: SessionOwnWorkEnd | null;
}>): readonly SessionSubagent[] {
    return deriveChildren({
        messages: params.messages,
        excludedSidechainIds: params.excludedSidechainIds,
        ownWorkEnd: params.ownWorkEnd,
        providerLabel: resolveSubAgentSidechainProviderLabel(params.flavor),
    });
}

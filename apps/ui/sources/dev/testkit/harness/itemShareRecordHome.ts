import { buildItemSharesKvKeyV1, type ItemShareKindV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { createAccountKvHttpFixture } from '../fixtures/accountKvHttpFixture';
import type { createHomeGovernanceHarness } from './homeGovernanceHarness';

/** Serves the Account's own encrypted share record; its codec and version check stay real. */
export function serveItemShareRecord(homes: ReturnType<typeof createHomeGovernanceHarness>, serverId: string, itemKind: ItemShareKindV1) {
    const kv = createAccountKvHttpFixture();
    const recordPath = `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1(itemKind))}`;
    for (const [method, path] of [['GET', recordPath], ['POST', '/v1/kv/bulk'], ['POST', '/v1/kv']]) {
        homes.answer(serverId, `${method} ${path}`, { select: async (_raw, request) => {
            const response = await kv.handleFetch(request.url, request.init);
            if (!response) throw new Error('Expected the Account key-value boundary');
            return { status: response.status, body: await response.json() };
        } });
    }
    return { reads: () => kv.readRequests().filter(request => request.path !== '/v1/kv').length };
}

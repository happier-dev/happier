import { v5 as uuidv5 } from 'uuid';

import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** The Run and answer identity for one shared-steps offer and its pressing Account. */
export function derivePlanOfferRunId(scope: ServerAccountScope, sessionId: string, offerId: string): string {
    return uuidv5(serverAccountScopedResourceKey(scope, 'happier.plan-offer-run.v1', sessionId, offerId), uuidv5.URL);
}

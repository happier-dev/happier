import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Native surfaces keep the item identity without carrying the Account or subject identifiers. */
export function activityItemInstanceKey(scope: ServerAccountScope, sourceKey: string): string {
    return bytesToHex(sha256(utf8ToBytes(serverAccountScopedResourceKey(scope, 'activity', sourceKey))));
}

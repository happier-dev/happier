import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import type { DatabaseAgentAccessV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

/** Launch inputs, cached targets and resource operands share an order-independent identity. */
export function workbenchTargetKey(target: DatabaseTargetV1): string {
    return createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(target));
}

/** A one-time connection has no row; its id only names the open workbench instance and never collides with a row id. */
const ONE_TIME_CONNECTION_ID_PREFIX = 'once:';

/** A one-time connection belongs to the person who opened it. Agents use saved connections. */
export const ONE_TIME_CONNECTION_AGENT_ACCESS: DatabaseAgentAccessV1 = 'none';

export function mintOneTimeConnectionId(): string {
    return `${ONE_TIME_CONNECTION_ID_PREFIX}${globalThis.crypto.randomUUID()}`;
}

export function isOneTimeConnectionTarget(target: DatabaseTargetV1): boolean {
    return target.kind === 'connection' && target.connectionId.startsWith(ONE_TIME_CONNECTION_ID_PREFIX);
}

export function isSavedConnectionTarget(target: DatabaseTargetV1): target is Extract<DatabaseTargetV1, { kind: 'connection' }> {
    return target.kind === 'connection' && !isOneTimeConnectionTarget(target);
}

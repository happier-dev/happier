import { DatabaseConnectionRefV1Schema } from '@happier-dev/plugin-sdk/database';
import { computeSha256HexDigest, createCanonicalJsonSigningInput, defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1 as action } from './actionIdsDatabaseV1.js';

export const DatabaseConnectionTeamAudienceV1Schema = defineProtocolObject({
    teamGrants: defineProtocolArray(defineProtocolString({ minLength: 1 }), { minItems: 1 }),
}, { policy: 'closed' });

export const DatabaseConnectionSharedLoginInputV1Schema = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema,
    id: defineProtocolLiteral(action.secretId),
    purpose: defineProtocolLiteral(action.purpose),
    audience: DatabaseConnectionTeamAudienceV1Schema,
}, { policy: 'closed' });

/** The existing login has one Saved Secret for the connection across reviews and Team changes. */
export function databaseConnectionSharedLoginResourceIdV1(ownerAccountId: string, connectionId: string): string {
    const digest = databaseConnectionSharedLoginDigestV1(ownerAccountId, connectionId);
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function databaseConnectionSharedLoginDigestV1(ownerAccountId: string, connectionId: string): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput([ownerAccountId, action.pluginId, action.localId, connectionId]));
}

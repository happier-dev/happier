import { DatabaseConnectionRefV1Schema } from '@happier-dev/plugin-sdk/database';
import { computeSha256HexDigest, createCanonicalJsonSigningInput, defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, GroupPrincipalRefV1ProtocolSchema, TeamPrincipalRefV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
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

export const DatabaseConnectionSharePrincipalV1Schema = defineProtocolUnion([
    TeamPrincipalRefV1ProtocolSchema, GroupPrincipalRefV1ProtocolSchema,
]);
export type DatabaseConnectionSharePrincipalV1 = ReturnType<typeof DatabaseConnectionSharePrincipalV1Schema.parse>;

export const DatabaseConnectionReadAudienceV1Schema = defineProtocolUnion([
    DatabaseConnectionTeamAudienceV1Schema,
    defineProtocolObject({ principals: defineProtocolArray(DatabaseConnectionSharePrincipalV1Schema, { minItems: 1 }) }, { policy: 'closed' }),
]);
type ReadAudience = ReturnType<typeof DatabaseConnectionReadAudienceV1Schema.parse>;

export function databaseConnectionReadSharePrincipals(audience: ReadAudience): readonly DatabaseConnectionSharePrincipalV1[] {
    return 'principals' in audience ? audience.principals : audience.teamGrants.map(teamId => ({ kind: 'team', teamId }));
}

export function sameDatabaseConnectionSharePrincipal(a: DatabaseConnectionSharePrincipalV1, b: DatabaseConnectionSharePrincipalV1): boolean {
    return a.teamId === b.teamId && (a.kind === 'team' ? b.kind === 'team' : b.kind === 'group' && a.groupId === b.groupId);
}

export const DatabaseConnectionShareReadOnlyLoginInputV1Schema = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema,
    id: defineProtocolLiteral(action.secretId),
    purpose: defineProtocolLiteral(action.purpose),
    audience: DatabaseConnectionReadAudienceV1Schema,
}, { policy: 'closed' });

/** The existing login has one Saved Secret for the connection across reviews and Team changes. */
export function databaseConnectionSharedLoginResourceIdV1(ownerAccountId: string, connectionId: string): string {
    const digest = databaseConnectionSharedLoginDigestV1(ownerAccountId, connectionId);
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function databaseConnectionSharedLoginDigestV1(ownerAccountId: string, connectionId: string): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput([ownerAccountId, action.pluginId, action.localId, connectionId]));
}

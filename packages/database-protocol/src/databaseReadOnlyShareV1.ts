import { DatabaseConnectionRefV1Schema } from '@happier-dev/plugin-sdk/database';
import {
    computeSha256HexDigest, createCanonicalJsonSigningInput, defineProtocolArray, defineProtocolLiteral,
    defineProtocolObject, defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import { DatabaseConnectionReadAudienceV1Schema } from './databaseConnectionLoginShareV1.js';
import { DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1 } from './actionIdsDatabaseV1.js';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;

export function databaseReadOnlyOmittedSchemasNotice(omittedSchemas: readonly string[] | undefined) {
    if (!omittedSchemas?.length) return;
    return {
        key: 'plugins.database.readSetup.omittedSchemas',
        fallback: 'Setup skipped these schemas for the new read-only login ({schemas}).',
        params: { schemas: omittedSchemas.join(', ') },
    } as const;
}
export const DatabaseConnectionShareReadOnlyInAppInputV1Schema = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema, machineId: text, audience: DatabaseConnectionReadAudienceV1Schema,
}, closed);
export const DatabaseConnectionUnshareInAppInputV1Schema = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema, machineId: text,
}, closed);
export const DatabaseConnectionProvisionReadOnlyInputV1Schema = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema, savedSecretRef: text, retire: defineProtocolLiteral(true).optional(),
}, closed);
export const DatabaseConnectionPreparedReadOnlyResultV1Schema = defineProtocolObject({
    ok: defineProtocolLiteral(true), omittedSchemas: defineProtocolArray(text).optional(),
}, closed);

/** The same connection always addresses the same private Saved Secret and native role. */
export function databasePreparedReadOnlySecretResourceIdV1(ownerAccountId: string, connectionId: string): string {
    const digest = databasePreparedReadOnlySecretDigestV1(ownerAccountId, connectionId);
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function databasePreparedReadOnlySecretDigestV1(ownerAccountId: string, connectionId: string): string {
    const { pluginId, localId } = DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1;
    return computeSha256HexDigest(createCanonicalJsonSigningInput([pluginId, localId, ownerAccountId, connectionId]));
}

export function databasePreparedReadOnlyRoleV1(resourceId: string): string {
    return 'happier_ro_' + resourceId.replaceAll('-', '').slice(0, 16);
}

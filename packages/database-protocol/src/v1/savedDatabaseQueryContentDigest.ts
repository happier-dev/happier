import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { ProtocolJsonValue as JsonValue } from '@happier-dev/plugin-sdk/protocol';
import type { SavedDatabaseQueryV1 } from '../savedDatabaseQueryV1.js';

/** The lowercase SHA-256 hex of the UTF-8 canonical JSON of the executable definition. */
export function computeSavedDatabaseQueryContentDigestV1(
    { connectionRef, sql, parameters }: Readonly<Pick<SavedDatabaseQueryV1, 'connectionRef' | 'sql' | 'parameters'>>,
): string {
    const definitions = parameters.map<JsonValue>(({ name, defaultValue }) => (
        defaultValue === undefined ? { name } : { name, defaultValue }
    ));
    return computeSha256HexDigest(createCanonicalJsonSigningInput({ connectionRef, sql, parameters: definitions }));
}

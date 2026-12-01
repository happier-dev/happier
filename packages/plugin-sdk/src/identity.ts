import {
    computeCanonicalDomainSeparatedDigest as canonicalComputeCanonicalDomainSeparatedDigest,
    computeSha256HexDigest as canonicalComputeSha256HexDigest,
} from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput as canonicalCreateCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { ProtocolJsonValue } from './protocol/protocolFacade.js';
export { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

/**
 * The protocol facade owns the canonical public JSON vocabulary. Identity
 * retains these type-only projections for existing SDK-internal/root
 * consumers. `JsonValue` is the SDK root name for the one strict runtime value
 * the facade publishes as `ProtocolJsonValue`: one declaration, two published
 * names, so the strict and the mutable authoring vocabularies cannot drift
 * apart here. Runtime validation and normalization remain Protocol-owned.
 */
export type {
    PluginJsonSchema,
    PluginJsonValueV2,
    ProtocolJsonValue as JsonValue,
} from './protocol/protocolFacade.js';

/** Canonical framed digest for stable plugin-owned identifiers. */
export const computeCanonicalDomainSeparatedDigest: (
    domain: string,
    parts: readonly (string | Uint8Array)[],
) => string = canonicalComputeCanonicalDomainSeparatedDigest;

/** Raw SHA-256 for incumbent byte-compatible identities; Protocol owns the implementation. */
export const computeSha256HexDigest: (value: string | Uint8Array) => string = canonicalComputeSha256HexDigest;

/**
 * The deterministic encoding a plugin signs or digests a structured value
 * through: object members sorted by key and array order preserved. Invalid
 * runtime values fail explicitly instead of being omitted or coerced. A
 * producer and a verifier of the same digest must both reach this one owner,
 * because property insertion order does not survive a persist/redeliver round
 * trip. Protocol remains the sole implementation; the SDK only publishes it,
 * exactly as it publishes the framed digest above.
 */
export const createCanonicalJsonSigningInput: (value: ProtocolJsonValue) => string =
    canonicalCreateCanonicalJsonSigningInput;

/** Local contribution-id projection; Protocol owns its parser and bounds. */
export type PluginContributionLocalId = string;

export {
    isRecord,
    parseJsonLine,
    parseTimestampMs,
    readString,
    readTrimmedString,
} from './sessions/fileStores/recordValues.js';

import type { PluginContributionRef } from '@happier-dev/cli-common/plugins/registration/contracts';
export type { PluginContributionRef } from '@happier-dev/cli-common/plugins/registration/contracts';

/** A qualified Plugin-local contribution identity. */
export type PluginContributionIdentity = PluginContributionRef;

export type PluginReference = string | PluginContributionRef;

export type PluginIdentity = Readonly<{
    id: string;
    version: string;
}>;

export type PluginInvocationContributionIdentity = Readonly<{
    id: string;
    qualifiedId: string;
}>;

export { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';

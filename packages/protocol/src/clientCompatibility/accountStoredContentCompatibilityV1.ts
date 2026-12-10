import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V1 = 1 as const;
export const ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V2 = 2 as const;
export const ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V3 = 3 as const;
export const ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4 = 4 as const;
export const CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V3;

/**
 * Plugin-domain AccountChange rows were added in V3. V2 peers retain the
 * incumbent stored-content contract while the change-feed owner filters this
 * new kind from their pages; V3 remains the canonical base protocol version.
 */
export const ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V3;

/**
 * V4 adds the additive Session-access witness to `/v2/changes` and identifies
 * Account Settings writers that preserve the complete raw Profile row while
 * editing the shared document. V3 clients parse the changes response strictly
 * and older Settings writers normalize away Profile V2 fields, so neither
 * behavior may be inferred from a V3 declaration.
 *
 * V4 has not shipped in a supported release. These cumulative semantics are
 * therefore refined together before the first supported V4 writer exists.
 */
export const ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

/**
 * The additive `machinePool` AccountChange kind is part of the same unshipped V4 refinement. A V3
 * or older reader blocks change kinds it does not know, so the change-feed owner withholds this
 * kind from those peers exactly as it withholds `pluginDomain` from V2 peers — while still
 * advancing their cursor across the raw page.
 */
export const ACCOUNT_STORED_CONTENT_MACHINE_POOL_CHANGE_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

/** The bounded Saved Secret resource invalidation arm joins the unshipped V4 union. */
export const ACCOUNT_STORED_CONTENT_SAVED_SECRET_RESOURCE_CHANGE_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

/**
 * V4 also admits the additive Machine capability leaf that proves a daemon can preserve an
 * informational pool origin during Session spawn. Pre-V4 Machine readers use a strict capability
 * schema, so servers must withhold that leaf from their projections.
 */
export const ACCOUNT_STORED_CONTENT_SESSION_SPAWN_PLACEMENT_ORIGIN_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

export const ACCOUNT_STORED_CONTENT_PROFILE_PRESERVING_SETTINGS_WRITER_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

/** V4 readers also preserve the ended primary turn that is waiting for a person. */
export const ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V4;

/**
 * The caller advertises its cumulative V4 behavior independently of the base
 * protocol version it requires from a server. An older V3 server remains
 * usable; it simply omits the V4 witness and still receives an opaque Settings
 * value produced by a profile-preserving current writer.
 */
export const CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION =
  ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION;

export const AccountStoredContentProtocolVersionSchema = lazyZodSchema(() => z
  .number().check(z.int(), z.minimum(ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V1), z.maximum(Number.MAX_SAFE_INTEGER)));

export const AccountStoredContentCompatibilityDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    protocolVersion: AccountStoredContentProtocolVersionSchema,
  }));

export type AccountStoredContentCompatibilityDeclarationV1 = z.infer<
  typeof AccountStoredContentCompatibilityDeclarationV1Schema
>;

export const CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION =
  Object.freeze({
    v: 1,
    protocolVersion:
      CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION_PROTOCOL_VERSION,
  } satisfies AccountStoredContentCompatibilityDeclarationV1);

export const PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION =
  Object.freeze({
    v: 1,
    protocolVersion: ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
  } satisfies AccountStoredContentCompatibilityDeclarationV1);

export type AccountStoredContentCompatibilityDeclarationParseResult =
  | Readonly<{ status: 'missing' }>
  | Readonly<{ status: 'malformed' }>
  | Readonly<{
      status: 'valid';
      declaration: AccountStoredContentCompatibilityDeclarationV1;
    }>;

export const ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER =
  'x-happier-account-stored-content-protocol' as const;

export type AccountStoredContentCompatibilityHttpHeadersV1 = Readonly<
  Record<typeof ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER, string>
>;

export function buildAccountStoredContentCompatibilityHttpHeadersV1(
  input: AccountStoredContentCompatibilityDeclarationV1,
): AccountStoredContentCompatibilityHttpHeadersV1 {
  const declaration = AccountStoredContentCompatibilityDeclarationV1Schema.parse(input);
  return {
    [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(
      declaration.protocolVersion,
    ),
  };
}

const ACCOUNT_STORED_CONTENT_COMPATIBILITY_HEADER_LEN =
  ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER.length;
const MISSING_COMPATIBILITY_RESULT: AccountStoredContentCompatibilityDeclarationParseResult =
  Object.freeze({ status: 'missing' });
const MALFORMED_COMPATIBILITY_RESULT: AccountStoredContentCompatibilityDeclarationParseResult =
  Object.freeze({ status: 'malformed' });
const CACHED_VALID_COMPATIBILITY_RESULTS: readonly (AccountStoredContentCompatibilityDeclarationParseResult | undefined)[] = [
  undefined,
  Object.freeze({ status: 'valid', declaration: Object.freeze({ v: 1, protocolVersion: 1 }) }),
  Object.freeze({ status: 'valid', declaration: Object.freeze({ v: 1, protocolVersion: 2 }) }),
  Object.freeze({ status: 'valid', declaration: Object.freeze({ v: 1, protocolVersion: 3 }) }),
  Object.freeze({ status: 'valid', declaration: Object.freeze({ v: 1, protocolVersion: 4 }) }),
];

export function parseAccountStoredContentCompatibilityHttpHeadersV1(
  input: Readonly<Record<string, unknown>>,
): AccountStoredContentCompatibilityDeclarationParseResult {
  let foundCount = 0;
  let foundValue: unknown;
  for (const rawName in input) {
    if (!Object.prototype.hasOwnProperty.call(input, rawName)) continue;
    if (
      rawName === ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER
      || (
        rawName.length === ACCOUNT_STORED_CONTENT_COMPATIBILITY_HEADER_LEN
        && rawName.toLowerCase() === ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER
      )
    ) {
      foundCount += 1;
      if (foundCount > 1) return MALFORMED_COMPATIBILITY_RESULT;
      foundValue = input[rawName];
    }
  }
  if (foundCount === 0) return MISSING_COMPATIBILITY_RESULT;
  if (typeof foundValue !== 'string') return MALFORMED_COMPATIBILITY_RESULT;
  const len = foundValue.length;
  if (len === 0 || len > 16) return MALFORMED_COMPATIBILITY_RESULT;
  const firstCode = foundValue.charCodeAt(0);
  if (firstCode < 49 || firstCode > 57) return MALFORMED_COMPATIBILITY_RESULT;
  if (len === 1) {
    const version = firstCode - 48;
    const cached = CACHED_VALID_COMPATIBILITY_RESULTS[version];
    return cached ?? { status: 'valid', declaration: { v: 1, protocolVersion: version } };
  }
  for (let i = 1; i < len; i += 1) {
    const code = foundValue.charCodeAt(i);
    if (code < 48 || code > 57) return MALFORMED_COMPATIBILITY_RESULT;
  }
  const version = Number(foundValue);
  if (!Number.isSafeInteger(version) || version < ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION_V1) {
    return MALFORMED_COMPATIBILITY_RESULT;
  }
  return { status: 'valid', declaration: { v: 1, protocolVersion: version } };
}

export const AccountStoredContentCompatibilitySocketAuthV1Schema = lazyZodSchema(() => z.looseObject({
    accountStoredContentCompatibility:
      AccountStoredContentCompatibilityDeclarationV1Schema,
  }));

export type AccountStoredContentCompatibilitySocketAuthV1 = Readonly<{
  accountStoredContentCompatibility:
    AccountStoredContentCompatibilityDeclarationV1;
}>;

export function buildAccountStoredContentCompatibilitySocketAuthV1(
  input: AccountStoredContentCompatibilityDeclarationV1,
): AccountStoredContentCompatibilitySocketAuthV1 {
  return {
    accountStoredContentCompatibility:
      AccountStoredContentCompatibilityDeclarationV1Schema.parse(input),
  };
}

export function parseAccountStoredContentCompatibilitySocketAuthV1(
  input: unknown,
): AccountStoredContentCompatibilityDeclarationParseResult {
  if (
    typeof input !== 'object'
    || input === null
    || !Object.prototype.hasOwnProperty.call(
      input,
      'accountStoredContentCompatibility',
    )
  ) {
    return { status: 'missing' };
  }
  const parsed =
    AccountStoredContentCompatibilitySocketAuthV1Schema.safeParse(input);
  return parsed.success
    ? {
        status: 'valid',
        declaration: parsed.data.accountStoredContentCompatibility,
      }
    : { status: 'malformed' };
}

export const AccountStoredContentCompatibilityServerRequirementsV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    minimumProtocolVersion: AccountStoredContentProtocolVersionSchema,
    currentProtocolVersion: AccountStoredContentProtocolVersionSchema,
    declarationTransport: z.literal('http-header-and-socket-auth-v1'),
  }));

export type AccountStoredContentCompatibilityServerRequirementsV1 = z.infer<
  typeof AccountStoredContentCompatibilityServerRequirementsV1Schema
>;

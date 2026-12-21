import { computeCanonicalDomainSeparatedHexDigest, computeCanonicalDomainSeparatedKeyedDigest } from '../../crypto/canonicalDigest.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from './query.js';
import { SessionIdSchema } from '../idsV1.js';

export const SESSION_RECORD_HISTORY_PATH_V1 = '/v2/sessions/record-history' as const;
export const SESSION_RECORD_ASSOCIATION_CONFLICT = 'creation_conflict' as const;

/** Identifies a record within its Account and the Home that owns it. */
export const SessionRecordRefV1Schema = lazyZodSchema(() => {
  const identifier = z.string().check(z.trim(), z.minLength(1));
  return z.strictObject({ kind: identifier, id: identifier });
});
export type SessionRecordRefV1 = Readonly<z.infer<typeof SessionRecordRefV1Schema>>;

export const SessionRecordAssociationKeyV1Schema = lazyZodSchema(() =>
  z.string().check(z.regex(/^(?:plain|e2ee):[0-9a-f]{64}$/)));

export function sessionRecordAssociationKeyMatchesAccountModeV1(
  associationKey: string,
  accountMode: 'plain' | 'e2ee',
): boolean {
  return associationKey.startsWith(`${accountMode}:`);
}

/**
 * The Account owner supplies its admitted content key for E2EE or no key
 * for a genuinely plain Account. Only the fixed-width mode-tagged digest
 * crosses the Session boundary.
 */
export function deriveSessionRecordAssociationKeyV1(input: Readonly<{
  accountId: string;
  record: SessionRecordRefV1;
  accountContentKey?: Uint8Array;
}>): string {
  const domain = 'happier.session.record-association.v1';
  const parts = [input.accountId, input.record.kind, input.record.id];
  if (!input.accountContentKey) return `plain:${computeCanonicalDomainSeparatedHexDigest(domain, parts)}`;
  return `e2ee:${computeCanonicalDomainSeparatedKeyedDigest(input.accountContentKey, domain, parts, 'hex')}`;
}

export const SessionRecordHistoryRowV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.refine(value => SessionIdSchema.safeParse(value).success)),
  createdAt: z.number().check(z.int(), z.refine(value => Number.isFinite(new Date(value).getTime()))),
}));

export type SessionRecordHistoryRowV1 = z.infer<typeof SessionRecordHistoryRowV1Schema>;

export const SessionRecordHistoryRequestV1Schema = lazyZodSchema(() => z.strictObject({
  associationKey: SessionRecordAssociationKeyV1Schema,
  cursor: z.optional(SessionRecordHistoryRowV1Schema),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)),
    SESSION_LIST_PAGE_DEFAULT_LIMIT),
}));

export const SessionRecordHistoryResponseV1Schema = lazyZodSchema(() => z.strictObject({
  sessions: z.array(SessionRecordHistoryRowV1Schema),
  nextCursor: z.nullable(SessionRecordHistoryRowV1Schema),
}));
export type SessionRecordHistoryResponseV1 = z.infer<typeof SessionRecordHistoryResponseV1Schema>;

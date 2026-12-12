import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { RegistryItemPointerV1Schema } from './registryContentRefV1.js';

export const RegistryCopyMemberKeyV1Schema = z.string().check(z.uuid());

/** Private source-item publication identity, separate from recipient copy lineage. */
export const StorePublishedAsV1Schema = lazyZodSchema(() => z.strictObject({
  indexUrl: z.string().check(z.minLength(1)),
  listingId: z.string().check(z.minLength(1)),
}));
export type StorePublishedAsV1 = z.infer<typeof StorePublishedAsV1Schema>;

/** Private copy metadata. The public locator also stands on its own. */
export const RegistryCopyLineageV1Schema = lazyZodSchema(() => z.strictObject({
  source: RegistryItemPointerV1Schema,
  baseContentHash: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
  memberKey: z.optional(RegistryCopyMemberKeyV1Schema),
}));
export type RegistryCopyLineageV1 = z.infer<typeof RegistryCopyLineageV1Schema>;

export type StoreCopyUpdateUpstreamV1 =
  | Readonly<{ kind: 'available'; latestVersion: string }>
  | Readonly<{ kind: 'restricted'; reason?: string }>
  | Readonly<{ kind: 'removed' }>
  | Readonly<{ kind: 'unreachable'; reason?: string }>;

/** Registry admission failures have the same meaning for every kind of saved Store copy. */
export function classifyStoreCopyReadFailureV1(error: unknown): StoreCopyUpdateUpstreamV1 {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : error && typeof error === 'object' && 'errorCode' in error && typeof error.errorCode === 'string'
      ? error.errorCode : undefined;
  const reason = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : undefined;
  if (code === 'restricted' || code === 'listing_restricted') return { kind: 'restricted', ...(reason ? { reason } : {}) };
  if (code === 'not_found' || code === 'listing_unavailable' || code === 'removed') return { kind: 'removed' };
  return { kind: 'unreachable', ...(reason ? { reason } : {}) };
}

export type StoreCopyUpdateStatusV1 =
  | Readonly<{ state: 'up_to_date'; currentVersion: string; locallyModified: boolean }>
  | Readonly<{
      state: 'update_available';
      currentVersion: string;
      latestVersion: string;
      locallyModified: false;
      recommendedAction: 'replace';
    }>
  | Readonly<{
      state: 'needs_choice';
      currentVersion: string;
      latestVersion: string;
      locallyModified: true;
      recommendedAction: 'compare_or_copy';
    }>
  | Readonly<{ state: 'restricted'; currentVersion: string; reason?: string; locallyModified: boolean }>
  | Readonly<{ state: 'removed'; currentVersion: string; locallyModified: boolean }>
  | Readonly<{ state: 'unreachable'; currentVersion: string; reason?: string; locallyModified: boolean }>;

/** Canonical accepted-base comparison for Store copies (Workflow and Design). */
export function evaluateStoreCopyUpdateV1(input: Readonly<{
  lineage: RegistryCopyLineageV1;
  currentContentHash: string;
  memberContentChanged?: boolean;
  upstream: StoreCopyUpdateUpstreamV1;
}>): StoreCopyUpdateStatusV1 {
  const currentVersion = input.lineage.source.version;
  const locallyModified = input.memberContentChanged === true || input.currentContentHash !== input.lineage.baseContentHash;
  const { upstream } = input;
  if (upstream.kind === 'restricted') {
    return { state: 'restricted', currentVersion, ...(upstream.reason ? { reason: upstream.reason } : {}), locallyModified };
  }
  if (upstream.kind === 'removed') {
    return { state: 'removed', currentVersion, locallyModified };
  }
  if (upstream.kind === 'unreachable') {
    return { state: 'unreachable', currentVersion, ...(upstream.reason ? { reason: upstream.reason } : {}), locallyModified };
  }
  if (upstream.latestVersion === currentVersion) {
    return { state: 'up_to_date', currentVersion, locallyModified };
  }
  if (!locallyModified) {
    return {
      state: 'update_available',
      currentVersion,
      latestVersion: upstream.latestVersion,
      locallyModified: false,
      recommendedAction: 'replace',
    };
  }
  return {
    state: 'needs_choice',
    currentVersion,
    latestVersion: upstream.latestVersion,
    locallyModified: true,
    recommendedAction: 'compare_or_copy',
  };
}

export function hashRegistryCopyContentV1(content: unknown): string {
  return computeSha256HexDigest(createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(content)));
}

import { z } from '../zodRuntimePolicy.js';
import { ActionExecuteFailureSchema, parseActionExecuteFailure, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { RegistrySourceFailureV1Schema, type RegistrySourceFailureV1, type RegistryUpstreamCheckV1 } from './registryUpstreamV1.js';
import { RegistryCopyLineageV1Schema, type RegistryCopyLineageV1 } from './registryCopyLineageSchemasV1.js';

export {
  RegistryCopyMemberKeyV1Schema,
  StorePublishedAsV1Schema,
  type StorePublishedAsV1,
  RegistryCopyLineageV1Schema,
  type RegistryCopyLineageV1,
} from './registryCopyLineageSchemasV1.js';

export function readStoreArtifactCopyLineageV1(header: Readonly<Record<string, unknown>> | undefined): RegistryCopyLineageV1 | undefined {
  const stored = header?.storeCopy;
  return RegistryCopyLineageV1Schema.safeParse(stored && typeof stored === 'object' && 'lineage' in stored ? stored.lineage : null).data;
}

export type StoreCopyUpdateUpstreamV1 =
  | Readonly<{ kind: 'available'; latestVersion: string }>
  | Readonly<{ kind: 'restricted'; reason?: string; failure?: ActionExecuteFailure; sourceStatus?: RegistrySourceFailureV1 }>
  | Readonly<{ kind: 'removed' }>
  | Readonly<{ kind: 'unreachable'; reason?: string; failure?: ActionExecuteFailure; sourceStatus?: RegistrySourceFailureV1 }>;

/** Adapt the Registry owner's observation without re-reading or flattening its typed cause. */
export function storeCopyUpdateUpstreamV1(upstream: RegistryUpstreamCheckV1, currentVersion: string): StoreCopyUpdateUpstreamV1 {
  if (upstream.state === 'removed_from_source') return { kind: 'removed' };
  if (upstream.state === 'unchecked') {
    if (upstream.reason.state === 'not_found') return { kind: 'removed' };
    if (upstream.reason.state === 'restricted') return { kind: 'restricted', reason: upstream.reason.reason, sourceStatus: upstream.reason };
    return { kind: 'unreachable', sourceStatus: upstream.reason };
  }
  if (upstream.latest?.kind === 'version') return { kind: 'available', latestVersion: upstream.latest.version };
  return upstream.state === 'current' ? { kind: 'available', latestVersion: currentVersion } : { kind: 'unreachable' };
}

/** Registry admission failures have the same meaning for every kind of saved Store copy. */
export function classifyStoreCopyReadFailureV1(error: unknown): StoreCopyUpdateUpstreamV1 {
  const failure = parseActionExecuteFailure(error);
  const typedCause = failure === null ? {} : { failure };
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : error && typeof error === 'object' && 'errorCode' in error && typeof error.errorCode === 'string'
      ? error.errorCode : undefined;
  const reason = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : undefined;
  if (code === 'permission_denied' || code === 'restricted' || code === 'listing_restricted') {
    return { kind: 'restricted', ...(reason ? { reason } : {}), ...typedCause };
  }
  if (code === 'not_found' || code === 'listing_unavailable' || code === 'removed') return { kind: 'removed' };
  return { kind: 'unreachable', ...(reason ? { reason } : {}), ...typedCause };
}

export function createStoreCopyUpdateStatusV1Schema<TExtra extends z.core.$ZodShape>(extra: TExtra) {
  const current = { currentVersion: z.string(), locallyModified: z.boolean() };
  return z.discriminatedUnion('state', [
    z.strictObject({ ...extra, state: z.literal('up_to_date'), ...current }),
    z.strictObject({ ...extra, state: z.literal('update_available'), currentVersion: z.string(), latestVersion: z.string(),
      locallyModified: z.literal(false), recommendedAction: z.literal('replace') }),
    z.strictObject({ ...extra, state: z.literal('needs_choice'), currentVersion: z.string(), latestVersion: z.string(),
      locallyModified: z.literal(true), recommendedAction: z.literal('compare_or_copy') }),
    z.strictObject({ ...extra, state: z.literal('restricted'), ...current, reason: z.optional(z.string()), failure: z.optional(ActionExecuteFailureSchema), sourceStatus: z.optional(RegistrySourceFailureV1Schema) }),
    z.strictObject({ ...extra, state: z.literal('removed'), ...current }),
    z.strictObject({ ...extra, state: z.literal('unreachable'), ...current, reason: z.optional(z.string()), failure: z.optional(ActionExecuteFailureSchema), sourceStatus: z.optional(RegistrySourceFailureV1Schema) }),
  ]);
}
export const StoreCopyUpdateStatusV1Schema = lazyZodSchema(() => createStoreCopyUpdateStatusV1Schema({}));
export type StoreCopyUpdateStatusV1 = z.infer<typeof StoreCopyUpdateStatusV1Schema>;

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
  let typedCause: { failure?: z.infer<typeof ActionExecuteFailureSchema> } = {};
  if ('failure' in upstream && upstream.failure) {
    const { automationNotices, ...failure } = upstream.failure;
    typedCause = { failure: { ...failure,
      ...(automationNotices === undefined ? {} : { automationNotices: [...automationNotices] }) } };
  }
  if (upstream.kind === 'restricted') {
    return { state: 'restricted', currentVersion, ...(upstream.reason ? { reason: upstream.reason } : {}), ...(upstream.sourceStatus ? { sourceStatus: upstream.sourceStatus } : {}), ...typedCause, locallyModified };
  }
  if (upstream.kind === 'removed') {
    return { state: 'removed', currentVersion, locallyModified };
  }
  if (upstream.kind === 'unreachable') {
    return { state: 'unreachable', currentVersion, ...(upstream.reason ? { reason: upstream.reason } : {}), ...(upstream.sourceStatus ? { sourceStatus: upstream.sourceStatus } : {}), ...typedCause, locallyModified };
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

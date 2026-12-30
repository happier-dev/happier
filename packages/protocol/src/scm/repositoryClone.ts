import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';
import { ScmCommitOidSchema } from './commitPublication.js';
import { ScmBranchSourceRefSchema } from './remoteNormalization.js';

import {
  ScmWorkingSnapshotSchema, type ScmWorkingSnapshot,
} from './workingSnapshot.js';
import { ScmOperationErrorCodeSchema } from './operationError.js';
import {
  SourceControlCloneProtocolSchema,
} from './cloneProtocol.js';
import {
  ScmHostingProviderRefSchema,
  ScmHostingProviderKindSchema,
  resolveLegacyScmHostingProviderId,
} from './pullRequests.js';
import {
  ScmHostingRepositoryAuthSummarySchema,
  ScmHostingRepositorySummarySchema,
  ScmRepositoryProvisioningFailureResponseSchema,
} from './repositoryProvisioning.js';

export {
  SourceControlCloneProtocolSchema,
  type SourceControlCloneProtocol,
} from './cloneProtocol.js';

const UNSAFE_PATH_SEGMENT_REGEX = /(^|[/\\])\.\.($|[/\\])/;

function hasUnsafePathInput(value: string): boolean {
  return value.includes('\0') || value.startsWith('~') || UNSAFE_PATH_SEGMENT_REGEX.test(value);
}

export const ScmRepositoryCloneAuthorizationTokenSchema = lazyZodSchema(() => z.literal('clone-repository'));
export type ScmRepositoryCloneAuthorizationToken =
  z.infer<typeof ScmRepositoryCloneAuthorizationTokenSchema>;

export const ScmRepositoryCloneRepositorySelectorSchema = lazyZodSchema(() => z.looseObject({
    nameWithOwner: z.string().check(z.trim(), z.minLength(1)),
    webUrl: z.optional(z.string().check(z.url())),
    cloneUrl: z.optional(z.string().check(z.minLength(1))),
    sshUrl: z.optional(z.string().check(z.minLength(1))),
    defaultBranch: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    // The forge resolves visibility; a saved locator need not have discovered it.
    visibility: z.optional(ScmHostingRepositorySummarySchema.shape.visibility),
  }));
export type ScmRepositoryCloneRepositorySelector =
  z.infer<typeof ScmRepositoryCloneRepositorySelectorSchema>;

/** Durable repository selection excludes credentials and executable clone inputs. */
export function isCredentialFreeRepositoryLocator(value: string): boolean {
  const normalized = value.trim();
  if (!normalized || /[\u0000-\u001f\u007f]/.test(normalized)) return false;
  // Git's SCP spelling carries a username, never a password, query or fragment.
  if (!normalized.includes('://')) return /^[^\s:@/?#]+@[^\s:@/?#]+:[^\s?#]+$/.test(normalized);
  try {
    const url = new URL(normalized);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol) || !url.hostname || url.password || url.search || url.hash) return false;
    return !url.username || url.protocol === 'ssh:';
  } catch { return false; }
}

export const ScmCredentialFreeRepositorySelectorV1Schema = lazyZodSchema(() => z.strictObject({
  provider: z.strictObject({
    id: z.string().check(z.minLength(1), z.overwrite(id => resolveLegacyScmHostingProviderId(id) ?? id)),
    kind: ScmHostingProviderKindSchema, displayName: z.string().check(z.minLength(1)),
    baseUrl: z.string().check(z.url(), z.refine(isCredentialFreeRepositoryLocator)),
  }),
  repository: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.pick(ScmRepositoryCloneRepositorySelectorSchema, {
    nameWithOwner: true, webUrl: true, cloneUrl: true, sshUrl: true, defaultBranch: true, visibility: true,
  }), {
    webUrl: z.optional(z.string().check(z.url(), z.refine(isCredentialFreeRepositoryLocator))),
    cloneUrl: z.optional(z.string().check(z.trim(), z.minLength(1), z.refine(isCredentialFreeRepositoryLocator))),
    sshUrl: z.optional(z.string().check(z.trim(), z.minLength(1), z.refine(isCredentialFreeRepositoryLocator))),
  })),
  protocol: SourceControlCloneProtocolSchema,
}));
export type ScmCredentialFreeRepositorySelectorV1 = z.infer<typeof ScmCredentialFreeRepositorySelectorV1Schema>;

/** Finite source-folder projection; raw remote URLs and auth material never cross this seam. */
export const ScmRepositoryCloneSourceV1Schema = lazyZodSchema(() => z.strictObject({
  source: z.nullable(ScmCredentialFreeRepositorySelectorV1Schema),
  branch: z.nullable(ScmBranchSourceRefSchema),
}));
export type ScmRepositoryCloneSourceV1 = z.infer<typeof ScmRepositoryCloneSourceV1Schema>;

export function projectScmRepositoryCloneSourceV1(snapshot: ScmWorkingSnapshot): ScmRepositoryCloneSourceV1 {
  const provider = snapshot.repo.isRepo ? snapshot.hostingProvider : null;
  const source = provider?.nameWithOwner ? ScmCredentialFreeRepositorySelectorV1Schema.safeParse({
    provider: { id: provider.id, kind: provider.kind, displayName: provider.displayName, baseUrl: provider.baseUrl },
    repository: { nameWithOwner: provider.nameWithOwner }, protocol: 'https',
  }) : null;
  const branch = snapshot.repo.isRepo && !snapshot.branch.detached ? ScmBranchSourceRefSchema.safeParse(snapshot.branch.head) : null;
  return { source: source?.success ? source.data : null, branch: branch?.success ? branch.data : null };
}

export const ScmHostingRepositoryGetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  selector: ScmCredentialFreeRepositorySelectorV1Schema,
}));
export type ScmHostingRepositoryGetRequestV1 = z.infer<typeof ScmHostingRepositoryGetRequestV1Schema>;

/** Only an authoritative public observation can produce disclosure metadata. */
export const ScmHostingRepositoryGetResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ success: z.literal(true), kind: z.literal('public'), repository: z.strictObject({
    label: z.string().check(z.trim(), z.minLength(1)),
    url: z.string().check(z.url(), z.refine(value => isCredentialFreeRepositoryLocator(value) && new URL(value).protocol === 'https:')),
  }) }),
  z.strictObject({ success: z.literal(true), kind: z.literal('private') }),
  z.strictObject({ success: z.literal(true), kind: z.literal('not_found') }),
  z.strictObject({ success: z.literal(true), kind: z.literal('unknown') }),
  z.strictObject({ success: z.literal(true), kind: z.literal('unsupported') }),
  z.strictObject({ success: z.literal(false), kind: z.literal('failed'), code: z.literal('repository_unavailable'),
    failureCause: z.optional(ActionFailureCauseV1Schema) }),
]));
export type ScmHostingRepositoryGetResponseV1 = z.infer<typeof ScmHostingRepositoryGetResponseV1Schema>;

/** Machine placement uses the incumbent Action target selector, outside this RPC payload. */
export const ScmHostingRepositoryResolveAddressRequestV1Schema = lazyZodSchema(() => z.strictObject({
  address: z.string().check(z.trim(), z.minLength(1)),
}));
export type ScmHostingRepositoryResolveAddressRequestV1 = z.infer<typeof ScmHostingRepositoryResolveAddressRequestV1Schema>;

export const ScmHostingRepositoryResolveAddressResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ success: z.literal(true), kind: z.literal('resolved'), selector: ScmCredentialFreeRepositorySelectorV1Schema }),
  z.strictObject({ success: z.literal(true), kind: z.literal('unknown') }),
  z.strictObject({ success: z.literal(true), kind: z.literal('unsupported') }),
  z.strictObject({ success: z.literal(true), kind: z.literal('invalid') }),
]));
export type ScmHostingRepositoryResolveAddressResponseV1 = z.infer<typeof ScmHostingRepositoryResolveAddressResponseV1Schema>;

type ParsedRepositoryAddress = Readonly<{ kind: 'remote'; url: string; protocol: 'https' | 'ssh' }>;

/** Prepare a credential-free address for the host's SCM provider detector. */
export function parseScmHostingRepositoryAddressV1(
  text: string,
  parseRemote: (url: string) => { syntax: 'scp' } | { syntax: 'url'; protocol: 'https:' | 'ssh:' } | null,
): ParsedRepositoryAddress | Extract<ScmHostingRepositoryResolveAddressResponseV1, { kind: 'unsupported' | 'invalid' }> {
  const address = text.trim();
  const shorthand = !address.includes('://') && !address.includes('@')
    && /^[^/\\\s?#]+\/[^/\\\s]+\/[^\\\s]+$/.test(address);
  const url = shorthand ? `https://${address}` : address;
  if (/^(?:[/\\]|[A-Za-z]:[/\\])/.test(address)) return { success: true, kind: 'unsupported' };
  if (!isCredentialFreeRepositoryLocator(url)) return { success: true, kind: 'invalid' };
  const transport = parseRemote(url);
  if (!transport) return { success: true, kind: 'unsupported' };
  return { kind: 'remote', url, protocol: transport.syntax === 'scp' || transport.protocol === 'ssh:' ? 'ssh' : 'https' };
}

/** The provider owns repository identity. Both placements project the same durable selector. */
export function projectScmHostingRepositoryAddressV1(
  remote: ParsedRepositoryAddress,
  provider: z.infer<typeof ScmHostingProviderRefSchema> | null,
): ScmHostingRepositoryResolveAddressResponseV1 {
  if (!provider) return { success: true, kind: 'unknown' };
  if (!provider.nameWithOwner) return { success: true, kind: 'unsupported' };
  // Text such as deployment plus name can identify a repository without being an address Git can clone.
  const webUrl = provider.repositoryWebUrl;
  const cloneUrl = webUrl && !remote.url.toLowerCase().startsWith(webUrl.toLowerCase()) ? webUrl : remote.url;
  const selector = ScmCredentialFreeRepositorySelectorV1Schema.safeParse({
    provider: { id: provider.id, kind: provider.kind, displayName: provider.displayName, baseUrl: provider.baseUrl },
    repository: { nameWithOwner: provider.nameWithOwner,
      ...(remote.protocol === 'ssh' ? { sshUrl: remote.url } : { cloneUrl }),
      ...(provider.repositoryWebUrl ? { webUrl: provider.repositoryWebUrl } : {}),
    }, protocol: remote.protocol,
  });
  return selector.success ? { success: true, kind: 'resolved', selector: selector.data } : { success: true, kind: 'invalid' };
}

/** Source-contained folder selection shares clone's traversal boundary. */
export const ScmRepositoryContainedSubdirV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.refine(value => !hasUnsafePathInput(value) && !/^(?:[/\\]|[A-Za-z]:)/.test(value), 'Repository subdirectory must be relative and contained')));

export const ScmRepositoryCloneRevisionSchema = z.literal('latest-stable');

export const ScmRepositoryCloneInputSchema = lazyZodSchema(() => z.strictObject({
    provider: ScmHostingProviderRefSchema,
    repository: ScmRepositoryCloneRepositorySelectorSchema,
    destinationParentPath: z.string().check(z.trim(), z.minLength(1), z.refine((value) => !hasUnsafePathInput(value), 'Destination parent path must not use home expansion or traversal segments')),
    destinationDirectoryName: z.string().check(z.trim(), z.minLength(1), z.refine((value) => value !== '.' && value !== '..' && !/[\/\\]/.test(value) && !hasUnsafePathInput(value), 'Destination directory name must be a single safe path segment')),
    protocol: SourceControlCloneProtocolSchema,
    authentication: z.optional(z.literal('connected_account')),
    initialCheckout: z.optional(z.union([
      z.strictObject({ branch: z.nullable(z.literal('main')), commit: ScmCommitOidSchema }),
      z.strictObject({ branch: z.literal('main'), revision: ScmRepositoryCloneRevisionSchema }),
      z.strictObject({ branch: ScmBranchSourceRefSchema }),
    ])),
    /** Host-selected managed repository root and per-Session checkout. Never contains credentials. */
    managedCheckout: z.optional(z.strictObject({
      targetPath: z.string().check(z.trim(), z.minLength(1), z.refine(value => !hasUnsafePathInput(value))),
      sessionBranchName: ScmBranchSourceRefSchema,
      branch: ScmBranchSourceRefSchema,
    })),
    confirmed: z.literal(true),
    authorizationToken: ScmRepositoryCloneAuthorizationTokenSchema,
  }));
export type ScmRepositoryCloneInput =
  z.infer<typeof ScmRepositoryCloneInputSchema>;

export const ScmRepositoryCloneTargetSchema = lazyZodSchema(() => z.strictObject({
    protocol: z.enum(['ssh', 'https']),
    url: z.string().check(z.minLength(1)),
    isDefault: z.optional(z.boolean()),
  }));
export type ScmRepositoryCloneTarget =
  z.infer<typeof ScmRepositoryCloneTargetSchema>;

export const ScmRepositoryCloneTargetDescriptionSchema = lazyZodSchema(() => z.looseObject({
    auth: z.optional(ScmHostingRepositoryAuthSummarySchema),
    repository: ScmHostingRepositorySummarySchema,
    targets: z.array(ScmRepositoryCloneTargetSchema).check(z.minLength(1)),
    initialCheckoutRef: z.optional(z.string().check(z.minLength(1))),
  }));
export type ScmRepositoryCloneTargetDescription =
  z.infer<typeof ScmRepositoryCloneTargetDescriptionSchema>;

export const ScmRepositoryCloneOutputSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      success: z.literal(true),
      destinationPath: z.string().check(z.minLength(1)),
      cloneProtocol: z.enum(['ssh', 'https']),
      cloneUrl: z.string().check(z.minLength(1)),
      repository: ScmHostingRepositorySummarySchema,
      snapshot: z.optional(ScmWorkingSnapshotSchema),
      repositoryReused: z.optional(z.boolean()),
      worktreeReused: z.optional(z.boolean()),
      stdout: z.optional(z.string()),
      stderr: z.optional(z.string()),
    }),
  z.extend(ScmRepositoryProvisioningFailureResponseSchema, {
    errorCode: z.optional(ScmOperationErrorCodeSchema),
    destinationPath: z.optional(z.string().check(z.minLength(1))),
  }),
]));
export type ScmRepositoryCloneOutput =
  z.infer<typeof ScmRepositoryCloneOutputSchema>;

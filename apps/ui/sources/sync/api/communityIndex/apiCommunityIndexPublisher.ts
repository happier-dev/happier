import { bindHomeDomainActionHttpRequestV1, type CommunityIndexPublisherDestinationV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import type { HomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { COMMUNITY_INDEX_ACTION_IDS_V1, isCommunityIndexPublisherActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ArtifactQuotaExceededV1Schema,
  type ArtifactQuotaExceededV1,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  COMMUNITY_INDEX_HTTP_PATH_V1,
  COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1,
  CommunityIndexActionErrorV1Schema,
  CommunityIndexListingUpdateReceiptV1Schema,
  CommunityIndexMineV1Schema,
  CommunityIndexPublisherPreviewV1Schema,
  CommunityIndexPublicReportInputV1Schema,
  CommunityIndexReportDetailsInputV1Schema,
  CommunityIndexReportReceiptV1Schema,
  CommunityIndexPublishReceiptV1Schema,
  CommunityIndexGalleryKeyV1Schema,
  communityIndexListingMediaHttpPathV1,
  communityIndexListingUrlV1,
  type CommunityIndexPresentUserReportInputV1Schema,
  type CommunityIndexMetadataPatchV1,
  type CommunityIndexPublishInputV1,
  type CommunityIndexRepublishInputV1,
  type StorePublishedAsV1,
} from '@happier-dev/protocol/registries';
import { z } from 'zod/mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureAccountDirectoryCredentialCustody } from '@/auth/storage/tokenStorage';
import { AccountDirectoryRequestError, createAccountDirectoryClient, readHomeDirectoryLinkSubject } from '@/sync/api/accountDirectory/accountDirectoryClient';
import { AccountDirectoryErrorCodeV1Schema, readMatchingDirectoryRequesterSubjectV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { parseToken } from '@/utils/auth/parseToken';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureFromActionFailure, type HomeDomainActionExecutor } from '@/sync/api/home/homeDomainActions';
import { classifyHomeDomainHttpFailure, type HomeDomainResult } from '@/sync/api/home/homeServerActionTransport';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { captureActionAccountTransport, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';

/** Where a public listing can be published: this Home's index or a connected Account Service's Community Index. */
export type StorePublishDestination =
  | Readonly<{ kind: 'home'; id: string; label: string; scope: ServerAccountScope }>
  | Readonly<{
      kind: 'account_service';
      id: string;
      label: string;
      scope: ServerAccountScope;
      endpoint: string;
      serverIdentityId: string;
    }>;

export function storePublishDestinationIndexUrl(destination: StorePublishDestination): string {
  return destination.kind === 'account_service' ? destination.endpoint : destination.scope.serverId;
}

/** Public gallery previews use the Index that owns this listing, without Account headers. */
export function storeListingGalleryImageUrl(destination: StorePublishDestination, slug: string, key: string): string | undefined {
  const endpoint = destination.kind === 'account_service' ? destination.endpoint : getServerProfileById(destination.scope.serverId)?.serverUrl;
  if (!endpoint || !CommunityIndexGalleryKeyV1Schema.safeParse(key).success) return undefined;
  return new URL(communityIndexListingMediaHttpPathV1(slug, key), endpoint).toString();
}

/** An existing publication is addressed by its original Index, independently of form selection. */
export function storePublishDestinationForListing(
  destinations: readonly StorePublishDestination[],
  publishedAs: StorePublishedAsV1,
): StorePublishDestination | undefined {
  return destinations.find(destination => destination.kind === 'home'
    ? areServerProfileIdentifiersEquivalent(destination.scope.serverId, publishedAs.indexUrl)
    : destination.endpoint === normalizeAccountDirectoryEndpoint(publishedAs.indexUrl));
}

export function resolveStorePublishDestinations(input: Readonly<{
  scope: ServerAccountScope;
  homeCommunityIndexEnabled: boolean;
  cloudCommunityPublishEnabled: boolean;
  homeLabel: string;
  accountServiceLabel: string;
  accountServiceTarget?: Readonly<{ endpoint: string; serverIdentityId: string }> | null;
}>): readonly StorePublishDestination[] {
  const destinations: StorePublishDestination[] = [];
  if (input.homeCommunityIndexEnabled) {
    destinations.push({
      kind: 'home',
      id: `home:${input.scope.serverId}`,
      label: input.homeLabel,
      scope: input.scope,
    });
  }
  const accountService = input.accountServiceTarget;
  if (input.cloudCommunityPublishEnabled && accountService?.endpoint && accountService.serverIdentityId && !areServerProfileIdentifiersEquivalent(accountService.serverIdentityId, input.scope.serverId)) {
    destinations.push({
      kind: 'account_service',
      id: `account-service:${accountService.serverIdentityId}`,
      label: input.accountServiceLabel,
      scope: input.scope,
      endpoint: accountService.endpoint,
      serverIdentityId: accountService.serverIdentityId,
    });
  }
  return destinations;
}

/** The Community Index's own refusals, passed through unchanged; `failed` is a transport or unknown answer. */
export type CommunityIndexPublisherFailure =
  | Readonly<{
      ok: false;
      code: z.infer<typeof CommunityIndexActionErrorV1Schema>['error'] | 'too_large' | 'failed';
    }>
  | Readonly<{
      ok: false;
      code: 'quota_exceeded';
      quota: ArtifactQuotaExceededV1;
    }>
  | Readonly<{ ok: false; code: 'action'; failure: ActionExecuteFailure }>;
export type CommunityIndexPublisherResult<T> =
  | Readonly<{ ok: true; value: T }>
  | CommunityIndexPublisherFailure;

/** A report stays on its own Index: the matched Home's Action or an admitted public catalog endpoint. */
export type CommunityIndexReportTarget =
  | Readonly<{ kind: 'governed'; scope: ServerAccountScope }>
  | Readonly<{ kind: 'public'; catalogUrl: string }>;

function projectPublisherFailure(status: number | undefined, body: unknown): CommunityIndexPublisherFailure | null {
  const quota = ArtifactQuotaExceededV1Schema.safeParse(body);
  if (quota.success)
    return { ok: false, code: 'quota_exceeded', quota: quota.data };
  const known = CommunityIndexActionErrorV1Schema.safeParse(body);
  if (known.success) return { ok: false, code: known.data.error };
  // The feature gate and a missing listing both answer 404; an oversized body is refused before the route.
  if (status === 404) return { ok: false, code: 'not_found' };
  if (status === 413) return { ok: false, code: 'too_large' };
  return null;
}

async function readPublisherEndpoint<T>(
  destination: StorePublishDestination,
  path: string,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<T>> {
  let transport: Awaited<ReturnType<typeof captureActionAccountTransport>> | undefined;
  try {
    if (destination.kind === 'account_service') {
      const response = await bindAccountServiceCommunityIndex(destination)({ path, method: 'GET', body: undefined }, signal);
      if (!response.ok) return projectPublisherFailure(response.failure.httpStatus, response.failure.details)
        ?? { ok: false, code: 'failed' };
      const parsed = schema.safeParse(response.value);
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: 'failed' };
    }
    transport = await captureActionAccountTransport(destination.scope, signal);
    const response = await transport.request(path, { method: 'GET', signal });
    if (!response.ok) return projectPublisherFailure(response.status, await response.json().catch(() => undefined))
      ?? { ok: false, code: 'failed' };
    const parsed = schema.safeParse(await response.json());
    return parsed.success
      ? { ok: true, value: parsed.data }
      : { ok: false, code: 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  } finally {
    transport?.dispose();
  }
}

export function readMyCommunityListings(
  destination: StorePublishDestination,
  { slug, signal }: Readonly<{ slug?: string | null; signal?: AbortSignal }> = {},
) {
  const path = `${COMMUNITY_INDEX_HTTP_PATH_V1}/mine`;
  return readPublisherEndpoint(
    destination,
    slug == null ? path : `${path}?slug=${encodeURIComponent(slug)}`,
    CommunityIndexMineV1Schema,
    signal,
  );
}

export async function readCommunityIndexPublisherPreview(destination: StorePublishDestination, slug: string | undefined, signal: AbortSignal) {
  const path = slug ? `${COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1}?slug=${encodeURIComponent(slug)}`
    : COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1;
  const result = await readPublisherEndpoint(destination, path, CommunityIndexPublisherPreviewV1Schema, signal);
  if (result.ok && ('listing' in result.value) !== (slug !== undefined)) return { ok: false, code: 'failed' } as const;
  return result;
}

type CommunityIndexActionId = typeof COMMUNITY_INDEX_ACTION_IDS_V1[keyof typeof COMMUNITY_INDEX_ACTION_IDS_V1];

async function executeCommunityIndexAction<T>(
  scope: ServerAccountScope,
  actionId: CommunityIndexActionId,
  input: unknown,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<T>> {
  const result = await scopedHomeActionExecutor(scope).confirmed(actionId, input, {
    surface: 'ui', authority: 'present_user', ...(signal ? { signal } : {}),
  });
  if (result.ok) {
    const receipt = schema.safeParse(result.result);
    return receipt.success ? { ok: true, value: receipt.data } : { ok: false, code: 'failed' };
  }
  const failure = homeDomainFailureFromActionFailure(result, actionId);
  return projectPublisherFailure(failure.httpStatus, failure.details) ?? { ok: false, code: 'action', failure: result };
}

function bindAccountServiceCommunityIndex(
  target: Pick<CommunityIndexPublisherDestinationV1, 'endpoint' | 'serverIdentityId'>,
  custody = captureAccountDirectoryCredentialCustody(target),
): (request: HomeDomainHttpRequestV1, signal?: AbortSignal) => Promise<HomeDomainResult<unknown, string>> {
  const directory = createAccountDirectoryClient(target, undefined, custody);
  const fetchAtEndpoint = createServerFetchAtEndpoint({
    endpointUrl: target.endpoint,
    serverId: target.serverIdentityId,
    credentials: null,
    isCurrent: custody.isCurrent,
  });
  return async (request, signal) => {
    let issued = false;
    try {
      const { token } = await directory.requestCommunityIndexPublisherCredential(signal);
      const response = await custody.issue(() => fetchAtEndpoint(
        request.path,
        {
          method: request.method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          ...(signal ? { signal } : {}),
        },
        { includeAuth: false, retry: 'none', onIssued: () => { issued = true; } },
      ));
      const payload: unknown = await response.json().catch(() => undefined);
      if (request.method === 'GET' && !custody.isCurrent()) {
        return { ok: false, failure: { kind: 'unauthorized', code: 'action_account_scope_changed', retryable: false } };
      }
      return response.ok ? { ok: true, value: payload } : classifyHomeDomainHttpFailure(response.status, payload);
    } catch (error) {
      if (error instanceof AccountDirectoryRequestError) {
        return classifyHomeDomainHttpFailure(error.status, { error: error.code }, AccountDirectoryErrorCodeV1Schema);
      }
      const disposition = classifyHttpMutationRequestFailure({ error, issued, ...(signal ? { signal } : {}) });
      if (disposition === 'cancelled') return { ok: false, failure: { kind: 'unknown', code: 'cancelled', retryable: false } };
      if (request.method !== 'GET' && disposition === 'outcome_unknown') {
        return { ok: false, failure: { kind: 'outcome_unknown', code: null, retryable: false } };
      }
      return { ok: false, failure: { kind: 'unreachable', code: null, retryable: true } };
    }
  };
}

async function readPublisherSubject(custody: ReturnType<typeof captureAccountDirectoryCredentialCustody>): Promise<string | null> {
  const credentials = await custody.read();
  if (!credentials) return null;
  try { return parseToken(credentials.token); } catch { return null; }
}

/** Deliver a reviewed connected-Index Action with the requester's own linked Directory identity. */
export async function executeConnectedCommunityIndexPublisherAction(
  account: LazyActionAccountContext,
  target: CommunityIndexPublisherDestinationV1,
  { actionId, input, signal }: Parameters<HomeDomainActionExecutor>[0],
) {
  if (!isCommunityIndexPublisherActionIdV1(actionId)) throw new TypeError('Expected a Community Index publisher Action');
  const custody = captureAccountDirectoryCredentialCustody(target);
  const custodySubjectId = await readPublisherSubject(custody);
  if (custodySubjectId !== target.accountId) {
    return { ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
  }
  try {
    const linked = await readMatchingDirectoryRequesterSubjectV1({
      requesterAccountId: account.accountId,
      custodySubjectId,
      sameService: account.serverIdentityId === target.serverIdentityId,
      readLinkedSubject: () => readHomeDirectoryLinkSubject(account.request, target.serverIdentityId, signal),
    });
    if (!linked) {
      return { ok: false as const, errorCode: 'directory_identity_not_linked', error: 'directory_identity_not_linked' };
    }
  } catch (error) {
    if (!(error instanceof AccountDirectoryRequestError)) throw error;
    const code = error.code ?? 'home_request_failed';
    return { ok: false as const, errorCode: code, error: code, details: { httpStatus: error.status } };
  }
  account.assertCurrent();
  const request = bindAccountServiceCommunityIndex(target, custody);
  const result = await request(bindHomeDomainActionHttpRequestV1(actionId, input), signal);
  return result.ok ? result.value : homeDomainActionFailureFromDomainFailure(actionId, result.failure);
}

async function executePublisherMutation<T>(
  destination: StorePublishDestination,
  actionId: CommunityIndexActionId,
  input: Readonly<Record<string, unknown>>,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<T>> {
  if (destination.kind === 'home') return executeCommunityIndexAction(destination.scope, actionId, input, schema, signal);
  const { kind, endpoint, serverIdentityId } = destination;
  const custody = captureAccountDirectoryCredentialCustody({ endpoint, serverIdentityId });
  const accountId = await readPublisherSubject(custody);
  if (!accountId) {
    return { ok: false, code: 'action', failure: { ok: false, errorCode: 'account_service_sign_in_required', error: 'account_service_sign_in_required' } };
  }
  return executeCommunityIndexAction(destination.scope, actionId, { ...input, destination: { kind, endpoint, serverIdentityId, accountId } }, schema, signal);
}

export function publishCommunityListingToDestination(
  destination: StorePublishDestination,
  input: CommunityIndexPublishInputV1,
  signal?: AbortSignal,
) {
  return executePublisherMutation(destination, COMMUNITY_INDEX_ACTION_IDS_V1.publish, input,
    CommunityIndexPublishReceiptV1Schema, signal);
}

export function publishCommunityListingVersionToDestination(
  destination: StorePublishDestination,
  slug: string,
  input: CommunityIndexRepublishInputV1,
  signal?: AbortSignal,
) {
  return executePublisherMutation(destination, COMMUNITY_INDEX_ACTION_IDS_V1.publishVersion, { ...input, slug },
    CommunityIndexPublishReceiptV1Schema, signal);
}

export function updateCommunityListingMetadata(
  destination: StorePublishDestination, slug: string, patch: CommunityIndexMetadataPatchV1, signal?: AbortSignal,
) {
  return executePublisherMutation(destination, COMMUNITY_INDEX_ACTION_IDS_V1.updateMetadata, { ...patch, slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function withdrawCommunityListing(destination: StorePublishDestination, slug: string, signal?: AbortSignal) {
  return executePublisherMutation(destination, COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function appealCommunityListing(destination: StorePublishDestination, slug: string, details: string, signal?: AbortSignal) {
  return executePublisherMutation(destination, COMMUNITY_INDEX_ACTION_IDS_V1.appeal, { slug, details },
    CommunityIndexReportReceiptV1Schema, signal);
}

async function submitPublicCommunityIndexReport(
  target: Extract<CommunityIndexReportTarget, { kind: 'public' }>,
  slug: string,
  input: z.input<typeof CommunityIndexPresentUserReportInputV1Schema>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<z.output<typeof CommunityIndexReportReceiptV1Schema>>> {
  const publicInput = input.kind === 'copyright_dmca'
    ? CommunityIndexReportDetailsInputV1Schema.safeParse({ details: input.details })
    : CommunityIndexPublicReportInputV1Schema.safeParse(input);
  if (!publicInput.success) return { ok: false, code: 'failed' };
  try {
    const listing = new URL(communityIndexListingUrlV1(target.catalogUrl, slug));
    const path = `${listing.pathname}/${input.kind === 'copyright_dmca' ? 'dmca' : 'report'}`;
    const request = createServerFetchAtEndpoint({ endpointUrl: listing.origin, credentials: null });
    const response = await request(path, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(publicInput.data),
      credentials: 'omit',
      ...(signal ? { signal } : {}),
    }, { includeAuth: false, retry: 'none' });
    if (!response.ok) return projectPublisherFailure(response.status, await response.json().catch(() => undefined))
      ?? { ok: false, code: 'failed' };
    const receipt = CommunityIndexReportReceiptV1Schema.safeParse(await response.json());
    return receipt.success ? { ok: true, value: receipt.data } : { ok: false, code: 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  }
}

export function reportCommunityListing(target: CommunityIndexReportTarget, slug: string,
  input: z.input<typeof CommunityIndexPresentUserReportInputV1Schema>, signal?: AbortSignal,
) {
  if (target.kind === 'public') return submitPublicCommunityIndexReport(target, slug, input, signal);
  return executeCommunityIndexAction(target.scope, COMMUNITY_INDEX_ACTION_IDS_V1.report, { ...input, slug },
    CommunityIndexReportReceiptV1Schema, signal);
}

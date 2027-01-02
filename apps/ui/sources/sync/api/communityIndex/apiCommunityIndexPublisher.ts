import { createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { bindHomeDomainActionHttpRequestV1, homeDomainActionOutputSchemaV1, type CommunityIndexPublisherDestinationV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import type { HomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { COMMUNITY_INDEX_ACTION_IDS_V1, isCommunityIndexPublisherActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ArtifactQuotaExceededV1Schema,
  type ArtifactQuotaExceededV1,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  CommunityIndexActionErrorV1Schema,
  CommunityIndexAdoptionReceiptV1Schema,
  CommunityIndexFollowingV1Schema,
  findCommunityIndexRegistrySourceV1,
  type RegistrySourceDescriptorV1,
  CommunityIndexListingUpdateReceiptV1Schema,
  CommunityIndexMineV1Schema,
  CommunityIndexPublisherPreviewV1Schema,
  CommunityIndexReportReceiptV1Schema,
  CommunityIndexPublishReceiptV1Schema,
  CommunityIndexRepublishReceiptV1Schema,
  CommunityIndexGalleryKeyV1Schema,
  communityIndexListingMediaHttpPathV1,
  communityIndexPublicReportRequestV1,
  type CommunityIndexPresentUserReportInputV1Schema,
  type CommunityIndexMetadataPatchV1,
  type CommunityIndexPublishInputV1,
  type CommunityIndexRepublishInputV1,
  type StorePublishedAsV1,
} from '@happier-dev/protocol/registries';
import { z } from 'zod/mini';

import { readHomeCommunityIndexUrl } from '@/registries/homeCommunitySource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureAccountDirectoryCredentialCustody } from '@/auth/storage/tokenStorage';
import { AccountDirectoryRequestError, createAccountDirectoryClient, readHomeDirectoryLinkSubject } from '@/sync/api/accountDirectory/accountDirectoryClient';
import { AccountDirectoryErrorCodeV1Schema, readMatchingDirectoryRequesterSubjectV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { parseToken } from '@/utils/auth/parseToken';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureFromActionFailure, type HomeDomainActionExecutor } from '@/sync/api/home/homeDomainActions';
import { classifyHomeDomainHttpFailure, type HomeDomainResult } from '@/sync/api/home/homeServerActionTransport';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, resolveSelectedAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';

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
      /** The sign-in this destination was offered for. Its reads and writes go on as this publisher or are refused. */
      publisherSubject?: string;
    }>;

export function storePublishDestinationIndexUrl(destination: StorePublishDestination): string {
  return destination.kind === 'account_service' ? destination.endpoint : destination.scope.serverId;
}

/** Public gallery pictures use the Index that owns this listing, without Account headers. */
export function storeListingGalleryImageUrl(index: StorePublishDestination | CommunityIndexReportTarget, slug: string, key: string): string | undefined {
  const endpoint = index.kind === 'account_service' ? index.endpoint
    : index.kind === 'public' ? new URL(index.catalogUrl).origin : getServerProfileById(index.scope.serverId)?.serverUrl;
  const baseUrl = endpoint && canonicalizeServerUrl(endpoint);
  if (!baseUrl || !CommunityIndexGalleryKeyV1Schema.safeParse(key).success) return undefined;
  return `${baseUrl}${communityIndexListingMediaHttpPathV1(slug, key)}`;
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

export function readStorePublishDestinationIndexUrl(destination: StorePublishDestination): string | undefined {
  if (destination.kind === 'account_service') return destination.endpoint;
  const home = getServerProfileById(destination.scope.serverId);
  return home ? readHomeCommunityIndexUrl(home) ?? undefined : undefined;
}

export function storePublishDestinationForSource(
  destinations: readonly StorePublishDestination[],
  source: RegistrySourceDescriptorV1 | undefined,
): StorePublishDestination | undefined {
  if (!source) return undefined;
  return destinations.find(destination => {
    const indexUrl = readStorePublishDestinationIndexUrl(destination);
    return indexUrl && findCommunityIndexRegistrySourceV1([source], indexUrl);
  });
}

export async function resolveConnectedStoreUseDestination(
  scope: ServerAccountScope,
  source: RegistrySourceDescriptorV1,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherDestinationV1 | undefined> {
  const { url, serverIdentityId } = resolveSelectedAccountServiceEndpoint();
  if (!serverIdentityId || !url || !findCommunityIndexRegistrySourceV1([source], url)) return undefined;
  const destinations = resolveStorePublishDestinations({
    scope,
    homeCommunityIndexEnabled: false,
    cloudCommunityPublishEnabled: await isRuntimeFeatureEnabled({ featureId: 'happierCloud.publishToCommunity', serverId: scope.serverId, signal }),
    homeLabel: '',
    accountServiceLabel: '',
    accountServiceTarget: { endpoint: url, serverIdentityId },
  });
  const destination = destinations[0];
  return destination && (await readStorePublisherActionRouting(destination))?.destination;
}

export function storePublishHomeDestinationId(serverId: string): string {
  return `home:${serverId}`;
}

export function storePublishAccountServiceDestinationId(serverIdentityId: string): string {
  return `account-service:${serverIdentityId}`;
}

export function resolveStorePublishDestinations(input: Readonly<{
  scope: ServerAccountScope;
  homeCommunityIndexEnabled: boolean;
  cloudCommunityPublishEnabled: boolean;
  homeLabel: string;
  accountServiceLabel: string;
  accountServiceTarget?: Readonly<{ endpoint: string; serverIdentityId: string; publisherSubject?: string | null }> | null;
}>): readonly StorePublishDestination[] {
  const destinations: StorePublishDestination[] = [];
  if (input.homeCommunityIndexEnabled) {
    destinations.push({
      kind: 'home',
      id: storePublishHomeDestinationId(input.scope.serverId),
      label: input.homeLabel,
      scope: input.scope,
    });
  }
  const accountService = input.accountServiceTarget;
  if (input.cloudCommunityPublishEnabled && accountService?.endpoint && accountService.serverIdentityId && !areServerProfileIdentifiersEquivalent(accountService.serverIdentityId, input.scope.serverId)) {
    destinations.push({
      kind: 'account_service',
      id: storePublishAccountServiceDestinationId(accountService.serverIdentityId),
      label: input.accountServiceLabel,
      scope: input.scope,
      endpoint: accountService.endpoint,
      serverIdentityId: accountService.serverIdentityId,
      ...(accountService.publisherSubject ? { publisherSubject: accountService.publisherSubject } : {}),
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
  const quota = createAnswerReadSchema(ArtifactQuotaExceededV1Schema).safeParse(body);
  if (quota.success)
    return { ok: false, code: 'quota_exceeded', quota: quota.data };
  const known = createAnswerReadSchema(CommunityIndexActionErrorV1Schema).safeParse(body);
  if (known.success) return { ok: false, code: known.data.error };
  // The feature gate and a missing listing both answer 404; an oversized body is refused before the route.
  if (status === 404) return { ok: false, code: 'not_found' };
  if (status === 413) return { ok: false, code: 'too_large' };
  return null;
}

/** Screens hold a read's result whether it settled or was cancelled, so a read answers instead of throwing. */
async function readFromPublisherIndex<T>(...request: Parameters<typeof executePublisherAction<T>>): Promise<CommunityIndexPublisherResult<T>> {
  try { return await executePublisherAction(...request); } catch { return { ok: false, code: 'failed' }; }
}

/** Without a slug each listing carries only its current version; one listing by slug carries its history. */
export function readMyCommunityListings(
  destination: StorePublishDestination,
  { slug, includeGallery, signal }: Readonly<{ slug?: string | null; includeGallery?: boolean; signal?: AbortSignal }> = {},
) {
  return readFromPublisherIndex(destination, COMMUNITY_INDEX_ACTION_IDS_V1.mine,
    slug == null ? {} : { slug, ...(includeGallery ? { gallery: '1' } : {}) },
    CommunityIndexMineV1Schema, signal);
}

export async function readCommunityIndexPublisherPreview(destination: StorePublishDestination, slug: string | undefined, signal: AbortSignal) {
  const result = await readFromPublisherIndex(destination, COMMUNITY_INDEX_ACTION_IDS_V1.publisherPreview,
    slug ? { slug } : {}, CommunityIndexPublisherPreviewV1Schema, signal);
  if (result.ok && ('listing' in result.value) !== (slug !== undefined)) return { ok: false, code: 'failed' } as const;
  return result;
}

export function readFollowedCommunityListings(destination: StorePublishDestination, signal?: AbortSignal) {
  return readFromPublisherIndex(destination, COMMUNITY_INDEX_ACTION_IDS_V1.following, {}, CommunityIndexFollowingV1Schema, signal);
}

export function recordCommunityIndexUse(destination: StorePublishDestination, slug: string, signal?: AbortSignal) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.use, { slug }, CommunityIndexAdoptionReceiptV1Schema, signal);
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
  return async (request, signal) => {
    let issued = false;
    try {
      return await directory.withCommunityIndexPublisherCredential(signal, async (token, transport) => {
        const fetchAtEndpoint = createServerFetchAtEndpoint({
          endpointUrl: target.endpoint,
          ...homeTransportFields(transport),
          serverId: target.serverIdentityId,
          credentials: null,
          isCurrent: custody.isCurrent,
        });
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
        return response.ok ? { ok: true, value: payload }
          : classifyHomeDomainHttpFailure(response.status, payload, undefined, response.headers.get('x-request-id'));
      });
    } catch (error) {
      if (error instanceof AccountDirectoryRequestError) {
        return classifyHomeDomainHttpFailure(error.status, { error: error.code }, AccountDirectoryErrorCodeV1Schema);
      }
      if (error instanceof HomeClientCertificateTransportError) {
        return { ok: false, failure: { kind: 'unreachable', code: error.code, retryable: error.retryable } };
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
  return result.ok
    ? createAnswerReadSchema(homeDomainActionOutputSchemaV1(actionId)).parse(result.value)
    : homeDomainActionFailureFromDomainFailure(actionId, result.failure);
}

/** Every publisher read and write enters through the Action front door with the destination's own linked identity. */
async function executePublisherAction<T>(
  destination: StorePublishDestination,
  actionId: CommunityIndexActionId,
  input: Readonly<Record<string, unknown>>,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<T>> {
  const routing = await readStorePublisherActionRouting(destination);
  if (!routing) {
    return { ok: false, code: 'action', failure: { ok: false, errorCode: 'account_service_sign_in_required', error: 'account_service_sign_in_required' } };
  }
  return executeCommunityIndexAction(destination.scope, actionId, { ...input, ...routing }, schema, signal);
}

export async function readStorePublisherActionRouting(
  destination: StorePublishDestination,
): Promise<Readonly<{ destination?: CommunityIndexPublisherDestinationV1 }> | null> {
  if (destination.kind === 'home') return {};
  const { kind, endpoint, serverIdentityId } = destination;
  const accountId = await readPublisherSubject(captureAccountDirectoryCredentialCustody({ endpoint, serverIdentityId }));
  return accountId ? { destination: { kind, endpoint, serverIdentityId, accountId: destination.publisherSubject ?? accountId } } : null;
}

export function publishCommunityListingToDestination(
  destination: StorePublishDestination,
  input: CommunityIndexPublishInputV1,
  signal?: AbortSignal,
) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.publish, input,
    CommunityIndexPublishReceiptV1Schema, signal);
}

export function publishCommunityListingVersionToDestination(
  destination: StorePublishDestination,
  slug: string,
  input: CommunityIndexRepublishInputV1,
  signal?: AbortSignal,
) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.publishVersion, { ...input, slug },
    CommunityIndexRepublishReceiptV1Schema, signal);
}

export function updateCommunityListingMetadata(
  destination: StorePublishDestination, slug: string, patch: CommunityIndexMetadataPatchV1, signal?: AbortSignal,
) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.updateMetadata, { ...patch, slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function withdrawCommunityListing(destination: StorePublishDestination, slug: string, signal?: AbortSignal) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function appealCommunityListing(destination: StorePublishDestination, slug: string, details: string, signal?: AbortSignal) {
  return executePublisherAction(destination, COMMUNITY_INDEX_ACTION_IDS_V1.appeal, { slug, details },
    CommunityIndexReportReceiptV1Schema, signal);
}

async function submitPublicCommunityIndexReport(
  target: Extract<CommunityIndexReportTarget, { kind: 'public' }>,
  slug: string,
  input: z.input<typeof CommunityIndexPresentUserReportInputV1Schema>,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<z.output<typeof CommunityIndexReportReceiptV1Schema>>> {
  try {
    const report = communityIndexPublicReportRequestV1(target.catalogUrl, slug, input);
    const url = new URL(report.url);
    const request = createServerFetchAtEndpoint({ endpointUrl: url.origin, credentials: null });
    const response = await request(url.pathname, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(report.body),
      credentials: 'omit',
      ...(signal ? { signal } : {}),
    }, { includeAuth: false, retry: 'none' });
    if (!response.ok) return projectPublisherFailure(response.status, await response.json().catch(() => undefined))
      ?? { ok: false, code: 'failed' };
    const receipt = createAnswerReadSchema(CommunityIndexReportReceiptV1Schema).safeParse(await response.json());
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

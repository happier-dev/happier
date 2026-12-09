import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ArtifactQuotaExceededV1Schema,
  type ArtifactQuotaExceededV1,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  COMMUNITY_INDEX_HTTP_PATH_V1,
  CommunityIndexActionErrorV1Schema,
  CommunityIndexListingUpdateReceiptV1Schema,
  CommunityIndexMineV1Schema,
  CommunityIndexReportReceiptV1Schema,
  CommunityIndexPublishReceiptV1Schema,
  type CommunityIndexPresentUserReportInputV1Schema,
  type CommunityIndexMetadataPatchV1,
  type CommunityIndexPublishInputV1,
  type CommunityIndexVersionInputV1,
} from '@happier-dev/protocol/registries';
import { z } from 'zod/mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

/** The Community Index's own refusals, passed through unchanged; `failed` is a transport or unknown answer. */
export type CommunityIndexPublisherFailure =
  | Readonly<{
      ok: false;
      code:
        | 'slug_taken'
        | 'version_exists'
        | 'byline_changed'
        | 'invalid_payload'
        | 'listing_unavailable'
        | 'not_found'
        | 'community_index_not_found'
        | 'too_large'
        | 'failed';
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

export async function readMyCommunityListings(
  scope: ServerAccountScope,
  signal?: AbortSignal,
): Promise<CommunityIndexPublisherResult<z.output<typeof CommunityIndexMineV1Schema>>> {
  const transport = await captureActionAccountTransport(scope, signal);
  try {
    const response = await transport.request(`${COMMUNITY_INDEX_HTTP_PATH_V1}/mine`, { method: 'GET', signal });
    if (!response.ok) return projectPublisherFailure(response.status, await response.json().catch(() => undefined))
      ?? { ok: false, code: 'failed' };
    const parsed = CommunityIndexMineV1Schema.safeParse(await response.json());
    return parsed.success
      ? { ok: true, value: parsed.data }
      : { ok: false, code: 'failed' };
  } finally {
    transport.dispose();
  }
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

/** Publishes the bytes the person confirmed; Home validates the prepared payload. */
export function publishCommunityListing(scope: ServerAccountScope, input: CommunityIndexPublishInputV1, signal?: AbortSignal) {
  return executeCommunityIndexAction(scope, COMMUNITY_INDEX_ACTION_IDS_V1.publish, input, CommunityIndexPublishReceiptV1Schema, signal);
}

/** Publishes a new immutable version to an existing listing from the same source item. */
export function publishCommunityListingVersion(
  scope: ServerAccountScope,
  slug: string,
  input: CommunityIndexVersionInputV1,
  signal?: AbortSignal,
) {
  return executeCommunityIndexAction(
    scope,
    COMMUNITY_INDEX_ACTION_IDS_V1.publishVersion,
    { ...input, slug },
    CommunityIndexPublishReceiptV1Schema,
    signal,
  );
}

export function updateCommunityListingMetadata(
  scope: ServerAccountScope, slug: string, patch: CommunityIndexMetadataPatchV1, signal?: AbortSignal,
) {
  return executeCommunityIndexAction(scope, COMMUNITY_INDEX_ACTION_IDS_V1.updateMetadata, { ...patch, slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function withdrawCommunityListing(scope: ServerAccountScope, slug: string, signal?: AbortSignal) {
  return executeCommunityIndexAction(scope, COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug },
    CommunityIndexListingUpdateReceiptV1Schema, signal);
}

export function appealCommunityListing(scope: ServerAccountScope, slug: string, details: string, signal?: AbortSignal) {
  return executeCommunityIndexAction(scope, COMMUNITY_INDEX_ACTION_IDS_V1.appeal, { slug, details },
    CommunityIndexReportReceiptV1Schema, signal);
}

export function reportCommunityListing(scope: ServerAccountScope, slug: string,
  input: z.input<typeof CommunityIndexPresentUserReportInputV1Schema>, signal?: AbortSignal,
) {
  return executeCommunityIndexAction(scope, COMMUNITY_INDEX_ACTION_IDS_V1.report, { ...input, slug },
    CommunityIndexReportReceiptV1Schema, signal);
}

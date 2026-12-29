import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { CommunityIndexReportsV1Schema, CommunityIndexReportedListingV1Schema } from '@happier-dev/protocol/registries';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HomeGovernanceAcknowledgedOutcome } from './homeGovernanceOperations';
import {
  executeHomeGovernanceAction,
  queryHomeGovernanceAction,
  type HomeGovernanceQueryOutcome,
} from './homeGovernanceActionExecution';

export type CommunityIndexReportsV1 = ReturnType<
  typeof CommunityIndexReportsV1Schema.parse
>;
export type CommunityIndexReportV1 = CommunityIndexReportsV1['reports'][number];
export type CommunityIndexReportedListingV1 = ReturnType<typeof CommunityIndexReportedListingV1Schema.parse>;

/**
 * The Home's Community Index moderation, as its operators reach it: the open queue and its
 * decisions. Each is the canonical Action, run by the one exact-Home executor, so admission,
 * approval, authorization and the audit record stay with the Action and the Home; the Home's typed
 * refusal comes back unchanged for the page to explain.
 */
export function listCommunityIndexReports(
  params: Readonly<{
    scope: ServerAccountScope;
    signal?: AbortSignal;
  }>,
): Promise<HomeGovernanceQueryOutcome<CommunityIndexReportsV1>> {
  return queryHomeGovernanceAction({
    scope: params.scope,
    ...(params.signal ? { signal: params.signal } : {}),
    actionId: COMMUNITY_INDEX_ACTION_IDS_V1.reports,
    input: {},
    parse: (value) => CommunityIndexReportsV1Schema.safeParse(value),
  });
}

export async function readCommunityIndexReportedListing(params: Readonly<{
  scope: ServerAccountScope;
  reportId: string;
  compareVersion?: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
}>): Promise<HomeGovernanceQueryOutcome<CommunityIndexReportedListingV1>> {
  const outcome = await queryHomeGovernanceAction({
    scope: params.scope,
    signal: params.signal,
    isCurrent: params.isCurrent,
    actionId: COMMUNITY_INDEX_ACTION_IDS_V1.reports,
    input: { reportId: params.reportId, ...(params.compareVersion ? { compareVersion: params.compareVersion } : {}) },
    parse: (value) => {
      const result = CommunityIndexReportsV1Schema.safeParse(value);
      return result.success ? { success: true, data: result.data.listing } : result;
    },
  });
  if (outcome.kind === 'failed') return outcome;
  // Older Homes answer the same Action with just the report queue.
  if (!outcome.value) return { kind: 'failed', failure: { kind: 'unsupported', code: null, retryable: false } };
  return { kind: 'succeeded', value: outcome.value };
}

export type CommunityIndexModerationDecision =
  | Readonly<{
      operation: 'restrict' | 'restore' | 'purge' | 'verificationGrant' | 'verificationRevoke';
      slug: string;
      reason: string;
      version?: string;
    }>
  | Readonly<{ operation: 'dismiss'; reportId: string; reason: string }>;

/** Runs a listing or report decision with the reason the Home audits. */
export async function moderateCommunityIndex(
  params: Readonly<{
    scope: ServerAccountScope;
    decision: CommunityIndexModerationDecision;
    approval?: 'surface_confirmed';
  }>,
): Promise<HomeGovernanceAcknowledgedOutcome> {
  const { decision } = params;
  const outcome = await executeHomeGovernanceAction({
    scope: params.scope,
    ...(params.approval ? { approval: params.approval } : {}),
    ...(decision.operation === 'dismiss'
      ? {
          actionId: COMMUNITY_INDEX_ACTION_IDS_V1.dismiss,
          input: { reportId: decision.reportId, reason: decision.reason },
        }
      : {
          actionId: COMMUNITY_INDEX_ACTION_IDS_V1[decision.operation],
          input: { slug: decision.slug, reason: decision.reason,
            ...(decision.operation === 'purge' && decision.version ? { version: decision.version } : {}) },
        }),
  });
  if (outcome.kind === 'completed') return { kind: 'succeeded' };
  return outcome;
}

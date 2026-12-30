import { describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import { deriveAdmittedDetachedReviewIdV1, deriveAdmittedReviewWorkflowRunIdV1 } from '../../reviews/reviewStart.js';
import { REVIEW_START_ACTION_ID_V1 } from '../actionIds.js';
import { ExternalActionExecutionAuthorizationV1Schema } from '../externalActionApi.js';
import { readHostRootInputCredentialActionV1 } from './hostRootInputCredentialAction.js';
import type { ActionExecutorContext } from './types.js';

describe('Review Workflow root input purpose', () => {
  it.each(['plain', 'e2ee'] as const)('uses the admitted start only for its own Review round (%s)', accountEncryptionMode => {
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [REVIEW_START_ACTION_ID_V1] } };
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'root', binding: {
        serverIdentityId: 'home', accountId: 'requester', principalId: 'principal', credentialId: 'pat', grant,
        accountEncryptionMode, custodianAccountId: 'requester', machineId: 'machine', installationId: 'installation',
        actionId: REVIEW_START_ACTION_ID_V1, requestId: 'start', requestEnvelopeDigest: 'A'.repeat(43),
        target: { kind: 'machine', machineId: 'machine' },
      },
    });
    const reviewId = deriveAdmittedDetachedReviewIdV1(externalActionExecutionAuthorization.binding);
    const reviewRound = { reviewId, roundOrdinal: 1 };
    const actionCaller = {
      kind: 'workflowRun' as const, runId: deriveAdmittedReviewWorkflowRunIdV1(reviewId),
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
        externalActionExecutionAuthorization },
    };
    const context: ActionExecutorContext = { actionCaller, externalActionExecutionAuthorization };
    const read = (actionId: string, input: unknown, caller = actionCaller) =>
      readHostRootInputCredentialActionV1(actionId, input, { ...context, actionCaller: caller }, false);

    expect(read('review.prepare_round', { reviewRound })).toBe(REVIEW_START_ACTION_ID_V1);
    expect(read('review.settle_round', { reviewRound })).toBe(REVIEW_START_ACTION_ID_V1);
    expect(read('review.get', { reviewId })).toBe(REVIEW_START_ACTION_ID_V1);
    expect(read('review.prepare_round', { reviewRound: { ...reviewRound, roundOrdinal: 2 } })).toBeNull();
    expect(read('review.prepare_round', { reviewRound: { ...reviewRound, reviewId: 'another-review' } })).toBeNull();
    expect(read('review.prepare_round', { reviewRound }, { ...actionCaller, runId: 'another-workflow' })).toBeNull();
    expect(read('review.apply', { reviewRound })).toBeNull();
  });
});

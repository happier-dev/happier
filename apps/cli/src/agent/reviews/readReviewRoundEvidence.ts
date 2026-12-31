import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { withReviewComparisonPlacementV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { readReviewRoundEvidenceV1 } from '@happier-dev/protocol/reviews/readReviewRoundEvidenceV1';
import type { ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

export function readCliReviewRoundEvidence(address: ReviewRoundEvidenceAddressV1, requester: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  execute: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  context: ActionExecutorContext;
}>) {
  const { credentials, serverHttpBaseUrl, execute, context } = requester;
  const accountId = readAccountIdFromToken(credentials.token);
  const expected = context.externalActionExecutionAuthorization?.binding.accountId
    ?? context.externalActionCredential?.accountId ?? context.runtimeAccountId ?? context.expectedAccountId;
  return readReviewRoundEvidenceV1(address, {
    signal: context.signal,
    get: (id, input) => !accountId || (expected && expected !== accountId)
      ? Promise.resolve({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' })
      : execute(id, input, { ...context, expectedAccountId: accountId }),
    open: artifact => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCredentialedAccountArtifactStore(credentials, {
      serverIdentityId: context.serverIdentityId,
    }).openAdmittedContent(artifact, context.signal)),
    capture: (id, input, target) => execute(id, input, withReviewComparisonPlacementV1(
      { ...context, expectedAccountId: accountId ?? undefined, defaultSessionId: input.sessionId, externalActionTarget: target }, input, target)),
  });
}

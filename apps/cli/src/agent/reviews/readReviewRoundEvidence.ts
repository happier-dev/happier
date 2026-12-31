import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { withReviewComparisonPlacementV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { readReviewRoundEvidenceV1 } from '@happier-dev/protocol/reviews/readReviewRoundEvidenceV1';
import type { ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

/** The caller names whose work this is. Work that names nobody, or another person than these credentials, reads nothing. */
export function readCliReviewRoundEvidence(address: ReviewRoundEvidenceAddressV1, requester: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  execute: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  context: ActionExecutorContext;
}>) {
  const { credentials, serverHttpBaseUrl, execute } = requester;
  // A call that came over RPC offers no Review reads. Its receiver reads here itself, for the person named below.
  const context: ActionExecutorContext = requester.context.surface === 'rpc' ? { ...requester.context, surface: 'agent' } : requester.context;
  const accountId = readAccountIdFromToken(credentials.token);
  const named = context.externalActionExecutionAuthorization?.binding.accountId
    ?? context.externalActionCredential?.accountId ?? context.runtimeAccountId ?? context.expectedAccountId;
  const refusal: ActionExecuteResult | null = !accountId || named !== accountId
    ? { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' }
    : readAccountChangeRefusalV1({ ...context, runtimeAccountId: accountId });
  return readReviewRoundEvidenceV1(address, {
    signal: context.signal,
    get: (id, input) => refusal ? Promise.resolve(refusal)
      : execute(id, input, { ...context, expectedAccountId: accountId ?? undefined }),
    open: artifact => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCredentialedAccountArtifactStore(credentials, {
      serverIdentityId: context.serverIdentityId,
    }).openAdmittedContent(artifact, context.signal)),
    capture: (id, input, target) => execute(id, input, withReviewComparisonPlacementV1(
      { ...context, expectedAccountId: accountId ?? undefined, defaultSessionId: input.sessionId, externalActionTarget: target }, input, target)),
  });
}

import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestStatus';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { InvalidateSync } from '@/utils/sessions/sync';

/**
 * The connection ended while a computer was carrying out a sent decision. The computer finishes without this app, so
 * its own record says how it ended. Null when the record shows no sign that the decision arrived, or the wait is over.
 */
export async function observeSentApprovalDecision(input: Readonly<{
  artifactId: string;
  lifetime: ServerAccountScopeLifetime;
  signal?: AbortSignal;
  readRequest(): Promise<ApprovalRequest | null>;
}>): Promise<ApprovalRequest | null> {
  const { artifactId, lifetime, signal } = input;
  if (!lifetime.isCurrent() || signal?.aborted) return null;
  return await new Promise(resolve => {
    const finish = (request: ApprovalRequest | null) => {
      read.stop();
      unsubscribe();
      retirement.dispose();
      signal?.removeEventListener('abort', stop);
      resolve(request);
    };
    const stop = () => finish(null);
    // A failed read is not an answer: this queue reads again, and so does the next change or reconnect.
    const read = new InvalidateSync(async () => {
      const request = await input.readRequest();
      if (request?.status !== 'executing') finish(request && isApprovalRequestV2TerminalStatus(request.status) ? request : null);
    });
    const unsubscribe = subscribeHomeAccountChange(event => {
      if (areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)
        && (event.entityIds === undefined || event.entityIds.includes(artifactId))) read.invalidate();
    }, { reconnect: 'refresh' });
    const retirement = lifetime.onRetire(stop);
    signal?.addEventListener('abort', stop, { once: true });
    read.invalidate();
  });
}

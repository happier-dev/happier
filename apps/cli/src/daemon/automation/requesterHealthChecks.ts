import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { resolveOfflineReconnectionBackoffDelayMs } from '@/api/offline/serverConnectionErrors';
import type { StoredCredentials } from '@/persistence';

const PassResultSchema = z.object({ nextEligibleAt: z.nullable(z.int()) });

/** One changed deployment of a watched Environment, or its newest one where the change is unknown. */
export type WatchedDeploymentChange = Readonly<{ environmentId: string; deploymentId?: string }>;
type AccountSchedule = { revisions: string; scopeIds: readonly string[]; running: boolean; again: boolean; changed: boolean; failures: number;
  deployments: readonly WatchedDeploymentChange[]; cancelTimer?: () => void };

const mergeDeployments = (current: readonly WatchedDeploymentChange[], added: readonly WatchedDeploymentChange[]) => [...current,
  ...added.filter(change => !current.some(known => known.environmentId === change.environmentId && known.deploymentId === change.deploymentId))];

/**
 * When another person's saved checks on this Machine are due. The installed Account's own checks run in
 * the plugin's background observer; Home lists a check only for its owner, so each pass here is one
 * Action signed with that owner's kept sign-in. The Action decides what is due and returns the next time.
 * A check that starts after a deploy has no due time: a changed deployment starts its pass.
 */
export function createRequesterHealthCheckSchedule(input: Readonly<{
  machineId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  acquire(scopeId: string, accountId: string): Promise<Readonly<{ credentials: StoredCredentials; release(): Promise<void> }> | null>;
  /** Ends this person's last results: their checks changed or ended, or nothing can run them any more. */
  withdraw(accountId: string): void;
  onError(error: unknown, accountId: string): void;
}>) {
  const accounts = new Map<string, AccountSchedule>();
  const cancellation = new AbortController();

  const runPass = async (accountId: string, scopeIds: readonly string[], deployments: readonly WatchedDeploymentChange[]): Promise<number | null> => {
    // One pass covers every check of this person, so any check whose sign-in is still kept can sign it.
    let requester: Awaited<ReturnType<typeof input.acquire>> = null;
    for (const scopeId of scopeIds) {
      requester = await input.acquire(scopeId, accountId);
      if (requester) break;
    }
    // The person withdrew full Machine access or their sign-in ended. Their next change or reconnect asks again.
    if (!requester) {
      input.withdraw(accountId);
      return null;
    }
    try {
      const { dispatchOriginalAccountAction } = await import('@/api/externalActionExecutionAuthorization');
      const result = await dispatchOriginalAccountAction({ actionId: ACTION_INVOKE_ACTION_ID_V1,
        input: { action: SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1, input: deployments.length ? { deployments } : {} },
        target: { kind: 'machine', machineId: input.machineId }, credentials: requester.credentials, requestId: randomUUID(),
        serverIdentityId: input.serverIdentityId, serverHttpBaseUrl: input.serverHttpBaseUrl,
        signal: cancellation.signal, authority: 'account_automation',
        invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'account_automation' } });
      if (!result.ok) throw createActionExecuteFailureError(result);
      return PassResultSchema.parse(result.result).nextEligibleAt;
    } finally { await requester.release().catch(error => input.onError(error, accountId)); }
  };

  const run = async (accountId: string, schedule: AccountSchedule): Promise<void> => {
    if (schedule.running) { schedule.again = true; return; }
    schedule.cancelTimer?.();
    schedule.cancelTimer = undefined;
    schedule.running = true;
    const deployments = schedule.deployments;
    schedule.deployments = [];
    let next: number | null;
    try {
      next = await runPass(accountId, schedule.scopeIds, deployments);
      schedule.failures = 0;
    } catch (error) {
      if (cancellation.signal.aborted) return;
      input.onError(error, accountId);
      schedule.deployments = mergeDeployments(deployments, schedule.deployments);
      next = Date.now() + resolveOfflineReconnectionBackoffDelayMs(++schedule.failures);
    } finally { schedule.running = false; }
    if (cancellation.signal.aborted) return;
    // The checks changed or ended while this pass ran; what it published belongs to the earlier ones.
    if (schedule.changed || accounts.get(accountId) !== schedule) input.withdraw(accountId);
    schedule.changed = false;
    if (accounts.get(accountId) !== schedule) return;
    if (schedule.again) {
      schedule.again = false;
      void run(accountId, schedule);
    } else if (next !== null) {
      schedule.cancelTimer = armDeadlineTimer(next, () => { void run(accountId, schedule); }, { unref: true });
    }
  };

  return {
    /** The exact published checks of one Account after its custody was read from Home; none ends its schedule. */
    update(accountId: string, watched: ReadonlyMap<string, number>, deployments: readonly WatchedDeploymentChange[] = []): void {
      if (cancellation.signal.aborted) return;
      const current = accounts.get(accountId);
      const scopeIds = [...watched.keys()];
      if (!scopeIds.length) {
        if (!current) return;
        current.cancelTimer?.();
        accounts.delete(accountId);
        input.withdraw(accountId);
        return;
      }
      const revisions = JSON.stringify([...watched].sort(([left], [right]) => left < right ? -1 : 1));
      const schedule = current ?? { revisions: '', scopeIds, running: false, again: false, changed: false, failures: 0, deployments: [] };
      accounts.set(accountId, schedule);
      const changed = schedule.revisions !== revisions;
      if (current && changed) input.withdraw(accountId);
      if (changed && schedule.running) schedule.changed = true;
      schedule.revisions = revisions;
      schedule.scopeIds = scopeIds;
      // A waiting schedule already knows its next time. A parked one asks again on every later read.
      schedule.deployments = mergeDeployments(schedule.deployments, deployments);
      if (changed || deployments.length || !schedule.running && !schedule.cancelTimer) void run(accountId, schedule);
    },
    dispose(): void {
      cancellation.abort();
      for (const [accountId, schedule] of accounts) {
        schedule.cancelTimer?.();
        input.withdraw(accountId);
      }
      accounts.clear();
    },
  };
}

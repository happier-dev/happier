import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { AutomationV3RunMutationResponseSchema, type AutomationV3RunListItem } from '@happier-dev/protocol/automations/automationApiV3';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';

import type { MetricCheckIdentity } from './monitoringMetricChecks';

type CheckNowRun = Pick<AutomationV3RunListItem, 'id' | 'state' | 'errorCode' | 'finishedAt'>;

export type MonitoringCheckNowResult =
    | Readonly<{ kind: 'accepted'; run: CheckNowRun }>
    | Readonly<{ kind: 'refused'; error: WorkflowActionError }>;

export type HostedCheckNowSigner =
    | Readonly<{ kind: 'available' }>
    | Readonly<{ kind: 'unavailable'; errorCode: 'broker_signer_unavailable' | 'target_unavailable' }>;

export async function readHostedCheckNowSigner(
    accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal,
): Promise<HostedCheckNowSigner> {
    signal?.throwIfAborted();
    if (!accountLifetime.isCurrent()) return { kind: 'unavailable', errorCode: 'target_unavailable' };
    const [{ captureLazyActionAccountContext, withActionAccountRequestSignal }, { bindUiBrokerAccount }, { withInstalledBrokerJobSigningSeed }]
        = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'),
            import('@/sync/ops/connectedAccounts/connectedAccountBroker'),
            import('@/sync/ops/actions/actionAccountAutomationArming'),
        ]);
    const { scope } = accountLifetime;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        return await withActionAccountRequestSignal<HostedCheckNowSigner>(account, signal, async ownedSignal => {
            const binding = bindUiBrokerAccount(account, ownedSignal);
            if (binding.kind !== 'bound') return { kind: 'unavailable', errorCode: 'target_unavailable' };
            const canSign = await withInstalledBrokerJobSigningSeed(await binding.broker.authority(), false, async () => true);
            return canSign ? { kind: 'available' } : { kind: 'unavailable', errorCode: 'broker_signer_unavailable' };
        });
    } catch (error) {
        if (error instanceof WorkflowActionError && error.rawCode === 'broker_signer_unavailable') {
            return { kind: 'unavailable', errorCode: error.rawCode };
        }
        throw error;
    } finally {
        account.dispose();
    }
}

export async function checkMonitoringMetricNow(
    check: MetricCheckIdentity, accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal,
): Promise<MonitoringCheckNowResult> {
    try {
        const { run } = await callWorkflowAction({
            actionId: 'workflow.trigger.run_now',
            input: { automationId: check.automationId, checkTriggerId: check.triggerId },
            parseResult: value => AutomationV3RunMutationResponseSchema.parse(value),
            accountLifetime,
            signal,
        });
        return { kind: 'accepted', run: projectCheckNowRun(run) };
    } catch (error) {
        if (error instanceof WorkflowActionError) return { kind: 'refused', error };
        throw error;
    }
}

/** Read the admitted look on its Run wake, including an outcome before any reading could be kept. */
export async function readMonitoringCheckNowRun(
    check: MetricCheckIdentity, runId: string, accountLifetime: ServerAccountScopeLifetime,
): Promise<CheckNowRun> {
    const { sync } = await import('@/sync/sync');
    const { detail } = await sync.getAutomationRunDetailInspection(check.automationId, runId, { accountLifetime, eventOnly: true });
    return projectCheckNowRun(detail);
}

/** The computer took the look and could not finish it; `code` is its own reason. */
export class MonitoringLookFailed extends Error {
    constructor(readonly code: string | null) {
        super(code ?? 'monitoring_look_failed');
        this.name = 'MonitoringLookFailed';
    }
}

/** Presses Check now and waits for that look to end. Its reading arrives in the check's history on the same wake. */
export async function lookAtMonitoringMetricNow(check: MetricCheckIdentity, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const pressed = await checkMonitoringMetricNow(check, accountLifetime);
    if (pressed.kind === 'refused') throw pressed.error;
    const run = await endOfCheckNowRun(check, pressed.run, accountLifetime);
    if (run.state !== 'succeeded') throw new MonitoringLookFailed(run.errorCode);
}

function endOfCheckNowRun(check: MetricCheckIdentity, pressed: CheckNowRun, lifetime: ServerAccountScopeLifetime): Promise<CheckNowRun> {
    if (isTerminalAutomationRunStateV3(pressed.state)) return Promise.resolve(pressed);
    return new Promise((resolve, reject) => {
        let reading = false;
        let changed = false;
        const read = async () => {
            changed = true;
            if (reading) return;
            reading = true;
            try {
                while (changed) {
                    changed = false;
                    const run = await readMonitoringCheckNowRun(check, pressed.id, lifetime);
                    if (!isTerminalAutomationRunStateV3(run.state)) continue;
                    end();
                    resolve(run);
                    return;
                }
            } catch (error) {
                end();
                reject(error);
            } finally {
                reading = false;
            }
        };
        const release = subscribeVisibleWorkflowRunListInvalidation({
            lifetime,
            retainDemand: false,
            isVisibleWindowLoaded: () => true,
            invalidate: ({ summaryTargets }) => {
                if (summaryTargets === undefined || summaryTargets.some(target => target.automationId === check.automationId)) void read();
            },
        });
        const retirement = lifetime.onRetire(() => { end(); reject(new MonitoringLookFailed(null)); });
        function end() {
            release();
            retirement.dispose();
        }
        // It may have ended before anybody listened.
        void read();
    });
}

function projectCheckNowRun({ id, state, errorCode, finishedAt }: CheckNowRun): CheckNowRun {
    return { id, state, errorCode, finishedAt };
}

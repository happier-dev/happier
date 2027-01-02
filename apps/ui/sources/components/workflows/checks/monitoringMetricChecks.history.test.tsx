import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY } from '@happier-dev/protocol/automations/automationApiV3';
import { createWorkflowAutomationDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);

const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useMonitoringMetricCheckHistory } = await import('./monitoringMetricChecks');

const { lookAtMonitoringMetricNow } = await import('./monitoringCheckNow');

const path = '/v3/automations/runs/workflow-storage';
let serverId: string;
let previousApplied = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
    previousApplied = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Monitoring Home', serverUrl: 'https://monitoring-home.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
});

afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
});

describe('Monitoring check history', () => {
    it.each([2, 20])('reads %s visible checks together and refreshes the Check whose Run changed', async count => {
        const rows = Array.from({ length: count }, (_, index) => {
            const id = String(index).padStart(2, '0');
            return { key: `check-${id}`, automationId: `automation-${id}`, triggerId: `trigger-${id}` };
        });
        let afterWake = false;
        home.answer(serverId, path, { select: input => {
            const requested = afterWake ? rows.slice(0, 1) : rows;
            expect(input).toEqual({ operation: 'readings', triggerIds: requested.map(row => row.triggerId) });
            return { body: { readingsByTriggerId: Object.fromEntries(requested.map((row, index) => [row.triggerId, index === 1 ? [
                { runId: 'home-last', reading: { at: 30, outcome: 'crossed' } },
                { runId: 'home-second', reading: { at: 20, outcome: 'good' } },
                { runId: 'home-first', reading: { at: 10, outcome: 'good' } },
            ] : [
                ...(afterWake ? [{ runId: `failed-${row.key}`, reading: { at: 20, outcome: 'failed', reason: 'source_unavailable' } }] : []),
                { runId: `good-${row.key}`, reading: { at: 10, outcome: 'good', value: 7, limits: [9] } },
            ]])) } };
        } });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const hook = await renderHook(() => useMonitoringMetricCheckHistory(account.accountLifetime, rows, true));
            await waitForHomeGovernance(() => expect(hook.getCurrent().size).toBe(count));
            expect(hook.getCurrent().get(rows[0]!.key)).toEqual([
                { runId: `good-${rows[0]!.key}`, at: 10, value: { kind: 'available', value: 7 }, state: 'fine', limits: [9] },
            ]);
            expect(hook.getCurrent().get(rows[1]!.key)).toEqual([
                { runId: 'home-first', at: 10, value: { kind: 'unavailable' }, state: 'fine' },
                { runId: 'home-second', at: 20, value: { kind: 'unavailable' }, state: 'fine' },
                { runId: 'home-last', at: 30, value: { kind: 'unavailable' }, state: 'crossed' },
            ]);
            expect(home.requestsFor(path)).toHaveLength(1);
            const otherReadings = hook.getCurrent().get(rows[1]!.key);
            afterWake = true;
            const failedRunId = `failed-${rows[0]!.key}`;
            const changeKey = `workflow-run:${failedRunId}`;
            await act(async () => publishHomeAccountChange(serverId, [changeKey], {
                workflowRunChanges: new Map([[changeKey, {
                    summary: { sourceArtifactId: null, automationId: rows[0]!.automationId },
                    attentionChanged: true,
                    previousCursor: null,
                }]]),
            }));
            await waitForHomeGovernance(() => expect(hook.getCurrent().get(rows[0]!.key)).toHaveLength(2));
            expect(hook.getCurrent().get(rows[0]!.key)?.[1]).toEqual({
                runId: failedRunId, at: 20, value: { kind: 'unavailable' }, state: 'source_not_reachable', reason: 'source_unavailable',
            });
            expect(home.requestsFor(path)).toHaveLength(2);
            expect(hook.getCurrent().get(rows[1]!.key)).toBe(otherReadings);
            await hook.unmount();
        } finally { account.dispose(); }
    });

    it('waits for a look that was asked for until its Run ends, and passes on the computer’s own reason', async () => {
        const check = { automationId: 'automation-1', triggerId: '11111111-1111-4111-8111-111111111111' };
        const run = createAutomationRunFixture({ id: '33333333-3333-4333-8333-333333333333', automationId: check.automationId });
        home.answer(serverId, `/v3/automations/${check.automationId}`, { body: createWorkflowAutomationDetailFixture({ id: check.automationId, revision: 1, triggerId: check.triggerId }) });
        const detailPath = `/v3/automations/${check.automationId}/runs/${run.id}`;
        const detailRequest = `${detailPath}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`;
        home.answer(serverId, `POST /v3/automations/${check.automationId}/run-now`, { select: input => {
            expect(input).toEqual({ checkTriggerId: check.triggerId });
            return { body: { run } };
        } });
        let ended = {};
        home.answer(serverId, detailPath, { select: () => ({ body: { ...run, ...ended, triggerEvidenceEnvelope: null, executionInputEnvelope: null,
            resultEnvelope: null, legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null,
            executionNativeSidechainId: null, events: [] } }) });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            let outcome: unknown = 'looking';
            const look = lookAtMonitoringMetricNow(check, account.accountLifetime).then(() => { outcome = 'read'; }, error => { outcome = error; });
            await waitForHomeGovernance(() => expect([outcome, home.requestsFor(detailRequest).length]).toEqual(['looking', 1]));
            ended = { state: 'failed', finishedAt: 2, errorCode: 'machine_offline' };
            const changeKey = `workflow-run:${run.id}`;
            await act(async () => publishHomeAccountChange(serverId, [changeKey], { workflowRunChanges: new Map([[changeKey, {
                summary: { sourceArtifactId: null, automationId: check.automationId }, attentionChanged: false, previousCursor: null,
            }]]) }));
            await look;
            expect(outcome).toMatchObject({ code: 'machine_offline' });
            expect(home.requestsFor(detailRequest)).toHaveLength(2);
        } finally { account.dispose(); }
    });
});

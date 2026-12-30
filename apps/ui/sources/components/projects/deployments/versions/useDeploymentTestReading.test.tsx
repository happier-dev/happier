import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { describe, expect, it, vi } from 'vitest';

import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import type { DeploymentReadResultV1, DeploymentReadTransportV1 } from '@happier-dev/deployments';
import type { DeploymentTestReading } from './testReading';

import { useDeploymentTestReadingResource } from './useDeploymentTestReading';

import { useDeploymentTestReadingsResource } from './useDeploymentTestReadings';

const demand = { mounted: true, visible: true, focused: true };
const startedAt = Date.UTC(2026, 11, 29);
const operand: VersionComparisonInputV1 = {
    testId: 'test', round: 1, allocationRevision: 2,
    enrollmentStartsAt: startedAt, enrollmentEndsAt: startedAt + 1, evidenceEndsAt: startedAt + 2,
    state: 'running', mode: 'concurrent', versions: [{ version: 'a', share: 1000, needed: 400 }, { version: 'b', share: 9000, needed: 3600 }],
    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 1, step: { event: 'purchase' } },
    furtherGoals: [], limits: [], gaps: [],
};
const result: VersionComparisonResultV1 = {
    testId: operand.testId, round: operand.round, allocationRevision: operand.allocationRevision, readAt: operand.evidenceEndsAt,
    case: 'one-winner', keepVersion: 'b', qualifyingVersions: ['b'], gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [],
};
const measures: DeploymentTestReading['measures'] = { goal: { title: 'Saved purchase goal', kind: 'rate' } };

describe('deployment test reading', () => {
    it('reopens the saved answer after the billing month without querying Insights', async () => {
        const read = vi.fn();
        const saved = { state: 'settled', choice: { kind: 'ask' }, comparison: result, measures } as const;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 0, 3));
        try {
            const reopened = await renderHook(() => useDeploymentTestReadingResource(null, 'prod', saved, { status: 'off' }, read, demand));
            expect(reopened.getCurrent().status).toBe('ready');
            expect(reopened.getCurrent().reading?.comparison).toBe(result);
            expect(reopened.getCurrent().reading?.measures).toBe(measures);
            expect(read).not.toHaveBeenCalled();
            await reopened.unmount();
        } finally {
            clock.mockRestore();
        }
    });

    it('reads each visible live round once and uses the stored answer for the settled row', async () => {
        const controller = createDeploymentReadControllerV1({
            scope: { serverId: 'server', accountId: 'account', projectSourceId: 'project' },
            transport: { listEnvironments: vi.fn(), readEnvironment: vi.fn(), listHistory: vi.fn(), readReceipt: vi.fn() },
        });
        const another = { ...operand, testId: 'another', evidenceEndsAt: operand.evidenceEndsAt + 1 };
        const visible = [
            ['first', { state: 'live', comparison: operand, measures }],
            ['second', { state: 'live', comparison: another, measures }],
            ['closed', { state: 'settled', choice: { kind: 'ask' }, comparison: result, measures }],
        ] as const;
        const read = vi.fn(async (input: VersionComparisonInputV1) => ({ ok: true as const, value: { ...result, testId: input.testId, readAt: input.evidenceEndsAt } }));
        const mounted = await renderHook(() => useDeploymentTestReadingsResource(controller, 'prod', visible, { status: 'ready', key: 'hosted' }, read, demand));
        try {
            await act(async () => {});
            expect(read.mock.calls.map(([input]) => input.testId)).toEqual(['test', 'another']);
            expect(mounted.getCurrent().first?.comparison.readAt).toBe(operand.evidenceEndsAt);
            expect(mounted.getCurrent().second?.comparison.readAt).toBe(another.evidenceEndsAt);
            expect(mounted.getCurrent().closed?.comparison).toBe(result);
        } finally {
            await mounted.unmount();
        }
    });

    it('keeps the previous answer while the same admitted round reloads', async () => {
        const controller = createDeploymentReadControllerV1({
            scope: { serverId: 'server', accountId: 'account', projectSourceId: 'project' },
            transport: {
                listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
                readEnvironment: vi.fn<DeploymentReadTransportV1['readEnvironment']>(),
                listHistory: vi.fn<DeploymentReadTransportV1['listHistory']>(),
                readReceipt: vi.fn<DeploymentReadTransportV1['readReceipt']>(),
            },
        });
        const saved = { state: 'live', comparison: operand, measures } as const;
        type Response = DeploymentReadResultV1<VersionComparisonResultV1>;
        let complete!: (answer: Response) => void;
        const read = vi.fn<() => Promise<Response>>()
            .mockResolvedValueOnce({ ok: true, value: result })
            .mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
        const mounted = await renderHook(() => useDeploymentTestReadingResource(controller, 'prod', saved, { status: 'ready', key: 'hosted' }, read, demand));
        try {
            await act(async () => {});
            expect(mounted.getCurrent().reading?.comparison).toBe(result);
            let retry!: Promise<void>;
            await act(async () => { retry = mounted.getCurrent().retry(); });
            expect(mounted.getCurrent().status).toBe('loading');
            expect(mounted.getCurrent().reading?.comparison).toBe(result);
            const next = { ...result, readAt: result.readAt + 1 };
            await act(async () => {
                complete({ ok: true, value: next });
                await retry;
            });
            expect(mounted.getCurrent().reading?.comparison).toEqual(next);
            expect(read).toHaveBeenLastCalledWith(operand, expect.any(AbortSignal));
        } finally {
            await mounted.unmount();
        }
    });
});

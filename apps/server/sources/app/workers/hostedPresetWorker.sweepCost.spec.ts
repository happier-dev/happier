import { describe, expect, it } from 'vitest';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'c'.repeat(32)}`;

describe('hostedPresetWorker machine-wake batching cost contract (N09)', () => {
    it('batches multiple woken machineIds into one lifecycle page query instead of M serial queries', async () => {
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-sweep-cost-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const scans: string[] = [];
        const errors: unknown[] = [];
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError: error => { errors.push(error); },
        });
        const stopObserving = observeSqliteRequests({
            before: ({ model, action, args }) => {
                if (model === 'ManagedMachine' && action === 'findMany') {
                    scans.push(JSON.stringify(args));
                }
            },
        });
        try {
            await worker.settled();
            scans.length = 0;

            // Queue 3 distinct machine wake hints in the same tick before drain runs.
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-1' });
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-2' });
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-3' });
            await worker.settled();

            expect(errors).toEqual([]);
            // BEFORE: 3 serial runHostedLifecycleSweep calls -> 3 ManagedMachine.findMany queries.
            // AFTER: 1 batched runHostedLifecycleSweep call -> 1 ManagedMachine.findMany with { in: [...] }.
            expect(scans).toHaveLength(1);
            expect(scans[0]).toContain('m-1');
            expect(scans[0]).toContain('m-2');
            expect(scans[0]).toContain('m-3');
        } finally {
            stopObserving();
            await worker.stop();
            await harness.close();
        }
    });
});

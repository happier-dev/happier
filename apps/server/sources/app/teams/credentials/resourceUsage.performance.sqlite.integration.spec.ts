import { afterAll, beforeAll, describe } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { defineResourceUsagePerformanceContract } from './resourceUsage.performance.testkit';

describe('Team usage page cost (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'teamperf-usage-' });
    }, 120_000);
    afterAll(async () => {
        await harness?.close();
    });
    defineResourceUsagePerformanceContract({ provider: 'sqlite' });
});

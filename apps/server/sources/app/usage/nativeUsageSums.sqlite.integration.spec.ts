import { afterAll, beforeAll } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { finishUsageCountDiscovery } from './counted/usageCount.testkit';
import { registerNativeUsageSumTests } from './nativeUsageSums.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-sums-', initAuth: false });
    await finishUsageCountDiscovery();
}, 120_000);
afterAll(async () => { await harness.close(); });

registerNativeUsageSumTests();

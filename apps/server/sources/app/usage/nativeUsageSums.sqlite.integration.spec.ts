import { afterAll, beforeAll } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerNativeUsageSumTests } from './nativeUsageSums.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-sums-', initAuth: false });
}, 120_000);
afterAll(async () => { await harness.close(); });

registerNativeUsageSumTests();

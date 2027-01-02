import { afterAll, beforeAll, it, vi } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { assertAllowedActionsReadContract } from './allowedActionsRead.contract';

let harness: LightSqliteHarness;
beforeAll(async () => {
    vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
    harness = await createLightSqliteHarness({ tempDirPrefix: 'allowed-actions-', initAuth: true, initEncrypt: false, initFiles: false });
}, 180_000);
afterAll(async () => {
    vi.unstubAllEnvs();
    await harness?.close();
});

it('reads the merged page from admitted Sessions and measures the long Session', async () => {
    await assertAllowedActionsReadContract('sqlite');
}, 60_000);

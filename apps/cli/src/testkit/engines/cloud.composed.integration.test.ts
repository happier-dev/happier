import { afterAll, beforeAll } from 'vitest';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { cloudEngines } from './cloud';
import { describeCloudEngine } from './engineContract';
import type { CloudHome } from './host';

let home: CloudHome;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 120_000);
afterAll(async () => { await home?.close(); });

for (const engine of cloudEngines) describeCloudEngine(engine, () => home);

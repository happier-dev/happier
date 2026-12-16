import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { prepareSessionLifecyclePoolSelections } from './automationSessionLifecycleAdmission';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'session-lifecycle-pool-cost-',
    });
}, 180_000);

afterAll(async () => await harness?.close());

it('finds lifecycle pool candidates without selecting Session content blobs', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const session = await db.session.create({
        data: {
            accountId: account.id,
            tag: 'lifecycle-pool-cost',
            metadata: JSON.stringify({ pad: 'm'.repeat(4096) }),
            agentState: JSON.stringify({ pad: 'a'.repeat(4096) }),
            encryptionMode: 'plain',
        },
        select: { id: true },
    });

    let sessionReads = 0;
    let rowsWithContent = 0;
    const stop = observeSqliteRequests({ after: ({ model, action }, row) => {
        if (model !== 'Session' || action !== 'findUnique' || !row || typeof row !== 'object') return;
        sessionReads++;
        if ('metadata' in row || 'agentState' in row || 'metadataBytes' in row || 'agentStateBytes' in row) {
            rowsWithContent++;
        }
    } });
    try {
        const selections = await prepareSessionLifecyclePoolSelections({
            sessionId: session.id,
            event: 'sessionArchived',
            transport: { readMachinePresence: async () => ({ state: 'known', machineIds: new Set<string>() }) },
        });

        expect(selections.size).toBe(0);
        expect(sessionReads).toBe(1);
        expect(rowsWithContent).toBe(0);
    } finally { stop(); }
});

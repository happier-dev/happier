import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { bugReportDiagnosticsRoutes } from './bugReportDiagnosticsRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'diagnostics-' });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it('admits a newline-listed diagnostics reader only while the Account is active', async () => {
    const first = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    vi.stubEnv('HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED', '1');
    vi.stubEnv('HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE', 'owner');
    vi.stubEnv('HAPPIER_SERVER_OWNER_USER_IDS', `${first.id}\n${reader.id}`);
    try {
        await withAuthenticatedTestApp(bugReportDiagnosticsRoutes, async (app) => {
            const readStatus = (accountId: string) => app.inject({
                method: 'GET',
                url: '/v1/diagnostics/bug-report-snapshot?scope=status',
                headers: { 'x-test-user-id': accountId },
            });
            expect((await readStatus(reader.id)).statusCode).toBe(204);
            expect((await readStatus(outsider.id)).statusCode).toBe(403);
            await db.account.update({ where: { id: reader.id }, data: { status: 'suspended' } });
            expect((await readStatus(reader.id)).statusCode).toBe(403);
        });
    } finally {
        vi.unstubAllEnvs();
    }
});

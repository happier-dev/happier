import { ChangesResponseSchema, readAccountSettingsVersionChangeV1 } from '@happier-dev/protocol/changes';
import { expect } from 'vitest';

import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';

export async function assertAccountSelfChangeCatchUp(accountId: string, countPublicationStatements?: () => number) {
    await withAuthenticatedTestApp(app => {
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        changesRoutes(app);
    }, async app => {
        const legacyHeaders = { 'x-test-user-id': accountId };
        const headers = { ...legacyHeaders, ...currentAccountStoredContentCompatibilityHeaders };
        const read = async (after: number, readerHeaders: Readonly<Record<string, string>> = headers) => {
            const response = await app.inject({ method: 'GET', url: `/v2/changes?after=${after}`, headers: readerHeaders });
            expect(response.statusCode, response.body).toBe(200);
            const page = ChangesResponseSchema.parse(response.json());
            expect(page.changes).toEqual([{ kind: 'account', entityId: 'self', cursor: page.nextCursor,
                changedAt: expect.any(Number), hint: expect.anything() }]);
            return { cursor: page.nextCursor, change: page.changes[0]! };
        };
        const save = async (expectedVersion: number, preferredLanguage: string) => {
            const before = countPublicationStatements?.();
            const response = await app.inject({ method: 'POST', url: '/v2/account/settings', headers,
                payload: { expectedVersion, expectedProfileTransferRevision: 'absent',
                    content: { t: 'plain', v: { preferredLanguage } } } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ success: true, version: expectedVersion + 1 });
            return before === undefined ? undefined : countPublicationStatements!() - before;
        };
        const pureInsert = await save(1, 'en');
        const { cursor: beforeEdit, change: pure } = await read(0);
        expect(readAccountSettingsVersionChangeV1(pure)).toBe(2);

        const pureOverwrite = await save(2, 'de');
        const { cursor: beforeName, change: pureAgain } = await read(beforeEdit);
        expect(readAccountSettingsVersionChangeV1(pureAgain)).toBe(3);
        if (countPublicationStatements) expect([pureInsert, pureOverwrite]).toEqual([1, 1]);

        const name = await app.inject({ method: 'POST', url: '/v1/account/profile', headers, payload: { name: 'Updated Name' } });
        expect(name.statusCode, name.body).toBe(200);
        const { cursor: nameCursor, change: nameChange } = await read(beforeName);
        expect(readAccountSettingsVersionChangeV1(nameChange)).toBeNull();

        await save(3, 'fr');
        const { cursor: firstSettingsCursor } = await read(nameCursor);
        await save(4, 'ja');
        const behind = await read(beforeName);
        const caughtUp = await read(nameCursor);
        expect(caughtUp.cursor).toBe(behind.cursor);
        expect(readAccountSettingsVersionChangeV1(behind.change)).toBeNull();
        expect(behind.change.hint).toEqual({ accountChanged: true, settingsVersion: 5 });
        expect(readAccountSettingsVersionChangeV1(caughtUp.change)).toBe(5);
        expect(readAccountSettingsVersionChangeV1((await read(firstSettingsCursor)).change)).toBe(5);
        const legacy = await read(beforeName, legacyHeaders);
        expect(legacy.change.hint).toEqual(behind.change.hint);
        const profile = await app.inject({ method: 'GET', url: '/v1/account/profile', headers });
        expect(profile.statusCode, profile.body).toBe(200);
        expect(profile.json()).toMatchObject({ name: 'Updated Name' });
    });
}

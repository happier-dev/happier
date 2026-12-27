import { afterAll, beforeAll, expect, it } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue, QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol';

import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerSavedSecretResourceRoutes } from '../../account/registerSavedSecretResourceRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from './registerQualifiedConnectedAccountCredentialRoutesV4';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'connected-account-saved-key-',
        env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        initEncrypt: true,
    });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('retains the owner’s key reference and refuses the same selection for its Team recipient', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Build Team' } });
    await db.teamMembership.createMany({ data: [
        { accountId: owner.id, teamId: team.id, role: 'owner' },
        { accountId: recipient.id, teamId: team.id, role: 'member' },
    ] });
    const resourceId = 'c3a3016f-c866-410e-b7ef-5f64aff9c701';
    const name = 'Build key';
    expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
        accountId: owner.id, resourceId, displayName: name, kind: 'apiKey', encryptionMode: 'plain',
        storedContent: { t: 'plain', v: { v: 1, name, kind: 'apiKey', value: 'synthetic-key' } },
        teamGrants: [team.id],
    }))).toMatchObject({ ok: true });

    const app = createAuthenticatedTestApp();
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    registerSavedSecretResourceRoutes(app);
    const headers = (id: string) => ({ 'x-test-user-id': id });
    const reference = formatSharedSavedSecretRefV1(resourceId);
    const path = '/v4/connect/qualified/credential';
    const ref = { service: { pluginId: 'example.connected-accounts', localId: 'api' }, accountId: 'build' };
    const payload = {
        ref, authenticationModeId: 'api-key', expectedCredentialRevision: null, metadata: { scopes: [] },
        content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: reference } } },
        savedSecretResourceIds: [resourceId],
        savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
    };
    try {
        const catalog = await app.inject({
            method: 'GET', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.list'], headers: headers(recipient.id),
        });
        expect(catalog.statusCode).toBe(200);
        expect(catalog.json().resources).toMatchObject([{
            ref: reference, relationship: 'recipient', ownerAccountId: owner.id,
            accessSources: [{ kind: 'team', teamId: team.id }], capabilities: { use: true }, revision: 1,
        }]);
        const write = (id: string) => app.inject({ method: 'POST', url: path, headers: headers(id), payload });
        const query = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref));
        const read = (id: string) => app.inject({ method: 'GET', url: `${path}?ref=${query}`, headers: headers(id) });
        expect((await write(owner.id)).statusCode).toBe(200);
        expect((await read(owner.id)).json()).toMatchObject({ content: payload.content });
        const refused = await write(recipient.id);
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toEqual({ error: 'connect_credential_saved_secret_reference_invalid' });
        expect((await read(recipient.id)).statusCode).toBe(404);
    } finally {
        await app.close();
    }
});

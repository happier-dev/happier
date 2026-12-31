import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { admitApiTokenGuestStart } from '@/app/api/socket/apiTokenGuestStart';
import { auth } from '@/app/auth/auth';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

it('gives a bearer-only guest a recovery path and checks each unique Saved Secret once', async () => {
    const home = await createLightSqliteHarness({
        initAuth: true, initEncrypt: true, tempDirPrefix: 'api-token-guest-credential-',
        env: { HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' },
    });
    let valueReads = 0;
    const stopObserving = observeSqliteRequests({ before: request => {
        if (request.model === 'SavedSecretResource' && selectsField(request, 'storedContent')) valueReads++;
    } });
    try {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { token } = await auth.createApiToken({ accountId, tokenId: randomUUID(),
            label: plainPrivateLabel('Guest start'), grant: API_TOKEN_FULL_GRANT_V1 });
        const principal = (await auth.verifyTokenForRoute(token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Expected an authenticated API token');

        const resourceId = randomUUID();
        const value = 'fixture-start-secret';
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: accountId, displayName: 'Start credential',
            kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'plain',
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: { t: 'plain', v: { v: 1, name: 'Start credential', kind: 'token', value } },
            }),
        } });
        const reference = (revision: number) => ({ ref: formatSharedSavedSecretRefV1(resourceId), revision });
        const attempt = (revision: number, includeAlias = false) => admitApiTokenGuestStart({
            principal, machineId: 'other-persons-machine', requestId: randomUUID(),
            actionInput: {
                directory: { kind: 'path', path: '/work' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                secretReferenceOverlay: { v: 1, bindings: {
                    SERVICE_TOKEN: reference(revision), ...(includeAlias ? { SERVICE_TOKEN_ALIAS: reference(revision) } : {}),
                } },
            },
        });
        expect(await attempt(2)).toMatchObject({ ok: false, errorCode: 'invalid_parameters', effectAttempted: false });
        const refusal = await attempt(1);
        expect(JSON.stringify(refusal)).not.toContain(value);
        expect.soft(refusal).toMatchObject({
            ok: false, errorCode: 'broker_operation_unavailable', effectAttempted: false, error: expect.stringContaining('Happier app'),
        });
        expect(valueReads).toBe(0);

        home.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: 'http://home.example.test' });
        const single = await attempt(1);
        expect(single).toMatchObject({ ok: true, choices: { startSavedSecrets: [{ resourceId, resourceRevision: 1 }] } });
        expect(valueReads).toBe(1);
        expect(await attempt(1, true)).toEqual(single);
        expect(valueReads).toBe(2);
    } finally {
        stopObserving();
        await home.close();
    }
});

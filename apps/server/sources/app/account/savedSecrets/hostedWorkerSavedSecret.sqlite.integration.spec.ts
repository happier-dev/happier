import { randomUUID } from "node:crypto";
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { auth } from '@/app/auth/auth';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { createSavedSecretWriteRecipient, SAVED_SECRET_FIXTURE_DATA_KEY } from '@/testkit/savedSecretWriteRecipient';
import tweetnacl from 'tweetnacl';
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { decodeSensitiveContentFromAtRestStorage, encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import {
    SavedSecretResourceStoredContentV1Schema,
    type HostedWorkerSecretConsentV1,
} from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { SharedHostedCredentialListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { z } from 'zod';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import * as logModule from "@/utils/logging/log";

import {
    mintManagedMachineSecretUseInTx,
    mintPluginWebhookSecretUseInTx,
    mintGrowthWorkerSecretUseInTx,
    mintHeldRunSecretUseInTx,
    type AdmittedSecretUse,
} from "./admittedSecretUse";
import { allowHostedArmedWorkflowResourcesInTx, createSavedSecretResourceInTx, listHostedCredentialResourcesInTx, migrateSavedSecretResourcesForAccountModeInTx, readOwnedHomeCloudCredentialSelectionInTx, readOwnedHomeCloudEmailCredentialInTx, readHostedWorkerSavedSecretInTx, readHostedWorkerMaterialInTx, readOwnedHostedCredentialPinInTx } from "./savedSecretResourceService";
import { acquireHostedSocialCredential } from '@/app/growth/hostedSocialCredential';
import { deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';

function encodePlainV1(
    resourceId: string,
    name: string,
    value: string,
    options?: Readonly<{ hostedWorkerConsents?: readonly HostedWorkerSecretConsentV1[]; allowHostedWorkerUse?: boolean }>,
): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 1,
                name,
                kind: "token",
                value,
                ...(options?.hostedWorkerConsents ? { hostedWorkerConsents: [...options.hostedWorkerConsents] } : {}),
                ...(options?.allowHostedWorkerUse !== undefined ? { allowHostedWorkerUse: options.allowHostedWorkerUse } : {}),
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

function encodePlainV2External(resourceId: string, name: string): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 2,
                name,
                kind: "token",
                source: {
                    kind: "external",
                    contribution: { pluginId: "dev.happier.onepassword", localId: "vault" },
                    account: "acc-1",
                    reference: "op://vault/item/token",
                },
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

describe("readHostedWorkerSavedSecretInTx + domain-minted AdmittedSecretUse", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-hosted-worker-secret-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 300_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('denies guarded Automation arming and Terms writes by a Machine while allowing ordinary edits through', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
        const signInId = (await auth.verifyToken(machineToken))?.signIn?.id;
        if (!signInId) throw new Error('Missing Machine sign-in');
        await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId, metadata: '{}' } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerAutomationV3Routes(app);
        try {
            const automationId = randomUUID();
            const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/v3/automations/${automationId}`,
                headers: { authorization: `Bearer ${machineToken}` }, payload: { expectedTemplateVersion: 1, ...payload } });
            const ordinary = await patch({ name: 'Ordinary edit' });
            expect(ordinary.statusCode, ordinary.body).toBe(404);
            expect(ordinary.json()).toEqual({ error: 'automation_not_found' });

            const refusedArm = await patch({ restrictedArmingGrant: { v: 1, homeId: 'srv_home', automationId, templateVersion: 1,
                armingGrantId: randomUUID(), recipientBindingDigest: 'A'.repeat(43), resources: [], sealedContent: 'fixture' } });
            expect.soft(refusedArm.statusCode, refusedArm.body).toBe(403);
            expect.soft(refusedArm.json()).toEqual({ error: 'present_user_required' });

            const refusedTerms = await app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`,
                headers: { authorization: `Bearer ${machineToken}` }, payload: {
                    expectedTemplateVersion: 1, name: 'Terms edit', description: null, enabled: false,
                    assignments: [], triggers: [], removedTriggers: [], termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                } });
            expect.soft(refusedTerms.statusCode, refusedTerms.body).toBe(403);
            expect.soft(refusedTerms.json()).toEqual({ error: 'present_user_required' });
        } finally {
            await app.close();
        }
    });

    it('refuses Account API credentials in hosted Automation arm resources', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const secret = encodeBase64(new Uint8Array(32).fill(7), 'base64url');
        const bearer = `hap_v1_${randomUUID()}_${secret}`;
        const wrapped = formatAccountApiTokenCredentialV1({ bearer, wrappingSecret: secret,
            serverIdentityId: 'srv_home', accountId: owner.id, contentPublicKey: encodeBase64(new Uint8Array(32).fill(9)) });
        for (const [value, allowed] of [['provider-token-fixture', true], [bearer, false], [wrapped, false]] as const) {
            const id = randomUUID();
            await db.savedSecretResource.create({ data: { id, ownerAccountId: owner.id, displayName: 'Arm token',
                kind: 'token', encryptionMode: 'plain', storedContent: encodePlainV1(id, 'Arm token', value, {
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }],
                }) } });
            expect.soft(await inReadSnapshot(tx => allowHostedArmedWorkflowResourcesInTx(tx, [{
                kind: 'savedSecret', ownerAccountId: owner.id, resourceId: id, resourceRevision: 1,
            }]))).toBe(allowed);
        }
    });

    it('pins exactly one owned standalone hosted credential without revealing its value', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'e2ee' } });
        const outsider = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
        const id = randomUUID();
        const otherEligibleId = randomUUID();
        const encryptedId = randomUUID();
        const externalId = randomUUID();
        const missingConsentId = randomUUID();
        const value = 'postgres://reader:password@db.example/app';
        const purpose = 'data_view_query';
        const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account-1' };
        const displayName = 'Database login';
        const eligible = (resourceId: string) => encodePlainV1(resourceId, displayName, value, {
            hostedWorkerConsents: [{ service: 'always_on', purpose }],
        });
        await db.savedSecretResource.createMany({ data: [
            { id, revision: 3, encryptionMode: 'plain', storedContent: eligible(id) },
            { id: otherEligibleId, revision: 1, encryptionMode: 'plain', storedContent: eligible(otherEligibleId) },
            { id: encryptedId, revision: 1, encryptionMode: 'e2ee',
                storedContent: JSON.stringify({ v: 1, storage: 'json_v1', content: { t: 'encrypted', c: 'AAAA' } }) },
            { id: externalId, revision: 1, encryptionMode: 'plain', storedContent: encodePlainV2External(externalId, displayName) },
            { id: missingConsentId, revision: 1, encryptionMode: 'plain',
                storedContent: encodePlainV1(missingConsentId, displayName, value, {
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
                }) },
        ].map(row => ({ ...row, ownerAccountId: owner.id, displayName, kind: 'token' })) });
        await db.savedSecretAccountGrant.create({ data: { resourceId: id, accountId: outsider.id, createdByAccountId: owner.id } });

        const tokenOptions = { kind: 'account', authority: 'present_user' } as const;
        const ownerToken = await createAccountTokenForTests(owner.id, tokenOptions);
        const outsiderToken = await createAccountTokenForTests(outsider.id, tokenOptions);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerSavedSecretResourceRoutes(app);
        const route = homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST');
        const request = (token: string, selection: { resourceId?: string; ref?: typeof ref }) => app.inject({
            method: 'POST', url: route, headers: { authorization: `Bearer ${token}` }, payload: { purpose, ...selection },
        });
        try {
            const control = await request(ownerToken, { ref });
            expect(control.statusCode, control.body).toBe(200);
            expect(control.json().resources).toEqual(expect.arrayContaining([
                { resourceId: id, revision: 3, displayName, source: 'standalone' },
                { resourceId: otherEligibleId, revision: 1, displayName, source: 'standalone' },
            ]));

            const exact = await request(ownerToken, { resourceId: id });
            expect(exact.statusCode, exact.body).toBe(200);
            const pin = { resourceId: id, revision: 3, displayName, source: 'standalone' };
            expect(exact.json()).toEqual({ resources: [pin] });

            // The route's read-only SQLite connection owns its own instrumentation.
            // Capture the exact reader's statements on the client the assertion supplies.
            const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
            const queries: string[] = [];
            onDbClientQuery(client, event => queries.push(event.query));
            try {
                expect(await readOwnedHostedCredentialPinInTx(client, { requesterAccountId: owner.id, resourceId: id, purpose }))
                    .toEqual({ ok: true, value: pin });
                const reads = queries.filter(query => /^\s*SELECT\b/i.test(query));
                expect(reads).toHaveLength(1);
                expect(reads[0]).toMatch(/\bWHERE\b.*["`]id["`]\s*=.*["`]ownerAccountId["`]\s*=/is);
            } finally {
                await client.$disconnect();
            }

            const missing = await request(ownerToken, { resourceId: randomUUID() });
            const foreign = await request(outsiderToken, { resourceId: id });
            for (const response of [missing, foreign]) {
                expect.soft(response.statusCode).toBe(404);
                expect.soft(response.json()).toEqual({ error: 'resource_not_found' });
                expect.soft(readHomeDomainActionErrorV1(response.json())?.code).toBe('resource_not_found');
            }
            for (const [resourceId, statusCode, error] of [
                [encryptedId, 400, 'secret_requires_home_managed_storage'],
                [externalId, 400, 'external_secret_unsupported'],
                [missingConsentId, 403, 'hosted_worker_use_not_allowed'],
            ] as const) {
                const response = await request(ownerToken, { resourceId });
                expect.soft(response.statusCode).toBe(statusCode);
                expect.soft(response.json()).toEqual({ error });
                expect.soft(readHomeDomainActionErrorV1(response.json())?.code).toBe(error);
            }
            for (const selection of [{}, { resourceId: id, ref }]) {
                const response = await request(ownerToken, selection);
                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({ error: 'invalid-params' });
            }
        } finally {
            await app.close();
        }
    });

    it('uses a key this Home keeps already as it is for the owner\'s own due Run only', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'e2ee' } });
        const colleague = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'e2ee' } });
        const [keyId, vaultId, linkedId] = [randomUUID(), randomUUID(), randomUUID()];
        const value = 'fixture-provider-key', displayName = 'Provider key';
        await db.savedSecretResource.createMany({ data: [
            { id: keyId, storedContent: encodePlainV1(keyId, displayName, value, { hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] }) },
            { id: vaultId, storedContent: encodePlainV2External(vaultId, displayName) },
            { id: linkedId, storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', linkedId, 'v1'],
                content: { t: 'plain', v: { v: 3, name: displayName, kind: 'token', hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
                    source: { kind: 'qualified-connected-account', ref: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' } } } },
                contentSchema: SavedSecretResourceStoredContentV1Schema }) },
        ].map(row => ({ ...row, revision: 1, ownerAccountId: owner.id, displayName, kind: 'token', encryptionMode: 'plain' })) });
        await db.savedSecretAccountGrant.create({ data: { resourceId: keyId, accountId: colleague.id, createdByAccountId: owner.id } });
        const readColumn = async () => (await db.savedSecretResource.findUniqueOrThrow({ where: { id: keyId } })).storedContent;
        const before = await readColumn();
        const pin = (resourceId: string, accountId: string, purpose: 'cloud_session' | 'api_deploy' | 'telegram_automation_result' = 'cloud_session') =>
            inTx(tx => readOwnedHostedCredentialPinInTx(tx, { requesterAccountId: accountId, resourceId, purpose }));
        const readForRun = (resourceId: string, accountId: string) => inTx(tx => readHostedWorkerMaterialInTx(tx, mintHeldRunSecretUseInTx(tx, {
            grant: { accountId, runId: randomUUID(), managedId: randomUUID() }, selection: { resourceId, revision: 1 } })));

        // The App asks this before it saves a trigger, so it has no question for such a key.
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerSavedSecretResourceRoutes(app);
        try {
            const asked = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
                headers: { authorization: `Bearer ${await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' })}` },
                payload: { purpose: 'cloud_session', resourceId: keyId } });
            expect([asked.statusCode, asked.json()]).toEqual([200, { resources: [{ resourceId: keyId, revision: 1, displayName, source: 'standalone' }] }]);
        } finally {
            await app.close();
        }
        expect(await readForRun(keyId, owner.id)).toMatchObject({ ok: true, value: { resourceId: keyId, secretValue: value } });

        // Somebody it is shared with may use it, but their Run doesn't take it from here.
        expect(await pin(keyId, colleague.id)).toEqual({ ok: false, error: 'resource_not_found' });
        expect(await readForRun(keyId, colleague.id)).toEqual({ ok: false, error: 'resource_not_found' });
        // A key kept in a vault or linked to a sign-in isn't one of these.
        for (const resourceId of [vaultId, linkedId]) {
            expect(await pin(resourceId, owner.id)).toMatchObject({ ok: false });
            expect(await readForRun(resourceId, owner.id)).toMatchObject({ ok: false });
        }
        // Nothing else of the Home gets more or less than before.
        expect(await pin(keyId, owner.id, 'telegram_automation_result')).toEqual({ ok: false, error: 'hosted_worker_use_not_allowed' });
        expect(await pin(keyId, owner.id, 'api_deploy')).toMatchObject({ ok: true });
        expect(await readColumn()).toBe(before);
    });

    it('refuses to create a Home-readable deployment key on Cloud even with assent', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = `cloud-secret-${randomUUID().slice(0, 8)}`;
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
        try {
            const create = (termsAcceptance?: { version: '2026-12-06' }) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
                headers: { 'x-test-user-id': owner.id },
                payload: { resourceId, displayName: 'Cloud token', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Cloud token', kind: 'token', value: 'secret',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
                    ...(termsAcceptance ? { termsAcceptance } : {}) },
            });
            for (const terms of [undefined, { version: '2026-12-06' }] as const) {
                const response = await create(terms);
                expect([response.statusCode, response.json()]).toEqual([503, { error: 'broker_operation_unavailable', details: { reason: 'saved_secret_requires_encryption' } }]);
            }
            expect(await db.savedSecretResource.count({ where: { id: resourceId } })).toBe(0);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: owner.id } })).toBe(0);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each([
        { accountMode: 'plain', purpose: 'channel_status_notice', admitted: true },
        { accountMode: 'e2ee', purpose: 'api_deploy', admitted: true },
        { accountMode: 'e2ee', purpose: 'channel_status_notice', admitted: false },
    ] as const)('decides a Home-readable $purpose token by the persisted $accountMode Account mode (admitted: $admitted)', async ({ accountMode, purpose, admitted }) => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: accountMode }, select: { id: true } });
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const resourceId = randomUUID();
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerSavedSecretResourceRoutes(app);
        try {
            const response = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
                headers: { authorization: `Bearer ${token}` },
                payload: { resourceId, displayName: 'Telegram bot token', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Telegram bot token', kind: 'token', value: 'fixture-token',
                        hostedWorkerConsents: [{ service: 'always_on', purpose }] } } },
            });
            expect(response.statusCode, response.body).toBe(admitted ? 200 : 409);
            if (!admitted) expect(response.json()).toEqual({ error: 'account_mode_mismatch' });
            expect(await db.savedSecretResource.count({ where: { id: resourceId } })).toBe(admitted ? 1 : 0);
        } finally {
            await app.close();
        }
    });

    it('refuses a Home-readable write at the Saved Secret owner on Cloud', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = `cloud-service-secret-${randomUUID().slice(0, 8)}`;
        const input = { accountId: owner.id, resourceId, displayName: 'Cloud token', kind: 'token' as const,
            encryptionMode: 'plain' as const, storedContent: SavedSecretResourceStoredContentV1Schema.parse({
                t: 'plain', v: { v: 1, name: 'Cloud token', kind: 'token', value: 'secret',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] },
            }), env: { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' } };
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, input))).toEqual({ ok: false, error: 'broker_operation_unavailable', details: { reason: 'saved_secret_requires_encryption' } });
        expect(await db.savedSecretResource.count({ where: { id: resourceId } })).toBe(0);
    });

    it('refuses to update a retained Home-readable deployment key on Cloud even with assent', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = `cloud-update-secret-${randomUUID().slice(0, 8)}`;
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Cloud token', kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodePlainV1(resourceId, 'Cloud token', 'secret') } });
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
        try {
            const update = (termsAcceptance?: { version: '2026-12-06' }) => app.inject({ method: 'POST',
                url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'),
                headers: { 'x-test-user-id': owner.id },
                payload: { resourceId, expectedRevision: 1, displayName: 'Cloud token', kind: 'token',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Cloud token', kind: 'token', value: 'secret',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }] } },
                    ...(termsAcceptance ? { termsAcceptance } : {}) } });
            for (const terms of [undefined, { version: '2026-12-06' }] as const) {
                const response = await update(terms);
                expect([response.statusCode, response.json()]).toEqual([503, { error: 'broker_operation_unavailable', details: { reason: 'saved_secret_requires_encryption' } }]);
            }
            expect((await db.savedSecretResource.findUniqueOrThrow({ where: { id: resourceId } })).revision).toBe(1);
        } finally { vi.unstubAllEnvs(); await app.close(); }
    });

    it('serves an explicitly consented Home-managed Social grant for an E2EE Account and refuses expiry', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'e2ee' }, select: { id: true } });
        const resourceId = `social-standalone-${randomUUID().slice(0, 8)}`;
        const grant = JSON.stringify({ token: 'social-token', identity: { id: 'provider-account-1', handle: 'person',
            displayName: 'Person', profileUrl: 'https://x.example/person' }, scopes: ['tweet.write'], expiresAtMs: Date.now() + 60_000 });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social standalone', kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodePlainV1(resourceId, 'Social standalone', grant, {
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }],
            }),
        } });
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        const choices = async (accountId: string) => {
            const response = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
                headers: { 'x-test-user-id': owner.id }, payload: { purpose: 'growth_x_publish',
                    ref: { service: { pluginId: 'happier.social', localId: 'x' }, accountId } },
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json<unknown>();
        };
        const input = { requesterAccountId: owner.id, resourceId,
            purpose: 'growth_x_publish' as const, jobId: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
            expectedTeamId: null, expectedAccountRef: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account-1' } };
        try {
            expect(await choices('provider-account-1')).toEqual({ resources: [{ resourceId, revision: 1, displayName: 'Social standalone', source: 'standalone' }] });
            expect(await choices('another-account')).toEqual({ resources: [] });
            expect(await acquireHostedSocialCredential(input)).toEqual({ ok: true, value: { grant } });
            expect(await acquireHostedSocialCredential({ ...input, expectedAccountRef: { ...input.expectedAccountRef, accountId: 'another-account' } }))
                .toEqual({ ok: false, error: 'cloud_credential_missing' });
            await db.savedSecretResource.update({ where: { id: resourceId }, data: { revision: 2,
                storedContent: encodePlainV1(resourceId, 'Social standalone', JSON.stringify({ ...JSON.parse(grant), expiresAtMs: Date.now() - 1 }), {
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }],
                }),
            } });
            expect(await acquireHostedSocialCredential(input)).toEqual({ ok: false, error: 'reauth_required' });
            expect(await choices('provider-account-1')).toEqual({ resources: [] });
        } finally {
            await app.close();
        }
    });

    it('refreshes one expired Plain Qualified Social credential through the canonical lease and staged CAS', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = `social-refresh-${randomUUID().slice(0, 8)}`;
        const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account-1' };
        const oldValues = { token: 'old-token', refreshToken: 'refresh-token', oauthClientId: 'client', oauthClientSecret: 'secret',
            providerId: 'provider-account-1', handle: 'person', displayName: 'Person', profileUrl: 'https://x.example/person',
            scopes: 'tweet.write', expiresAtMs: '1' };
        const created = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
            expectedCredentialRevision: null, authenticationModeId: 'oauth', content: { t: 'plain', v: { v: 1, values: oldValues } },
            metadata: { scopes: ['tweet.write'], providerIdentity: { accountId: ref.accountId } },
        });
        expect(created.status).toBe('written');
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social OAuth', kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'plain',
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 3, name: 'Social OAuth', kind: 'token',
                    source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }],
                } }, contentSchema: SavedSecretResourceStoredContentV1Schema }),
        } });
        const fetchProvider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
            expect(String(url)).toBe('https://api.x.com/2/oauth2/token');
            return new Response(JSON.stringify({ access_token: 'new-token', refresh_token: 'new-refresh-token', expires_in: 3600,
                scope: 'tweet.write' }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        try {
            const input = { requesterAccountId: owner.id, resourceId,
                purpose: 'growth_x_publish' as const, jobId: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
                expectedTeamId: null, expectedAccountRef: ref };
            const first = await acquireHostedSocialCredential(input);
            expect(first.ok).toBe(true);
            expect(await acquireHostedSocialCredential({ ...input, jobId: randomUUID(), expectedAccountRef: { ...ref, accountId: 'another-account' } }))
                .toEqual({ ok: false, error: 'cloud_credential_missing' });
            expect(first).toMatchObject({ ok: true, value: { grant: expect.stringContaining('new-token') } });
            expect(fetchProvider).toHaveBeenCalledTimes(1);
            const second = await acquireHostedSocialCredential({ ...input, jobId: randomUUID() });
            expect(second).toMatchObject({ ok: true, value: { grant: expect.stringContaining('new-token') } });
            expect(fetchProvider).toHaveBeenCalledTimes(1);
            const stored = await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref });
            expect(stored).toMatchObject({ status: 'resolved', credential: { content: { t: 'plain' } } });
            if (stored.status !== 'resolved' || stored.credential.revisionSemantics !== 'revisioned'
                || stored.credential.content.t !== 'plain') throw new Error('Expected Plain revisioned credential');
            expect(JSON.stringify(stored.credential.content.v)).toContain('new-refresh-token');
            const expiredAgain = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
                expectedCredentialRevision: stored.credential.credentialRevision,
                expectedConfigurationRevision: stored.credential.configurationRevision,
                authenticationModeId: 'oauth', content: { t: 'plain', v: { v: 1, values: oldValues } },
                metadata: stored.credential.metadata,
            });
            expect(expiredAgain.status).toBe('written');
            fetchProvider.mockImplementation(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
                status: 400, headers: { 'content-type': 'application/json' },
            }));
            expect(await acquireHostedSocialCredential({ ...input, jobId: randomUUID() }))
                .toEqual({ ok: false, error: 'reauth_required' });
        } finally {
            fetchProvider.mockRestore();
        }
    });

    it('lists only the exact consented Plain Connected Account for Cloud Session execution on this Home', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const encrypted = await db.account.create({ data: { publicKey: Buffer.from(signing.publicKey).toString('hex'), encryptionMode: 'e2ee',
            contentPublicKey, contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }) } });
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'selected-cursor-account' };
        const resourceId = randomUUID();
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://api.happier.dev');
        try {
            const cloudConnection = (id: string) => ({
                resourceId: id, displayName: 'Cursor connection', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: {
                    v: 3, name: 'Cursor connection', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                } },
            });
            const create = (accountId: string, id: string, accepted: boolean) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
                headers: { 'x-test-user-id': accountId },
                payload: {
                    ...cloudConnection(id),
                    ...(accepted ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
                },
            });
            const list = (accountId: string, accountIdAtVendor: string) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
                headers: { 'x-test-user-id': accountId },
                payload: { purpose: 'cloud_session', ref: { ...ref, accountId: accountIdAtVendor } },
            });
            const withoutConsent = await create(owner.id, resourceId, false);
            expect(withoutConsent.statusCode, withoutConsent.body).toBe(403);
            expect(withoutConsent.json()).toEqual({ error: 'terms_acceptance_required' });
            expect(await db.savedSecretResource.count({ where: { id: resourceId } })).toBe(0);

            const stored = await create(owner.id, resourceId, true);
            expect(stored.statusCode, stored.body).toBe(200);
            expect(await db.accountLegalAcceptance.count({ where: {
                accountId: owner.id, context: 'hosted_secret_delegation',
            } })).toBe(1);

            const team = await db.team.create({ data: { name: 'Cloud consent sharing control' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
                { teamId: team.id, accountId: outsider.id, role: 'member', status: 'active' },
            ] });
            await db.savedSecretTeamGrant.create({ data: { resourceId, teamId: team.id, createdByAccountId: owner.id } });
            const borrowed = await inReadSnapshot(tx => listHostedCredentialResourcesInTx(tx, {
                requesterAccountId: outsider.id, purpose: 'cloud_session', ref,
            }));
            expect(borrowed).toEqual({ resources: [] });

            const selected = await list(owner.id, ref.accountId);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json()).toEqual({ resources: [{
                resourceId, revision: 1, displayName: 'Cursor connection', source: 'qualified_connected_account',
            }] });
            for (const [accountId, accountIdAtVendor] of [[owner.id, 'different-cursor-account'], [outsider.id, ref.accountId]]) {
                const unrelated = await list(accountId, accountIdAtVendor);
                expect(unrelated.statusCode, unrelated.body).toBe(200);
                expect(unrelated.json()).toEqual({ resources: [] });
            }

            const encryptedResource = randomUUID();
            const denied = await create(encrypted.id, encryptedResource, true);
            expect(denied.statusCode, denied.body).toBe(409);
            expect(denied.json()).toEqual({ error: 'account_mode_mismatch' });
            const deniedPromotion = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.promote', 'POST'),
                headers: { 'x-test-user-id': encrypted.id },
                payload: {
                    ...cloudConnection(encryptedResource), nextSettings: null,
                    referenceCensus: { scope: 'catalogs', accountMode: 'e2ee', catalogs: {} },
                    termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                },
            });
            expect(deniedPromotion.statusCode, deniedPromotion.body).toBe(409);
            expect(deniedPromotion.json()).toEqual({ error: 'account_mode_mismatch' });
            expect(await db.savedSecretResource.count({ where: { id: encryptedResource } })).toBe(0);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it('converges competing grants for one Home Cloud Connected Account', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'competing-grants' };
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://home.example.test');
        try {
            const headers = { 'x-test-user-id': owner.id };
            const grant = (resourceId: string) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'), headers,
                payload: {
                    resourceId, displayName: 'Cursor connection', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: {
                        v: 3, name: 'Cursor connection', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                    } },
                    termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                },
            });
            const first = await grant(randomUUID());
            expect(first.statusCode, first.body).toBe(200);
            const second = await grant(randomUUID());
            expect(second.statusCode, second.body).toBe(409);
            expect(second.json()).toEqual({ error: 'resource_changed' });
            const alternateId = randomUUID();
            const alternateContent = {
                v: 3, name: 'Cursor connection', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }],
            };
            const alternate = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'), headers,
                payload: { resourceId: alternateId, displayName: alternateContent.name, kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: alternateContent }, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
            });
            expect(alternate.statusCode, alternate.body).toBe(200);
            const updated = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
                payload: { resourceId: alternateId, expectedRevision: 1, displayName: alternateContent.name, kind: 'token',
                    storedContent: { t: 'plain', v: { ...alternateContent, hostedWorkerConsents: [
                        ...alternateContent.hostedWorkerConsents, { service: 'always_on', purpose: 'cloud_session' },
                    ] } }, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
            });
            expect(updated.statusCode, updated.body).toBe(409);
            expect(updated.json()).toEqual({ error: 'resource_changed' });
            const selected = await inReadSnapshot(tx => readOwnedHomeCloudCredentialSelectionInTx(tx, {
                ownerAccountId: owner.id, ref,
            }));
            expect(selected).toMatchObject({ resourceId: first.json().resourceId });
            const list = () => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'), headers,
                payload: { purpose: 'cloud_session', ref },
            });
            const firstPin = { resourceId: first.json().resourceId, revision: 1,
                displayName: 'Cursor connection', source: 'qualified_connected_account' };
            expect((await list()).json()).toEqual({ resources: [firstPin] });

            // Restore a historical duplicate that predates the Account write fence.
            await db.savedSecretResource.update({ where: { id: alternateId }, data: {
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', alternateId, 'v1'],
                    content: { t: 'plain', v: { ...alternateContent, hostedWorkerConsents: [
                        ...alternateContent.hostedWorkerConsents, { service: 'always_on', purpose: 'cloud_session' },
                    ] } },
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                }),
            } });
            const ambiguous = await list();
            expect(ambiguous.statusCode, ambiguous.body).toBe(200);
            expect(ambiguous.json()).toMatchObject({ cloudSelection: 'ambiguous', resources: expect.arrayContaining([
                firstPin, { ...firstPin, resourceId: alternateId },
            ]) });
            expect(await inReadSnapshot(tx => readOwnedHomeCloudCredentialSelectionInTx(tx, {
                ownerAccountId: owner.id, ref,
            }))).toBeNull();

            const withdrawn = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
                payload: { resourceId: alternateId, expectedRevision: 1, displayName: alternateContent.name, kind: 'token',
                    storedContent: { t: 'plain', v: alternateContent } },
            });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect((await list()).json()).toEqual({ resources: [firstPin] });
            expect(await inReadSnapshot(tx => readOwnedHomeCloudCredentialSelectionInTx(tx, {
                ownerAccountId: owner.id, ref,
            }))).toMatchObject({ resourceId: firstPin.resourceId });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it('pins an encrypted owner’s Broker Session consent to the current connection and withdraws it on replacement', async () => {
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const owner = await db.account.create({ data: { publicKey: Buffer.from(signing.publicKey).toString('hex'), encryptionMode: 'e2ee',
            contentPublicKey, contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }) } });
        const service = { pluginId: 'happier.agent.cursor', localId: 'cursor-account' };
        const brokerage = { service, accountId: 'broker-cloud' };
        const direct = { service, accountId: 'direct-cloud' };
        async function writeCredential(ref: typeof brokerage, previous?: { credentialRevision: string; configurationRevision: string | null }) {
            const written = await mutateQualifiedConnectedServiceCredential({
                accountId: owner.id, ref, authenticationModeId: 'api-key',
                ...(previous ? { expectedCredentialRevision: previous.credentialRevision,
                    expectedConfigurationRevision: previous.configurationRevision } : { expectedCredentialRevision: null }),
                content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(previous ? 14 : 13), 'base64') },
                metadata: { kind: 'token', scopes: [], ...(ref === brokerage ? { secretLocation: 'broker' as const } : {}) },
            });
            if (written.status !== 'written') throw new Error(`Could not persist credential: ${written.status}`);
            return written;
        }
        const initial = await writeCredential(brokerage);
        const directlyHeld = await writeCredential(direct);
        const headers = { 'x-test-user-id': owner.id };
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        const resourceId = randomUUID();
        const fields = { resourceId, displayName: 'Cloud Account', kind: 'token' };
        const content = (ref: typeof brokerage, consent: boolean) => ({ t: 'plain', v: {
            v: 3, name: fields.displayName, kind: fields.kind, source: { kind: 'qualified-connected-account', ref },
            hostedWorkerConsents: consent ? [{ service: 'always_on', purpose: 'cloud_session' }] : [],
        } });
        const create = (ref: typeof brokerage, extraHeaders?: Record<string, string>) => app.inject({
            method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
            headers: { ...headers, ...extraHeaders },
            payload: { ...fields, encryptionMode: 'plain', storedContent: content(ref, true),
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
        });
        const list = async (ref: typeof brokerage, brokerCredentialRevision?: string) => {
            const response = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
                headers, payload: { ref, purpose: 'cloud_session', brokerCredentialRevision },
            });
            expect(response.statusCode, response.body).toBe(200);
            return SharedHostedCredentialListOutputV1Schema.parse(response.json());
        };
        const update = (expectedRevision: number, consent: boolean) => app.inject({
            method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
            payload: { ...fields, expectedRevision, toMode: 'plain', storedContent: content(brokerage, consent) },
        });
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        try {
            const directRefusal = await create(direct, { 'x-test-auth-token-kind': 'terminal' });
            expect(directRefusal.statusCode).toBe(409);
            expect(directRefusal.json()).toEqual({ error: 'account_mode_mismatch' });
            expect((await create(brokerage, { 'x-test-auth-token-kind': 'terminal' })).statusCode).toBe(403);
            const allowed = await create(brokerage);
            expect(allowed.statusCode, allowed.body).toBe(200);
            const pin = { resourceId, revision: 1, displayName: fields.displayName, source: 'qualified_connected_account' };
            expect(await list(brokerage)).toEqual({ resources: [pin] });
            expect(await list(brokerage, initial.credentialRevision)).toEqual({ resources: [pin], cloudSelection: 'ready' });
            expect(await list(brokerage, directlyHeld.credentialRevision)).toEqual({ resources: [] });
            expect(await list(direct)).toEqual({ resources: [] });

            const replacement = await writeCredential(brokerage, initial);
            expect(await list(brokerage)).toEqual({ resources: [] });
            expect(await list(brokerage, replacement.credentialRevision)).toEqual({ resources: [] });
            const reallowed = await update(2, true);
            expect(reallowed.statusCode, reallowed.body).toBe(200);
            expect(await list(brokerage, initial.credentialRevision)).toEqual({ resources: [] });
            expect(await list(brokerage, replacement.credentialRevision)).toEqual({ resources: [{ ...pin, revision: 3 }], cloudSelection: 'ready' });

            const withdrawn = await update(3, false);
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(await list(brokerage, replacement.credentialRevision)).toEqual({ resources: [] });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each(['withdrawal', 'replacement', 'held Secret replacement', 'disconnect', 'turning encryption off',
        'held Secret replacement after rotation', 'turning encryption off after rotation'] as const)(
        'erases an admitted Cloud credential copy after %s and keeps it out of owner reads', async invalidation => {
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const contentPublicKeySig = signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey });
        const copyless = invalidation.endsWith('after rotation');
        const editsHeldSecret = invalidation.startsWith('held Secret replacement');
        const heldRecipient = editsHeldSecret ? await createSavedSecretWriteRecipient(copyless ? 109 : 105) : undefined;
        const owner = heldRecipient ?? await db.account.create({ data: { publicKey: Buffer.from(signing.publicKey).toString('hex'),
            encryptionMode: 'e2ee', contentPublicKey, contentPublicKeySig } });
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'cloud-copy' };
        const heldSecretId = randomUUID();
        const sealCredential = (legacyByte: number) => heldRecipient?.rotated ? sealQualifiedConnectedAccountContentEnvelope({
            accountMode: 'e2ee', kind: 'credential',
            payload: { v: 1, values: {}, secretRefs: { apiKey: formatSharedSavedSecretRefV1(heldSecretId) } },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
            material: { type: 'contentRoot', contentRoot: new Uint8Array(heldRecipient.rotated.rotatedRoot) },
            randomBytes: tweetnacl.randomBytes,
        }) : { t: 'encrypted' as const, c: encodeBase64(new Uint8Array(64).fill(legacyByte), 'base64') };
        const source = sealCredential(13);
        const sealHeldSecret = (value: string) => sealSavedSecretResourceStoredContentV1({
            resourceId: heldSecretId, mode: 'e2ee', resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY,
            content: { v: 1, name: 'Held key', kind: 'token', value }, randomBytes: tweetnacl.randomBytes,
        });
        if (heldRecipient) {
            const ownerEnvelope = await heldRecipient.seal();
            expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
                accountId: owner.id, resourceId: heldSecretId, displayName: 'Held key', kind: 'token',
                encryptionMode: 'e2ee', storedContent: sealHeldSecret('fixture-key-only-for-home'),
                keyEnvelopes: [ownerEnvelope],
            }))).toEqual({ ok: true, value: { resourceId: heldSecretId, revision: 1 } });
        }
        const written = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
            expectedCredentialRevision: null, authenticationModeId: 'api-key', content: source,
            metadata: { kind: 'token', scopes: [] },
            ...(editsHeldSecret ? {
                savedSecretResourceIds: [heldSecretId],
                savedSecretRevisions: [{ resourceId: heldSecretId, expectedRevision: 1 }],
            } : {}),
        });
        if (written.status !== 'written') throw new Error(`Fixture could not write credential: ${written.status}`);
        const resourceId = randomUUID();
        const headers = { 'x-test-user-id': owner.id };
        const cloudConsent = { service: 'always_on', purpose: 'cloud_session' };
        const otherConsent = { service: 'always_on', purpose: 'growth_x_publish' };
        const base = { v: 3, name: 'Cloud Account', kind: 'token', source: { kind: 'qualified-connected-account', ref } };
        const verifyCopyResponses = invalidation === 'held Secret replacement';
        const app = createAuthenticatedTestApp(verifyCopyResponses ? { loggerInstance: logModule.logger } : {});
        registerSavedSecretResourceRoutes(app);
        const fields = { resourceId, displayName: base.name, kind: base.kind };
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://home.example.test');
        // This own Home accepts legacy Allow copies and permits plain Account storage.
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        const create = (credentialRevision: string, extraHeaders?: Record<string, string>) => app.inject({
            method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
            headers: { ...headers, ...extraHeaders },
            payload: { ...fields, encryptionMode: 'plain', storedContent: { t: 'plain', v: {
                ...base, hostedWorkerConsents: [cloudConsent, otherConsent],
                cloudSessionCredential: { credentialRevision, values: { apiKey: 'fixture-key-only-for-home' } },
            } }, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } },
        });
        const listCloudConsent = () => app.inject({
            method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
            headers, payload: { ref, purpose: 'cloud_session' },
        });
        const readStored = async () => {
            const row = await db.savedSecretResource.findUniqueOrThrow({ where: { id: resourceId } });
            return { row, envelope: decodeSensitiveContentFromAtRestStorage({ value: row.storedContent,
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], contentSchema: SavedSecretResourceStoredContentV1Schema }) };
        };
        try {
            const stale = await create('csr_test_cloud_key_revision');
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'resource_changed' });
            expect(await db.savedSecretResource.count({ where: { id: resourceId } })).toBe(0);
            const terminal = await create(written.credentialRevision, { 'x-test-auth-token-kind': 'terminal' });
            expect(terminal.statusCode, terminal.body).toBe(403);
            const admitted = await create(written.credentialRevision);
            expect(admitted.statusCode, admitted.body).toBe(200);
            const read = await app.inject({ method: 'GET', headers,
                url: `/v1/account/saved-secrets/resources/materials?resourceId=${resourceId}` });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().resources[0].storedContent.v).toMatchObject({ ...base,
                hostedWorkerConsents: [cloudConsent, otherConsent] });
            expect(read.json().resources[0].storedContent.v).not.toHaveProperty('cloudSessionCredential');
            expect(await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref })).toMatchObject({
                status: 'resolved', credential: { content: source },
            });
            expect((await readStored()).envelope).toMatchObject({ t: 'plain', v: {
                cloudSessionCredential: { credentialRevision: written.credentialRevision },
            } });
            let consentRevision = 1;
            if (verifyCopyResponses) {
                expect(admitted.json()).toEqual({ resourceId, revision: 1 });
                const update = (expectedRevision: number) => app.inject({
                    method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
                    payload: { ...fields, expectedRevision, toMode: 'plain',
                        storedContent: { t: 'plain', v: { ...base, hostedWorkerConsents: [cloudConsent, otherConsent] } } },
                });
                const updated = await update(1);
                expect(updated.statusCode, updated.body).toBe(200);
                expect(updated.json()).toEqual({ resourceId, revision: 2 });
                consentRevision = 2;
                const conflict = await update(1);
                expect(conflict.statusCode).toBe(409);
                expect(conflict.json()).toEqual({ error: 'resource_changed' });
                const listed = await app.inject({ method: 'GET', headers, url: '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=true' });
                expect(listed.statusCode).toBe(200);
                expect(listed.body).toContain(resourceId);
                // Account encryption conversion inventories this same all-resources material route.
                const conversionInventory = await app.inject({ method: 'GET', headers, url: '/v1/account/saved-secrets/resources/materials' });
                expect(conversionInventory.statusCode).toBe(200);
                expect(conversionInventory.json().resources.find((item: { resourceId?: string }) => item.resourceId === resourceId)?.storedContent.v)
                    .toMatchObject({ ...base, hostedWorkerConsents: [cloudConsent, otherConsent] });
                const options = await listCloudConsent();
                expect(options.statusCode).toBe(200);
                expect(options.json()).toMatchObject({ cloudSelection: 'ready', resources: [{ resourceId, revision: 2 }] });
                for (const response of [admitted, updated, conflict, listed, read, conversionInventory, options]) {
                    expect(response.body).not.toContain('cloudSessionCredential');
                    expect(response.body).not.toContain('fixture-key-only-for-home');
                }
                expect((await readStored()).envelope).toMatchObject({ t: 'plain', v: {
                    cloudSessionCredential: { credentialRevision: written.credentialRevision },
                } });
            }
            let activeCredentialRevision = written.credentialRevision;
            if (copyless) {
                const rotated = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
                    expectedCredentialRevision: activeCredentialRevision, expectedConfigurationRevision: null,
                    authenticationModeId: 'api-key', metadata: { kind: 'token', scopes: [] },
                    content: sealCredential(17),
                });
                if (rotated.status !== 'written') throw new Error(`Fixture could not rotate credential: ${rotated.status}`);
                activeCredentialRevision = rotated.credentialRevision;
                consentRevision += 1;
                const withoutCopy = await readStored();
                expect(withoutCopy.row.revision).toBe(consentRevision);
                expect(withoutCopy.envelope).toMatchObject({ t: 'plain', v: { hostedWorkerConsents: [cloudConsent, otherConsent] } });
                expect(withoutCopy.envelope.t === 'plain' && withoutCopy.envelope.v).not.toHaveProperty('cloudSessionCredential');
            }
            switch (invalidation) {
                case 'withdrawal': {
                    vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'required_e2ee');
                    const withdrew = await app.inject({
                        method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
                        payload: { ...fields, expectedRevision: 1, toMode: 'plain',
                            storedContent: { t: 'plain', v: { ...base, hostedWorkerConsents: [otherConsent] } } },
                    });
                    expect(withdrew.statusCode, withdrew.body).toBe(200);
                    break;
                }
                case 'replacement':
                    expect(await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
                        expectedCredentialRevision: written.credentialRevision, expectedConfigurationRevision: null,
                        authenticationModeId: 'api-key', metadata: { kind: 'token', scopes: [] },
                        content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(17), 'base64') },
                    })).toMatchObject({ status: 'written' });
                    break;
                case 'held Secret replacement':
                case 'held Secret replacement after rotation': {
                    const replacement = sealHeldSecret('replacement-fixture-key');
                    const updated = await app.inject({
                        method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'), headers,
                        payload: { resourceId: heldSecretId, expectedRevision: 1, displayName: 'Held key', kind: 'token',
                            storedContent: replacement },
                    });
                    expect(updated.statusCode, updated.body).toBe(200);
                    expect(updated.json()).toEqual({ resourceId: heldSecretId, revision: 2 });
                    expect(await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref })).toMatchObject({
                        status: 'resolved', credential: { credentialRevision: activeCredentialRevision },
                    });
                    break;
                }
                case 'disconnect':
                    expect(await deleteQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
                        expectedCredentialRevision: written.credentialRevision, cleanupGroupReferences: true,
                    })).toMatchObject({ status: 'deleted' });
                    break;
                case 'turning encryption off':
                case 'turning encryption off after rotation':
                    expect(await inTx(tx => migrateSavedSecretResourcesForAccountModeInTx(tx, {
                        accountId: owner.id, fromMode: 'e2ee', toMode: 'plain',
                        directive: undefined, ownerContentPublicKeyFingerprint: null,
                    }))).toEqual({ status: 'applied' });
                    break;
            }
            const { row, envelope } = await readStored();
            expect(row.revision).toBe(consentRevision + 1);
            if (invalidation === 'replacement') {
                expect((await listCloudConsent()).json()).toMatchObject({ resources: [{ resourceId, revision: row.revision }] });
            } else if (verifyCopyResponses || copyless) {
                expect((await listCloudConsent()).json()).toEqual({ resources: [] });
            }
            const remainingConsents = invalidation === 'replacement' ? [cloudConsent, otherConsent] : [otherConsent];
            expect(envelope).toMatchObject({ t: 'plain', v: { ...base, hostedWorkerConsents: remainingConsents } });
            expect(envelope.t === 'plain' && envelope.v).not.toHaveProperty('cloudSessionCredential');
            expect(await inReadSnapshot(tx => readOwnedHomeCloudCredentialSelectionInTx(tx, {
                ownerAccountId: owner.id, ref, accountEncryptionMode: 'e2ee',
            }))).toBeNull();
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    describe.each(['plain', 'e2ee'] as const)('the entry Happier made for a Cloud Session Allow on a %s Account', mode => {
        const cloudConsent = { service: 'always_on', purpose: 'cloud_session' } as const;
        const otherConsent = { service: 'always_on', purpose: 'growth_x_publish' } as const;

        async function openAllowedConnection(options: Readonly<{ madeByPerson?: true; consents?: readonly HostedWorkerSecretConsentV1[]; email?: true }> = {}) {
            const signing = tweetnacl.sign.keyPair();
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
            const owner = await db.account.create({ data: mode === 'plain' ? { encryptionMode: 'plain' } : {
                publicKey: Buffer.from(signing.publicKey).toString('hex'), encryptionMode: 'e2ee', contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }),
            } });
            const ref = { service: options.email
                ? { pluginId: 'happier.channel.email', localId: 'email-imap-smtp' }
                : { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: `allowed-${randomUUID()}` };
            const material = (byte: number) => mode === 'plain'
                ? { t: 'plain' as const, v: { v: 1 as const, values: options.email
                    ? { resendApiKey: 're_receiving_fixture' } : { apiKey: `fixture-key-${byte}` } } }
                : { t: 'encrypted' as const, c: encodeBase64(new Uint8Array(64).fill(byte), 'base64') };
            const written = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref, expectedCredentialRevision: null,
                authenticationModeId: options.email ? 'password-resend' : 'api-key', content: material(13), metadata: { kind: 'token', scopes: [] } });
            if (written.status !== 'written') throw new Error(`Fixture could not write credential: ${written.status}`);
            const app = createAuthenticatedTestApp();
            registerSavedSecretResourceRoutes(app);
            vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', 'https://home.example.test');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            const post = (actionId: 'secrets.shared.create' | 'secrets.shared.update' | 'secrets.shared.hostedCredentials.list', payload: Record<string, unknown>) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod(actionId, 'POST'), headers: { 'x-test-user-id': owner.id }, payload,
            });
            const content = (name: string, hostedWorkerConsents: readonly HostedWorkerSecretConsentV1[]) => ({
                v: 3, name, kind: 'token', source: { kind: 'qualified-connected-account', ref }, hostedWorkerConsents,
                ...(options.madeByPerson ? {} : { createdForCloudSession: true }),
            });
            const consents = options.consents ?? [cloudConsent];
            type Pairs = Record<string, { mailbox: string; receivingAddress: string }>;
            const allow = async (cloudSessionEmailEndpoints?: Pairs) => {
                const resourceId = randomUUID();
                const created = await post('secrets.shared.create', { resourceId, displayName: 'Cloud Sessions', kind: 'token',
                    encryptionMode: 'plain', termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                    storedContent: { t: 'plain', v: { ...content('Cloud Sessions', consents),
                        ...(cloudSessionEmailEndpoints ? { cloudSessionEmailEndpoints } : {}), ...(mode === 'plain' ? {} : {
                        cloudSessionCredential: { credentialRevision: written.credentialRevision, values: options.email
                            ? { resendApiKey: 're_receiving_fixture' } : { apiKey: 'fixture-key' } },
                    }) } } });
                expect(created.statusCode, created.body).toBe(200);
                return resourceId;
            };
            const write = (resourceId: string, expectedRevision: number, name: string, next: readonly HostedWorkerSecretConsentV1[],
                cloudSessionEmailEndpoints?: Pairs, nextRef = ref) => post('secrets.shared.update', { resourceId, expectedRevision, displayName: name, kind: 'token',
                ...(mode === 'plain' ? {} : { toMode: 'plain' }), storedContent: { t: 'plain', v: { ...content(name, next),
                    source: { kind: 'qualified-connected-account', ref: nextRef },
                    ...(cloudSessionEmailEndpoints ? { cloudSessionEmailEndpoints } : {}),
                } } });
            const entries = async () => (await db.savedSecretResource.findMany({ where: { ownerAccountId: owner.id }, orderBy: { id: 'asc' } }))
                .map(row => {
                    const stored = decodeSensitiveContentFromAtRestStorage({ value: row.storedContent,
                        keyPath: ['storage', 'saved_secret_resource', row.id, 'v1'], contentSchema: SavedSecretResourceStoredContentV1Schema });
                    return { id: row.id, name: row.displayName,
                        consents: stored.t === 'plain' && stored.v.v === 3 ? stored.v.hostedWorkerConsents : null };
                });
            return { owner, ref, allow, write, entries, consents,
                readMaterials: (resourceId: string) => app.inject({
                    method: 'GET', url: '/v1/account/saved-secrets/resources/materials', query: { resourceId },
                    headers: { 'x-test-user-id': owner.id },
                }),
                listEmail: (cloudSessionEmailEndpointId: string) => post('secrets.shared.hostedCredentials.list', { purpose: 'cloud_session', ref, cloudSessionEmailEndpointId }),
                withdraw: (resourceId: string, revision = 1) =>
                    write(resourceId, revision, 'Cloud Sessions', consents.filter(consent => consent !== cloudConsent)),
                async disconnect() {
                    expect(await deleteQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
                        expectedCredentialRevision: written.credentialRevision, cleanupGroupReferences: true })).toMatchObject({ status: 'deleted' });
                },
                async close() { vi.unstubAllEnvs(); await app.close(); } };
        }

        it('renews one Email endpoint on the same Allow and removes all endpoints on withdrawal', async () => {
            const connection = await openAllowedConnection({ madeByPerson: true, email: true });
            try {
                const endpoint = async (accountId: string) => {
                    const id = formatPluginWebhookEndpointIdV1(new Uint8Array(Buffer.from(randomUUID().replaceAll('-', ''), 'hex')));
                    const route = await db.pluginWebhookRoute.create({ data: {
                        opaqueRouteId: randomUUID(), routingKind: 'accountEndpoint', verifierKind: 'inbound_email_webhook_v1',
                    } });
                    await db.pluginWebhookEndpoint.create({ data: {
                        id, accountId, pluginId: connection.ref.service.pluginId, webhookContributionId: 'resend-inbound',
                        sourceInstanceId: randomUUID(), routeId: route.id, routingKind: 'accountEndpoint',
                    } });
                    await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: id } });
                    return id;
                };
                const other = await db.account.create({ data: { encryptionMode: 'plain' } });
                const [first, second, foreign] = await Promise.all([
                    endpoint(connection.owner.id), endpoint(connection.owner.id), endpoint(other.id),
                ]);
                const original = { mailbox: 'first@example.test', receivingAddress: 'initial@resend.example.test' };
                const renewed = { ...original, receivingAddress: 'renewed@resend.example.test' };
                const otherPair = { mailbox: 'second@example.test', receivingAddress: 'second@resend.example.test' };
                const id = await connection.allow({ [first]: original, [second]: otherPair });
                const materials = await connection.readMaterials(id);
                expect(materials.statusCode, materials.body).toBe(200);
                const projected = SavedSecretResourceMaterialsResponseV1Schema.parse(materials.json()).resources;
                expect(projected).toHaveLength(1);
                // The linked-login arm in 436fe9b77e contained these keys in a strict object.
                // Keep the prior field set explicit so a new storage field cannot widen this check.
                const previousLinkedLogin = z.strictObject({
                    v: z.literal(3), name: z.string(), kind: z.literal('token'), source: z.object({}),
                    hostedWorkerConsents: z.array(z.unknown()), cloudSessionCredential: z.optional(z.object({})),
                    createdForCloudSession: z.optional(z.literal(true)), createdByPlugin: z.optional(z.object({})),
                });
                expect(z.strictObject({ t: z.literal('plain'), v: previousLinkedLogin }).parse(
                    'storedContent' in projected[0]! ? projected[0].storedContent : null,
                ).v.name).toBe('Cloud Sessions');
                const update = (revision: number, pairs: Record<string, typeof original>) => connection.write(
                    id, revision, 'Cloud Sessions', connection.consents, pairs,
                );
                const show = (endpointId: string) => connection.listEmail(endpointId);
                const open = (endpointId: string, ownerAccountId = connection.owner.id) => inTx(tx =>
                    readOwnedHomeCloudEmailCredentialInTx(tx, { ownerAccountId, endpointId, requestId: randomUUID(), accountEncryptionMode: mode }));
                expect(await open(first)).toEqual({ ok: true, value: { emailEndpoint: original, resendApiKey: 're_receiving_fixture' } });
                expect(await open(second, other.id)).toEqual({ ok: false, error: 'cloud_credential_missing' });
                expect((await show(first)).json()).toMatchObject({ cloudSessionEmail: { kind: 'available', endpoint: original } });
                if (mode === 'plain') {
                    const retargeted = await connection.write(id, 1, 'Cloud Sessions', connection.consents,
                        { [first]: original, [second]: otherPair }, { ...connection.ref,
                            service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
                        });
                    expect(retargeted.statusCode, retargeted.body).toBe(400);
                    expect(retargeted.json()).toEqual({ error: 'invalid_resource' });
                }
                const refused = await update(1, { [first]: original, [second]: otherPair, [foreign]: otherPair });
                expect(refused.statusCode, refused.body).toBe(400);
                const updated = await update(1, { [first]: renewed, [second]: otherPair });
                expect(updated.statusCode, updated.body).toBe(200);
                expect((await show(first)).json()).toMatchObject({ cloudSessionEmail: { kind: 'available', endpoint: renewed } });
                expect((await show(second)).json()).toMatchObject({ cloudSessionEmail: { kind: 'available', endpoint: otherPair } });
                expect(await open(first)).toEqual({ ok: true, value: { emailEndpoint: renewed, resendApiKey: 're_receiving_fixture' } });
                expect(await open(second)).toEqual({ ok: true, value: { emailEndpoint: otherPair, resendApiKey: 're_receiving_fixture' } });
                const withdrawn = await connection.withdraw(id, 2);
                expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                expect((await show(first)).json()).toEqual({ resources: [], cloudSessionEmail: { kind: 'available' } });
                expect((await show(second)).json()).toEqual({ resources: [], cloudSessionEmail: { kind: 'available' } });
                expect(await open(first)).toEqual({ ok: false, error: 'cloud_credential_missing' });
                expect(await open(second)).toEqual({ ok: false, error: 'cloud_credential_missing' });
                expect(await connection.entries()).toEqual([{ id, name: 'Cloud Sessions', consents: [] }]);
            } finally {
                await connection.close();
            }
        });

        it('goes with the Allow, so a new Allow leaves one entry and removing the connection none', async () => {
            const connection = await openAllowedConnection();
            try {
                const first = await connection.allow();
                const withdrawn = await connection.withdraw(first);
                expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                expect(withdrawn.json()).toEqual({ resourceId: first, revision: 2 });
                expect(await connection.entries()).toEqual([]);

                const second = await connection.allow();
                expect(await connection.entries()).toEqual([{ id: second, name: 'Cloud Sessions', consents: [cloudConsent] }]);
                await connection.disconnect();
                expect(await connection.entries()).toEqual([]);
            } finally {
                await connection.close();
            }
        });

        it.each(['withdrawing', 'removing the connection'] as const)('%s keeps an entry the person made, renamed or uses elsewhere', async ending => {
            for (const reason of ['made by the person', 'renamed', 'another permission',
                ...(mode === 'plain' ? ['shared', 'bootstraps a computer'] as const : [])] as const) {
                const connection = await openAllowedConnection({
                    ...(reason === 'made by the person' ? { madeByPerson: true } : {}),
                    ...(reason === 'another permission' ? { consents: [cloudConsent, otherConsent] } : {}),
                });
                try {
                    const id = await connection.allow();
                    let revision = 1;
                    if (reason === 'renamed') {
                        // Taking the old name back doesn't make it Happier's entry again: the name decides nothing.
                        for (const name of ['My own name', 'Cloud Sessions']) {
                            const renamed = await connection.write(id, revision, name, connection.consents);
                            expect(renamed.statusCode, renamed.body).toBe(200);
                            revision += 1;
                        }
                    }
                    if (reason === 'shared') {
                        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
                        await db.savedSecretAccountGrant.create({ data: { resourceId: id, accountId: recipient.id, createdByAccountId: connection.owner.id } });
                    }
                    if (reason === 'bootstraps a computer') {
                        await db.managedMachine.create({ data: { homeId: 'home-1', custodianAccountId: connection.owner.id,
                            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                            launch: { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
                            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: id } } });
                    }
                    if (ending === 'withdrawing') {
                        const withdrawn = await connection.withdraw(id, revision);
                        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                    } else {
                        await connection.disconnect();
                    }
                    expect(await connection.entries(), reason).toEqual([
                        { id, name: 'Cloud Sessions', consents: reason === 'another permission' ? [otherConsent] : [] },
                    ]);
                } finally {
                    await connection.close();
                }
            }
        });
    });

    it('opens only consented requester-scoped Social material and never treats a Connected Account reference as a token', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const member = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const outsider = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const team = await db.team.create({ data: { name: 'Social' }, select: { id: true } });
        const otherTeam = await db.team.create({ data: { name: 'Other Social' }, select: { id: true } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: member.id, role: 'member', status: 'active' },
            { teamId: otherTeam.id, accountId: member.id, role: 'member', status: 'active' },
        ] });
        const resourceId = `social-ref-${randomUUID().slice(0, 8)}`;
        const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account-1' };
        const createApp = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(createApp);
        try {
            const created = await createApp.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'),
                headers: { 'x-test-user-id': owner.id }, payload: { resourceId, displayName: 'Social', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 3, name: 'Social', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } } },
            });
            expect({ status: created.statusCode, body: created.json() }).toEqual({ status: 200, body: { resourceId, revision: 1 } });
        } finally {
            await createApp.close();
        }
        await db.savedSecretTeamGrant.create({ data: { resourceId, teamId: team.id, createdByAccountId: owner.id } });
        const choose = (requesterAccountId: string, purpose: 'growth_x_publish' | 'growth_linkedin_publish') => inReadSnapshot(tx =>
            listHostedCredentialResourcesInTx(tx, { requesterAccountId, purpose, ref }));
        expect(await choose(owner.id, 'growth_x_publish')).toEqual({ resources: [{ resourceId, revision: 1, displayName: 'Social', source: 'qualified_connected_account' }] });
        expect(await choose(member.id, 'growth_x_publish')).toEqual({ resources: [{ resourceId, revision: 1, displayName: 'Social', source: 'qualified_connected_account' }] });
        expect(await choose(outsider.id, 'growth_x_publish')).toEqual({ resources: [] });
        expect(await choose(owner.id, 'growth_linkedin_publish')).toEqual({ resources: [] });
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        try {
            const route = homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST');
            const request = (accountId: string) => app.inject({ method: 'POST', url: route,
                headers: { 'x-test-user-id': accountId }, payload: { purpose: 'growth_x_publish', ref } });
            const response = await request(owner.id);
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ resources: [{ resourceId, revision: 1, displayName: 'Social', source: 'qualified_connected_account' }] });
            expect(response.body).not.toContain('token');
            const denied = await request(outsider.id);
            expect(denied.statusCode).toBe(200);
            expect(denied.json()).toEqual({ resources: [] });
        } finally {
            await app.close();
        }
        const open = async (requesterAccountId: string, expectedTeamId = team.id) => inTx(async tx => {
            const minted = await mintGrowthWorkerSecretUseInTx(tx, { requesterAccountId, resourceId,
                purpose: 'growth_x_publish', jobId: randomUUID(), expiresAt: new Date(Date.now() + 60_000), expectedTeamId });
            return minted.ok ? readHostedWorkerMaterialInTx(tx, minted.value) : minted;
        });
        expect(await open(owner.id)).toMatchObject({ ok: true, value: { ownerAccountId: owner.id, ref } });
        expect(await open(member.id)).toMatchObject({ ok: true, value: { ownerAccountId: owner.id, ref } });
        expect(await open(member.id, otherTeam.id)).toEqual({ ok: false, error: 'binding_not_found' });
        expect(await open(outsider.id)).toMatchObject({ ok: false });
        const acquire = (requesterAccountId: string) => acquireHostedSocialCredential({ requesterAccountId,
            resourceId, purpose: 'growth_x_publish', jobId: randomUUID(),
            expiresAt: new Date(Date.now() + 60_000), expectedTeamId: team.id, expectedAccountRef: ref });
        expect(await acquire(owner.id)).toEqual({ ok: false, error: 'cloud_credential_missing' });
        expect(await acquire(member.id)).toEqual({ ok: false, error: 'cloud_credential_missing' });
        expect(await acquire(outsider.id)).toEqual({ ok: false, error: 'binding_not_found' });
        const minted = await inTx(tx => mintGrowthWorkerSecretUseInTx(tx, { requesterAccountId: owner.id,
            resourceId, purpose: 'growth_x_publish', jobId: randomUUID(),
            expiresAt: new Date(Date.now() + 60_000), expectedTeamId: team.id }));
        if (!minted.ok) throw new Error('Expected owner admission');
        expect(await inTx(tx => readHostedWorkerSavedSecretInTx(tx, minted.value)))
            .toEqual({ ok: false, error: 'external_secret_unsupported' });
    });

    it('opens a Plain Account\'s linked provider account at its current key only for that owner\'s consented wake', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const service = { pluginId: 'happier.machine.fly', localId: 'fly-account' };
        const ref = { service, accountId: 'selected-login' };
        const write = async (accountId: string, target: typeof ref, token: string, previous?: string) => {
            const written = await mutateQualifiedConnectedServiceCredential({ accountId, ref: target,
                ...(previous ? { expectedCredentialRevision: previous, expectedConfigurationRevision: null } : { expectedCredentialRevision: null }),
                authenticationModeId: 'token', content: { t: 'plain', v: { v: 1, values: { token } } }, metadata: { scopes: [] },
            });
            if (written.status !== 'written') throw new Error(`Expected a connected account: ${written.status}`);
            return written.credentialRevision;
        };
        const wake = { service: 'always_on', purpose: 'cloud_machine_wake' } as const;
        const link = async (target: typeof ref, consents: readonly HostedWorkerSecretConsentV1[]) => {
            const resourceId = `wake-${randomUUID()}`;
            const created = await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, displayName: 'Fly',
                kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 3, name: 'Fly', kind: 'token',
                    source: { kind: 'qualified-connected-account', ref: target }, hostedWorkerConsents: [...consents] } } }));
            expect(created).toEqual({ ok: true, value: { resourceId, revision: 1 } });
            return resourceId;
        };
        const open = async (resourceId: string, requesterAccountId = owner.id) => {
            const machine = await db.managedMachine.create({ data: { homeId: 'home-1', custodianAccountId: requesterAccountId,
                admittedActionRequestId: randomUUID(), admittedInput: {}, launch: {}, retention: {}, wakeOnAcceptedMessage: false,
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId, resourceRevision: 1 } }, select: { id: true } });
            return await inTx(async tx => {
                const minted = await mintManagedMachineSecretUseInTx(tx, { managedMachineId: machine.id, requesterAccountId,
                    resourceId, expectedRevision: 1, jobId: randomUUID(), workerIdentity: 'runtime_worker',
                    expiresAt: new Date(Date.now() + 60_000) });
                return minted.ok ? await readHostedWorkerSavedSecretInTx(tx, minted.value) : minted;
            });
        };

        const firstRevision = await write(owner.id, ref, 'first-key');
        const allowed = await link(ref, [wake]);
        expect(await open(allowed)).toEqual({ ok: true, value: { resourceId: allowed, ownerAccountId: owner.id, revision: 1,
            kind: 'token', secretValue: 'first-key', hostedWakeConfiguration: {} } });
        await write(owner.id, ref, 'rotated-key', firstRevision);
        expect(await open(allowed)).toMatchObject({ ok: true, value: { secretValue: 'rotated-key' } });

        expect(await open(await link(ref, []))).toEqual({ ok: false, error: 'hosted_worker_use_not_allowed' });
        expect(await open(await link(ref, [{ service: 'always_on', purpose: 'growth_x_publish' }])))
            .toEqual({ ok: false, error: 'hosted_worker_use_not_allowed' });
        // Another purpose still never receives a linked account's key.
        const social = await link(ref, [wake, { service: 'always_on', purpose: 'growth_x_publish' }]);
        const publish = await inTx(async tx => {
            const minted = await mintGrowthWorkerSecretUseInTx(tx, { requesterAccountId: owner.id, resourceId: social,
                purpose: 'growth_x_publish', jobId: randomUUID(), expiresAt: new Date(Date.now() + 60_000), expectedTeamId: null });
            return minted.ok ? await readHostedWorkerSavedSecretInTx(tx, minted.value) : minted;
        });
        expect(publish).toEqual({ ok: false, error: 'external_secret_unsupported' });

        // Someone the secret is shared with can't spend on the owner's account, and a link never reaches another person's login.
        await db.savedSecretAccountGrant.create({ data: { resourceId: allowed, accountId: other.id, createdByAccountId: owner.id } });
        expect(await open(allowed, other.id)).toEqual({ ok: false, error: 'automation_resource_consent_required' });
        const foreign = { service, accountId: 'other-login' };
        await write(other.id, foreign, 'other-persons-key');
        expect(await open(await link(foreign, [wake]))).toEqual({ ok: false, error: 'cloud_credential_missing' });

        const current = await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref });
        if (current.status !== 'resolved' || current.credential.revisionSemantics !== 'revisioned') throw new Error('Expected the rotated account');
        expect(await deleteQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
            expectedCredentialRevision: current.credential.credentialRevision, cleanupGroupReferences: true,
        })).toMatchObject({ status: 'deleted' });
        expect(await open(allowed)).toEqual({ ok: false, error: 'cloud_credential_missing' });
    });

    it("rejects caller-constructed plain objects, enforces domain-row minting, scoped consent, expiry, Team revocation, and plaintext-free audit logging", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { publicKey: `pk-member-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const outsider = await db.account.create({
            data: { publicKey: `pk-outsider-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: "Hosted Workers Team" },
            select: { id: true },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
                { teamId: team.id, accountId: member.id, role: "member", status: "active" },
            ],
        });

        const plainId = `sec-plain-${randomUUID().slice(0, 8)}`;
        const legacyBoolOnlyId = `sec-legacy-${randomUUID().slice(0, 8)}`;
        const e2eeId = `sec-e2ee-${randomUUID().slice(0, 8)}`;
        const externalId = `sec-ext-${randomUUID().slice(0, 8)}`;

        await db.savedSecretResource.createMany({
            data: [
                {
                    id: plainId,
                    ownerAccountId: owner.id,
                    displayName: "Bot Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 2,
                    storedContent: encodePlainV1(plainId, "Bot Token", "super-secret-bot-token", {
                        hostedWorkerConsents: [{ service: "always_on", purpose: "channel_status_notice" }],
                    }),
                },
                {
                    id: legacyBoolOnlyId,
                    ownerAccountId: owner.id,
                    displayName: "Legacy Broad Boolean Only",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(legacyBoolOnlyId, "Legacy Broad Boolean Only", "do-not-read-me", {
                        allowHostedWorkerUse: true,
                    }),
                },
                {
                    id: e2eeId,
                    ownerAccountId: owner.id,
                    displayName: "Private E2EE Token",
                    kind: "token",
                    encryptionMode: "e2ee",
                    revision: 1,
                    storedContent: JSON.stringify({ v: 1, storage: "json_v1", content: { t: "encrypted", c: "AAAA" } }),
                },
                {
                    id: externalId,
                    ownerAccountId: owner.id,
                    displayName: "1Password Link",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV2External(externalId, "1Password Link"),
                },
            ],
        });
        await db.savedSecretTeamGrant.create({
            data: { resourceId: plainId, teamId: team.id, createdByAccountId: owner.id },
        });

        // Durable domain rows: PluginWebhookRoute + PluginWebhookEndpoint (owned by owner & member)
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: randomUUID(),
                routingKind: "accountEndpoint",
                verifierKind: "telegram_secret_token_v1",
            },
            select: { id: true },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: plainId, resourceRevision: 2, botId: "12345" },
            },
            select: { id: true },
        });
        const memberRoute = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: randomUUID(),
                routingKind: "accountEndpoint",
                verifierKind: "telegram_secret_token_v1",
            },
            select: { id: true },
        });
        const memberEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-m-${randomUUID().slice(0, 8)}`,
                accountId: member.id,
                pluginId: "happier.channel.telegram",
                routeId: memberRoute.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: plainId, resourceRevision: 2, botId: "12345" },
            },
            select: { id: true },
        });
        const managedMachine = await db.managedMachine.create({
            data: {
                homeId: "home-1",
                custodianAccountId: owner.id,
                admittedActionRequestId: `act-${randomUUID().slice(0, 8)}`,
                admittedInput: {},
                launch: {},
                retention: {},
                wakeOnAcceptedMessage: false,
                bootstrapCredentialRef: { resourceId: plainId, resourceRevision: 2 },
            },
            select: { id: true },
        });

        const logSpy = vi.spyOn(logModule, "log");
        const now = new Date();
        const future = new Date(now.getTime() + 60_000);

        // 1. Forged / caller-constructed plain object MUST fail closed
        const forged = {
            domainOwner: "plugin_webhook_endpoint",
            requesterAccountId: owner.id,
            resourceId: plainId,
            expectedRevision: 2,
            service: "always_on",
            purpose: "channel_status_notice",
            jobId: "job-forged",
            bindingId: endpoint.id,
            workerIdentity: "connection-worker-1",
            expiresAt: future,
        } as unknown as AdmittedSecretUse;
        const forgedRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, forged, { now }));
        expect(forgedRead).toEqual({ ok: false, error: "invalid_usage_context" });

        // 2. Domain-row minting succeeds for owner + scoped consent matches
        const ownerMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: endpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-owner-1",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(ownerMinted.ok).toBe(true);
        if (!ownerMinted.ok) throw new Error("expected mint ok");

        const ownerRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, ownerMinted.value, { now }));
        expect(ownerRead).toEqual({
            ok: true,
            value: {
                resourceId: plainId,
                ownerAccountId: owner.id,
                revision: 2,
                kind: "token",
                secretValue: "super-secret-bot-token",
            },
        });

        // 3. Expired AdmittedSecretUse fails closed
        const expiredRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, ownerMinted.value, {
            now: new Date(future.getTime() + 1_000),
        }));
        expect(expiredRead).toEqual({ ok: false, error: "admission_expired" });

        // 4. Scoped consent blocks cross-purpose use (secret consented for channel_status_notice ONLY, not cloud_machine_wake)
        const wakeMinted = await inTx((tx) => mintManagedMachineSecretUseInTx(tx, {
            managedMachineId: managedMachine.id,
            requesterAccountId: owner.id,
            resourceId: plainId,
            expectedRevision: 2,
            jobId: "job-wake-1",
            workerIdentity: "runtime-controller-1",
            expiresAt: future,
            now,
        }));
        expect(wakeMinted.ok).toBe(true);
        if (!wakeMinted.ok) throw new Error("expected wake mint ok");
        const crossPurposeRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, wakeMinted.value, { now }));
        // A wake on an encrypted Account names the consent its owner still has to give.
        expect(crossPurposeRead).toEqual({ ok: false, error: "automation_resource_consent_required" });

        // 5. Legacy broad boolean without scoped hostedWorkerConsents is refused
        const legacyEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-leg-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: legacyBoolOnlyId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const legacyMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: legacyEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-legacy",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(legacyMinted.ok).toBe(true);
        if (!legacyMinted.ok) throw new Error("expected legacy mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, legacyMinted.value, { now }))).toEqual({
            ok: false,
            error: "hosted_worker_use_not_allowed",
        });

        // 6. Team member with active membership can read; after removal fails closed
        const memberMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: memberEndpoint.id,
            requesterAccountId: member.id,
            jobId: "job-member-1",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(memberMinted.ok).toBe(true);
        if (!memberMinted.ok) throw new Error("expected member mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, memberMinted.value, { now }))).toMatchObject({
            ok: true,
            value: { secretValue: "super-secret-bot-token" },
        });

        // Outsider cannot mint against owner's endpoint
        const outsiderMint = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: endpoint.id,
            requesterAccountId: outsider.id,
            jobId: "job-outsider",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(outsiderMint).toEqual({ ok: false, error: "binding_not_found" });

        // Remove member from Team → next admission fails closed
        await db.teamMembership.delete({
            where: { teamId_accountId: { teamId: team.id, accountId: member.id } },
        });
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, memberMinted.value, { now }))).toEqual({
            ok: false,
            error: "resource_not_found",
        });

        // 7. E2EE and external v2 secrets return typed refusals
        const e2eeEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-e2ee-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: e2eeId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const e2eeMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: e2eeEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-e2ee",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        if (!e2eeMinted.ok) throw new Error("expected e2ee mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, e2eeMinted.value, { now }))).toEqual({
            ok: false,
            error: "secret_requires_home_managed_storage",
        });

        const extEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-ext-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: externalId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const extMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: extEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-ext",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        if (!extMinted.ok) throw new Error("expected ext mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, extMinted.value, { now }))).toEqual({
            ok: false,
            error: "external_secret_unsupported",
        });

        // 8. Structured audit logs include domainOwner + workerIdentity and NEVER leak plaintext
        const auditCalls = logSpy.mock.calls.filter(([, message]) => message === "hosted_worker_secret_read");
        expect(auditCalls.length).toBeGreaterThanOrEqual(6);
        const serialized = JSON.stringify(auditCalls);
        expect(serialized).not.toContain("super-secret-bot-token");
        expect(serialized).not.toContain("do-not-read-me");
        expect(serialized).toContain("connection-worker-1");
        expect(serialized).toContain("plugin_webhook_endpoint");

        const durableUses = await db.homeAdministrationEvent.findMany({
            where: { action: 'hosted_worker.secret_used', targetId: owner.id },
            select: { summary: true },
        });
        expect(durableUses.length).toBeGreaterThan(0);
        expect(JSON.stringify(durableUses)).not.toContain('super-secret-bot-token');
        expect(JSON.stringify(durableUses)).not.toContain('do-not-read-me');
    });
});

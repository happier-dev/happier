import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import Fastify, { type FastifyRequest } from "fastify";
import {
    buildConnectedServiceCredentialRecord,
    encodeQualifiedConnectedAccountV4StructuredQueryValue,
    QUALIFIED_CONNECTED_ACCOUNT_V4_ROUTES,
    QualifiedConnectedAccountConfigurationTargetV4Schema,
    QualifiedConnectedAccountRefSchema,
    QualifiedConnectedAccountServiceRefSchema,
} from "@happier-dev/protocol";
import {
    serializerCompiler,
    validatorCompiler,
    ZodTypeProvider,
} from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Fastify as HappierFastify } from "../../../types";
import { resolveConnectedServicesFeature } from "@/app/features/connectedServicesFeature";
import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import {
    registerQualifiedConnectedAccountCredentialRoutesV4,
} from "./registerQualifiedConnectedAccountCredentialRoutesV4";
import { connectRoutes } from "../connectRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from "./credentialRepository";
import { createConnectedServiceCredentialRevision } from "../credentials/credentialRevision";
import { resolveLegacyServiceAccountTokenIdentityFields } from "./identity";
import { createConnectedAccountCredentialSettlement } from '../../../../../../../../packages/cli-common/src/connectedAccounts/credentialSettlement';
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { executeConnectedServiceConfigurationActionV1, type ConnectedServiceConfigurationActionHostV1 } from '@happier-dev/protocol/connect/executeConfigurationActionV1';
import { PluginConnectedAccountAuthenticationModeV2Schema } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSavedSecretResourceRoutes } from '../../account/registerSavedSecretResourceRoutes';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

const service = {
    pluginId: "example.connected-accounts",
    localId: "service/with/path",
} as const;

const ref = { service, accountId: "provider/account" };
let accountId: string;

async function createCredential(withConfiguration = false) {
    const result = await mutateQualifiedConnectedServiceCredential({
        accountId,
        ref,
        authenticationModeId: "token",
        expectedCredentialRevision: null,
        content: { t: "plain", v: { token: "opaque" } },
        metadata: { scopes: [] },
        ...(withConfiguration ? {
            initialConfiguration: {
                expectedConfigurationRevision: null,
                replacementContentEnvelope: { t: "plain" as const, v: { region: "eu" } },
            },
        } : {}),
    });
    if (result.status !== "written") throw new Error("Expected qualified credential create");
    return result;
}

function createTestApp(): HappierFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed =
        app.withTypeProvider<ZodTypeProvider>() as HappierFastify;
    typed.decorate("authenticate", async (request: FastifyRequest) => {
        request.userId = accountId;
    });
    return typed;
}

describe("qualified Connected Account V4 credential routes", () => {
    const apps: HappierFastify[] = [];
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-qualified-route-contract-",
            initEncrypt: true,
        });
    }, 120_000);
    beforeEach(async () => {
        const owner = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        accountId = owner.id;
    });

    afterEach(async () => {
        await Promise.all(apps.splice(0).map(async (app) => {
            await app.close();
        }));
        await db.account.deleteMany();
    });
    afterAll(async () => {
        await harness.close();
    });

    it.each(['plain', 'e2ee'] as const)('reads and removes only the authenticated Account credential without Machines (%s)', async mode => {
        const ownerId = accountId;
        if (mode === 'e2ee') await db.account.update({ where: { id: ownerId },
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const sealing = { kind: 'credential' as const, payload: { v: 1, values: { token: 'synthetic-token' } },
            randomBytes: (length: number) => new Uint8Array(length) };
        const content = sealQualifiedConnectedAccountContentEnvelope(mode === 'plain'
            ? { ...sealing, accountMode: 'plain' }
            : { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...sealing, accountMode: 'e2ee', material: { type: 'legacy', secret: new Uint8Array(32).fill(19) } });
        const created = await mutateQualifiedConnectedServiceCredential({ accountId: ownerId, ref,
            authenticationModeId: 'token', expectedCredentialRevision: null, content, metadata: { displayName: 'Stored identity', scopes: [] } });
        if (created.status !== 'written') throw new Error('Expected stored credential');
        expect(await db.machine.count({ where: { accountId: ownerId } })).toBe(0);
        const app = createTestApp(); apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app); await app.ready();
        const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref));
        const readUrl = `/v4/connect/qualified/credential?ref=${encoded}`;
        const deleteUrl = `${readUrl}&expectedCredentialRevision=${created.credentialRevision}&cleanupGroupReferences=false`;
        const read = await app.inject({ method: 'GET', url: readUrl });
        expect(read.statusCode).toBe(200);
        expect(read.json().content).toEqual(content);
        const stranger = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        accountId = stranger.id;
        expect((await app.inject({ method: 'GET', url: readUrl })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url: deleteUrl })).statusCode).toBe(404);
        expect((await readQualifiedConnectedServiceCredential({ accountId: ownerId, ref })).status).toBe('resolved');
        accountId = ownerId;
        expect((await app.inject({ method: 'DELETE', url: deleteUrl })).json()).toEqual({ success: true });
        expect((await readQualifiedConnectedServiceCredential({ accountId: ownerId, ref })).status).toBe('not_found');
    });

    it('publishes pasted Vercel token provenance and admits deletion after the credential is revoked', async () => {
        const app = createAuthenticatedTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        registerSavedSecretResourceRoutes(app);
        const headers = { 'x-test-user-id': accountId };
        const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel' }, accountId: 'vercel-fixture' };
        const resourceId = 'b1a3016f-c866-410e-b7ef-5f64aff9c701';
        const promotion = await app.inject({
            method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote'], headers,
            payload: {
                resourceId, displayName: 'Access token', kind: 'apiKey', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Access token', kind: 'apiKey', value: 'synthetic-token' } },
                nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
                connectedAccountCredentialMutation: {
                    ref: account, authenticationModeId: 'token', expectedCredentialRevision: null, metadata: { scopes: [], kind: 'token' },
                    savedSecretResourceIds: [resourceId],
                    content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } },
                    initialConfiguration: { expectedConfigurationRevision: null,
                        replacementContentEnvelope: { t: 'plain', v: { values: { teamId: 'team_fixture' }, secretRefs: {} } } },
                },
            },
        });
        expect(promotion.statusCode).toBe(200);
        const encoded = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, account));
        const readUrl = `/v4/connect/qualified/credential?ref=${encoded}`;
        const read = await app.inject({ method: 'GET', url: readUrl, headers });
        expect(read.statusCode).toBe(200);
        const credential = read.json();
        expect(credential).toMatchObject({ ref: account, createdSavedSecretResourceIds: [resourceId],
            configurationRevision: expect.any(String) });
        const { credentialRevision } = credential;
        const revoke = await app.inject({
            method: 'DELETE', url: `${readUrl}&expectedCredentialRevision=${credentialRevision}&cleanupGroupReferences=false`, headers,
        });
        expect(revoke.statusCode).toBe(200);
        const deletion = await app.inject({
            method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'], headers,
            payload: {
                resourceId, expectedRevision: 1, expectedSettingsVersion: 0, onlyIfUnshared: true,
                referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] },
                    catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent', connectedConfigurations: 'absent',
                        connectedPurposes: 'absent', registrySources: 'absent' } },
            },
        });
        expect(deletion.json()).toEqual({ resourceId });
        const catalog = await app.inject({ method: 'GET', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.list'], headers });
        expect(catalog.json()).toEqual({ resources: [] });
    });

    describe('Account-direct reconnect of a held key shared by two credentials', () => {
        const resourceId = 'c3a3016f-c866-410e-b7ef-5f64aff9c701';
        const peer = { ...ref, accountId: 'other-connection' };
        const name = 'Shared provider key';
        const headers = () => ({ 'x-test-user-id': accountId });
        const credentialPath = '/v4/connect/qualified/credential';
        const secret = (value: string) => ({ t: 'plain' as const, v: { v: 1 as const, name, kind: 'apiKey' as const, value } });
        const credential = (account: typeof ref, namespace: string) => ({
            ref: account,
            authenticationModeId: 'api-key',
            metadata: { scopes: [] },
            savedSecretResourceIds: [resourceId],
            content: { t: 'plain', v: { v: 1, values: { namespace }, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } },
        });
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse({
            id: 'api-key', kind: 'manual', outcomeReconciliation: 'none', accountDirectSave: true,
            credentialOrigin: 'authentication', apiKey: true,
            fields: [
                { id: 'token', title: 'Key', secret: true, schema: { type: 'string', minLength: 1 } },
                { id: 'namespace', title: 'Namespace', schema: { type: 'string', minLength: 1 } },
            ],
        });
        const read = async (account: ReturnType<typeof QualifiedConnectedAccountRefSchema.parse>) => {
            const stored = await readQualifiedConnectedServiceCredential({ accountId, ref: account });
            if (stored.status !== 'resolved') throw new Error('Expected saved credential');
            return { ref: account, ...stored.credential };
        };

        // Two Connected Accounts hold one owned key; the edit reconnects the first through the real Action.
        async function setup(app: HappierFastify) {
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerSavedSecretResourceRoutes(app);
            const created = await app.inject({
                method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote'], headers: headers(),
                payload: {
                    resourceId, displayName: name, kind: 'apiKey', encryptionMode: 'plain', storedContent: secret('original-key'),
                    nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
                    connectedAccountCredentialMutation: { ...credential(ref, 'old'), expectedCredentialRevision: null },
                },
            });
            expect(created.statusCode).toBe(200);
            const selected = await app.inject({
                method: 'POST', url: credentialPath, headers: headers(),
                payload: { ...credential(peer, 'other'), expectedCredentialRevision: null,
                    savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] },
            });
            expect(selected.statusCode).toBe(200);
            return { viewed: await read(ref), other: await read(peer) };
        }

        function reconnect(app: HappierFastify, viewedRevision: string, interleave: () => Promise<void>) {
            const unexpected = async () => { throw new Error('Unexpected non-credential operation'); };
            const host = {
                assertCurrent() {},
                configurationCatalog: {
                    read: unexpected, resolveMode: async () => mode, hasSecret: async () => true,
                    createRevision: () => 'unused', write: unexpected,
                },
                readAccountCredential: read,
                openAccountCredential: async (content) => openQualifiedConnectedAccountContentEnvelope({
                    kind: 'credential', accountMode: 'plain', envelope: content,
                }),
                async sealAccountCredential(payload) {
                    // Another writer commits after the Action read the viewed credential and before its write.
                    await interleave();
                    return sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', payload,
                        randomBytes: length => new Uint8Array(length) });
                },
                async prepareAccountCredentialSecretRotations({ secrets }) {
                    return { status: 'prepared' as const, updates: secrets.map(rotation => ({ resourceId: rotation.resourceId,
                        expectedRevision: 1, displayName: name, kind: 'apiKey' as const, storedContent: secret(rotation.value) })) };
                },
                async request(request) {
                    const written = await app.inject({ method: request.method, url: request.path, headers: headers(),
                        ...(request.body && typeof request.body === 'object' ? { payload: request.body } : {}) });
                    const response = written.json();
                    if (written.statusCode >= 400) throw Object.assign(new Error(response.error), { code: response.error });
                    return response;
                },
                mutatePurposeBindings: unexpected, resolveAgent: unexpected, resetQuota: unexpected,
            } satisfies ConnectedServiceConfigurationActionHostV1;
            return executeConnectedServiceConfigurationActionV1(host, 'connectedServices.accounts.credentials.save', {
                account: ref, modeId: 'api-key', fields: { token: 'next-key', namespace: 'next' },
                expectedCredentialRevision: viewedRevision,
            });
        }

        const readResources = async (app: HappierFastify) => {
            const materials = await app.inject({ method: 'GET', url: '/v1/account/saved-secrets/resources/materials', headers: headers() });
            expect(materials.statusCode).toBe(200);
            return materials.json().resources;
        };

        it('rotates the shared key in place with the exact viewed credential revision', async () => {
            const app = createAuthenticatedTestApp();
            apps.push(app);
            const { viewed, other } = await setup(app);
            expect(await reconnect(app, viewed.credentialRevision!, async () => {})).toEqual({ applied: true, account: ref });
            expect(await readResources(app)).toMatchObject([{ resourceId, storedContent: secret('next-key'), entry: { revision: 2 } }]);
            const edited = await read(ref);
            expect(edited.credentialRevision).not.toBe(viewed.credentialRevision);
            expect(edited.content).toEqual({ t: 'plain', v: { v: 1, values: { namespace: 'next' },
                secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } });
            // The other credential keeps its own record and reference to the same key.
            expect(await read(peer)).toEqual(other);
        });

        it('keeps a shared key unchanged when a different credential edit wins after reconnect reads', async () => {
            const app = createAuthenticatedTestApp();
            apps.push(app);
            const { viewed, other } = await setup(app);
            const result = await reconnect(app, viewed.credentialRevision!, async () => {
                const competing = await app.inject({
                    method: 'POST', url: credentialPath, headers: headers(),
                    payload: { ...credential(ref, 'winner'), expectedCredentialRevision: viewed.credentialRevision,
                        expectedConfigurationRevision: null },
                });
                expect(competing.statusCode).toBe(200);
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'connect_credential_mutation_superseded' });
            expect(await readResources(app)).toMatchObject([{ resourceId, storedContent: secret('original-key'), entry: { revision: 1 } }]);
            expect((await read(ref)).content).toEqual(credential(ref, 'winner').content);
            expect(await read(peer)).toEqual(other);
        });

        it('keeps the viewed credential unchanged when the held key changed after reconnect reads', async () => {
            const app = createAuthenticatedTestApp();
            apps.push(app);
            const { viewed, other } = await setup(app);
            const result = await reconnect(app, viewed.credentialRevision!, async () => {
                const competing = await app.inject({
                    method: 'POST', url: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], headers: headers(),
                    payload: { resourceId, expectedRevision: 1, displayName: name, kind: 'apiKey', storedContent: secret('winner-key') },
                });
                expect(competing.statusCode).toBe(200);
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'connect_credential_saved_secret_reference_invalid' });
            expect(await readResources(app)).toMatchObject([{ resourceId, storedContent: secret('winner-key'), entry: { revision: 2 } }]);
            expect(await read(ref)).toEqual(viewed);
            expect(await read(peer)).toEqual(other);
        });

        it('admits held key updates only for a present person', async () => {
            const app = createAuthenticatedTestApp();
            apps.push(app);
            const { viewed } = await setup(app);
            const written = await app.inject({
                method: 'POST', url: credentialPath, headers: { ...headers(), 'x-test-auth-token-kind': 'api_token' },
                payload: { ...credential(ref, 'token'), expectedCredentialRevision: viewed.credentialRevision, expectedConfigurationRevision: null,
                    savedSecretResourceUpdates: [{ resourceId, expectedRevision: 1, displayName: name, kind: 'apiKey', storedContent: secret('token-key') }] },
            });
            expect(written.statusCode).toBe(403);
            expect(await readResources(app)).toMatchObject([{ resourceId, storedContent: secret('original-key'), entry: { revision: 1 } }]);
            expect(await read(ref)).toEqual(viewed);
        });
    });

    it('keeps Broker-held material out of hosted credential readers without asking for reauthentication', async () => {
        const app = createAuthenticatedTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'hosted-broker-x' };
        const saved = await app.inject({
            method: 'POST', url: '/v4/connect/qualified/credential', headers: { 'x-test-user-id': accountId },
            payload: { ref, authenticationModeId: 'oauth', expectedCredentialRevision: null,
                content: { t: 'plain', v: { entryDigest: 'only-a-broker-reference' } },
                metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' } },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        await expect(acquireHostedQualifiedCredential({ ownerAccountId: accountId, ref,
            jobId: 'broker-reader', refreshOwnerId: 'hosted-broker-reader',
            async materialize() { throw new Error('Broker credential reached hosted materialization'); },
            async refresh() { throw new Error('Broker credential reached hosted renewal'); },
        })).resolves.toEqual({ ok: false, error: 'secret_requires_home_managed_storage' });
    });

    it('replaces stored device material including refresh token and sign-in provenance on reconnect', async () => {
        const oldProvenance = { authenticatedAt: 1_000, machine: { serverId: 'home-a', machineId: 'machine-a' } };
        const freshProvenance = { ...oldProvenance, authenticatedAt: 6_000 };
        const oldMaterial = { v: 1, values: { accessToken: 'synthetic-old-access', refreshToken: 'synthetic-old-refresh', idToken: 'synthetic-old-id' } };
        const freshMaterial = { accessToken: 'synthetic-fresh-access', refreshToken: 'synthetic-fresh-refresh', idToken: 'synthetic-fresh-id' };
        const created = await mutateQualifiedConnectedServiceCredential({ accountId, ref, authenticationModeId: 'device',
            expectedCredentialRevision: null, content: { t: 'plain', v: oldMaterial },
            metadata: { scopes: [], authenticationProvenance: oldProvenance } });
        if (created.status !== 'written') throw new Error('Expected old device credential');
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const readStored = () => readQualifiedConnectedServiceCredential({ accountId, ref });
        const settlement = createConnectedAccountCredentialSettlement({
            now: () => 6_000, resolveAccountMode: async () => 'plain',
            seal: (kind, accountMode, payload) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode, payload,
                randomBytes: length => new Uint8Array(length) }),
            open: (kind, accountMode, envelope) => openQualifiedConnectedAccountContentEnvelope({ kind, accountMode, envelope }),
            parseConfigurationContent: value => value,
            // Real HTTP route and retained test database consume the settlement owner's mutation.
            mutateCredential: async mutation => {
                const response = await app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', payload: mutation });
                expect(response.statusCode).toBe(200);
                return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(response.json());
            },
            mutateCredentialHealth: async patch => {
                const response = await app.inject({ method: 'PATCH', url: '/v4/connect/qualified/credential/health', payload: patch });
                expect(response.statusCode).toBe(200);
            },
            readCredential: async () => {
                const stored = await readStored();
                return stored.status === 'resolved' ? { ref, ...stored.credential } : null;
            },
            readConfiguration: async () => null, readHttpStatus: () => null, readFailureCode: () => null,
        });
        expect(await settlement.settle({ intent: 'reconnect', service, accountId: ref.accountId, authenticationModeId: 'device',
            expectedCredentialRevision: created.credentialRevision, expectedCredentialConfigurationRevision: null,
            expectedConfigurationRevision: 'unconfigured',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'synthetic-artifact', installSource: 'archive' },
            stagedCredentials: freshMaterial, scopes: [], authenticationProvenance: freshProvenance,
        })).toEqual({ status: 'connected', account: ref });
        const stored = await readStored();
        expect(stored.status).toBe('resolved');
        if (stored.status !== 'resolved') throw new Error('Expected reconnected device credential');
        expect(stored.credential.credentialRevision).not.toBe(created.credentialRevision);
        expect(stored.credential.content).toEqual({ t: 'plain', v: { v: 1, values: freshMaterial } });
        expect(stored.credential.metadata.authenticationProvenance).toEqual(freshProvenance);
    });

    it("registers the complete atomic V4 route family before capability advertisement", async () => {
        const registered: Array<readonly [string, string]> = [];
        const app = createTestApp();
        apps.push(app);
        app.addHook("onRoute", (route) => {
            if (!route.url.startsWith("/v4/connect/qualified/")) return;
            const methods = Array.isArray(route.method)
                ? route.method
                : [route.method];
            for (const method of methods) {
                // Fastify's automatic GET aliases are not census entries.
                if (method !== "HEAD" || Array.isArray(route.method)) registered.push([method, route.url]);
            }
        });

        connectRoutes(app);
        await app.ready();

        expect(app.hasRoute({ method: 'HEAD', url: '/v4/connect/qualified/provider-account-usage/history' })).toBe(false);
        expect(app.hasRoute({ method: 'GET', url: '/v4/connect/qualified/provider-account-usage/history/document' })).toBe(false);
        expect(resolveConnectedServicesFeature(process.env).capabilities
            ?.connectedServices?.qualifiedAccounts?.protocolVersion).toBe(4);

        expect(
            registered.sort(([leftMethod, leftPath], [rightMethod, rightPath]) =>
                `${leftMethod} ${leftPath}`.localeCompare(
                    `${rightMethod} ${rightPath}`,
                )),
        ).toEqual(
            [...QUALIFIED_CONNECTED_ACCOUNT_V4_ROUTES].sort(
                ([leftMethod, leftPath], [rightMethod, rightPath]) =>
                    `${leftMethod} ${leftPath}`.localeCompare(
                        `${rightMethod} ${rightPath}`,
                    ),
            ),
        );
    });


    it("decodes one percent-encoded structured service query through the shared codec", async () => {
        await createCredential();
        const otherService = await mutateQualifiedConnectedServiceCredential({
            accountId,
            ref: { service: { ...service, localId: "another-service" }, accountId: ref.accountId },
            authenticationModeId: "token",
            expectedCredentialRevision: null,
            content: { t: "plain", v: { token: "other-service-secret" } },
            metadata: { scopes: [] },
        });
        expect(otherService.status).toBe("written");
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const encodedService = encodeQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedAccountServiceRefSchema, service,
        );
        const response = await app.inject({
            method: "GET",
            url: `/v4/connect/qualified/accounts?service=${encodeURIComponent(encodedService)}`,
        });
        expect(response.statusCode).toBe(200);
        expect(response.json().service).toEqual(service);
        expect(response.json().accounts).toEqual([
            expect.objectContaining({ ref }),
        ]);
    });

    it.each([
        "service=%7B%22pluginId%22%3A%22example.connected-accounts%22%7D",
        "service=%7B%22pluginId%22%3A%22example.connected-accounts%22%2C%22localId%22%3A%22one%22%7D&service=%7B%22pluginId%22%3A%22example.connected-accounts%22%2C%22localId%22%3A%22two%22%7D",
    ])("rejects malformed or duplicate structured service queries", async (query) => {
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const response = await app.inject({
            method: "GET", url: `/v4/connect/qualified/accounts?${query}`,
        });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params" });
    });

    it("validates and persists a strict structured credential mutation", async () => {
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const mutation = {
            ref, authenticationModeId: "token",
            expectedCredentialRevision: null,
            content: { t: "plain", v: { token: "opaque" } },
            metadata: {},
        };
        const response = await app.inject({
            method: "POST", url: "/v4/connect/qualified/credential", payload: mutation,
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            success: true,
            credentialRevision: expect.any(String),
            configurationRevision: null,
        });
        await expect(readQualifiedConnectedServiceCredential({ accountId, ref })).resolves.toMatchObject({
            status: "resolved",
            credential: {
                credentialRevision: response.json().credentialRevision,
                authenticationModeId: "token",
                content: mutation.content,
                metadata: { scopes: [] },
            },
        });
    });

    it("reads an exact credential and account configuration through structured identity queries", async () => {
        const created = await createCredential(true);
        const target = { kind: "account" as const, ref };
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const credentialQuery = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref);
        const credentialResponse = await app.inject({
            method: "GET", url: `/v4/connect/qualified/credential?ref=${encodeURIComponent(credentialQuery)}`,
        });
        expect(credentialResponse.statusCode).toBe(200);
        expect(credentialResponse.json()).toEqual({
            ref, revisionSemantics: "revisioned",
            credentialRevision: created.credentialRevision,
            authenticationModeId: "token",
            configurationRevision: created.configurationRevision,
            content: { t: "plain", v: { token: "opaque" } },
            metadata: { scopes: [] },
        });
        const targetQuery = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountConfigurationTargetV4Schema, target);
        const configurationResponse = await app.inject({
            method: "GET", url: `/v4/connect/qualified/configuration?target=${encodeURIComponent(targetQuery)}`,
        });
        expect(configurationResponse.statusCode).toBe(200);
        expect(configurationResponse.json()).toEqual({
            target, authenticationModeId: "token", revisionSemantics: "revisioned",
            credentialRevision: created.credentialRevision,
            configurationRevision: created.configurationRevision,
            configurationContent: { t: "plain", v: { region: "eu" } },
        });
    });


    it("keeps an absent credential on the V4 not-found path", async () => {
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const credentialQuery = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref);
        const response = await app.inject({
            method: "GET", url: `/v4/connect/qualified/credential?ref=${encodeURIComponent(credentialQuery)}`,
        });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: "connect_credential_not_found" });
    });

    it("keeps an unsupported credential health mutation distinct from not found", async () => {
        const profileId = "retained-invalid-binding";
        const identity = resolveLegacyServiceAccountTokenIdentityFields({
            serviceId: "openai-codex", profileId, credentialKind: "oauth",
        });
        const retainedRef = {
            service: { pluginId: identity.servicePluginId, localId: identity.serviceLocalId },
            accountId: identity.connectedAccountId,
        };
        const credentialRevision = createConnectedServiceCredentialRevision();
        // This retained legacy vector is parseable but bound to the wrong service/profile.
        // Corrupt native at-rest ciphertext has a distinct HTTP500 fail-closed contract.
        const record = buildConnectedServiceCredentialRecord({
            now: 1_000, serviceId: "github", profileId: "another-profile", kind: "oauth",
            oauth: {
                accessToken: "retained-secret", refreshToken: "retained-refresh", idToken: null,
                scope: null, tokenType: "Bearer", providerAccountId: null, providerEmail: null,
            },
        });
        await db.serviceAccountToken.create({
            data: {
                accountId, vendor: "openai-codex", profileId, ...identity,
                token: Buffer.from(JSON.stringify(record), "utf8"),
                metadata: { v: 3, storage: "plain_json_v1", kind: "oauth", credentialRevision },
            },
        });
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const response = await app.inject({
            method: "PATCH", url: "/v4/connect/qualified/credential/health",
            payload: {
                ref: retainedRef, expectedCredentialRevision: credentialRevision,
                expectedConfigurationRevision: null,
                health: { v: 1, status: "needs_reauth", reconnectRequired: true, providerErrorCode: "invalid_grant" },
            },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: "connect_credential_unsupported_format" });
        expect(response.body).not.toContain("retained-secret");
        expect(await db.serviceAccountToken.count({ where: { accountId } })).toBe(1);
    });

    it("maps credential health storage-mode mismatch to invalid params", async () => {
        const created = await createCredential();
        // A retained plain envelope cannot become readable E2EE content when Account mode changes.
        await db.account.update({
            where: { id: accountId },
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
        });
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const response = await app.inject({
            method: "PATCH", url: "/v4/connect/qualified/credential/health",
            payload: {
                ref, expectedCredentialRevision: created.credentialRevision,
                expectedConfigurationRevision: null,
                health: { v: 1, status: "needs_reauth", reconnectRequired: true, providerErrorCode: "invalid_grant" },
            },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params" });
        expect(await db.serviceAccountToken.count({ where: { accountId } })).toBe(1);
    });

    it("replaces account configuration through the credential/configuration CAS owner", async () => {
        const created = await createCredential(true);
        const target = { kind: "account" as const, ref };
        const app = createTestApp();
        apps.push(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.ready();
        const patch = {
            target,
            expectedCredentialRevision: created.credentialRevision,
            expectedConfigurationRevision: created.configurationRevision,
            replacementContentEnvelope: { t: "plain" as const, v: { region: "us" } },
        };
        const response = await app.inject({
            method: "PATCH", url: "/v4/connect/qualified/configuration", payload: patch,
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            success: true, credentialRevision: created.credentialRevision,
            configurationRevision: expect.any(String),
        });
        expect(response.json().configurationRevision).not.toBe(created.configurationRevision);
        const targetQuery = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountConfigurationTargetV4Schema, target);
        const read = await app.inject({
            method: "GET", url: `/v4/connect/qualified/configuration?target=${encodeURIComponent(targetQuery)}`,
        });
        expect(read.statusCode).toBe(200);
        expect(read.json()).toMatchObject({
            target, credentialRevision: created.credentialRevision,
            configurationRevision: response.json().configurationRevision,
            configurationContent: patch.replacementContentEnvelope,
        });
        const stale = await app.inject({
            method: "PATCH", url: "/v4/connect/qualified/configuration", payload: patch,
        });
        expect(stale.statusCode).toBe(409);
        const afterStale = await app.inject({
            method: "GET", url: `/v4/connect/qualified/configuration?target=${encodeURIComponent(targetQuery)}`,
        });
        expect(afterStale.json()).toEqual(read.json());
    });
});

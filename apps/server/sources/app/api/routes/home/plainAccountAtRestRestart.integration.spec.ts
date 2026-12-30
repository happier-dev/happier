import { createHash, randomUUID } from 'node:crypto';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { HomeSettingsProjectionV1Schema } from '@happier-dev/protocol/home/governance';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1, encodeArtifactUploadFrameV1 } from '@happier-dev/transfers';

import { auth } from '@/app/auth/auth';
import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';
import { readStoredHomeSettingsForStartup } from '@/app/home/settings/homeSettings';
import {
    applyStartupHomeEnvToProcess, clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv,
} from '@/app/home/settings/startupHomeEnv';
import { readPrivateFile } from '@/storage/blob/files';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createApiServer } from '../../apiServer';
import { currentAccountStoredContentCompatibilityHeaders } from '../../testkit/accountStoredContentCompatibility';
import type { Fastify } from '../../types';
import { enableAuthentication } from '../../utils/enableAuthentication';
import { enableSchemaValidation } from '../../utils/enableSchemaValidation';
import { accountRoutes } from '../account/accountRoutes';
import { registerArtifactUploadRoutes } from '../artifacts/registerArtifactUploadRoutes';
import { registerConnectedServiceCredentialRoutesV3 } from '../connect/connectedServicesV3/registerConnectedServiceCredentialRoutesV3';
import { featuresRoutes } from '../features/featuresRoutes';
import { registerHomeSettingsRoutes } from './homeSettingsRoutes';

const keys = [
    FEATURE_ENV_KEYS.encryptionPlainAccountSettingsAtRest,
    FEATURE_ENV_KEYS.encryptionPlainAccountCredentialsAtRest,
    FEATURE_ENV_KEYS.encryptionPlainAccountArtifactsAtRest,
];

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-plain-at-rest-restart-', initAuth: true, initEncrypt: true, initFiles: true,
    });
}, 120_000);
afterAll(async () => {
    clearRuntimeHomeBaseEnv();
    await harness?.close();
});

type AtRestPolicy = 'server_sealed' | 'none';

async function bootHome(pin?: AtRestPolicy) {
    // Rebuild startup from the deployment and the same persisted Home settings on each boot.
    const deployment = harness.resetEnv({
        [FEATURE_ENV_KEYS.encryptionStoragePolicy]: 'optional',
        ...Object.fromEntries(keys.map(key => [key, pin])),
    });
    const startup = await loadStartupHomeEnv({
        env: deployment, readStored: readStoredHomeSettingsForStartup, log: () => {},
    });
    applyStartupHomeEnvToProcess(startup, process.env);
    freezeRuntimeHomeBaseEnv(process.env);

    const server = createApiServer();
    enableSchemaValidation(server);
    const app = server.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
    enableAuthentication(app);
    registerHomeSettingsRoutes(app, {
        authEmailDelivery: {
            isReady: async () => false,
            deliver: async () => ({ status: 'failed', reason: 'not_configured', detail: 'No mail transport' }),
        },
    });
    featuresRoutes(app);
    accountRoutes(app);
    registerArtifactUploadRoutes(app);
    registerConnectedServiceCredentialRoutesV3(app);
    return app;
}

it('applies plain Account at-rest settings to new writes on restart and respects deployment pins', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const token = await auth.createToken(accountId, undefined, {
        signIn: { none: 'readiness' },
        kind: 'account',
        authority: 'present_user',
        authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
    });
    const headers = { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders };

    async function checkPolicyAndNewWrites(app: Awaited<ReturnType<typeof bootHome>>, expected: AtRestPolicy, version: number) {
        const advertised = await app.inject({ url: '/v1/features' });
        expect(advertised.statusCode, advertised.body).toBe(200);
        expect.soft(advertised.json().capabilities.encryption, `advertised policy at write ${version}`).toMatchObject({
            plainAccountSettingsAtRest: expected,
            plainAccountCredentialsAtRest: expected,
        });

        const settings = { t: 'plain', v: { schemaVersion: 2 } };
        const written = await app.inject({
            method: 'POST', url: '/v2/account/settings', headers,
            payload: { content: settings, expectedVersion: version },
        });
        expect(written.statusCode, written.body).toBe(200);
        expect(written.json()).toMatchObject({ success: true, version: version + 1 });
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { settings: true } });
        const sealed = expected === 'server_sealed';
        const expectedEnvelope = sealed ? 'sealed_v1' : 'plain';
        expect.soft(JSON.parse(account.settings ?? 'null'), `Settings format at write ${version}`).toMatchObject({ t: expectedEnvelope });

        const artifactId = randomUUID();
        const blobId = randomUUID();
        const bytes = Buffer.from([0x00, 0x7f, 0xff]);
        const file = {
            blobId, sizeBytes: bytes.length, mime: 'application/octet-stream',
            sha256: createHash('sha256').update(bytes).digest('hex'),
        };
        const upload = await app.inject({
            method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1, headers: { ...headers, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
            payload: Buffer.from(encodeArtifactUploadFrameV1({
                kind: 'create', artifactId, blobId,
                header: encodePlainArtifactStoredContent({ title: 'Attachment' }),
                body: encodePlainArtifactStoredContent({ body: file }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            }, { t: 'plain', v: bytes.toString('base64') })),
        });
        expect(upload.statusCode, upload.body).toBe(200);
        const artifact = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { body: true, currentBlobId: true } });
        expect(artifact.currentBlobId).toBe(blobId);
        expect.soft(JSON.parse(Buffer.from(artifact.body).toString('utf8')), `Artifact body format at write ${version}`).toMatchObject({ t: expectedEnvelope });
        const blob = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
        const storedBytes = await readPrivateFile(blob.storageKey);
        expect.soft(JSON.parse(Buffer.from(storedBytes).toString('utf8')), `Attachment format at write ${version}`).toMatchObject(
            sealed ? { t: 'sealed_v1' } : { t: 'plain', v: bytes.toString('base64') },
        );

        const serviceId = 'openai-codex';
        const profileId = `profile-${version}`;
        const credential = await app.inject({
            method: 'POST', url: `/v3/connect/${serviceId}/profiles/${profileId}/credential`, headers,
            payload: {
                expectedCredentialRevision: null,
                content: { t: 'plain', v: {
                    v: 1, serviceId, profileId, kind: 'oauth', createdAt: 1, updatedAt: 2, expiresAt: null, token: null,
                    oauth: {
                        accessToken: 'fixture-access-token', refreshToken: 'fixture-refresh-token', idToken: null, scope: null, tokenType: null,
                        providerAccountId: null, providerEmail: null, raw: null,
                    },
                } },
            },
        });
        expect(credential.statusCode, credential.statusCode === 400 ? credential.json().error : undefined).toBe(200);
        expect(credential.json()).toMatchObject({ success: true });
        const row = await db.serviceAccountToken.findUniqueOrThrow({
            where: { accountId_vendor_profileId: { accountId, vendor: serviceId, profileId } },
            select: { token: true },
        });
        expect.soft(JSON.parse(Buffer.from(row.token).toString('utf8')).storage, `Credential format at write ${version}`)
            .toBe(sealed ? 'server_sealed_json_v1' : 'json_v1');
    }

    async function checkHome(
        app: Awaited<ReturnType<typeof bootHome>>,
        expected: { value: AtRestPolicy; running: AtRestPolicy; pending: boolean; fixed: boolean },
    ) {
        const response = await app.inject({ method: 'POST', url: '/v1/home/settings/get', headers, payload: {} });
        expect(response.statusCode).toBe(200);
        const { entries } = HomeSettingsProjectionV1Schema.parse(response.json());
        for (const key of keys) {
            expect.soft(entries.find(entry => entry.key === key), key).toMatchObject({
                value: expected.value, fixed: expected.fixed,
                applied: { value: expected.running, pending: expected.pending },
            });
        }
    }

    const running = await bootHome();
    try {
        const saved = await running.inject({
            method: 'POST', url: '/v1/home/settings/set', headers,
            payload: { expectedRevision: 0, values: Object.fromEntries(keys.map(key => [key, 'none'])) },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        await checkHome(running, { value: 'none', running: 'server_sealed', pending: true, fixed: false });
        await checkPolicyAndNewWrites(running, 'server_sealed', 0);
    } finally {
        await running.close();
    }

    const restarted = await bootHome();
    try {
        await checkHome(restarted, { value: 'none', running: 'none', pending: false, fixed: false });
        await checkPolicyAndNewWrites(restarted, 'none', 1);
    } finally {
        await restarted.close();
    }

    const pinned = await bootHome('server_sealed');
    try {
        await checkHome(pinned, { value: 'server_sealed', running: 'server_sealed', pending: false, fixed: true });
        await checkPolicyAndNewWrites(pinned, 'server_sealed', 2);
    } finally {
        await pinned.close();
    }
});

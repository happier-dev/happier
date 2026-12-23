import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';

describe('deployment environment read inline artifacts', () => {
    const serverId = `srv_${'e'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-deployment-env-inline-', initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('returns inline environment artifacts on GET /v1/deployments/environments/:id?includeArtifacts=true in 1 RTT while preserving default omitted behavior', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Single env inline artifacts', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            kind: 'v1:other:deployment-environment.v1',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Single env inline artifacts' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        const envContent = { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const envId = `env-inline-${randomUUID()}`;
        await db.deploymentEnvironment.create({ data: {
            id: envId, projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
            ...envContent,
        } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = async (includeArtifacts = false, credential: 'account' | 'api_token' = 'account') => {
                const query = new URLSearchParams({ serverId, ...(includeArtifacts ? { includeArtifacts: 'true' } : {}) });
                return app.inject({ method: 'GET', url: `/v1/deployments/environments/${envId}?${query}`,
                    headers: { 'x-test-user-id': owner.id, 'x-test-auth-token-kind': credential } });
            };
            const omitted = await read(false);
            expect(omitted.statusCode, omitted.body).toBe(200);
            expect(omitted.json()).toMatchObject({ ok: true, environment: { id: envId } });
            expect(omitted.json()).not.toHaveProperty('artifacts');

            const access: Array<Readonly<{ model?: string; args: unknown }>> = [];
            const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
                if (action.startsWith('find') || action === 'queryRaw') access.push({ model, args });
            } });
            try {
                const bundled = await read(true);
                expect(bundled.statusCode, bundled.body).toBe(200);
                expect(bundled.json()).toMatchObject({
                    ok: true,
                    environment: { id: envId },
                    artifacts: [{ id: envContent.contentArtifactId, bodyVersion: 1 }],
                });
                expect(bundled.json().artifacts).toHaveLength(1);
                const bodyReads = access.flatMap(({ model, args }) => {
                    const query = args as Readonly<{ where?: { id?: unknown }; select?: { body?: boolean } }>;
                    return model === 'Artifact' && query.select?.body === true ? [query.where?.id] : [];
                });
                expect(bodyReads).toEqual([{ in: [envContent.contentArtifactId] }]);
            } finally { stop(); }

            const scoped = await read(true, 'api_token');
            expect(scoped.statusCode).toBe(403);
            expect(scoped.json()).toEqual({ error: 'present_user_required' });
        });
    });
});

import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DeploymentEnvironmentCreateResultV1Schema,
    DeploymentEnvironmentDeleteResultV1Schema, DeploymentTargetLinkResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    createDeploymentBrokerGrantResourceIdV1, DeploymentBrokerGrantCloseV1Schema,
    type DeploymentBrokerGrantCloseV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

const serverId = `srv_${'a'.repeat(32)}`;
const pluginId = 'happier.deploy.vercel';
const brokerOrigin = 'https://private-broker.invalid';
const harnessEnv = {
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    AUTH_REQUIRED_LOGIN_PROVIDERS: '',
    HAPPIER_SQL_TELEMETRY: '1',
    HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
};

function stubBrokerClose(isAvailable: () => boolean) {
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture-submit-token');
    const submitted: DeploymentBrokerGrantCloseV1[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) !== `${brokerOrigin}${DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1}`) {
            throw new Error('Unexpected Broker transport URL');
        }
        submitted.push(DeploymentBrokerGrantCloseV1Schema.parse(JSON.parse(String(init?.body))));
        return isAvailable()
            ? Response.json({ ok: true, resourceRevision: 1 })
            : Response.json({ ok: false, errorCode: 'broker_operation_unavailable' }, { status: 503 });
    }));
    return submitted;
}

async function withRetainedRuntimeLinks(size: number, run: (fixture: {
    active: readonly { contentArtifactId: string; close: DeploymentBrokerGrantCloseV1 }[];
    deleteEnvironment: () => PromiseLike<LightMyRequestResponse>;
    environmentId: string;
    revision: number;
}) => Promise<void>) {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const repository = { nameWithOwner: 'example/backend', defaultBranch: 'main' } as const;
    const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
        serverId, requestKey: randomUUID(), name: 'Hosted Git deployment', audience: [],
        repository: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository, protocol: 'https',
        },
    }));
    if (!source.ok) throw new Error(source.error);
    const person = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        const post = (url: string, payload: object) => app.inject({
            method: 'POST', url, headers: { authorization: `Bearer ${person}` }, payload,
        });
        const created = await post('/v1/deployments/environments', {
            serverId, projectSourceId: source.source.id, requestKey: randomUUID(), controllerMachineId: null,
            name: 'Hosted Git deployment', purpose: 'standard', protection: 'nonProduction',
            deployerMode: 'managers', definition: { from: 'repository', ref: repository.defaultBranch },
        });
        expect(created.statusCode, created.body).toBe(200);
        const environment = DeploymentEnvironmentCreateResultV1Schema.parse(created.json());
        if (!environment.ok) throw new Error(environment.error);
        const { environmentId } = environment;
        const path = `/v1/deployments/environments/${environmentId}`;
        const closes = new Map<string, DeploymentBrokerGrantCloseV1>();
        let revision = environment.revision;
        let selected: { targetLinkId: string; targetLinkRevision: number } | undefined;
        for (let index = 0; index < size; index++) {
            const resourceId = createDeploymentBrokerGrantResourceIdV1(randomUUID());
            const response = await post(`${path}/targets`, {
                serverId, environmentId, expectedRevision: revision, requestKey: randomUUID(),
                role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                ...(selected ? { replacesLinkId: selected.targetLinkId, expectedTargetLinkRevision: selected.targetLinkRevision } : {}),
                hostedProvider: { t: 'plain', v: {
                    credentialPrincipal: { kind: 'account', accountId: account.id,
                        purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                        target: { kind: 'hosted', hostedCredential: { resourceId, resourceRevision: 1 } } },
                    providerIdentity: { providerAccountId: 'team_exact', providerResourceId: `project_${index}`, providerEnvironment: 'production' },
                    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                    sourceMethod: 'gitIntegration', repositoryAccess: { status: 'ready',
                        repository: { kind: 'github', deployment: 'https://github.com', repository: repository.nameWithOwner } },
                } },
            });
            expect(response.statusCode, response.body).toBe(200);
            const linked = DeploymentTargetLinkResultV1Schema.parse(response.json());
            if (!linked.ok) throw new Error(linked.error);
            selected = linked;
            revision = linked.revision;
            closes.set(linked.targetLinkId, { operation: 'grant.close', resourceId,
                homeId: serverId, accountId: account.id, projectSourceId: source.source.id,
                environmentId, targetLinkId: linked.targetLinkId });
        }
        const rows = await db.deploymentTargetLink.findMany({
            where: { environmentId, deletedAt: null, detachedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, contentArtifactId: true },
        });
        expect(rows).toHaveLength(size);
        const input = { serverId, environmentId, expectedRevision: revision, requestKey: randomUUID(), detachKeepRunning: true };
        await run({ active: rows.map(row => {
            if (row.contentArtifactId === null) throw new Error('Expected live Target Link content');
            return { contentArtifactId: row.contentArtifactId, close: closes.get(row.id)! };
        }),
            deleteEnvironment: () => post(`${path}/delete`, input), environmentId, revision });
    }, { authentication: 'real' });
}

function expectDeleted(response: LightMyRequestResponse,
    environmentId: string, revision: number, pendingBrokerGrantCloses?: readonly DeploymentBrokerGrantCloseV1[],
) {
    expect(response.statusCode, response.body).toBe(200);
    expect(DeploymentEnvironmentDeleteResultV1Schema.parse(response.json())).toEqual({
        ok: true, environmentId, revision: revision + 1, detached: true,
        ...(pendingBrokerGrantCloses ? { pendingBrokerGrantCloses } : {}),
    });
}

describe('hosted deployment Broker grant close cost', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-deployment-broker-close-cost-', initEncrypt: true, initAuth: true, env: harnessEnv,
        });
    }, 180_000);

    afterAll(async () => { await harness?.close(); });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it.each([2, 20])('batches Artifact reads and replays the ordered closes for %i retained runtime links', async size => {
        let brokerAvailable = false;
        const submitted = stubBrokerClose(() => brokerAvailable);
        await withRetainedRuntimeLinks(size, async ({ active, deleteEnvironment, environmentId, revision }) => {
            const expected = active.map(({ close }) => close);
            const measured = await captureSqlTelemetry(deleteEnvironment);
            expectDeleted(measured.result, environmentId, revision, expected);
            expect(submitted).toEqual(expected);

            submitted.length = 0;
            brokerAvailable = true;
            const replay = await captureSqlTelemetry(deleteEnvironment);
            expectDeleted(replay.result, environmentId, revision);
            expect(submitted).toEqual(expected);
            function reads(summary: typeof measured.summary) {
                expect(summary?.sqlCount).toBeGreaterThan(0);
                return Object.fromEntries(['Artifact', 'PublicSessionShare'].map(table => [
                    table, summary?.sqlFingerprints?.reduce((count, item) =>
                        count + (item.verb === 'SELECT' && item.table === table ? item.count : 0), 0),
                ]));
            }
            const firstReads = reads(measured.summary);
            const replayReads = reads(replay.summary);
            console.info('DEPLOYMENT_BROKER_CLOSE_COST', JSON.stringify({
                size, firstSql: measured.summary?.sqlCount, replaySql: replay.summary?.sqlCount, firstReads, replayReads,
            }));
            expect(replayReads).toEqual({ Artifact: 0, PublicSessionShare: 0 });
            expect(firstReads).toEqual({ Artifact: 1, PublicSessionShare: 1 });
        });
    });

    it('closes valid siblings in order while omitting unavailable and stale content', async () => {
        const submitted = stubBrokerClose(() => false);
        await withRetainedRuntimeLinks(4, async ({ active, deleteEnvironment, environmentId, revision }) => {
            const [first, unavailable, stale, last] = active;
            // Keep each physical row and its Link reference, but make one invisible to all live reads
            // and advance the other past the Link's exact content revision.
            await db.artifact.update({ where: { id: unavailable!.contentArtifactId }, data: { deletedAt: new Date() } });
            await db.artifact.update({ where: { id: stale!.contentArtifactId }, data: { bodyVersion: { increment: 1 } } });
            const expected = [first!.close, last!.close];
            expectDeleted(await deleteEnvironment(), environmentId, revision, expected);
            expect(submitted).toEqual(expected);
        });
    });
});

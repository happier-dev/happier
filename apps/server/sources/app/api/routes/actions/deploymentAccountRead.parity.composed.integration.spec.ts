import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { Server } from 'socket.io';

import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionApi';
import {
    DEPLOYMENT_DATA_PAGE_ACTION_ID_V1,
    DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_GET_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentDataPageSuccessV1Schema,
    DeploymentDomainPageSuccessV1Schema,
    DeploymentEnvironmentListResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MCP_PROTOCOL_VERSION_2025_11_25 } from '@happier-dev/protocol/mcp/protocol2026V1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { connect } from '../../../../../../../packages/sdk/src/index';
import { repoRootDir } from '../../../../../../../packages/tests/src/testkit/paths';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerDeploymentRoutes } from '../deployments/deploymentRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { registerRemoteMcpRoutes } from '../mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '../mcp/remoteMcpTestWire';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const actionId = DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1;

async function issuePat(accountId: string): Promise<string> {
    const pat = await auth.createApiToken({ accountId, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(accountId, 'Deployment read parity'), grant: API_TOKEN_FULL_GRANT_V1 });
    return pat.token;
}

async function createEnvironment(accountId: string, serverId: string, name: string) {
    const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
        serverId, requestKey: randomUUID(), name, audience: [],
    }));
    if (!source.ok) throw new Error(source.error);
    const content = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
        header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: name })),
        body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) })),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!content.ok) throw new Error(content.error);
    return db.deploymentEnvironment.create({ data: {
        projectSourceId: source.source.id, createdByAccountId: accountId, protection: 'nonProduction', purpose: 'standard',
        deployerMode: 'managers', contentArtifactId: content.artifact.id,
        contentHeaderVersion: content.artifact.headerVersion, contentBodyVersion: content.artifact.bodyVersion,
    } });
}

describe('targetless PAT Deployment Environment reads', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let endpoint: string;
    let serverId: string;
    let ownerPat: string;
    let outsiderPat: string;
    let environmentId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-deployment-read-parity-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        serverId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        ownerPat = await issuePat(owner.id);
        outsiderPat = await issuePat(outsider.id);
        const first = await createEnvironment(owner.id, serverId, 'Owner deployment Environment');
        environmentId = first.id;

        app = createAuthenticatedTestApp({ authentication: 'real' });
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server() });
        registerExternalActionRoutes(app, { dispatch });
        registerRemoteMcpRoutes(app, { dispatch });
        registerDeploymentRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        featuresRoutes(app);
        endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
    }, 120_000);

    afterAll(async () => {
        try { await app?.close(); } finally { await harness?.close(); }
    });

    function injectAction(token: string, id: string, input: object) {
        return app.inject({ method: 'POST', url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${id}`,
            headers: { authorization: `Bearer ${token}` }, payload: { v: 1, requestId: randomUUID(), input } });
    }

    async function executeHttp(token: string, id: string, input: object) {
        const response = await injectAction(token, id, input);
        expect(response.statusCode, response.body).toBe(200);
        return response.json().execution as { ok: boolean; result?: unknown; errorCode?: string };
    }

    async function readHttp(token: string) {
        const execution = await executeHttp(token, actionId, { serverId });
        expect(execution).toMatchObject({ ok: true });
        return execution.result;
    }

    async function readSdk(token: string) {
        const client = connect({ endpoint, token });
        try { return await client.actions.execute(actionId, { serverId }); } finally { await client.close(); }
    }

    async function readMcp(token: string) {
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
            headers: { authorization: `Bearer ${token}`, 'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_11_25 },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                name: 'action_execute', arguments: { actionId, input: { serverId } },
            } },
        }));
        expect(response.statusCode, response.body).toBe(200);
        const message = readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        const result: unknown = JSON.parse(message.result.content[0].text);
        expect(message.result.isError, JSON.stringify(result)).not.toBe(true);
        return result;
    }

    function runCli(token: string, profile: string, id: string, input: object) {
        return promisify(execFile)(process.execPath, [
            '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', 'apps/cli/src/index.ts',
            'actions', 'invoke', id, '--input-json', JSON.stringify(input), '--json',
        ], { cwd: repoRootDir(), env: { ...process.env, HAPPIER_HOME_DIR: join(harness.baseDir, profile),
            HAPPIER_SERVER_URL: endpoint, HAPPIER_LOCAL_SERVER_URL: endpoint, HAPPIER_PUBLIC_SERVER_URL: endpoint,
            HAPPIER_TOKEN: token, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined, HAPPIER_CLI_UPDATE_CHECK: '0' } });
    }

    async function readCli(token: string, profile: string) {
        const { stdout } = await runCli(token, profile, actionId, { serverId });
        const response = JSON.parse(stdout);
        expect(response).toMatchObject({ ok: true });
        return response.data as unknown;
    }

    async function expectResults(token: string, profile: string, ids: readonly string[]) {
        const results = await Promise.allSettled([
            readHttp(token), readSdk(token), readMcp(token), readCli(token, profile),
        ]);
        const projections = results.map(result => result.status === 'fulfilled'
            ? DeploymentEnvironmentListResultV1Schema.parse(result.value)
            : { failure: String(result.reason) });
        for (const [index, surface] of ['HTTP', 'SDK', 'external MCP', 'CLI'].entries()) {
            expect.soft(projections[index], surface).toMatchObject({ ok: true, items: ids.map(id => ({ id })) });
        }
        expect(projections[0]).toEqual(projections[1]);
        expect(projections[0]).toEqual(projections[2]);
        expect(projections[0]).toEqual(projections[3]);
    }

    it('returns the same owned Environment over HTTP, SDK, external MCP and CLI with one PAT', async () => {
        await expectResults(ownerPat, 'owner-cli', [environmentId]);
    }, 120_000);

    it('returns no Environments to a PAT from another Account over all four entry points', async () => {
        await expectResults(outsiderPat, 'outsider-cli', []);
    }, 120_000);

    it('serves neighboring Account reads and their typed refusals without a Machine target', async () => {
        const home = { serverId };
        const environment = { ...home, environmentId };
        const missingReceipt = { ...environment, deploymentId: randomUUID() };
        const reads = [
            [DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, environment, { ok: true, result: { environment: { id: environmentId } } }],
            [DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, environment, { ok: true, result: { items: [] } }],
            [DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, environment, { ok: true, result: { domains: [] } }],
            [DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1, home, { ok: true, result: { items: [] } }],
            [DEPLOYMENT_DATA_PAGE_ACTION_ID_V1, home, { ok: true, result: { items: [{ environment: { id: environmentId } }] } }],
            [DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, missingReceipt, { ok: false, errorCode: 'deployment_unavailable' }],
            [DEPLOYMENT_DOMAIN_GET_ACTION_ID_V1, { ...environment, domainId: randomUUID() }, { ok: false, errorCode: 'deployment_unavailable' }],
        ] as const;
        for (const [id, input, expected] of reads) {
            expect.soft(await executeHttp(ownerPat, id, input), id).toMatchObject(expected);
        }
        await expect(runCli(ownerPat, 'refusal-cli', DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, missingReceipt)).rejects.toMatchObject({
            stdout: expect.stringContaining('"deployment_unavailable"'),
        });
    }, 120_000);

    it('continues domain and data pages after Deployment opt-out and refuses a new deploy', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await issuePat(owner.id);
        const environments = await Promise.all(['First', 'Second'].map(name => createEnvironment(owner.id, serverId, name)));
        const domains = [];
        for (const environment of environments) {
            const content = async (kind: string) => {
                const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                    header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Page fixture' })),
                    body: decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                });
                if (!artifact.ok) throw new Error(artifact.error);
                return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: artifact.artifact.headerVersion,
                    contentBodyVersion: artifact.artifact.bodyVersion };
            };
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
                hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
                ...await content('deployment-target-link.v1'),
            } });
            domains.push(await db.deploymentDomain.create({ data: {
                environmentId: environment.id, targetLinkId: link.id, createdByAccountId: owner.id, state: 'pending',
                ...await content('deployment-domain.v1'),
            } }));
        }
        const first = { serverId, limit: 1 };
        const domainPage = DeploymentDomainPageSuccessV1Schema.parse((await executeHttp(token, DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1, first)).result);
        const dataPage = DeploymentDataPageSuccessV1Schema.parse((await executeHttp(token, DEPLOYMENT_DATA_PAGE_ACTION_ID_V1, first)).result);
        if (!domainPage.nextCursor || !dataPage.nextCursor) throw new Error('Expected both first pages to return a cursor');

        vi.stubEnv('HAPPIER_FEATURE_DEPLOYMENTS__ENABLED', '0');
        try {
            const start = await injectAction(token, DEPLOYMENT_DEPLOY_ACTION_ID_V1, {
                serverId, environmentId: environments[0].id, requestKey: randomUUID(),
            });
            expect(start.statusCode).toBe(409);
            expect(ExternalActionHttpErrorSchema.parse(start.json())).toMatchObject({ code: 'target_unavailable' });
            const [nextDomains, nextData] = await Promise.all([
                injectAction(token, DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1, { ...first, cursor: domainPage.nextCursor }),
                injectAction(token, DEPLOYMENT_DATA_PAGE_ACTION_ID_V1, { ...first, cursor: dataPage.nextCursor }),
            ]);
            expect.soft(nextDomains.statusCode, nextDomains.body).toBe(200);
            expect.soft(nextData.statusCode, nextData.body).toBe(200);
            if (nextDomains.statusCode === 200) {
                const page = DeploymentDomainPageSuccessV1Schema.parse(nextDomains.json().execution.result);
                expect(page.nextCursor).toBeNull();
                expect([...domainPage.items, ...page.items].map(item => item.domain.id).sort()).toEqual(domains.map(domain => domain.id).sort());
            }
            if (nextData.statusCode === 200) {
                const page = DeploymentDataPageSuccessV1Schema.parse(nextData.json().execution.result);
                expect(page.nextCursor).toBeNull();
                expect([...dataPage.items, ...page.items].map(item => item.environment.id).sort()).toEqual(environments.map(environment => environment.id).sort());
            }
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

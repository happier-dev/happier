import { generateKeyPairSync } from 'node:crypto';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ActionExecutorContext, ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => vi.restoreAllMocks());

const OWNER_ID = 'owner';
const SOURCE_ID = 'src_move_1';
const TEAM_ID = 'team_target_1';
const HOME_ID = 'srv_home';
const HOME_URL = 'https://home.test';

function createStoredArtifact(detail: ReturnType<typeof createDeploymentEnvironmentDetailV1>) {
    const { environment, content } = detail;
    if (!content) throw new Error('Expected Environment content in fixture');
    return {
        id: environment.contentArtifactId,
        ownerAccountId: OWNER_ID,
        access: 'owner',
        publicAudience: 'none',
        encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: environment.contentHeaderVersion,
        bodyVersion: environment.contentBodyVersion,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
    };
}

function createTwoEnvironmentFixture() {
    const detail1 = createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({
            id: 'env_1',
            serverId: HOME_ID,
            projectSourceId: SOURCE_ID,
            contentArtifactId: 'art_env_1',
            owner: { kind: 'account', accountId: OWNER_ID },
        }),
    });
    const detail2 = createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({
            id: 'env_2',
            serverId: HOME_ID,
            projectSourceId: SOURCE_ID,
            contentArtifactId: 'art_env_2',
            owner: { kind: 'account', accountId: OWNER_ID },
        }),
    });
    return {
        details: [detail1, detail2] as const,
        storedById: new Map([
            [detail1.environment.contentArtifactId, createStoredArtifact(detail1)],
            [detail2.environment.contentArtifactId, createStoredArtifact(detail2)],
        ]),
    };
}

async function runInTestHome(fn: (profileId: string) => Promise<void>) {
    await withConfiguredDaemonTestHome({
        prefix: 'happier-team-move-batch-',
        env: { HAPPIER_SERVER_URL: HOME_URL, HAPPIER_WEBAPP_URL: HOME_URL },
    }, async () => {
        const profileId = configuration.activeServerId;
        await updateSettings(settings => ({
            ...settings,
            servers: {
                ...settings.servers,
                [profileId]: {
                    id: profileId,
                    name: 'Home',
                    serverUrl: HOME_URL,
                    webappUrl: HOME_URL,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                    homeConnectionDescriptorAuthority: 'exact',
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: HOME_ID,
                        canonicalServerUrl: HOME_URL,
                        revision: 1,
                        endpoints: [{ kind: 'https', url: HOME_URL }],
                    },
                },
            },
        }));
        await fn(profileId);
    });
}

function stubTeamMoveHttp(
    fixture: ReturnType<typeof createTwoEnvironmentFixture>,
    options?: Readonly<{ failArtifactId?: string }>,
) {
    const batchArtifactReads: Array<readonly string[]> = [];
    const scalarArtifactGets: string[] = [];
    const unexpectedCalls: string[] = [];
    const [detail1, detail2] = fixture.details;

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/account/encryption/currentness')) {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (path.endsWith('/account/encryption')) {
            return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        }
        if (path === '/v3/automations') {
            return { status: 200, data: { automations: [], nextCursor: null } };
        }
        if (path.startsWith('/v1/artifacts/')) {
            const artifactId = decodeURIComponent(path.slice('/v1/artifacts/'.length));
            scalarArtifactGets.push(artifactId);
            if (options?.failArtifactId === artifactId) {
                return { status: 403, data: { error: 'forbidden' } };
            }
            const stored = fixture.storedById.get(artifactId);
            if (!stored) return { status: 404, data: { error: 'not_found' } };
            return { status: 200, data: stored };
        }
        unexpectedCalls.push(`GET ${path}`);
        throw new Error(`Unexpected GET ${path}`);
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts/read') {
            const artifactIds = (body as { artifactIds: readonly string[] }).artifactIds;
            batchArtifactReads.push([...artifactIds]);
            return {
                status: 200,
                data: {
                    items: artifactIds.map(artifactId => {
                        if (options?.failArtifactId === artifactId) {
                            return { artifactId, ok: false, status: 403, error: 'artifact_access_forbidden', retryable: false };
                        }
                        const stored = fixture.storedById.get(artifactId);
                        if (!stored) return { artifactId, ok: false, status: 404, error: 'artifact_not_found', retryable: false };
                        return { artifactId, ok: true, artifact: stored, recipientCensus: null };
                    }),
                },
            };
        }
        if (path === '/v3/automations/query') {
            return { status: 200, data: { automations: [], nextCursor: null } };
        }
        if (path.includes('/api-tokens')) {
            return { status: 200, data: { tokens: [] } };
        }
        unexpectedCalls.push(`POST ${path}`);
        throw new Error(`Unexpected POST ${path}`);
    });

    vi.spyOn(axios, 'request').mockImplementation(async (request) => {
        const method = (request.method ?? 'GET').toUpperCase();
        const parsed = new URL(request.url!);
        const path = parsed.pathname;
        if (method === 'GET' && path === `/v1/projects/sources/${SOURCE_ID}`) {
            return {
                status: 200,
                data: {
                    ok: true,
                    canManage: true,
                    source: {
                        id: SOURCE_ID,
                        revision: 1,
                        name: 'Source',
                        owner: { kind: 'account', accountId: OWNER_ID },
                        audience: [],
                        createdByAccountId: OWNER_ID,
                    },
                },
            };
        }
        if (method === 'GET' && path === `/v1/projects/${SOURCE_ID}/deployment-defaults`) {
            return {
                status: 200,
                data: { ok: true, projectSourceId: SOURCE_ID, sourceRevision: 1, revision: 0, content: null },
            };
        }
        if (method === 'GET' && path === '/v1/deployments/environments') {
            return {
                status: 200,
                data: { ok: true, items: [detail1.environment, detail2.environment], nextCursor: null },
            };
        }
        if (method === 'GET' && path === `/v1/deployments/environments/${detail1.environment.id}`) {
            return {
                status: 200,
                data: { ok: true, environment: detail1.environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [] },
            };
        }
        if (method === 'GET' && path === `/v1/deployments/environments/${detail2.environment.id}`) {
            return {
                status: 200,
                data: { ok: true, environment: detail2.environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [] },
            };
        }
        if (method === 'GET' && (
            path === `/v1/deployments/environments/${detail1.environment.id}/deployments`
            || path === `/v1/deployments/environments/${detail2.environment.id}/deployments`
        )) {
            return { status: 200, data: { ok: true, items: [], nextCursor: null } };
        }
        for (const { environment } of [detail1, detail2]) {
            if (method === 'GET' && path === `/v1/deployments/environments/${environment.id}/domains`) {
                return { status: 200, data: { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null } };
            }
        }
        if (method === 'GET' && path.startsWith('/v1/machines/') && path.endsWith('/access')) {
            const machineId = decodeURIComponent(path.slice('/v1/machines/'.length, -'/access'.length));
            const custodian = { accountId: OWNER_ID, displayName: 'Owner' };
            return {
                status: 200,
                data: {
                    machineId,
                    custodian,
                    access: {
                        custodian,
                        role: 'manage',
                        resourceMode: 'plain',
                        accessState: 'ready',
                    },
                    canManage: true,
                    grants: [],
                    ownDirectGrant: false,
                    ownAccessSources: [],
                },
            };
        }
        if (path.includes('/api-tokens')) {
            return { status: 200, data: { tokens: [] } };
        }
        if (path === '/v3/automations' || path === '/v3/automations/query') {
            return { status: 200, data: { automations: [], nextCursor: null } };
        }
        if (path.includes('/triggers')) {
            return { status: 200, data: { sets: [] } };
        }
        unexpectedCalls.push(`${method} ${path}`);
        throw new Error(`Unexpected request ${method} ${path}`);
    });

    return { batchArtifactReads, scalarArtifactGets, unexpectedCalls };
}

function createEffectiveCliDeps(profileId: string) {
    const token = `header.${Buffer.from(JSON.stringify({ sub: OWNER_ID })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const { privateKey } = generateKeyPairSync('ed25519');
    const externalActionMachineRequestPrivateKey = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const externalActionMachineInstallationId = 'inst_team_move_test';
    const accountDeps = createAccountServerActionDeps({
        token,
        credentials,
        serverId: profileId,
        serverIdentityId: HOME_ID,
        serverHttpBaseUrl: HOME_URL,
        externalActionMachineRequestPrivateKey,
        externalActionMachineInstallationId,
    });
    let deps: ReturnType<typeof createCliActionDeps>;
    deps = createCliActionDeps({
        token,
        credentials,
        sessionId: '',
        mode: 'plain',
        ctx: null,
        serverId: profileId,
        serverIdentityId: HOME_ID,
        serverHttpBaseUrl: HOME_URL,
        externalActionMachineRequestPrivateKey,
        externalActionMachineInstallationId,
        resolveServerFeaturesSnapshot: () => ({
            status: 'ready',
            provenance: 'authenticated',
            features: FeaturesResponseSchema.parse({
                features: { automations: { enabled: true }, workflows: { enabled: true } },
                capabilities: {},
            }),
        }),
    }, () => ({ ...deps, ...accountDeps }));
    return deps;
}

it('reads multiple Environment artifacts in one batch POST /v1/artifacts/read on the ordinary Account path', async () => {
    await runInTestHome(async (profileId) => {
        const fixture = createTwoEnvironmentFixture();
        const { batchArtifactReads, scalarArtifactGets, unexpectedCalls } = stubTeamMoveHttp(fixture);
        const deps = createEffectiveCliDeps(profileId);

        const input = {
            serverId: HOME_ID,
            sourceId: SOURCE_ID,
            expectedRevision: 1,
            teamId: TEAM_ID,
            requestKey: 'move-batch-1',
        };
        const result = await deps.prepareHostReviewedChildren!({
            actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
            input,
            context: { surface: 'cli', runtimeAccountId: OWNER_ID } satisfies ActionExecutorContext,
        });

        expect(result, JSON.stringify({ result, unexpectedCalls })).toMatchObject({
            children: expect.any(Array),
            approvalPreview: {
                moveToTeam: {
                    teamId: TEAM_ID,
                    environments: [
                        expect.objectContaining({ environmentId: 'env_1' }),
                        expect.objectContaining({ environmentId: 'env_2' }),
                    ],
                },
            },
        });
        expect(batchArtifactReads).toEqual([['art_env_1', 'art_env_2']]);
        expect(scalarArtifactGets).toEqual([]);
    });
});

it('preserves per-item failures from batch POST /v1/artifacts/read', async () => {
    await runInTestHome(async (profileId) => {
        const fixture = createTwoEnvironmentFixture();
        const { batchArtifactReads, scalarArtifactGets, unexpectedCalls } = stubTeamMoveHttp(fixture, { failArtifactId: 'art_env_2' });
        const deps = createEffectiveCliDeps(profileId);

        const result = await deps.prepareHostReviewedChildren!({
            actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
            input: {
                serverId: HOME_ID,
                sourceId: SOURCE_ID,
                expectedRevision: 1,
                teamId: TEAM_ID,
                requestKey: 'move-batch-fail-1',
            },
            context: { surface: 'cli', runtimeAccountId: OWNER_ID } satisfies ActionExecutorContext,
        });

        expect(result, JSON.stringify({ result, unexpectedCalls })).toMatchObject({
            ok: false,
            errorCode: 'artifact_read_unavailable',
            failureCause: {
                phase: 'artifacts.read',
                errorCode: null,
                httpStatus: 403,
            },
        });
        expect(batchArtifactReads).toEqual([['art_env_1', 'art_env_2']]);
        expect(scalarArtifactGets).toEqual([]);
    });
});

it('preserves signed requester external-execution authorization path and per-item failures', async () => {
    await runInTestHome(async (profileId) => {
        const fixture = createTwoEnvironmentFixture();
        const { batchArtifactReads, scalarArtifactGets, unexpectedCalls } = stubTeamMoveHttp(fixture);
        const deps = createEffectiveCliDeps(profileId);

        const requesterReads: string[] = [];
        const docById = new Map(
            fixture.details.map(detail => [
                detail.environment.contentArtifactId,
                {
                    artifactId: detail.environment.contentArtifactId,
                    document: {
                        artifactId: detail.environment.contentArtifactId,
                        revision: {
                            headerVersion: detail.environment.contentHeaderVersion,
                            bodyVersion: detail.environment.contentBodyVersion,
                        },
                        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
                        body: JSON.stringify(detail.content),
                    },
                },
            ]),
        );

        const makeAuth = (failId?: string): ExternalActionExecutionAuthorizationV1 => ({
            v: 1,
            token: 'ext-token',
            binding: {
                actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
                accountId: OWNER_ID,
                principalId: OWNER_ID,
                serverIdentityId: HOME_ID,
                inputDigest: 'digest',
                issuedAtMs: Date.now(),
                expiresAtMs: Date.now() + 60_000,
            } as unknown as ExternalActionExecutionAuthorizationV1['binding'],
            requesterAccountProjection: {
                accountId: OWNER_ID,
                serverId: profileId,
                isCurrent: async () => true,
                readArtifact: async (ref: { artifactId: string }) => {
                    requesterReads.push(ref.artifactId);
                    if (failId === ref.artifactId) {
                        throw Object.assign(new Error('forbidden'), { code: 'forbidden' });
                    }
                    return (docById.get(ref.artifactId) ?? null) as never;
                },
            } as unknown as NonNullable<ExternalActionExecutionAuthorizationV1['requesterAccountProjection']>,
            requesterHttpProjection: {
                accountId: OWNER_ID,
                serverId: profileId,
                serverIdentityId: HOME_ID,
                serverHttpBaseUrl: HOME_URL,
                isCurrent: async () => true,
                createRequestHeaders: async () => ({ authorization: 'Bearer ext-token' }),
            },
        });

        const input = {
            serverId: HOME_ID,
            sourceId: SOURCE_ID,
            expectedRevision: 1,
            teamId: TEAM_ID,
            requestKey: 'move-ext-1',
        };
        await deps.prepareHostReviewedChildren!({
            actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
            input,
            context: {
                surface: 'cli',
                runtimeAccountId: OWNER_ID,
                externalActionExecutionAuthorization: makeAuth(),
                externalActionTarget: { kind: 'machine', machineId: fixture.details[0].environment.controllerMachineId },
            },
        });

        expect(requesterReads).toEqual(['art_env_1', 'art_env_2']);
        expect(batchArtifactReads).toEqual([]);
        expect(scalarArtifactGets).toEqual([]);

        const failResult = await deps.prepareHostReviewedChildren!({
            actionId: PROJECT_SOURCE_MOVE_TO_TEAM_ACTION_ID_V1,
            input: { ...input, requestKey: 'move-ext-fail-1' },
            context: {
                surface: 'cli',
                runtimeAccountId: OWNER_ID,
                externalActionExecutionAuthorization: makeAuth('art_env_2'),
                externalActionTarget: { kind: 'machine', machineId: fixture.details[0].environment.controllerMachineId },
            },
        });
        expect(failResult, JSON.stringify({ failResult, unexpectedCalls })).toMatchObject({
            ok: false,
            errorCode: 'deployment_content_unavailable',
        });
        expect(batchArtifactReads).toEqual([]);
        expect(scalarArtifactGets).toEqual([]);
    });
});

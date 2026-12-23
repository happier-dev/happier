import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk';

import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import {
    PLUGIN_MANIFEST as OPENCODE_PLUGIN_MANIFEST,
} from '@happier-dev/plugins-opencode/manifest';

import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import {
    createRunnerDaemonPluginServicesHost,
    projectRunnerDaemonPluginServicesFailure,
} from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import {
    AGENT_RUNTIME_DAEMON_SERVICES_PATH,
    AgentRuntimeDaemonServiceRequestV1Schema,
    AgentRuntimeDaemonServiceResponseV1Schema,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
    createAgentRuntimeDaemonServiceAuthorityPath,
    publishAgentRuntimeDaemonServiceAuthority,
} from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import {
    createAgentSessionRunnerFactoryBinding,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import {
    createDaemonPluginSecretCustodyRouter,
} from '@/plugins/runtime/context/secrets';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { verifyRunnerAgentBindingAgainstGeneration } from '@/plugins/runtime/runner/loadRetainedAgentRuntimeLeaf';
import {
    createImmutablePluginGenerationRecordFromSource,
    persistValidatedAgentSessionRunnerFactories,
    prepareImmutablePluginGeneration,
} from '@/plugins/store/registry/generationStore';

import { createRunnerManagedServiceInvocationOwner } from './createRunnerManagedServiceInvocationOwner';
import { authorizeResolvedAgentNativeExecLaunchForHost } from './exec';
import {
    createManagedServiceEndpointProjectionV1,
} from './managedServiceEndpointProjection';
import {
    resolveRunnerManagedServiceDeclaredSecret,
} from './runnerManagedServiceDeclaredSecretAuthority';
import type { PluginInvocationServicesSeed } from './types';
import { buildOpenCodeManagedServerSpawnSpec } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/spawnSpec';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../../../../../../packages/plugins/opencode/src/agent/systemTool';

const EXTERNAL_OPENCODE_PLUGIN_MANIFEST = {
    ...OPENCODE_PLUGIN_MANIFEST,
    id: 'acme.opencode-declared-secret',
};

const SECRET_ID = 'opencodeServerPassword';
const SESSION_ID = 'session-declared-secret';
const RUNNER = Object.freeze({
    pid: 4_242,
    processStartTimeMs: 1_717_171_717_000,
    processCommandHash: 'c'.repeat(64),
    snapshotIdentity: 'snapshot:runner-declared-secret',
});

const connectedAccounts = Object.freeze({}) as ConnectedAccountsService;

type Cleanup = () => Promise<void>;
const cleanups: Cleanup[] = [];

afterEach(async () => {
    while (cleanups.length > 0) {
        await cleanups.pop()?.().catch(() => undefined);
    }
});

async function listen(server: Server): Promise<number> {
    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    cleanups.push(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return (server.address() as AddressInfo).port;
}

async function closeServer(server: Server): Promise<void> {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw.trim() ? JSON.parse(raw) as unknown : null;
}

/**
 * The exact production daemon-side owner behind a real HTTP daemon-service
 * endpoint. Only the capability check and transport are re-created here; the
 * declaration lookup, custody and revision all run their real code.
 */
function createStubDaemon(input: Readonly<{
    paths: ReturnType<typeof resolvePluginStorePaths>;
    binding: Parameters<
        typeof createRunnerManagedServiceInvocationOwner
    >[0]['retainedAgent'];
    capability: string;
    /** A case-specific daemon owner answer; undefined falls through. */
    respond?(
        operation: ReturnType<typeof AgentRuntimeDaemonServiceRequestV1Schema.parse>['operation'],
    ): Promise<unknown>;
}>) {
    const secretRequests: string[] = [];
    /**
     * Lets one case answer the pre-dispatch revalidation differently from the
     * live custody state, which is the only way to observe whether the runner
     * actually obeys this daemon's currentness answer.
     */
    const revalidateAnswer: {
        status: 'current' | 'stale' | 'unavailable' | null;
    } = { status: null };
    const server = createServer((request, response) => {
        void (async () => {
            if (request.url !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) {
                response.writeHead(404).end();
                return;
            }
            if (
                request.headers['x-happier-daemon-token']
                !== input.capability
            ) {
                response.writeHead(401).end();
                return;
            }
            const parsed = AgentRuntimeDaemonServiceRequestV1Schema
                .safeParse(await readJsonBody(request));
            if (!parsed.success) {
                response.writeHead(400).end();
                return;
            }
            const operation = parsed.data.operation;
            const owned = await input.respond?.(operation);
            if (owned !== undefined) {
                if (owned === null) {
                    response.writeHead(501).end();
                    return;
                }
                response
                    .writeHead(200, { 'content-type': 'application/json' })
                    .end(JSON.stringify(owned));
                return;
            }
            const result = await (async () => {
                if (operation.kind === 'managed_server.endpoint.publish') {
                    return {
                        kind: 'managed_server.endpoint',
                        status: 'published',
                        projectionToken:
                            createManagedServiceEndpointProjectionV1(
                                operation.projection,
                            ).projectionToken,
                    };
                }
                if (operation.kind === 'managed_server.endpoint.release') {
                    return {
                        kind: 'managed_server.endpoint',
                        status: 'released',
                        released: true,
                    };
                }
                if (operation.kind !== 'managed_server.secret.read') {
                    return null;
                }
                secretRequests.push(operation.phase);
                if (
                    operation.phase === 'revalidate'
                    && revalidateAnswer.status !== null
                ) {
                    return {
                        kind: 'managed_server.secret',
                        requestId: operation.requestId,
                        status: revalidateAnswer.status,
                    };
                }
                return {
                    kind: 'managed_server.secret',
                    requestId: operation.requestId,
                    ...await resolveRunnerManagedServiceDeclaredSecret({
                        paths: input.paths,
                        attested: await verifyRunnerAgentBindingAgainstGeneration({ paths: input.paths, binding: input.binding }),
                        request: {
                            phase: operation.phase,
                            secretId: operation.secretId,
                            canonicalOrigin: operation.canonicalOrigin,
                            ...(operation.expectedRevision
                                ? {
                                    expectedRevision:
                                        operation.expectedRevision,
                                }
                                : {}),
                        },
                    }),
                };
            })();
            if (!result) {
                response.writeHead(501).end();
                return;
            }
            const body = AgentRuntimeDaemonServiceResponseV1Schema.parse({
                ok: true,
                result,
            });
            response
                .writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify(body));
        })().catch(() => {
            response.writeHead(500).end();
        });
    });
    return { server, secretRequests, revalidateAnswer };
}

function createAttachedService() {
    const requests: Readonly<{
        url: string;
        authorization: string | null;
    }>[] = [];
    const server = createServer((request, response) => {
        requests.push(Object.freeze({
            url: request.url ?? '',
            authorization: request.headers.authorization ?? null,
        }));
        response
            .writeHead(200, { 'content-type': 'application/json' })
            .end('[]');
    });
    return { server, requests };
}

async function prepareRetainedAgentFixture(withSecretDeclarations = true) {
    const happyHomeDir = await mkdtemp(join(
        tmpdir(),
        'happier-declared-secret-home-',
    ));
    const sourceRootPath = await mkdtemp(join(
        tmpdir(),
        'happier-declared-secret-source-',
    ));
    cleanups.push(async () => {
        await rm(happyHomeDir, { recursive: true, force: true });
        await rm(sourceRootPath, { recursive: true, force: true });
    });
    const paths = resolvePluginStorePaths({ happyHomeDir });
    await mkdir(join(sourceRootPath, '.happier-plugin'), { recursive: true });
    await mkdir(join(sourceRootPath, 'agent'), { recursive: true });
    await writeFile(
        join(sourceRootPath, '.happier-plugin', 'plugin.json'),
        JSON.stringify(withSecretDeclarations ? EXTERNAL_OPENCODE_PLUGIN_MANIFEST : {
            ...EXTERNAL_OPENCODE_PLUGIN_MANIFEST,
            secrets: [],
            contributes: {
                ...EXTERNAL_OPENCODE_PLUGIN_MANIFEST.contributes,
                settings: (EXTERNAL_OPENCODE_PLUGIN_MANIFEST.contributes.settings ?? []).map(settings => ({
                    ...settings, fields: settings.fields.map(field => ({ ...field, secret: undefined })),
                })),
            },
        }),
        'utf8',
    );
    await writeFile(
        join(sourceRootPath, 'agent', 'runtime.mjs'),
        'export function createRuntime() { throw new Error("unused"); }',
        'utf8',
    );
    const immutableGenerationId = `declared-secret-${createHash('sha256')
        .update(sourceRootPath)
        .digest('hex')
        .slice(0, 16)}`;
    const record = await createImmutablePluginGenerationRecordFromSource({
        pluginId: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id,
        sourceRootPath,
        manifestRelativePath: '.happier-plugin/plugin.json',
        distribution: { kind: 'localPath', canonicalPath: sourceRootPath },
        updatePolicy: 'allowed',
        createdAtMs: 1,
        immutableGenerationId,
    });
    await prepareImmutablePluginGeneration({ paths, sourceRootPath, record });
    const locator = {
        module: './agent/runtime',
        export: 'createRuntime',
        runtimeApiVersion: 1 as const,
    };
    await persistValidatedAgentSessionRunnerFactories({
        paths,
        record,
        manifestAuthority: 'external',
        factories: [{
            localAgentId: 'opencode',
            locator,
            normalizedModulePath: 'agent/runtime.mjs',
            loadMode: 'immutable-js',
        }],
    });
    const retainedAgent = createAgentSessionRunnerFactoryBinding({
        v: 1,
        pluginId: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id,
        pluginVersion: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.version,
        agentId: 'opencode',
        localAgentId: 'opencode',
        sourceCustody: {
            kind: 'managed',
            immutableGenerationId,
            installSource: 'localPath',
        },
        locator,
        normalizedModulePath: 'agent/runtime.mjs',
        loadMode: 'immutable-js',
    });
    return { happyHomeDir, paths, retainedAgent };
}

function daemonSecretCustody(
    fixture: Awaited<ReturnType<typeof prepareRetainedAgentFixture>>,
) {
    const custody = createDaemonPluginSecretCustodyRouter({
        paths: fixture.paths,
        resolveDeviceLocalSecretStorage: async () =>
            await readOrCreateDeviceLocalSecretStorage({
                path: join(
                    fixture.happyHomeDir,
                    'device-local-secret-key.json',
                ),
            }),
    }).resolve({
        pluginId: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id,
        declaration: {
            id: SECRET_ID,
            custody: 'daemon',
            managedServiceOrigin: {
                endpointSettingId: 'opencodeServerBaseUrl',
            },
        },
    });
    if (!custody) throw new Error('Expected daemon secret custody');
    return custody;
}

function invocationSeed(
    fixture: Awaited<ReturnType<typeof prepareRetainedAgentFixture>>,
): PluginInvocationServicesSeed {
    if (fixture.retainedAgent.sourceCustody.kind !== 'managed') {
        throw new Error('Expected managed retained Agent fixture');
    }
    return Object.freeze({
        plugin: {
            id: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id,
            version: EXTERNAL_OPENCODE_PLUGIN_MANIFEST.version,
        },
        contribution: {
            id: 'opencode',
            qualifiedId: `${EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id}/agents/opencode`,
        },
        occurrenceId: createPluginRuntimeOccurrenceId(
            EXTERNAL_OPENCODE_PLUGIN_MANIFEST.id,
        ),
        sourceCustody: fixture.retainedAgent.sourceCustody,
        correlationId: 'declared-secret-correlation',
        surface: 'agent',
        session: { id: SESSION_ID },
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
    });
}

function basic(password: string): string {
    return `Basic ${Buffer.from(
        `opencode:${password}`,
        'utf8',
    ).toString('base64')}`;
}

function bindAttachedManagedServices(
    owner: Awaited<ReturnType<typeof createRunnerManagedServiceInvocationOwner>>,
    fixture: Awaited<ReturnType<typeof prepareRetainedAgentFixture>>,
) {
    const seed = invocationSeed(fixture);
    const local = owner.owners.createOperationServices(seed, {
        filesystemRoots: {
            pluginData: join(fixture.happyHomeDir, 'plugin-data'),
            workspace: fixture.happyHomeDir,
            projects: new Map(),
        },
        hostAccessRequests: owner.hostAccessRequests,
    });
    return owner.bindManagedServices({
        seed,
        agent: {
            exec: local.exec,
            connectedAccounts,
            invocationId: 'declared-secret-invocation',
            // Attach needs no native launch. Keep the canonical finalizer so
            // this declaration-only fixture cannot authorize one accidentally.
            authorizePreparedLaunch: (launch, signal) =>
                authorizeResolvedAgentNativeExecLaunchForHost(
                    local.exec, launch, signal, undefined, 'managedService',
                ),
        },
        managedProvider: null,
    });
}

describe('runner managed-service declared-secret authority', () => {
    it('resolves the credential only from the current daemon and never locally', async () => {
        const fixture = await prepareRetainedAgentFixture();
        const attached = createAttachedService();
        const attachPort = await listen(attached.server);
        const attachBaseUrl = `http://127.0.0.1:${attachPort}`;
        const custody = daemonSecretCustody(fixture);
        await custody.set({
            secretId: SECRET_ID,
            value: 'hunter2',
            canonicalOrigin: attachBaseUrl,
        });

        const capabilityA = 'A'.repeat(43);
        const daemonA = createStubDaemon({
            paths: fixture.paths,
            binding: fixture.retainedAgent,
            capability: capabilityA,
        });
        const daemonAPort = await listen(daemonA.server);
        const authorityPath =
            await createAgentRuntimeDaemonServiceAuthorityPath({
                happyHomeDir: fixture.happyHomeDir,
                publicReleaseRing: 'stable',
            });
        const publishAuthority = async (
            capability: string,
            httpPort: number,
        ) => {
            await publishAgentRuntimeDaemonServiceAuthority({
                happyHomeDir: fixture.happyHomeDir,
                publicReleaseRing: 'stable',
                path: authorityPath,
                sessionId: SESSION_ID,
                runner: RUNNER,
                retainedAgent: fixture.retainedAgent,
                httpPort,
                capability,
                readPluginHardRevocationRevision: async () => 0,
            });
        };
        await publishAuthority(capabilityA, daemonAPort);

        const owner = await createRunnerManagedServiceInvocationOwner({
            paths: fixture.paths,
            authority: {
                happyHomeDir: fixture.happyHomeDir,
                publicReleaseRing: 'stable',
                path: authorityPath,
                sessionId: SESSION_ID,
                runner: RUNNER,
                retainedAgent: fixture.retainedAgent,
            },
            retainedAgent: fixture.retainedAgent,
        });
        cleanups.push(async () => {
            await owner.owners.dispose();
        });
        const managedServices = bindAttachedManagedServices(owner, fixture);
        const handle = await managedServices.supervise({
            id: 'opencode-server',
            mode: { kind: 'attach', baseUrl: attachBaseUrl },
            clientAccess: {
                kind: 'declaredSecretBasic',
                username: 'opencode',
                passwordSecretId: SECRET_ID,
            },
        });

        await handle.request({ pathAndQuery: '/session?limit=1' });
        expect(attached.requests.at(-1)?.authorization).toBe(basic('hunter2'));
        expect(daemonA.secretRequests).toContain('read');

        // Daemon A→B with the same retained runner and handle. B's live
        // custody state — not the value A already served — decides the next
        // credential-bearing request.
        await custody.set({
            secretId: SECRET_ID,
            value: 'rotated-secret',
            canonicalOrigin: attachBaseUrl,
        });
        const capabilityB = 'B'.repeat(43);
        const daemonB = createStubDaemon({
            paths: fixture.paths,
            binding: fixture.retainedAgent,
            capability: capabilityB,
        });
        const daemonBPort = await listen(daemonB.server);
        await publishAuthority(capabilityB, daemonBPort);
        await closeServer(daemonA.server);
        const daemonASecretRequestsAtRotation = daemonA.secretRequests.length;

        await handle.request({ pathAndQuery: '/session?limit=2' });
        expect(attached.requests.at(-1)?.authorization)
            .toBe(basic('rotated-secret'));
        expect(daemonB.secretRequests).toContain('read');
        expect(daemonA.secretRequests).toHaveLength(
            daemonASecretRequestsAtRotation,
        );

        // Daemon-channel loss: no credential-bearing call reaches the attached
        // service at all, even though the encrypted store on this machine
        // still holds a usable secret.
        await closeServer(daemonB.server);
        const attachedRequestsBeforeLoss = attached.requests.length;
        await expect(handle.request({ pathAndQuery: '/session?limit=3' }))
            .rejects.toMatchObject({
                code: 'plugin_managed_service_unavailable',
            });
        expect(attached.requests).toHaveLength(attachedRequestsBeforeLoss);
        expect(
            (await custody.get(SECRET_ID, {
                canonicalOrigin: attachBaseUrl,
            }))?.value,
        ).toBe('rotated-secret');
    });

    it('obeys the current daemon pre-dispatch revalidation before every credential-bearing request', async () => {
        const fixture = await prepareRetainedAgentFixture();
        const attached = createAttachedService();
        const attachPort = await listen(attached.server);
        const attachBaseUrl = `http://127.0.0.1:${attachPort}`;
        const custody = daemonSecretCustody(fixture);
        await custody.set({
            secretId: SECRET_ID,
            value: 'hunter2',
            canonicalOrigin: attachBaseUrl,
        });

        const capability = 'C'.repeat(43);
        const daemon = createStubDaemon({
            paths: fixture.paths,
            binding: fixture.retainedAgent,
            capability,
        });
        const daemonPort = await listen(daemon.server);
        const authorityPath =
            await createAgentRuntimeDaemonServiceAuthorityPath({
                happyHomeDir: fixture.happyHomeDir,
                publicReleaseRing: 'stable',
            });
        await publishAgentRuntimeDaemonServiceAuthority({
            happyHomeDir: fixture.happyHomeDir,
            publicReleaseRing: 'stable',
            path: authorityPath,
            sessionId: SESSION_ID,
            runner: RUNNER,
            retainedAgent: fixture.retainedAgent,
            httpPort: daemonPort,
            capability,
            readPluginHardRevocationRevision: async () => 0,
        });

        const owner = await createRunnerManagedServiceInvocationOwner({
            paths: fixture.paths,
            authority: {
                happyHomeDir: fixture.happyHomeDir,
                publicReleaseRing: 'stable',
                path: authorityPath,
                sessionId: SESSION_ID,
                runner: RUNNER,
                retainedAgent: fixture.retainedAgent,
            },
            retainedAgent: fixture.retainedAgent,
        });
        cleanups.push(async () => {
            await owner.owners.dispose();
        });
        const handle = await bindAttachedManagedServices(owner, fixture).supervise({
            id: 'opencode-server',
            mode: { kind: 'attach', baseUrl: attachBaseUrl },
            clientAccess: {
                kind: 'declaredSecretBasic',
                username: 'opencode',
                passwordSecretId: SECRET_ID,
            },
        });

        // Positive twin: the same reachable daemon answering `current` lets the
        // credential through, so the refusal below cannot be a broken feature.
        daemon.revalidateAnswer.status = 'current';
        await handle.request({ pathAndQuery: '/session?limit=1' });
        expect(attached.requests.at(-1)?.authorization).toBe(basic('hunter2'));
        expect(daemon.secretRequests).toContain('revalidate');

        // The value on this machine is still perfectly usable and the daemon is
        // still reachable; only its currentness answer changed. The runner is
        // not the authority, so no credential-bearing call may leave it.
        daemon.revalidateAnswer.status = 'stale';
        const attachedRequestsBeforeStale = attached.requests.length;
        await expect(handle.request({ pathAndQuery: '/session?limit=2' }))
            .rejects.toMatchObject({
                code: 'plugin_managed_service_unavailable',
            });
        expect(attached.requests).toHaveLength(attachedRequestsBeforeStale);
    });

    it.each([true, false])('reads daemon origin slots with declarations=%s while separating foreign origins and stale revisions', async declared => {
        const fixture = await prepareRetainedAgentFixture(declared);
        const custody = daemonSecretCustody(fixture);
        const origin = 'http://127.0.0.1:4312';
        await custody.set({
            secretId: SECRET_ID,
            value: 'hunter2',
            canonicalOrigin: origin,
        });
        const resolve = async (
            request: Parameters<
                typeof resolveRunnerManagedServiceDeclaredSecret
            >[0]['request'],
        ) => await resolveRunnerManagedServiceDeclaredSecret({
            paths: fixture.paths,
            attested: await verifyRunnerAgentBindingAgainstGeneration({ paths: fixture.paths, binding: fixture.retainedAgent }),
            request,
        });

        const read = await resolve({
            phase: 'read',
            secretId: SECRET_ID,
            canonicalOrigin: origin,
        });
        expect(read).toMatchObject({ status: 'resolved', value: 'hunter2' });
        const revision = read.status === 'resolved' ? read.revision : '';
        await expect(resolve({
            phase: 'revalidate',
            secretId: SECRET_ID,
            canonicalOrigin: origin,
            expectedRevision: revision,
        })).resolves.toEqual({ status: 'current' });

        await expect(resolve({
            phase: 'read',
            secretId: 'notDeclared',
            canonicalOrigin: origin,
        })).resolves.toMatchObject({ status: 'resolved', value: null });
        await expect(resolve({
            phase: 'read',
            secretId: SECRET_ID,
            canonicalOrigin: 'http://127.0.0.1:9999',
        })).resolves.toMatchObject({ status: 'resolved', value: null });

        await custody.set({
            secretId: SECRET_ID,
            value: 'rotated-secret',
            canonicalOrigin: origin,
        });
        await expect(resolve({
            phase: 'revalidate',
            secretId: SECRET_ID,
            canonicalOrigin: origin,
            expectedRevision: revision,
        })).resolves.toEqual({ status: 'stale' });
    });
});

describe('runner managed-service Agent supervision authority', () => {
    /** Supervise an Agent launch whose daemon authorization answer is chosen by the case. */
    async function superviseAgentLaunch(answer: 'admit' | 'untyped' | 'typed' | 'isolationNotReady') {
        const fixture = await prepareRetainedAgentFixture();
        const unavailable = createUnavailablePluginServices();
        const host = createRunnerDaemonPluginServicesHost({
            async createInvocation() {
                return {
                    services: unavailable,
                    resourceDescriptors: {},
                    subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [],
                        resourceWatches: [], notificationPreferencesWatch: false },
                    agentIsolation: { read: () => answer === 'isolationNotReady' ? {
                        enabled: true, status: { kind: 'applying', phase: 'runtime_replacement' }, workspaceRoots: [],
                    } : undefined, requesterIdentity: { kind: 'owner_person', requester: {
                        serverId: 'srv_home', accountId: 'owner', machineId: 'machine', installationId: 'installation',
                    } } },
                    dispose() {},
                    authorizeOperation: () => true,
                    executeCurrentGlobalAction: unavailable.actions.execute,
                    currentGlobalMcp: unavailable.mcp,
                    currentGlobalExternalSessions: unavailable.sessions.external,
                };
            },
        });
        cleanups.push(async () => { await host.dispose(); });
        const supervision = new AbortController();
        cleanups.push(async () => { supervision.abort(); });
        const authorizedInvocations: string[] = [];
        const daemonRefusals: ReturnType<typeof projectRunnerDaemonPluginServicesFailure>[] = [];
        const capability = 'S'.repeat(43);
        const daemon = createStubDaemon({
            paths: fixture.paths,
            binding: fixture.retainedAgent,
            capability,
            async respond(operation) {
                if (operation.kind !== 'managed_server.supervision.authorize') return undefined;
                // The stub daemon answers a throwing handler with a bare 500, like the control route.
                if (answer === 'untyped') throw new Error('daemon handler failed');
                // The daemon's Agent-scope rule (startDaemonSessionControlRuntime):
                // the operation claim names the admitted PluginServices invocation.
                try {
                    await host.authorizeManagedAgentServiceSupervision({
                        sessionId: SESSION_ID, runner: RUNNER, retainedAgent: fixture.retainedAgent,
                        invocationId: answer === 'typed' ? 'not-the-prepared-invocation' : operation.operationClaimId ?? '',
                    });
                } catch (error) {
                    const refusal = projectRunnerDaemonPluginServicesFailure(error, 'dispatch');
                    daemonRefusals.push(refusal);
                    return { ok: false, error: refusal };
                }
                authorizedInvocations.push(operation.operationClaimId ?? '');
                // This case decides admission only; stop before the native launch.
                supervision.abort();
                return null;
            },
        });
        const port = await listen(daemon.server);
        const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({
            happyHomeDir: fixture.happyHomeDir, publicReleaseRing: 'stable',
        });
        await publishAgentRuntimeDaemonServiceAuthority({
            happyHomeDir: fixture.happyHomeDir, publicReleaseRing: 'stable', path: authorityPath,
            sessionId: SESSION_ID, runner: RUNNER, retainedAgent: fixture.retainedAgent,
            httpPort: port, capability, readPluginHardRevocationRevision: async () => 0,
        });
        const owner = await createRunnerManagedServiceInvocationOwner({
            paths: fixture.paths,
            authority: {
                happyHomeDir: fixture.happyHomeDir, publicReleaseRing: 'stable', path: authorityPath,
                sessionId: SESSION_ID, runner: RUNNER, retainedAgent: fixture.retainedAgent,
            },
            retainedAgent: fixture.retainedAgent,
        });
        cleanups.push(async () => { await owner.owners.dispose(); });
        // Production Session seeds correlate by Session id; the daemon
        // invocation id is allocated per preparation.
        const seed = Object.freeze({ ...invocationSeed(fixture), correlationId: SESSION_ID });
        const local = owner.owners.createOperationServices(seed, {
            filesystemRoots: {
                pluginData: join(fixture.happyHomeDir, 'plugin-data'),
                workspace: fixture.happyHomeDir,
                projects: new Map(),
            },
            hostAccessRequests: owner.hostAccessRequests,
        });
        const invocationId = randomUUID();
        const lifetime = new AbortController();
        cleanups.push(async () => { lifetime.abort(); });
        const services = await prepareRunnerDaemonPluginServices({
            invocationId,
            signal: lifetime.signal,
            dispatch: async operation => decodeRunnerDaemonPluginServiceWireValueV1((await host.dispatch({
                sessionId: SESSION_ID, runner: RUNNER, retainedAgent: fixture.retainedAgent, operation,
            })).value),
            // Mirrors the runner Agent source adapter.
            bindManagedServices: bindingInput => owner.bindManagedServices({
                seed,
                agent: {
                    authorizePreparedLaunch: bindingInput.authorizePreparedLaunch,
                    connectedAccounts: bindingInput.connectedAccounts,
                    exec: bindingInput.exec,
                    invocationId: bindingInput.invocationId,
                },
                managedProvider: bindingInput.managedProvider,
            }),
            local,
        });

        const spec = buildOpenCodeManagedServerSpawnSpec({
            id: 'opencode-server', dialect: 'v1', systemToolId: OPEN_CODE_SYSTEM_TOOL_ID,
        });
        const outcome = await services.managedServices.supervise(spec, { signal: supervision.signal })
            .then(() => null, (error: unknown) => error);
        return { outcome, daemonRefusals, authorizedInvocations, invocationId };
    }

    it('authorizes an Agent managed-server launch against the daemon invocation that prepared its services', async () => {
        const { outcome, daemonRefusals, authorizedInvocations, invocationId } = await superviseAgentLaunch('admit');
        expect(daemonRefusals).toEqual([]);
        expect(authorizedInvocations).toEqual([invocationId]);
        expect(outcome).toMatchObject({ code: 'plugin_operation_aborted' });
    });

    it('carries an untyped daemon failure with its status instead of an invented authorization refusal', async () => {
        const { outcome } = await superviseAgentLaunch('untyped');
        expect(outcome).toBeInstanceOf(PluginError);
        expect((outcome as PluginError).details).toMatchObject({
            cause: { code: 'native_agent_privileged_effect_outcome_unknown' },
        });
        expect((outcome as PluginError).data.failureCause).toMatchObject({
            phase: 'agent_runtime.daemon_response',
            errorCode: 'native_agent_privileged_effect_outcome_unknown',
            httpStatus: 500,
        });
    });

    it('passes the daemon typed refusal through unchanged', async () => {
        const { outcome, daemonRefusals, authorizedInvocations } = await superviseAgentLaunch('typed');
        expect(authorizedInvocations).toEqual([]);
        expect(daemonRefusals).toHaveLength(1);
        expect((outcome as PluginError).details).toMatchObject({ cause: { code: daemonRefusals[0]?.code } });
        expect((outcome as PluginError).data.failureCause).toMatchObject({ errorCode: daemonRefusals[0]?.code });
    });

    it('preserves the settled managed supervision isolation failure cause', async () => {
        const { outcome, daemonRefusals, authorizedInvocations } = await superviseAgentLaunch('isolationNotReady');
        expect(authorizedInvocations).toEqual([]);
        expect(daemonRefusals).toHaveLength(1);
        const [refusal] = daemonRefusals;
        expect(refusal).toMatchObject({ code: 'agent_isolation_unavailable', retryable: false,
            cause: { code: 'agent_isolation_unavailable', stage: 'dispatch' },
            failureCause: { errorCode: 'agent_isolation_unavailable' } });
        expect(outcome).toBeInstanceOf(PluginError);
        expect((outcome as PluginError).details).toMatchObject({ cause: refusal?.cause });
        expect((outcome as PluginError).data.failureCause).toEqual(refusal?.failureCause);
    });
});

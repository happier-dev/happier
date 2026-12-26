import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createRequesterHopAccount, createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createServer, type Server } from 'node:http';
import { Server as SocketIoServer } from 'socket.io';
import { randomUUID } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import {
    EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeSchema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
    MachineServicesDetailResultV1Schema,
    createActionExecutor,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    type ActionExecuteResult,
    type AutomationEventStoredDefinitionProjectionV1,
    type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { createSavedHealthChecksHost } from './savedHealthChecks';
import { readSavedBuiltinHealthCheckAction } from '../../../../../packages/plugins/machine-services/src/actionIds';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { MachineRpcTargetNotCurrentError, callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import type { StoredCredentials } from '@/persistence';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const servers: Server[] = [];
const channels: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
    while (channels.length > 0) {
        await channels.pop()!.close();
    }
    while (servers.length > 0) {
        const server = servers.pop()!;
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

function createObserverIdentities() {
    return createRequesterHopFixture({
        installed: { accountId: 'installed-observer-owner', kind: 'terminal', tokenEpoch: 7 },
        requester: { accountId: 'requester-bob', kind: 'account', tokenEpoch: 7, storedSession: true },
        foreign: { accountId: 'outsider-eve', kind: 'account', tokenEpoch: 7, storedSession: true },
        sessionId: 'sess-bob-agent-1',
    });
}

function readSub(authorizationHeader: string | undefined): string | null {
    if (!authorizationHeader?.startsWith('Bearer ')) return null;
    const parts = authorizationHeader.slice('Bearer '.length).split('.');
    if (parts.length < 2) return null;
    try {
        const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as { sub?: unknown };
        return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
        return null;
    }
}

async function createAdoptedSource(sourceConfig: HealthCheckSourceConfigV1, observerMachineId: string) {
    const caller = { pluginId: 'happier.machine.services', machineId: observerMachineId, materializationId: 'installed' };
    const abort = new AbortController();
    const invocationAbort = new AbortController();
    const eventRef = { pluginId: caller.pluginId, localId: 'health-status' };
    const binding = {
        v: 1 as const,
        automationId: 'automation',
        triggerId: 'trigger',
        triggerRevision: 1,
        triggerKind: 'pluginEvent' as const,
        eventRef,
        sourceSelectorId: '11111111-1111-4111-8111-111111111111',
    };
    const stored: AutomationEventStoredDefinitionProjectionV1 = {
        automationId: binding.automationId,
        triggerId: binding.triggerId,
        triggerRevision: 1,
        eventRef,
        sourceSelectorId: binding.sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        payloadSchema: { type: 'object' },
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain',
            binding,
            definition: {
                v: 1,
                sourceInstanceId: 'health:subject',
                sourceConfig,
                displayLabel: 'Service checks',
                filter: null,
                maximumObservationAgeMs: null,
            },
        }),
    };
    const sourceCustody = { kind: 'managed' as const, immutableGenerationId: 'generation', installSource: 'archive' as const };
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials: createObserverIdentities().installed.credentials,
        caller,
        occurrenceId: 'occurrence',
        sourceCustody,
        transport: { kind: 'checkpointedPull' },
        occurrenceSignal: abort.signal,
        isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        resolveAccountEncryptionCurrentness: async () => ({
            mode: 'plain',
            version: 1,
            signingKeyFingerprint: 'aemk1_signing',
            contentKeyFingerprint: null,
            updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        }),
        resolveAccountEncryptionMaterial: async () => null,
        readStoredDefinitions: async () => ({
            kind: 'page',
            revision: '1',
            definitions: [stored],
            nextCursor: null,
            eventDeclarationRelease: {
                release: { pluginId: caller.pluginId, version: '0.0.0' },
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            },
        }),
    });
    expect(await owner.refresh()).toEqual({ kind: 'adopted', revision: '1' });
    const seed: PluginInvocationServicesSeed = {
        plugin: { id: caller.pluginId, version: '0.0.0' },
        contribution: { id: 'health/http', qualifiedId: `${caller.pluginId}/actions/health/http` },
        occurrenceId: 'occurrence',
        sourceCustody,
        correlationId: 'correlation',
        surface: 'cli',
        signal: invocationAbort.signal,
        retirementSignal: abort.signal,
        resolveCurrentPluginMaterializationRef: () => caller,
        isOccurrenceCurrent: () => true,
    };
    return {
        seed,
        owner,
        observer: { machineId: observerMachineId, installationId: `${observerMachineId}-installation` },
    };
}

function makeServiceDetail(serviceId: string, override?: Readonly<{ unavailableReason?: 'denied' | 'unsupported'; failureCause?: { phase: string; errorClass: string; errorCode: string; httpStatus: number } }>) {
    return MachineServicesDetailResultV1Schema.parse({
        kind: 'service',
        service: {
            serviceId,
            name: 'Healthy native service',
            authority: 'machine',
            lifecyclePurpose: 'deployment',
            generation: 'gen-1',
            state: 'running',
            watchId: serviceId,
            watchRevision: '1',
            native: { phase: 'running', readiness: 'not_reported' },
            nativeInstance: {
                adapter: { pluginId: 'happier.machine.services', localId: 'systemd' },
                nativeResourceId: `${serviceId}.service`,
            },
            capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
            ...(override?.unavailableReason ? { unavailableReason: override.unavailableReason } : {}),
            ...(override?.failureCause ? { failureCause: override.failureCause } : {}),
        },
    });
}

async function createSubjectHomeServer(options: Readonly<{
    homeId: string;
    subjectMachineId: string;
    subjectCustodianAccountId: string;
    allowedAccounts: ReadonlySet<string>;
    onDetail: (request: Readonly<{
        requesterAccountId: string;
        input: unknown;
        authorization?: ExternalActionExecutionAuthorizationV1;
        envelope: unknown;
    }>) => ActionExecuteResult;
}>) {
    const seed = new Uint8Array(32).fill(41);
    const publicKey = ed25519.getPublicKey(seed);
    const privateKey = new Uint8Array([...seed, ...publicKey]);
    const subjectInstallationId = `${options.subjectMachineId}-installation`;
    const authHeaders: Array<{ path: string; accountId: string | null }> = [];
    let deliveredBody: unknown;

    const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const accountId = readSub(req.headers.authorization);
        authHeaders.push({ path: url.pathname, accountId });
        res.setHeader('Content-Type', 'application/json');

        if (url.pathname === '/ping') {
            res.end(JSON.stringify({ status: 'ok' }));
            return;
        }
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            res.end(JSON.stringify(FeaturesResponseSchema.parse({
                features: {},
                capabilities: { serverIdentity: { serverIdentityId: options.homeId } },
            })));
            return;
        }
        if (url.pathname === '/v1/account/encryption/currentness') {
            res.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 0 })));
            return;
        }
        if (url.pathname === '/v1/account/encryption') {
            res.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
            return;
        }
        if (url.pathname === '/v1/account/profile') {
            res.end(JSON.stringify({ id: accountId ?? 'unknown', timestamp: Date.now() }));
            return;
        }
        if (url.pathname === '/v2/account/settings') {
            res.end(JSON.stringify({ content: null, version: 0 }));
            return;
        }
        if (url.pathname === '/v1/account/settings') {
            res.end(JSON.stringify({ settings: null, settingsVersion: 0 }));
            return;
        }
        if (url.pathname === '/v1/machines' || url.pathname === `/v1/machines/${options.subjectMachineId}`) {
            const allowed = accountId !== null && options.allowedAccounts.has(accountId);
            const row = {
                id: options.subjectMachineId,
                kind: 'persistent',
                label: 'Subject Machine',
                active: true,
                revokedAt: null,
                replacedByMachineId: null,
                activeAt: Date.now(),
                createdAt: Date.now(),
                updatedAt: Date.now(),
                seq: 1,
                metadata: JSON.stringify({ installationId: subjectInstallationId, installationPublicKey: Buffer.from(publicKey).toString('base64') }),
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
                dataEncryptionKey: null,
                encryptionMode: 'plain',
                installationId: subjectInstallationId,
                ...installationKeysAnswerFixture({ publicKey, secretKey: privateKey }, subjectInstallationId),
                installationPublicKey: Buffer.from(publicKey).toString('base64'),
                access: {
                    accessState: 'ready',
                    resourceMode: 'plain',
                    role: accountId === options.subjectCustodianAccountId ? 'manage' : 'use',
                    custodian: { accountId: options.subjectCustodianAccountId, displayName: 'Subject Custodian' },
                },
            };
            if (url.pathname === '/v1/machines') {
                res.end(JSON.stringify(allowed ? [row] : []));
            } else if (allowed) {
                res.end(JSON.stringify({ machine: row }));
            } else {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'machine_not_found' }));
            }
            return;
        }
        if (url.pathname === bindExternalActionExecutionAuthorizationHttpPathV1('machines.services.detail')) {
            if (!accountId || !options.allowedAccounts.has(accountId)) {
                res.statusCode = 403;
                res.end(JSON.stringify({ error: 'credential_scope_denied' }));
                return;
            }
            const parsed = JSON.parse(rawBody) as { machineId: string; envelope: unknown };
            const envelope = ExternalActionRequestEnvelopeSchema.parse(parsed.envelope);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: `minted-detail-proof-${randomUUID()}`,
                installationRecipient: installationRecipientAnswerFixture({ publicKey, secretKey: privateKey }, subjectInstallationId),
                binding: {
                    accountId,
                    custodianAccountId: options.subjectCustodianAccountId,
                    authentication: { kind: 'account', tokenEpoch: 7 },
                    accountEncryptionMode: 'plain',
                    serverIdentityId: options.homeId,
                    machineId: options.subjectMachineId,
                    installationId: subjectInstallationId,
                    actionId: 'machines.services.detail',
                    requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    target: envelope.target,
                },
            });
            res.end(JSON.stringify(authorization));
            return;
        }
        if (url.pathname === `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}machines.services.detail`) {
            if (!accountId || !options.allowedAccounts.has(accountId)) {
                res.statusCode = 403;
                res.end(JSON.stringify({ error: 'credential_scope_denied' }));
                return;
            }
            const body = JSON.parse(rawBody) as Record<string, unknown>;
            deliveredBody = body;
            const wrapped = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const envelope = wrapped.success ? wrapped.data.envelope : ExternalActionRequestEnvelopeSchema.parse(body);
            const input = envelope.v === 1 ? envelope.input : undefined;
            const execution = options.onDetail({
                requesterAccountId: accountId,
                input,
                authorization: wrapped.success ? wrapped.data.executionAuthorization : undefined,
                envelope,
            });
            res.end(JSON.stringify({
                v: 1,
                actionId: 'machines.services.detail',
                requestId: envelope.requestId,
                execution,
            }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `unexpected_path:${url.pathname}` }));
    });
    servers.push(server);
    const io = new SocketIoServer(server, { path: '/v1/updates' });
    channels.push({ close: () => new Promise<void>(resolve => io.close(() => resolve())) });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port');
    const channel = await createRequesterCurrentnessSocketHarness();
    channels.push(channel);
    return {
        url: `http://127.0.0.1:${address.port}`,
        privateKey,
        publicKey,
        subjectInstallationId,
        authHeaders,
        readDeliveredBody: () => deliveredBody,
    };
}

describe('saved health-check observer -> subject machines.services.detail requester transport (Row 40)', () => {
    const homeId = 'home-row40';
    const observerMachineId = 'observer-machine';
    const subjectMachineId = 'subject-machine';
    const serviceId = 'postgres-native';
    const check = {
        checkId: 'http',
        kind: { pluginId: 'happier.machine.services', localId: 'http' },
        binding: { kind: 'healthCheck' as const },
        config: { endpoint: 'https://service.example.test/health', expectStatus: 200 },
        periodMs: 1000,
        consecutiveFailuresBeforeAlerting: 1,
    };

    it('reaches the exact subject service from a second observer Machine using admitted requester context (distinct from installed Account) and preserves Agent Session caller', async () => {
        const identities = createObserverIdentities();
        const observedDetails: Array<{ requesterAccountId: string; input: unknown; authorization?: ExternalActionExecutionAuthorizationV1 }> = [];
        const home = await createSubjectHomeServer({
            homeId,
            subjectMachineId,
            subjectCustodianAccountId: 'subject-custodian-alice',
            allowedAccounts: new Set(['requester-bob', 'subject-custodian-alice']),
            onDetail: req => {
                observedDetails.push(req);
                const parsed = req.input as { serviceId?: string };
                if (parsed?.serviceId !== serviceId) {
                    return { ok: true, result: makeServiceDetail(parsed?.serviceId ?? 'wrong', { unavailableReason: 'denied' }) };
                }
                return { ok: true, result: makeServiceDetail(serviceId) };
            },
        });

        // Both a present-user CLI requester and an Agent Session requester of Bob
        // (distinct from the observer daemon's installed Account 'installed-observer-owner').
        const scenarios = [
            {
                label: 'present-user CLI requester',
                invocation: { caller: { kind: 'host' as const }, surface: 'cli' as const, authority: 'present_user' as const },
                actionCaller: { kind: 'host' as const },
            },
            {
                label: 'Agent Session requester',
                invocation: {
                    caller: { kind: 'host' as const },
                    surface: 'agent' as const,
                    authority: 'present_user' as const,
                    defaultSessionId: identities.agentSession.sessionId,
                },
                actionCaller: identities.agentSession,
            },
        ] as const;

        for (const scenario of scenarios) {
            observedDetails.length = 0;
            home.authHeaders.length = 0;
            const bobCredentials: StoredCredentials = identities.atHop.credentials;
            const f = await createAdoptedSource({
                v: 1,
                subject: { kind: 'machineService', machineId: subjectMachineId, serviceId },
                checks: [check],
            }, observerMachineId);
            const action = readSavedBuiltinHealthCheckAction(check.kind)!;
            const rootInput = { action, input: { sourceInstanceId: 'health:subject', checkId: check.checkId } };
            const observerRootAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'observer-root-proof',
                installationRecipient: installationRecipientAnswerFixture({ publicKey: home.privateKey.slice(32), secretKey: home.privateKey }, f.observer.installationId), binding: {
                    accountId: 'requester-bob',
                    custodianAccountId: 'installed-observer-owner',
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    accountEncryptionMode: 'plain',
                    authentication: { kind: 'account', tokenEpoch: 7 },
                    machineId: observerMachineId,
                    installationId: f.observer.installationId,
                    serverIdentityId: homeId,
                    target: { kind: 'machine', machineId: observerMachineId },
                    requestId: `observer-req-${randomUUID()}`,
                    requestEnvelopeDigest: 'a'.repeat(43),
                },
            });
            const admitted = await runWithServerHttpBaseUrl(home.url, () => admitRequesterAccountActionContext({
                authorization: observerRootAuth,
                credentials: bobCredentials,
                invocation: scenario.invocation,
                serverId: homeId,
                serverIdentityId: homeId,
                serverHttpBaseUrl: home.url,
                isCurrent: async () => true,
            }));
            expect(admitted, scenario.label).not.toBeNull();
            try {
                // Wire a real callExactMachineRpc path on the observer's actions service so that
                // mistakenly forwarding observerRootAuth to subjectMachineId triggers the real
                // MachineRpcTargetNotCurrentError('root_target_mismatch') at machineRpc.ts:855!
                const observerActionsExecutor = createActionExecutor({
                    ...createUnavailableActionTransportDeps(),
                    machineServiceAction: async ({ input, context }) => {
                        await callExactMachineRpc({
                            credentials: identities.installed.credentials,
                            machineId: input.machineId,
                            method: RPC_METHODS.MACHINES_SERVICE_DETAIL,
                            request: input,
                            externalAction: context.externalActionExecutionAuthorization
                                ? {
                                    context,
                                    effectActionId: 'machines.services.detail',
                                    sourceMachineId: observerMachineId,
                                    installationId: f.observer.installationId,
                                    privateKey: new Uint8Array(32).fill(9),
                                }
                                : undefined,
                            resolveTarget: async () => ({
                                machineId: subjectMachineId,
                                installationId: home.subjectInstallationId,
                                ...installationKeysAnswerFixture({ publicKey: home.publicKey, secretKey: home.privateKey }, home.subjectInstallationId),
                                installationPublicKey: Buffer.from(home.publicKey).toString('base64'),
                                codec: { mode: 'plain' },
                                access: {
                                    accessState: 'ready',
                                    resourceMode: 'plain',
                                    custodian: { accountId: 'subject-custodian-alice' },
                                },
                            }),
                            connect: async () => {},
                            socket: {} as never,
                        });
                        throw new Error('Expected callExactMachineRpc to refuse mismatched root proof');
                    },
                });
                const probeRequests: string[] = [];
                const http = createPluginHttpFixture({
                    requestStream: async ({ url }) => {
                        probeRequests.push(url);
                        return { status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} };
                    },
                    request: async () => { throw new Error('Unexpected buffered probe'); },
                });
                const healthHost = createSavedHealthChecksHost({
                    serverId: homeId,
                    homeServerIdentityId: homeId,
                    sourceAccountId: 'installed-observer-owner',
                    resolveAdoptedDefinitionSet: () => f.owner,
                    readObserver: () => f.observer,
                    openDomainArtifact: async () => null,
                });
                const approvalContext = {
                    surface: scenario.invocation.surface,
                    authority: scenario.invocation.authority,
                    actionCaller: scenario.actionCaller,
                    serverId: homeId,
                    serverIdentityId: homeId,
                    externalActionExecutionAuthorization: admitted!.authorization,
                    externalActionTarget: { kind: 'machine' as const, machineId: observerMachineId },
                };
                const seed: PluginInvocationServicesSeed = {
                    ...f.seed,
                    surface: scenario.invocation.surface,
                    initiatingActionCaller: scenario.actionCaller,
                    approvalContext,
                    reviewedParentByPress: true,
                    reviewedParent: createHostReviewedChildPortV1({
                        actionId: ACTION_INVOKE_ACTION_ID_V1,
                        input: rootInput,
                        context: approvalContext,
                        reviewAdmitted: true,
                    }).parent,
                };
                const actions = createPluginInvocationActionsService({
                    seed,
                    actionExecutor: observerActionsExecutor,
                    invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
                });
                const service = healthHost.bind(seed, { actions, http })!;
                const results = await service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });

                expect(results, scenario.label).toHaveLength(1);
                expect(results[0]!.result.status, scenario.label).toBe('up');
                expect(results[0]!.result.cause?.vantage, scenario.label).toBe('outside');
                expect(probeRequests, scenario.label).toEqual(['https://service.example.test/health']);
                expect(observedDetails, scenario.label).toHaveLength(1);
                expect(observedDetails[0]!.requesterAccountId, scenario.label).toBe('requester-bob');
                expect(observedDetails[0]!.input, scenario.label).toEqual({
                    serverId: homeId,
                    machineId: subjectMachineId,
                    serviceId,
                });
                // Never uses the observer daemon's installed Account!
                expect(home.authHeaders.every(entry => entry.accountId === 'requester-bob')).toBe(true);
                // Verify the sealed requester context delivered to subject Machine preserves
                // requester credentials AND Agent Session invocation provenance!
                const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(home.readDeliveredBody());
                expect(delivered.executionAuthorization?.binding).toMatchObject({
                    accountId: 'requester-bob',
                    custodianAccountId: 'subject-custodian-alice',
                    machineId: subjectMachineId,
                    actionId: 'machines.services.detail',
                });
                expect(delivered.executionAuthorization?.requesterAccountContext, scenario.label).toBeDefined();
                // machines.services.detail is credential-free: it seals the invocation codec
                // (preserving Agent Session caller/surface) without disclosing requester Account credentials.
                const openedCodec = openManagedControllerActionCodecV1({
                    authorization: delivered.executionAuthorization,
                    machineId: subjectMachineId,
                    installationId: home.subjectInstallationId,
                    serverIdentityId: homeId,
                    installationXWing: installationXWingFixture(home.privateKey),
                    includeInvocation: true,
                });
                expect(openedCodec?.invocation, scenario.label).toMatchObject(scenario.invocation);
                expect(openExternalActionRequesterAccountContextV1({
                    authorization: delivered.executionAuthorization,
                    machineId: subjectMachineId,
                    installationId: home.subjectInstallationId,
                    serverIdentityId: homeId,
                    purpose: { kind: 'external_action' },
                    installationXWing: installationXWingFixture(home.privateKey),
                }), scenario.label).toBeNull();
            } finally {
                await admitted?.dispose();
            }
        }
    });

    it('refuses cross-person requester without subject Machine access or service visibility, and fails closed without requester custody', async () => {
        const identities = createObserverIdentities();
        const probeRequests: string[] = [];
        const http = createPluginHttpFixture({
            requestStream: async ({ url }) => {
                probeRequests.push(url);
                return { status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} };
            },
            request: async () => { throw new Error('Unexpected buffered probe'); },
        });
        const home = await createSubjectHomeServer({
            homeId,
            subjectMachineId,
            subjectCustodianAccountId: 'subject-custodian-alice',
            allowedAccounts: new Set(['subject-custodian-alice', 'eve-visibility-denied']),
            onDetail: req => {
                if (req.requesterAccountId === 'eve-visibility-denied') {
                    return {
                        ok: true,
                        result: makeServiceDetail(serviceId, {
                            unavailableReason: 'denied',
                            failureCause: { phase: 'machines.services.detail', errorClass: 'Error', errorCode: 'denied', httpStatus: 403 },
                        }),
                    };
                }
                return { ok: true, result: makeServiceDetail(serviceId) };
            },
        });
        const f = await createAdoptedSource({
            v: 1,
            subject: { kind: 'machineService', machineId: subjectMachineId, serviceId },
            checks: [check],
        }, observerMachineId);
        const healthHost = createSavedHealthChecksHost({
            serverId: homeId,
            homeServerIdentityId: homeId,
            sourceAccountId: 'installed-observer-owner',
            resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer,
            openDomainArtifact: async () => null,
        });
        const actions = { execute: vi.fn(async () => { throw new Error('Should not fall back to observer actions.execute'); }) } as unknown as Parameters<typeof healthHost.bind>[1]['actions'];

        // 1. Cross-person without access to subject Machine at Home
        const eveNoAccessCreds: StoredCredentials = identities.foreign.credentials;
        const eveRootAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'eve-observer-proof',
            installationRecipient: installationRecipientAnswerFixture({ publicKey: home.privateKey.slice(32), secretKey: home.privateKey }, f.observer.installationId), binding: {
                accountId: 'outsider-eve',
                custodianAccountId: 'installed-observer-owner',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                accountEncryptionMode: 'plain',
                authentication: { kind: 'account', tokenEpoch: 7 },
                machineId: observerMachineId,
                installationId: f.observer.installationId,
                serverIdentityId: homeId,
                target: { kind: 'machine', machineId: observerMachineId },
                requestId: `eve-req-${randomUUID()}`,
                requestEnvelopeDigest: 'b'.repeat(43),
            },
        });
        const eveAdmitted = await runWithServerHttpBaseUrl(home.url, () => admitRequesterAccountActionContext({
            authorization: eveRootAuth,
            credentials: eveNoAccessCreds,
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
            serverId: homeId,
            serverIdentityId: homeId,
            serverHttpBaseUrl: home.url,
            isCurrent: async () => true,
        }));
        try {
            const service = healthHost.bind({
                ...f.seed,
                approvalContext: {
                    surface: 'cli',
                    authority: 'present_user',
                    serverId: homeId,
                    serverIdentityId: homeId,
                    externalActionExecutionAuthorization: eveAdmitted!.authorization,
                },
            }, { actions, http })!;
            await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
                .rejects.toMatchObject({ code: expect.any(String) });
        } finally {
            await eveAdmitted?.dispose();
        }

        // 2. Cross-person refused by O-MACH machines.services.detail visibility
        const eveDeniedCreds: StoredCredentials = createRequesterHopAccount({ accountId: 'eve-visibility-denied', kind: 'account', tokenEpoch: 7, storedSession: true }).credentials;
        const eveDeniedAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
            ...eveRootAuth,
            binding: { ...eveRootAuth.binding, accountId: 'eve-visibility-denied', requestId: `eve-denied-${randomUUID()}` },
        });
        const eveDeniedAdmitted = await runWithServerHttpBaseUrl(home.url, () => admitRequesterAccountActionContext({
            authorization: eveDeniedAuth,
            credentials: eveDeniedCreds,
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
            serverId: homeId,
            serverIdentityId: homeId,
            serverHttpBaseUrl: home.url,
            isCurrent: async () => true,
        }));
        try {
            const service = healthHost.bind({
                ...f.seed,
                approvalContext: {
                    surface: 'cli',
                    authority: 'present_user',
                    serverId: homeId,
                    serverIdentityId: homeId,
                    externalActionExecutionAuthorization: eveDeniedAdmitted!.authorization,
                },
            }, { actions, http })!;
            await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
                .rejects.toMatchObject({ code: 'denied' });
        } finally {
            await eveDeniedAdmitted?.dispose();
        }

        // 3. External authorization without opened requester custody fails closed (never falls back to installed Account)
        const noCustodyService = healthHost.bind({
            ...f.seed,
            approvalContext: {
                surface: 'cli',
                authority: 'present_user',
                serverId: homeId,
                serverIdentityId: homeId,
                externalActionExecutionAuthorization: eveRootAuth,
            },
        }, { actions, http })!;
        await expect(noCustodyService.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
            .rejects.toMatchObject({ code: 'admission_unavailable' });

        expect(probeRequests).toEqual([]);
        expect(actions.execute).not.toHaveBeenCalled();
    });

    it('enforces exact subject serviceId and keeps generic callExactMachineRpc root_target_mismatch intact', async () => {
        const probeRequests: string[] = [];
        const http = createPluginHttpFixture({
            requestStream: async ({ url }) => {
                probeRequests.push(url);
                return { status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} };
            },
            request: async () => { throw new Error('Unexpected buffered probe'); },
        });
        const home = await createSubjectHomeServer({
            homeId,
            subjectMachineId,
            subjectCustodianAccountId: 'subject-custodian-alice',
            allowedAccounts: new Set(['requester-bob']),
            // Subject returns a different serviceId than the adopted check's subject.serviceId
            onDetail: () => ({ ok: true, result: makeServiceDetail('different-service-id') }),
        });
        const f = await createAdoptedSource({
            v: 1,
            subject: { kind: 'machineService', machineId: subjectMachineId, serviceId },
            checks: [check],
        }, observerMachineId);
        const bobCreds: StoredCredentials = createObserverIdentities().requester.credentials;
        const observerRootAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'observer-root-proof',
            installationRecipient: installationRecipientAnswerFixture({ publicKey: home.privateKey.slice(32), secretKey: home.privateKey }, f.observer.installationId), binding: {
                accountId: 'requester-bob',
                custodianAccountId: 'installed-observer-owner',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                accountEncryptionMode: 'plain',
                authentication: { kind: 'account', tokenEpoch: 7 },
                machineId: observerMachineId,
                installationId: f.observer.installationId,
                serverIdentityId: homeId,
                target: { kind: 'machine', machineId: observerMachineId },
                requestId: `exact-req-${randomUUID()}`,
                requestEnvelopeDigest: 'c'.repeat(43),
            },
        });
        const admitted = await runWithServerHttpBaseUrl(home.url, () => admitRequesterAccountActionContext({
            authorization: observerRootAuth,
            credentials: bobCreds,
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
            serverId: homeId,
            serverIdentityId: homeId,
            serverHttpBaseUrl: home.url,
            isCurrent: async () => true,
        }));
        try {
            const healthHost = createSavedHealthChecksHost({
                serverId: homeId,
                homeServerIdentityId: homeId,
                sourceAccountId: 'installed-observer-owner',
                resolveAdoptedDefinitionSet: () => f.owner,
                readObserver: () => f.observer,
                openDomainArtifact: async () => null,
            });
            const actions = { execute: vi.fn() } as unknown as Parameters<typeof healthHost.bind>[1]['actions'];
            const service = healthHost.bind({
                ...f.seed,
                approvalContext: {
                    surface: 'cli',
                    authority: 'present_user',
                    serverId: homeId,
                    serverIdentityId: homeId,
                    externalActionExecutionAuthorization: admitted!.authorization,
                },
            }, { actions, http })!;

            // Different serviceId returned by subject is refused
            await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
                .rejects.toMatchObject({ code: 'service_unavailable' });
            expect(probeRequests).toEqual([]);

            // Generic callExactMachineRpc STILL refuses sending the observer-root proof to subjectMachineId
            const observerKeySeed = new Uint8Array(32).fill(9);
            const observerKeyPair = new Uint8Array([...observerKeySeed, ...ed25519.getPublicKey(observerKeySeed)]);
            await expect(callExactMachineRpc({
                credentials: bobCreds,
                serverUrl: home.url,
                machineId: subjectMachineId,
                method: RPC_METHODS.MACHINES_SERVICE_DETAIL,
                request: { serverId: homeId, machineId: subjectMachineId, serviceId: 'different-service-id' },
                timeoutMs: 2_000,
                externalAction: {
                    context: {
                        externalActionExecutionAuthorization: admitted!.authorization,
                        externalActionTarget: { kind: 'machine', machineId: observerMachineId },
                    },
                    effectActionId: 'machines.services.detail',
                    installationId: f.observer.installationId,
                    privateKey: Buffer.from(observerKeyPair).toString('base64url'),
                },
            })).rejects.toSatisfy(error => error instanceof MachineRpcTargetNotCurrentError && error.reason === 'root_target_mismatch');
        } finally {
            await admitted?.dispose();
        }
    });

    it('uses portable homeServerIdentityId for background cross-Machine subject reads across distinct local profile IDs and still refuses foreign Homes with server_target_mismatch', async () => {
        const probeRequests: string[] = [];
        const http = createPluginHttpFixture({
            requestStream: async ({ url }) => {
                probeRequests.push(url);
                return { status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} };
            },
            request: async () => { throw new Error('Unexpected buffered probe'); },
        });
        const observedInputs: unknown[] = [];
        // Real protocol ActionExecutor on the subject Machine (nl1) with its own local profile ID
        // and the shared signed Home identity (controls.ts:92 enforces isSameHome -> server_target_mismatch).
        const subjectExecutor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            machineServiceAction: async ({ input }) => {
                observedInputs.push(input);
                return makeServiceDetail(serviceId);
            },
        });
        const subjectContext = {
            surface: 'rpc' as const,
            authority: 'account_automation' as const,
            serverId: 'nl1-canonical-profile',
            serverIdentityId: 'srv_shared_home',
        };
        const f = await createAdoptedSource({
            v: 1,
            subject: { kind: 'machineService', machineId: subjectMachineId, serviceId },
            checks: [check],
        }, observerMachineId);
        const backgroundSeed: PluginInvocationServicesSeed = {
            ...f.seed,
            contribution: { id: 'health-observer', qualifiedId: 'happier.machine.services/backgroundServices/health-observer' },
            surface: 'background',
        };
        const forwardToSubjectActions = createPluginInvocationActionsService({
            seed: backgroundSeed,
            actionExecutor: createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                machineServiceAction: async ({ actionId, input }) => {
                    const res = await subjectExecutor.execute(actionId, input, subjectContext);
                    return res.ok ? res.result : res;
                },
            }),
            invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        });

        // 1. Same signed Home ('srv_shared_home'), distinct local profile IDs ('nl3-private-transport-profile' vs 'nl1-canonical-profile')
        const sameHomeHost = createSavedHealthChecksHost({
            serverId: 'nl3-private-transport-profile',
            homeServerIdentityId: 'srv_shared_home',
            sourceAccountId: 'installed-observer-owner',
            resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer,
            openDomainArtifact: async () => null,
        });
        const sameHomeService = sameHomeHost.bind(backgroundSeed, { actions: forwardToSubjectActions, http })!;
        const results = await sameHomeService.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
        expect(results).toHaveLength(1);
        expect(results[0]!.result.status).toBe('up');
        expect(results[0]!.result.cause?.vantage).toBe('outside');
        expect(observedInputs).toEqual([{ serverId: 'srv_shared_home', machineId: subjectMachineId, serviceId }]);
        expect(probeRequests).toEqual(['https://service.example.test/health']);

        // 2. Genuinely different Home ('srv_foreign_home' vs 'srv_shared_home') MUST still refuse with server_target_mismatch
        probeRequests.length = 0;
        const foreignHomeHost = createSavedHealthChecksHost({
            serverId: 'nl3-foreign-profile',
            homeServerIdentityId: 'srv_foreign_home',
            sourceAccountId: 'installed-observer-owner',
            resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer,
            openDomainArtifact: async () => null,
        });
        const foreignHomeService = foreignHomeHost.bind(backgroundSeed, { actions: forwardToSubjectActions, http })!;
        await expect(foreignHomeService.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
            .rejects.toMatchObject({ code: 'server_target_mismatch' });
        expect(probeRequests).toEqual([]);

        // 3. Cross-Machine background observer without a verified portable Home identity fails closed with server_scope_mismatch
        const executeSpy = vi.fn();
        const unverifiedHost = createSavedHealthChecksHost({
            serverId: 'nl3-unverified-profile',
            homeServerIdentityId: null,
            sourceAccountId: 'installed-observer-owner',
            resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer,
            openDomainArtifact: async () => null,
        });
        const unverifiedService = unverifiedHost.bind(backgroundSeed, {
            actions: { execute: executeSpy } as unknown as Parameters<typeof unverifiedHost.bind>[1]['actions'],
            http,
        })!;
        await expect(unverifiedService.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
            .rejects.toMatchObject({ code: 'server_scope_mismatch' });
        expect(executeSpy).not.toHaveBeenCalled();
        expect(probeRequests).toEqual([]);
    });

    it('reads another Machine for an Agent Session as its requester, never as the Host and without handing over the sign-in', async () => {
        const home = await createSubjectHomeServer({
            homeId,
            subjectMachineId,
            subjectCustodianAccountId: 'subject-custodian-alice',
            allowedAccounts: new Set(['requester-bob']),
            onDetail: () => ({ ok: true, result: makeServiceDetail(serviceId) }),
        });
        const bobCredentials: StoredCredentials = createObserverIdentities().requester.credentials;
        const f = await createAdoptedSource({
            v: 1,
            subject: { kind: 'machineService', machineId: subjectMachineId, serviceId },
            checks: [check],
        }, observerMachineId);
        const observerRootAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'observer-root-agent-fallback',
            installationRecipient: installationRecipientAnswerFixture({ publicKey: home.privateKey.slice(32), secretKey: home.privateKey }, f.observer.installationId), binding: {
                accountId: 'requester-bob',
                custodianAccountId: 'installed-observer-owner',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                accountEncryptionMode: 'plain',
                authentication: { kind: 'account', tokenEpoch: 7 },
                machineId: observerMachineId,
                installationId: f.observer.installationId,
                serverIdentityId: homeId,
                target: { kind: 'machine', machineId: observerMachineId },
                requestId: `observer-agent-fallback-${randomUUID()}`,
                requestEnvelopeDigest: 'd'.repeat(43),
            },
        });
        // Admit requester context WITHOUT a pre-populated invocation so the fallback projection runs.
        const admitted = await runWithServerHttpBaseUrl(home.url, () => admitRequesterAccountActionContext({
            authorization: observerRootAuth,
            credentials: bobCredentials,
            serverId: homeId,
            serverIdentityId: homeId,
            serverHttpBaseUrl: home.url,
            isCurrent: async () => true,
        }));
        expect(admitted).not.toBeNull();
        try {
            const http = createPluginHttpFixture({
                requestStream: async ({ url }) => ({ status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} }),
                request: async () => { throw new Error('Unexpected buffered probe'); },
            });
            const healthHost = createSavedHealthChecksHost({
                serverId: homeId,
                homeServerIdentityId: homeId,
                sourceAccountId: 'installed-observer-owner',
                resolveAdoptedDefinitionSet: () => f.owner,
                readObserver: () => f.observer,
                openDomainArtifact: async () => null,
            });
            const actions = { execute: vi.fn() } as unknown as Parameters<typeof healthHost.bind>[1]['actions'];
            const service = healthHost.bind({
                ...f.seed,
                // initiatingActionCaller intentionally omitted; only approvalContext carries the Agent Session caller.
                approvalContext: {
                    surface: 'agent',
                    // The executor gives every Agent Session caller Account automation authority.
                    authority: 'account_automation',
                    actionCaller: { kind: 'session', sessionId: 'sess-bob-agent-fallback' },
                    serverId: homeId,
                    serverIdentityId: homeId,
                    externalActionExecutionAuthorization: admitted!.authorization,
                },
            }, { actions, http })!;

            await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
                .resolves.toMatchObject([{ checkId: 'http', result: { status: 'up' } }]);
            expect(home.authHeaders.every(entry => entry.accountId === 'requester-bob')).toBe(true);
            const delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(home.readDeliveredBody());
            expect(delivered.executionAuthorization?.binding).toMatchObject({ accountId: 'requester-bob', machineId: subjectMachineId });
            expect(openExternalActionRequesterAccountContextV1({ authorization: delivered.executionAuthorization, machineId: subjectMachineId,
                installationId: home.subjectInstallationId, serverIdentityId: homeId, purpose: { kind: 'external_action' },
                installationXWing: installationXWingFixture(home.privateKey) })).toBeNull();
        } finally {
            await admitted?.dispose();
        }
    });
});

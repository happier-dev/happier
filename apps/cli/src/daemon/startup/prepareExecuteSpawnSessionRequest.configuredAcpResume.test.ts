import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createCustomAcpAdmissionRuntimeFixture } from './customAcpAdmission.testkit';

import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { evaluateSessionEligibility } from '../guard/sessionEligibility';
import type { TrackedSession } from '../types';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { createDaemonControlApp } from '../controlServer';

vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
    ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionByIdCompat: vi.fn(),
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
    ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
    fetchAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
    fetchAccountEncryptionCurrentnessFromServer: async () => createAccountEncryptionCurrentnessFixture(),
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        debugLargeJson: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
}));

import { prepareExecuteSpawnSessionRequest } from './prepareExecuteSpawnSessionRequest';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

let runtime: Awaited<ReturnType<typeof createCustomAcpAdmissionRuntimeFixture>>;
beforeAll(async () => { runtime = await createCustomAcpAdmissionRuntimeFixture(); });
afterAll(async () => { await runtime?.dispose(); });

const CONFIGURED_BACKEND_ID = 'review-bot';
const PROVIDER_SESSION_ID = 'provider-session-42';

function accountSettingsWithConfiguredBackend(supportsLoadSession: boolean) {
    return {
        acpCatalogSettingsV1: {
            v: 2,
            backends: [{
                id: CONFIGURED_BACKEND_ID,
                name: CONFIGURED_BACKEND_ID,
                title: 'Review Bot',
                launch: { kind: 'command' as const, command: 'review-bot-acp', args: ['--stdio'] },
                env: {},
                transportProfile: 'generic',
                capabilities: {
                    supportsLoadSession,
                    supportsModes: 'unknown',
                    supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown',
                    promptImageSupport: 'no',
                },
                createdAt: 1,
                updatedAt: 2,
            }],
        },
    } as const;
}

function readyCatalog(supportsLoadSession: boolean): AcpCatalogSnapshotV1 {
    const { transportProfile: _transportProfile, ...definition } = accountSettingsWithConfiguredBackend(supportsLoadSession).acpCatalogSettingsV1.backends[0];
    return { status: 'ready', revision: 4, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [definition] }) };
}

async function prepareConfiguredAcpResume(params: Readonly<{
    accountSettings?: Readonly<Record<string, unknown>>;
    backendId?: string;
    acpCatalogSnapshot?: AcpCatalogSnapshotV1;
    readMachineResourcesPolicy?: import('@/processes/toolIdleTimeouts').MachineResourcesPolicyReader;
}>) {
    return await prepareExecuteSpawnSessionRequest({
        request: {
            readMachineResourcesPolicy: params.readMachineResourcesPolicy,
            options: {
                directory: '/tmp/configured-acp-resume',
                machineId: 'machine-1',
                backendTarget: {
                    kind: 'backend',
                    backendId: params.backendId ?? CONFIGURED_BACKEND_ID,
                    configuredBackendId: params.backendId ?? CONFIGURED_BACKEND_ID,
                    sourceKind: 'configured',
                },
                resume: PROVIDER_SESSION_ID,
                approvedNewDirectoryCreation: true,
            },
            ...(params.accountSettings ? { accountSettings: params.accountSettings } : {}),
            acpCatalogSnapshot: params.acpCatalogSnapshot,
            credentials: { token: 'token', encryption: null },
        },
        validateEnvVarRecordStrict,
    });
}

describe('prepareExecuteSpawnSessionRequest Account-configured ACP resume admission', () => {
    it.each([true, false])('uses the released Session id only with a retained matching definition (%s)', async retained => {
        const sessionId = 'released-acp-session';
        vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
            id: sessionId, seq: 1, active: false, encryptionMode: 'plain', metadataVersion: 1,
            agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
            metadata: JSON.stringify({
                path: '/tmp', flavor: `acp:${CONFIGURED_BACKEND_ID}`, customAcpSessionId: PROVIDER_SESSION_ID,
                acpConfiguredBackendV1: { v: 1, backendId: CONFIGURED_BACKEND_ID, title: 'Review Bot', updatedAt: 1 },
            }),
        }));
        const result = await prepareExecuteSpawnSessionRequest({
            request: {
                options: { directory: '/tmp', existingSessionId: sessionId },
                credentials: { token: 'fixture', encryption: null },
                acpCatalogSnapshot: retained ? readyCatalog(true)
                    : { status: 'ready', revision: 4, record: { v: 1, definitions: [] } },
            },
            validateEnvVarRecordStrict,
        });
        expect(result).toMatchObject(retained ? {
            normalizedExistingSessionId: sessionId, effectiveResume: PROVIDER_SESSION_ID,
            effectiveAgentTarget: { definitionId: CONFIGURED_BACKEND_ID },
        } : { type: 'error', errorDetail: { code: 'ACP_CATALOG_UNAVAILABLE' } });
    });

    it.each([
        { backendId: CONFIGURED_BACKEND_ID, resume: undefined, matches: true },
        { backendId: 'other-bot', resume: undefined, matches: false },
        { backendId: 'other-bot', resume: PROVIDER_SESSION_ID, matches: false },
    ])('binds the released Session id to its configured ACP definition ($backendId, $resume)', async ({ backendId, resume, matches }) => {
        const sessionId = 'released-acp-session';
        const otherBackendId = 'other-bot';
        const agent = [...runtime.registry.contributes.agentDefinitionsById.values()]
            .find(value => value.identity?.pluginId === 'happier.agent.custom-acp');
        if (!agent) throw new Error('Configured ACP contribution unavailable');
        const catalog = readyCatalog(true);
        if (catalog.status !== 'ready') throw new Error('Configured ACP catalog unavailable');
        const otherDefinition = { ...catalog.record.definitions[0]!, id: otherBackendId };
        vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
            id: sessionId, seq: 1, active: false, encryptionMode: 'plain', metadataVersion: 1,
            agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
            metadata: JSON.stringify({
                path: '/tmp', flavor: `acp:${CONFIGURED_BACKEND_ID}`, customAcpSessionId: PROVIDER_SESSION_ID,
                acpConfiguredBackendV1: { v: 1, backendId: CONFIGURED_BACKEND_ID, title: 'Review Bot', updatedAt: 1 },
            }),
        }));

        const result = await prepareExecuteSpawnSessionRequest({
            request: {
                options: {
                    directory: '/tmp',
                    existingSessionId: sessionId,
                    backendTarget: { kind: 'backend', backendId,
                        configuredBackendId: backendId, sourceKind: 'configured' },
                    runtimeDescriptorV1: { v: 1, agentId: agent.id, agent: { definitionId: backendId } },
                    ...(resume ? { resume } : {}),
                },
                credentials: { token: 'fixture', encryption: null },
                acpCatalogSnapshot: { ...catalog, record: { ...catalog.record,
                    definitions: [...catalog.record.definitions, otherDefinition],
                } },
            },
            validateEnvVarRecordStrict,
        });

        expect(result).toMatchObject(matches
            ? { effectiveResume: PROVIDER_SESSION_ID, effectiveAgentTarget: { definitionId: CONFIGURED_BACKEND_ID } }
            : { type: 'error', errorDetail: { code: 'configured_acp_resume_definition_conflict' } });
    });

    it.each([true, false])('automatic stop consumes the same configured load-session decision (%s)', async supportsLoadSession => {
        const agent = [...runtime.registry.contributes.agentDefinitionsById.values()]
            .find(value => value.identity?.pluginId === 'happier.agent.custom-acp');
        if (!agent) throw new Error('Admitted configured Agent unavailable');
        const catalog = readyCatalog(supportsLoadSession);
        const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(42), pid: 42, happySessionId: 'configured-session', startedBy: 'daemon' };
        const metadata = projectCurrentAgentSessionView({ machineId: 'machine-1', path: '/tmp/configured-acp-resume' }, {
            agentId: agent.id,
            runtimeDescriptor: RuntimeDescriptorV1Schema.parse({ v: 1, agentId: agent.id, agent: { definitionId: CONFIGURED_BACKEND_ID } }),
            nativeResumeIdentity: { v: 1, vendorResumeId: PROVIDER_SESSION_ID },
            configuredBackend: { v: 1, updatedAt: 1, backendId: CONFIGURED_BACKEND_ID, title: 'Review Bot' },
        });
        const eligibility = await evaluateSessionEligibility({ tracked,
            inventory: { coverage: 'complete', items: (['session', 'input', 'agents', 'attention'] as const).map(category => ({
                category, ownerRef: tracked, attribution: { kind: 'unknown' }, state: 'settled', settledAt: 1,
            })) }, draft: { status: 'absent' },
            resume: { sessionId: tracked.happySessionId!, rawSession: { machineId: 'machine-1', path: '/tmp/configured-acp-resume' }, metadata },
            readAcpCatalogSnapshot: async () => catalog,
        });
        expect(eligibility.eligible).toBe(supportsLoadSession);
        const admission = await prepareConfiguredAcpResume({ acpCatalogSnapshot: catalog });
        expect('type' in admission).toBe(!supportsLoadSession);
        if (!supportsLoadSession) expect(eligibility).toMatchObject({ reasons: [{ kind: 'not_resumable' }] });
    });
    it('carries the current Machine soft ceiling into a native resume launch without a Session fetch', async () => {
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { sessionMemoryCeiling: { bytes: 1048576 } } });
        const result = await prepareConfiguredAcpResume({ accountSettings: {}, acpCatalogSnapshot: readyCatalog(true),
            readMachineResourcesPolicy: () => ({ status: 'ready', source: 'stored', revision: 1, policy }) });
        expect(result).toMatchObject({ effectiveResume: PROVIDER_SESSION_ID, memoryHighBytes: 1048576 });
    });
    it('admits native resume when the resolved Account declaration proves load-session support', async () => {
        const result = await prepareConfiguredAcpResume({
            accountSettings: {}, acpCatalogSnapshot: readyCatalog(true),
        });

        expect(result).toMatchObject({
            effectiveResume: PROVIDER_SESSION_ID,
            runtimeDescriptorV1: { agent: { definitionId: CONFIGURED_BACKEND_ID } },
            effectiveBackendTargetV2: expect.objectContaining({
                sourceKind: 'built_in',
                configuredBackendId: CONFIGURED_BACKEND_ID,
            }),
        });
        if ('type' in result) throw new Error('Expected configured ACP resume admission');
        expect(RuntimeDescriptorV1Schema.parse(result.runtimeDescriptorV1)).toEqual({
            v: 1, agentId: result.catalogAgentId, agent: { definitionId: CONFIGURED_BACKEND_ID },
        });
    });

    it('refuses native resume when the Account declaration does not prove load-session support', async () => {
        const result = await prepareConfiguredAcpResume({
            accountSettings: {}, acpCatalogSnapshot: readyCatalog(false),
        });

        expect(result).toEqual({
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
            errorMessage: `Resume is not supported for configured ACP backend '${CONFIGURED_BACKEND_ID}'.`,
        });
    });

    it('admits a crash respawn that adopts the held Agent without provider load-session support', async () => {
        // The adopted Agent's live Session is re-entered from the held handshake; the provider is never asked to resume.
        const adoptSessionHolder = { socketPath: '/tmp/holder.sock', holderPid: 101, agentPid: 102 };
        const results = await Promise.all([undefined, adoptSessionHolder].map(async adopt => await prepareExecuteSpawnSessionRequest({
            request: {
                options: {
                    directory: '/tmp/configured-acp-resume', machineId: 'machine-1',
                    backendTarget: { kind: 'backend', backendId: CONFIGURED_BACKEND_ID, configuredBackendId: CONFIGURED_BACKEND_ID, sourceKind: 'configured' },
                    resume: PROVIDER_SESSION_ID, approvedNewDirectoryCreation: true, ...(adopt ? { adoptSessionHolder: adopt } : {}),
                },
                accountSettings: {}, acpCatalogSnapshot: readyCatalog(false), credentials: { token: 'token', encryption: null },
            },
            validateEnvVarRecordStrict,
        })));
        const refusals = results.filter(result => 'type' in result && result.type === 'error'
            && result.errorCode === SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED);
        // Only the fresh resume (no held Agent) is refused.
        expect(refusals).toHaveLength(1);
        expect(results[1]).toMatchObject({ effectiveResume: PROVIDER_SESSION_ID });
    });

    it('fails closed when the configured backend is absent from the admitted Account snapshot', async () => {
        const result = await prepareConfiguredAcpResume({ acpCatalogSnapshot: { status: 'ready', revision: 4, record: { v: 1, definitions: [] } } });

        expect(result).toEqual({
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'The selected Custom ACP definition is unavailable.',
            errorDetail: {
                kind: 'launch_error',
                code: 'ACP_CATALOG_UNAVAILABLE',
                message: 'The selected Custom ACP definition is unavailable.',
                failureCause: {
                    code: 'ACP_CATALOG_UNAVAILABLE',
                    phase: 'client_start',
                    failureReason: 'unknown',
                    providerErrorCode: 'definition-not-found',
                },
            },
        });
    });

    it('refuses unavailable and partial destination facts without activating a retained Settings root', async () => {
        const safeRepairRecord = readyCatalog(true);
        if (safeRepairRecord.status !== 'ready') throw new Error('Expected a ready test record');
        for (const acpCatalogSnapshot of [
            { status: 'unavailable', reason: 'unreachable' },
            { status: 'partial', reason: 'incomplete-inventory', record: safeRepairRecord.record,
                diagnostics: [{ path: 'backends[1]', reason: 'invalid_definition' }] },
        ] satisfies AcpCatalogSnapshotV1[]) {
            expect(await prepareConfiguredAcpResume({ accountSettings: accountSettingsWithConfiguredBackend(true), acpCatalogSnapshot }))
                .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                    errorDetail: { kind: 'launch_error', code: 'ACP_CATALOG_UNAVAILABLE' } });
        }
    });

    it('keeps the typed refusal and HTTP status when the spawn nonce is replayed', async () => {
        const app = createDaemonControlApp({
            getChildren: () => [],
            machineId: 'machine-1',
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async options => {
                const result = await prepareExecuteSpawnSessionRequest({
                    request: {
                        options,
                        credentials: { token: 'token', encryption: null },
                        acpCatalogSnapshot: { status: 'ready', revision: 4, record: { v: 1, definitions: [] } },
                    },
                    validateEnvVarRecordStrict,
                });
                if (!('type' in result)) throw new Error('Unconfigured ACP definition reached spawn');
                return result;
            },
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            controlToken: 'test-token',
        });
        try {
            const request = {
                method: 'POST' as const,
                url: '/spawn-session',
                headers: { 'x-happier-daemon-token': 'test-token' },
                payload: {
                    directory: '/tmp/configured-acp-resume',
                    agentTarget: buildConfiguredAcpAgentSelectionV1(CONFIGURED_BACKEND_ID).agentTarget,
                    spawnNonce: 'missing-acp-definition',
                },
            };
            const refusal = await app.inject(request);
            expect(refusal.statusCode).toBe(400);
            expect(refusal.json()).toMatchObject({
                success: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                errorDetail: { kind: 'launch_error', code: 'ACP_CATALOG_UNAVAILABLE' },
            });
            const replayed = await app.inject(request);
            expect(replayed.statusCode).toBe(refusal.statusCode);
            expect(replayed.json()).toEqual(refusal.json());
        } finally {
            await app.close();
        }
    });
});

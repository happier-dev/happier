import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { AccountSettingsSchema } from '@happier-dev/protocol';

import { logger } from '@/ui/logger';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
    mapExternalTakeoverLaunchPlanToSpawnOptions,
} from '@/api/session/external/takeover/mapExternalTakeoverLaunchPlanToSpawnOptions';

const mocks = vi.hoisted(() => ({
    ensureSessionDirectory: vi.fn(),
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        debugLargeJson: vi.fn(),
        info: vi.fn(),
        infoFile: vi.fn(),
        warn: vi.fn(),
    },
}));

vi.mock('./ensureSessionDirectory', () => ({
    ensureSessionDirectory: mocks.ensureSessionDirectory,
}));

import { prepareExecuteSpawnSessionRequest } from './prepareExecuteSpawnSessionRequest';
import { executeSpawnSessionRequest } from './executeSpawnSessionRequest';

const PRIVATE_DIRECTORY = '/Users/private-user/work/client-secret-project';
const PRIVATE_MACHINE_ID = 'machine-private-customer-identity';
const PRIVATE_PROFILE_ID = 'profile-private-work-identity';
const PRIVATE_BACKEND_ID = 'backend-private-subscription';
const PRIVATE_ENVIRONMENT_KEY = 'PRIVATE_CUSTOMER_WORKSPACE_TOKEN';
const PRIVATE_ENVIRONMENT_VALUE = 'private-environment-value';

function serializeDiagnostic(value: unknown): string {
    if (value instanceof Error) {
        return `${value.name}:${value.message}:${value.stack ?? ''}`;
    }
    if (Array.isArray(value)) {
        return value.map(serializeDiagnostic).join('|');
    }
    if (value && typeof value === 'object') {
        return Object.entries(value)
            .map(([key, nestedValue]) => `${key}:${serializeDiagnostic(nestedValue)}`)
            .join('|');
    }
    return String(value);
}

function serializedLoggerCalls(): string {
    return serializeDiagnostic({
        debug: vi.mocked(logger.debug).mock.calls,
        debugLargeJson: vi.mocked(logger.debugLargeJson).mock.calls,
        info: vi.mocked(logger.info).mock.calls,
        infoFile: vi.mocked(logger.infoFile).mock.calls,
        warn: vi.mocked(logger.warn).mock.calls,
    });
}

function expectNoPrivateSpawnFacts(value: unknown): void {
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain(PRIVATE_DIRECTORY);
    expect(serialized).not.toContain(PRIVATE_MACHINE_ID);
    expect(serialized).not.toContain(PRIVATE_PROFILE_ID);
    expect(serialized).not.toContain(PRIVATE_BACKEND_ID);
    expect(serialized).not.toContain(PRIVATE_ENVIRONMENT_KEY);
    expect(serialized).not.toContain(PRIVATE_ENVIRONMENT_VALUE);
}

function mapPrivateExternalTakeoverPlan() {
    const mapped = mapExternalTakeoverLaunchPlanToSpawnOptions({
        plan: {
            environmentVariables: {
                [PRIVATE_ENVIRONMENT_KEY]: PRIVATE_ENVIRONMENT_VALUE,
            },
        },
        targetDirectory: PRIVATE_DIRECTORY,
        resolvedIdentity: {
            source: { kind: 'fixtureSource' },
            remoteSessionId: 'private-native-session',
            linkData: {},
        },
        linkedSessionId: 'private-linked-session',
        targetAgent: {
            id: PRIVATE_BACKEND_ID,
            identity: {
                pluginId: 'happier.fixture.logging-privacy',
                localId: PRIVATE_BACKEND_ID,
            },
            hostAccess: {
                required: [{
                    id: 'fixture-process',
                    capability: 'process',
                    reason: 'Fixture process launch.',
                    scope: {
                        executables: [{ kind: 'systemTool', id: 'fixture-tool' }],
                        envKeys: [PRIVATE_ENVIRONMENT_KEY],
                    },
                }],
                optional: [],
            },
        },
    });
    if (!mapped) throw new Error('Expected the takeover launch plan to map');
    return {
        ...mapped,
        machineId: PRIVATE_MACHINE_ID,
        profileId: PRIVATE_PROFILE_ID,
    };
}

describe('prepareExecuteSpawnSessionRequest logging privacy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });
    afterEach(() => {
        resetActiveAccountSettingsSnapshotForTests();
        vi.restoreAllMocks();
    });

    it('keeps private External Sessions takeover launch facts out of persistent diagnostics', async () => {
        const validationError = `Invalid environment variable ${PRIVATE_ENVIRONMENT_KEY}=${PRIVATE_ENVIRONMENT_VALUE}`;
        const result = await prepareExecuteSpawnSessionRequest({
            request: {
                options: mapPrivateExternalTakeoverPlan(),
                credentials: {
                    token: 'token',
                    encryption: null,
                },
            },
            validateEnvVarRecordStrict: () => ({
                ok: false,
                error: validationError,
            }),
        });

        expect(result).toEqual({
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES,
            errorMessage: validationError,
        });
        expect(mocks.ensureSessionDirectory).not.toHaveBeenCalled();
        expectNoPrivateSpawnFacts(serializedLoggerCalls());
        expect(logger.debugLargeJson).toHaveBeenCalledWith(
            '[DAEMON RUN] Preparing session spawn',
            expect.objectContaining({
                hasMachineId: true,
                hasAgentTarget: true,
                hasBackendTarget: false,
                hasProfileId: true,
                environmentVariableCount: 1,
                environmentVariablesValid: false,
            }),
        );
    });

    it('creates no workspace while establishing definitive refusals', async () => {
        // Admission preparation is side-effect-free: the requested workspace is
        // only created once the daemon has cleared every refusal it can already
        // establish, so launch admission never leaves a directory behind.
        const result = await prepareExecuteSpawnSessionRequest({
            request: {
                options: {
                    ...mapPrivateExternalTakeoverPlan(),
                    agentTarget: undefined,
                    profileId: undefined,
                    existingSessionId: undefined,
                    resume: undefined,
                },
                credentials: {
                    token: 'token',
                    encryption: null,
                },
            },
            validateEnvVarRecordStrict: () => ({ ok: true, env: {} }),
        });

        expect(result).toMatchObject({
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(mocks.ensureSessionDirectory).not.toHaveBeenCalled();
        expectNoPrivateSpawnFacts(serializedLoggerCalls());
    });

    it('returns a typed Profile catalog refusal without persisting private transport details', async () => {
        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            plugins: [{
                manifest: createPluginManifestV2Fixture({
                    id: 'happier.fixture.logging-privacy',
                    contributes: { agents: [{
                        id: PRIVATE_BACKEND_ID,
                        title: 'Private fixture Agent',
                        runtime: { kind: 'custom' },
                        primary: 'sessions',
                        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                    }] },
                }),
                files: { 'daemon.mjs': `export function activate(api) {
                    api.agents.register('${PRIVATE_BACKEND_ID}', () => ({ sessions: {
                        async open() { throw new Error('Unexpected Agent launch'); }
                    } }));
                }` },
            }],
        });
        onTestFinished(() => runtime.dispose());
        const privateError = new Error(
            `Unexpected failure for ${PRIVATE_DIRECTORY} and ${PRIVATE_ENVIRONMENT_VALUE}`,
        );
        const credentials = { token: 'token', encryption: null };
        setActiveAccountSettingsSnapshot({
            source: 'cache', settings: AccountSettingsSchema.parse({}), rawSettings: {},
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        // Profile rows are an external HTTP boundary. Keep the real catalog
        // reader and launch refusal beneath that boundary.
        const profileFailure = vi.fn(async () => { throw privateError; });
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            } };
            return await profileFailure();
        });

        const attempted = executeSpawnSessionRequest({
            options: {
                ...mapPrivateExternalTakeoverPlan(),
                existingSessionId: undefined,
                resume: undefined,
                // Session start admission already accepted this Preset; its row is read here.
                spawnActionContext: { admittedPresetSecretBindingsV1: { requirements: [], bindings: {} } },
            },
            credentials,
            api: {},
            connectedServicesMaterializationBaseDir: '/tmp/connected-services',
            connectedServiceRefreshCoordinator: null,
            connectedServiceQuotasCoordinator: null,
            connectedServiceRuntimeRegistry: { registerTarget: vi.fn() },
            trackedSessionsByKey: new Map(),
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            resolveCanonicalTrackedSessionId: vi.fn(() => 'never'),
            onChildExited: vi.fn(),
            spawnResourceCleanupByKey: new Map(),
            sessionAttachCleanupByKey: new Map(),
            processEnv: {},
        } as never);

        await expect(attempted).resolves.toEqual({
            type: 'error',
            errorCode: 'INVALID_REQUEST',
            errorMessage: 'Account Profile catalog is unavailable',
            errorDetail: {
                kind: 'launch_error',
                code: 'profile_launch_unavailable',
                message: 'Account Profile catalog is unavailable',
                profileRefusal: {
                    profileId: PRIVATE_PROFILE_ID,
                    catalogStatus: 'unavailable',
                    reason: 'profile_catalog_unavailable',
                },
            },
        });
        expect(profileFailure).toHaveBeenCalled();
        expectNoPrivateSpawnFacts(serializedLoggerCalls());
    });
});

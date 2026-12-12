import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ShutdownSource = 'happier-app' | 'happier-cli' | 'os-signal' | 'exception';
type BuildHappyCliSubprocessLaunchSpec = typeof import('@/utils/spawnHappyCLI').buildHappyCliSubprocessLaunchSpec;

function createRegisteredMachine(machineId: string) {
    return {
        id: machineId,
        encryptionKey: new Uint8Array([1, 2, 3, 4]),
        encryptionVariant: 'legacy' as const,
        metadata: null,
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

const harness = vi.hoisted(() => {
    let resolveShutdown: ((value: { source: ShutdownSource; errorMessage?: string }) => void) | null = null;
    let requestShutdownRef: ((source: ShutdownSource, errorMessage?: string) => void) | null = null;

        const directPeerRegistry = {
            publishTransfer: vi.fn(() => ({
                transferId: 'handoff_1',
                transferToken: 'token_1',
                endpointCandidates: [{ kind: 'http' as const, url: 'http://127.0.0.1:46001/machine-transfers/direct/handoff_1', authorizationToken: 'token_1', expiresAt: 30_000 }],
                expiresAt: 30_000,
            })),
        readPublishedTransfer: vi.fn(() => null),
        resolveOnDemandTransferOnOpen: vi.fn(async () => null),
        clearPublishedTransfer: vi.fn(),
    };
    const startAutomationWorker = vi.fn(() => ({
        stop: vi.fn(),
        refreshAssignments: vi.fn(async () => {}),
        handleServerUpdate: vi.fn(),
    }));
    const apiMachine = {
        recoverDaemonTerminalSessionMutationJournals: vi.fn(async () => {}),
        enqueueDaemonTerminalExactTurnEnd: vi.fn(async () => {}),
        setRPCHandlers: vi.fn(),
        onUpdate: vi.fn(),
        onAccountSettingsVersionHint: vi.fn(() => () => {}),
        onConnectedServicesProjectionChange: vi.fn(() => () => {}),
        onConnectionStateChange: vi.fn(() => () => {}),
        onPendingSessionActivationHint: vi.fn(() => () => {}),
        connect: vi.fn((params?: { onConnect?: () => void | Promise<void> }) => {
            void params?.onConnect?.();
            setTimeout(() => requestShutdownRef?.('happier-cli'), 0);
        }),
        callMachineRpc: vi.fn(async () => ({})),
        updateMachineMetadata: vi.fn(async () => {}),
        updateDaemonState: vi.fn(async () => {}),
        awaitPendingRpcRequests: vi.fn(async () => {}),
        shutdown: vi.fn(),
        onMachineTransferEnvelope: vi.fn(() => () => {}),
        sendMachineTransferEnvelope: vi.fn(),
    };
    const lockHandle = { release: vi.fn(async () => {}) };
    const createDaemonShutdownController = vi.fn(() => {
        const resolvesWhenShutdownRequested = new Promise<{ source: ShutdownSource; errorMessage?: string }>((resolve) => {
            resolveShutdown = resolve;
        });
        const requestShutdown = (source: ShutdownSource, errorMessage?: string) => {
            resolveShutdown?.({ source, errorMessage });
        };
        requestShutdownRef = requestShutdown;
        return {
            requestShutdown,
            resolvesWhenShutdownRequested,
        };
    });

    return {
        directPeerRegistry,
        requestDirectPeerTransferToFile: vi.fn(async ({ destinationPath }: { destinationPath: string }) => ({
            destinationPath,
            manifestHash: 'sha256:test-manifest',
            sizeBytes: 0,
        })),
        startAutomationWorker,
        apiMachine,
        lockHandle,
        createDaemonShutdownController,
    };
});

vi.mock('@/api/api', () => ({
    ApiClient: {
        create: vi.fn(async () => ({
            machineSyncClient: () => harness.apiMachine,
        })),
    },
    isMachineContentPublicKeyMismatchError: vi.fn(() => false),
}));

vi.mock('@/api/machine/ensureMachineRegistered', () => ({
    ensureMachineRegistered: vi.fn(async ({ machineId }: { machineId: string }) => ({
        machineId,
        didRotateMachineId: false,
        machine: createRegisteredMachine(machineId),
    })),
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        debugLargeJson: vi.fn(),
        info: vi.fn(),
        infoFile: vi.fn(),
        warn: vi.fn(),
        logFilePath: '/tmp/happier-daemon.log',
    },
}));

vi.mock('@/ui/auth', () => ({
    authAndSetupMachineIfNeeded: vi.fn(async () => ({
        credentials: {
            token: 'token-session-handoff',
            encryption: {
                type: 'dataKey',
                publicKey: new Uint8Array(32).fill(1),
                machineKey: new Uint8Array(32).fill(2),
            },
        },
        machineId: 'machine-session-handoff',
    })),
}));

vi.mock('@/configuration', () => ({
    configuration: {
        privateKeyFile: '/tmp/key',
        happyHomeDir: '/tmp/home',
        currentCliVersion: '0.0.0-test',
        publicReleaseRing: 'stable',
        serverUrl: 'https://api.happier.dev',
        activeServerDir: '/tmp/server',
        daemonReattachCatchUpConcurrency: 4,
        daemonSpawnExistingSessionWaitForExitMs: 5_000,
        daemonSpawnExistingSessionWaitForExitPollIntervalMs: 50,
    },
}));

vi.mock('@/integrations/caffeinate', () => ({
    startCaffeinate: vi.fn(() => false),
    stopCaffeinate: vi.fn(async () => {}),
}));

vi.mock('@/ui/doctor', () => ({
    getEnvironmentInfo: vi.fn(() => ({})),
}));

vi.mock('@/utils/spawnHappyCLI', () => ({
    buildHappyCliSubprocessInvocation: vi.fn(),
    buildHappyCliSubprocessLaunchSpec: vi.fn<BuildHappyCliSubprocessLaunchSpec>(),
    pruneHappyCliRunnerSnapshots: vi.fn(),
    spawnHappyCLI: vi.fn(),
}));

vi.mock('@/backends/catalog', async () => {
    const { buildClaudeRuntimeLocalHandoffMetadata } = await import(
        '@/backends/claude/sessionHandoff/runtimeLocalMetadata'
    );
    return {
    AGENTS: {
        claude: {
            buildRuntimeLocalHandoffMetadata: buildClaudeRuntimeLocalHandoffMetadata,
        },
    },
    getConnectedServiceRuntimeAuthAdapter: vi.fn(async () => null),
    getConnectedServiceStateSharingDescriptor: vi.fn(async () => null),
    getVendorResumeSupport: vi.fn(async () => () => true),
    notifyTerminalAttachmentRetiredThroughCatalog: vi.fn(async () => {}),
    readLocalHistoryKeptDueAtMsThroughCatalog: vi.fn(async () => null),
    requireCatalogEntry: vi.fn(),
    resolveConnectedServiceCandidatePersistedSessionFile: vi.fn(async () => null),
    resolveConnectedServiceCredentialLifecycleDescriptor: vi.fn(async (providerId: string) => ({
        providerId,
        serviceIds: [],
        spawnPreflightOauthRefresh: { mode: 'expiry_window' as const },
        refreshedCredentialApplication: { mode: 'no_restart_required' as const },
        predictiveSoftSwitch: { mode: 'unsupported' as const, liveSessionRequirement: { kind: 'none' as const } },
        sameAccountFanoutStrategy: 'none' as const,
        generationApplicationScope: 'unsupported' as const,
        runtimeAuthApply: { directLiveHotAuth: 'unsupported' as const },
    })),
    resolveConnectedServiceGenerationApplicationScope: vi.fn(async () => ({
        status: 'unsupported' as const,
        errorCode: 'generation_application_scope_unsupported',
    })),
    resolveConnectedServiceSwitchContinuity: vi.fn(async () => null),
    resolveAgentCliSubcommand: vi.fn(),
    resolveCatalogAgentId: vi.fn((agentId?: string | null) => agentId ?? 'codex'),
    };
});

vi.mock('@/persistence', () => ({
    writeDaemonState: vi.fn(),
    writeDaemonStateIfLockOwned: vi.fn(() => true),
    writeConnectedServiceBrokerState: vi.fn(),
    clearDaemonState: vi.fn(async () => {}),
    acquireDaemonLock: vi.fn(async () => harness.lockHandle),
    releaseDaemonLock: vi.fn(async () => {}),
    readCredentials: vi.fn(async () => null),
    readSettings: vi.fn(async () => ({})),
}));

vi.mock('./controlClient', () => ({
    cleanupDaemonState: vi.fn(async () => {}),
    forceStopKnownDaemonPid: vi.fn(async () => {}),
    daemonInspectionMatchesInstalledHappyVersion: vi.fn(() => false),
    inspectDaemonRunningStateAndCleanupStaleState: vi.fn(async () => ({ status: 'not-running' as const })),
    resolveDaemonSpawnSessionByNonce: vi.fn(async () => ({ status: 'not_found' as const })),
    stopDaemon: vi.fn(async () => {}),
}));

vi.mock('@/daemon/ownership/evaluateCurrentDaemonOwner', () => ({
    evaluateCurrentDaemonOwner: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', () => ({
    evaluateDaemonStartupServiceConflict: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('./controlServer', async (importOriginal) => ({
    ...await importOriginal<typeof import('./controlServer')>(),
    startDaemonControlServer: vi.fn(async () => ({
        port: 43210,
        stop: vi.fn(async () => {}),
    })),
}));

vi.mock('./sessions/reattachFromMarkers', () => ({
    reattachTrackedSessionsFromMarkers: vi.fn(async () => ({
        orphanedDeadDaemonSessions: [],
    })),
}));

vi.mock('./sessions/onHappySessionWebhook', () => ({
    createOnHappySessionWebhook: vi.fn(() => vi.fn()),
}));

vi.mock('./sessions/onChildExited', () => ({
    createOnChildExited: vi.fn(() => vi.fn()),
}));

vi.mock('./sessions/visibleConsoleSpawnWaiter', () => ({
    waitForVisibleConsoleSessionWebhook: vi.fn(async () => null),
}));

vi.mock('./sessions/stopSession', () => ({
    createStopSession: vi.fn(() => vi.fn(async () => ({ status: 'stopped' as const }))),
}));

vi.mock('./sessions/resolveSpawnWebhookResult', () => ({
    resolveSpawnWebhookResult: vi.fn(({ result }) => result),
}));

vi.mock('./lifecycle/heartbeat', () => ({
    startDaemonHeartbeatLoop: vi.fn(() => setInterval(() => {}, 60_000)),
}));

vi.mock('@/projectPath', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/projectPath')>(),
    projectPath: vi.fn(() => '/tmp/project'),
}));

vi.mock('@/integrations/tmux', () => ({
    selectPreferredTmuxSessionName: vi.fn(),
    TmuxUtilities: {},
    isTmuxAvailable: vi.fn(() => false),
}));

vi.mock('@/terminal/runtime/terminalConfig', () => ({
    resolveTerminalRequestFromSpawnOptions: vi.fn(() => null),
}));

vi.mock('@/terminal/runtime/envVarSanitization', () => ({
    validateEnvVarRecordStrict: vi.fn(() => ({ ok: true, env: {} })),
}));

vi.mock('./machine/metadata', () => ({
    getPreferredHostName: vi.fn(async () => 'host.local'),
    initialMachineMetadata: {},
}));

vi.mock('./lifecycle/shutdown', () => ({
    createDaemonShutdownController: harness.createDaemonShutdownController,
}));

vi.mock('./platform/tmux/spawnConfig', () => ({
    buildTmuxSpawnConfig: vi.fn(),
    buildTmuxWindowEnv: vi.fn(),
}));

vi.mock('./platform/windows/windowsSessionConsoleMode', () => ({
    resolveWindowsRemoteSessionConsoleMode: vi.fn(),
}));

vi.mock('./platform/windows/spawnHappyCliVisibleConsole', () => ({
    startHappySessionInVisibleWindowsConsole: vi.fn(),
}));

vi.mock('./platform/windows/spawnHappyCliWindowsTerminal', () => ({
    startHappySessionInWindowsTerminal: vi.fn(),
}));

vi.mock('./platform/windows/windowsHostedSessionRuntime', () => ({
    buildWindowsHostedTerminalArgs: vi.fn(),
    buildWindowsHostedTerminalAttachment: vi.fn(),
    buildWindowsTerminalWindowIdentity: vi.fn(),
}));

vi.mock('./sessionSpawnArgs', () => ({
    buildHappySessionControlArgs: vi.fn(() => []),
}));

vi.mock('./startup/waitForAuthConfig', () => ({
    resolveWaitForAuthConfig: vi.fn(() => ({
        waitForAuthEnabled: false,
        waitForAuthTimeoutMs: 0,
    })),
}));

vi.mock('./startup/ensureSessionDirectory', () => ({
    ensureSessionDirectory: vi.fn(async () => ({ ok: true, directoryCreated: false })),
}));

vi.mock('./startup/waitForInitialCredentials', () => ({
    waitForInitialCredentials: vi.fn(async () => ({
        action: 'continue',
        daemonLockHandle: harness.lockHandle,
    })),
}));

vi.mock('./spawn/waitForSessionWebhook', () => ({
    waitForSessionWebhook: vi.fn(async () => null),
}));

vi.mock('./spawn/resolveSpawnChildEnvironment', () => ({
    resolveSpawnChildEnvironment: vi.fn(async () => ({ env: {} })),
}));

vi.mock('./automation/automationWorker', () => ({
    startAutomationWorker: harness.startAutomationWorker,
}));

vi.mock('./memory/memoryWorker', () => ({
    startMemoryWorker: vi.fn(async () => null),
}));

vi.mock('./connectedServices/resolveConnectedServiceAuthForSpawn', () => ({
    resolveConnectedServiceAuthForSpawn: vi.fn(async () => undefined),
}));

vi.mock('./connectedServices/shouldResolveConnectedServiceAuthForSpawn', () => ({
    shouldResolveConnectedServiceAuthForSpawn: vi.fn(() => false),
}));

vi.mock('./connectedServices/refresh/ConnectedServiceRefreshCoordinator', () => ({
    ConnectedServiceRefreshCoordinator: vi.fn(),
}));

vi.mock('./connectedServices/refresh/createConnectedServicesAuthUpdatedRestartHandler', () => ({
    createConnectedServicesAuthUpdatedRestartHandler: vi.fn(),
}));

vi.mock('./connectedServices/quotas/ConnectedServiceQuotasCoordinator', () => ({
    ConnectedServiceQuotasCoordinator: vi.fn(),
}));

vi.mock('./connectedServices/quotas/createConnectedServiceQuotaFetchers', async (importOriginal) => ({
    ...await importOriginal<typeof import('./connectedServices/quotas/createConnectedServiceQuotaFetchers')>(),
    createConnectedServiceAccountFetchers: vi.fn(() => ({
        quotaFetchers: [],
        subscriptionFetchers: [],
    })),
}));

vi.mock('./connectedServices/quotas/resolveConnectedServiceQuotasDaemonOptions', () => ({
    resolveConnectedServiceQuotasDaemonOptions: vi.fn(() => ({
        fetchTimeoutMs: 1000,
        discoveryEnabled: false,
        discoveryIntervalMs: 1000,
        failureBackoffMinMs: 1000,
        failureBackoffMaxMs: 1000,
        failureBackoffJitterPct: 0,
    })),
}));

vi.mock('./connectedServices/quotas/resolveConnectedServicesQuotasDaemonEnabled', () => ({
    resolveConnectedServicesQuotasDaemonEnabled: vi.fn(async () => false),
}));

vi.mock('./connectedServices/quotas/startConnectedServiceQuotasLoop', () => ({
    startConnectedServiceQuotasLoop: vi.fn(() => ({ stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), wake: vi.fn() })),
}));

vi.mock('@/terminal/attachment/terminalAttachmentInfo', () => ({
    writeTerminalAttachmentInfo: vi.fn(async () => {}),
}));

vi.mock('./shutdownPolicy', () => ({
    getDaemonShutdownExitCode: vi.fn(() => 0),
    getDaemonShutdownWatchdogTimeoutMs: vi.fn(() => 10_000),
}));

vi.mock('@/machines/transfer/directPeerTransport', async () => {
    const actual = await vi.importActual<typeof import('@/machines/transfer/directPeerTransport')>('@/machines/transfer/directPeerTransport');
    return {
        ...actual,
        createDirectPeerTransferRegistry: vi.fn(() => harness.directPeerRegistry),
        requestDirectPeerTransferToFile: harness.requestDirectPeerTransferToFile,
        startDirectPeerTransferServer: vi.fn(async () => ({
            port: 46001,
            stop: vi.fn(async () => {}),
        })),
    };
});

describe('startDaemon session handoff wiring (integration)', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        harness.apiMachine.setRPCHandlers.mockClear();
        harness.directPeerRegistry.publishTransfer.mockClear();
        harness.directPeerRegistry.clearPublishedTransfer.mockClear();
        harness.requestDirectPeerTransferToFile.mockClear();
        delete process.env.HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED;
        delete process.env.HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED;
    });

    it('forwards file-backed direct-peer publish requests into the daemon registry without inline fallback', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const { startDirectPeerTransferServer } = await import('@/machines/transfer/directPeerTransport');
            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            expect(startDirectPeerTransferServer).toHaveBeenCalledTimes(1);
            const startedArgs = (startDirectPeerTransferServer as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(0)?.[0] as {
                resolveOnDemandTransfer?: (input: { transferId: string; transferToken: string; requestBody: unknown }) => Promise<unknown>;
            } | undefined;
            expect(startedArgs?.resolveOnDemandTransfer).toEqual(expect.any(Function));
            await startedArgs?.resolveOnDemandTransfer?.({ transferId: 'on-demand-1', transferToken: 'token_1', requestBody: { ok: true } });
            expect(harness.directPeerRegistry.resolveOnDemandTransferOnOpen).toHaveBeenCalledTimes(1);

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0];
            expect(handlers?.directPeerTransfer).toBeDefined();
            expect(handlers?.directPeerTransfer.requestPayloadFile).toEqual(expect.any(Function));
            const payloadSource = {
                kind: 'file' as const,
                filePath: '/tmp/handoff-payload.bin',
                sizeBytes: 123,
                manifestHash: 'sha256:test-manifest',
                dispose: vi.fn(async () => {}),
            };

            const endpointCandidates = handlers.directPeerTransfer.publishTransfer({
                transferId: 'handoff_rns',
                payload: {
                    providerBundle: {
                        providerId: 'claude',
                        remoteSessionId: 'claude_session_source',
                        transcriptBase64: 'e30K',
                    },
                },
                payloadSource,
            });

            expect(harness.directPeerRegistry.publishTransfer).toHaveBeenCalledTimes(1);
            const publishedCall = harness.directPeerRegistry.publishTransfer.mock.calls.at(0);
            expect(publishedCall).toBeDefined();
            const [published] = publishedCall as unknown as readonly [{
                transferId: string;
                payloadSource: typeof payloadSource;
            }];
            expect(published.transferId).toBe('handoff_rns');
            expect(published.payloadSource).toBe(payloadSource);
            expect(endpointCandidates).toEqual([
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/handoff_1',
                    authorizationToken: 'token_1',
                    expiresAt: 30_000,
                },
            ]);
        } finally {
            exitSpy.mockRestore();
        }
    });

    it('does not start the direct peer HTTP server when direct peer local mode is disabled', async () => {
        process.env.HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED = 'false';
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const { startDirectPeerTransferServer } = await import('@/machines/transfer/directPeerTransport');
            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            expect(startDirectPeerTransferServer).toHaveBeenCalledTimes(0);

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0];
            expect(handlers?.directPeerTransfer).toBeUndefined();
        } finally {
            exitSpy.mockRestore();
        }
    });

    it('does not start the direct peer HTTP server when the server feature is disabled', async () => {
        process.env.HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED = 'false';
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const { startDirectPeerTransferServer } = await import('@/machines/transfer/directPeerTransport');
            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            expect(startDirectPeerTransferServer).toHaveBeenCalledTimes(0);

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0];
            expect(handlers?.directPeerTransfer).toBeUndefined();
        } finally {
            exitSpy.mockRestore();
        }
    });

    it('forwards timeoutMs through the daemon direct-peer requestPayloadFile bridge', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0];
            expect(handlers?.directPeerTransfer?.requestPayloadFile).toEqual(expect.any(Function));

            const endpointCandidates = [
                {
                    kind: 'http' as const,
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/handoff_timeout_bridge',
                    authorizationToken: 'token_timeout_bridge',
                    expiresAt: 30_000,
                },
            ];

            await handlers.directPeerTransfer.requestPayloadFile({
                transferId: 'handoff_timeout_bridge',
                endpointCandidates,
                destinationPath: '/tmp/handoff-timeout-bridge.bin',
                timeoutMs: 23_456,
            });

            expect(harness.requestDirectPeerTransferToFile).toHaveBeenCalledWith({
                transferId: 'handoff_timeout_bridge',
                endpointCandidates,
                destinationPath: '/tmp/handoff-timeout-bridge.bin',
                timeoutMs: 23_456,
            });
        } finally {
            exitSpy.mockRestore();
        }
    });

    it('wires a local session metadata loader for handoff-back starts', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
            type TrackedSessionRef = {
                startedBy: string;
                pid: number;
                happySessionId?: string;
                happySessionMetadataFromLocalWebhook?: Record<string, unknown>;
                vendorResumeId?: string;
                spawnOptions?: Record<string, unknown>;
            };
            const trackedSessionCapture: { current: Map<number, TrackedSessionRef> | null } = { current: null };
            vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
                trackedSessionCapture.current = pidToTrackedSession as Map<number, TrackedSessionRef>;
                return vi.fn();
            });

            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0] as {
                loadLocalSessionMetadata?: (sessionId: string) => Promise<unknown>;
            } | undefined;

            expect(handlers?.loadLocalSessionMetadata).toEqual(expect.any(Function));

            const trackedSessions = trackedSessionCapture.current;
            if (!trackedSessions) {
                throw new Error('Expected tracked session map from webhook wiring');
            }
            trackedSessions.set(1557, {
                startedBy: 'daemon',
                pid: 1557,
                happySessionId: 'sess_handoff_back',
                happySessionMetadataFromLocalWebhook: {
                    machineId: 'machine_target',
                    path: '/repo-source',
                    homeDir: '/Users/tester',
                    flavor: 'claude',
                    claudeSessionId: 'sess-handoff-direct',
                },
            });

            await expect(handlers?.loadLocalSessionMetadata?.('sess_handoff_back')).resolves.toEqual(
                expect.objectContaining({
                    exportMetadata: expect.objectContaining({
                        machineId: 'machine_target',
                        path: '/repo-source',
                    }),
                    runtimeLocalMetadata: expect.objectContaining({
                        claudeSessionId: 'sess-handoff-direct',
                    }),
                }),
            );
            trackedSessions.set(2660, {
                startedBy: 'daemon',
                pid: 2660,
                happySessionId: 'sess_handoff_pre_webhook',
                vendorResumeId: 'sess-handoff-direct',
                spawnOptions: {
                    directory: '/repo-source-current',
                    backendTarget: {
                        kind: 'builtInAgent',
                        agentId: 'claude',
                    },
                    transcriptStorage: 'direct',
                    environmentVariables: {
                        HOME: '/Users/target',
                        CLAUDE_CONFIG_DIR: '/tmp/claude-config',
                    },
                },
            });

            await expect(handlers?.loadLocalSessionMetadata?.('sess_handoff_pre_webhook')).resolves.toEqual(
                expect.objectContaining({
                    exportMetadata: expect.objectContaining({
                        machineId: 'machine-session-handoff',
                        path: '/repo-source-current',
                        homeDir: '/Users/target',
                        flavor: 'claude',
                    }),
                    runtimeLocalMetadata: expect.objectContaining({
                        claudeSessionId: 'sess-handoff-direct',
                        directSessionV1: expect.objectContaining({
                            remoteSessionId: 'sess-handoff-direct',
                            machineId: 'machine-session-handoff',
                            source: expect.objectContaining({
                                kind: 'claudeConfig',
                                configDir: '/tmp/claude-config',
                                projectId: '-repo-source-current',
                            }),
                        }),
                    }),
                }),
            );
            await expect(handlers?.loadLocalSessionMetadata?.('missing_session')).resolves.toBeNull();
        } finally {
            exitSpy.mockRestore();
        }
    });

    it('fails closed when a direct-peer publish request omits the file-backed payload source', async () => {
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        try {
            const { startDaemon } = await import('./startDaemon');
            await startDaemon();

            const handlers = harness.apiMachine.setRPCHandlers.mock.calls[0]?.[0];
            expect(handlers?.directPeerTransfer).toBeDefined();

            expect(() => handlers.directPeerTransfer.publishTransfer({
                transferId: 'handoff_missing_payload_source',
                payload: {
                    providerBundle: {
                        providerId: 'claude',
                        remoteSessionId: 'claude_session_source',
                        transcriptBase64: 'e30K',
                    },
                },
            })).toThrow('Direct peer handoff publish requires a file-backed payload source');
            expect(harness.directPeerRegistry.publishTransfer).not.toHaveBeenCalled();
        } finally {
            exitSpy.mockRestore();
        }
    });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
    beforePublicationHooks: [] as Array<(tx: any) => Promise<void>>,
}));

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock('@/storage/db', async original => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({}),
}));

vi.mock('@/storage/prisma', async original => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    getOrCreateServerIdentityId: vi.fn(async () => 'srv_status_cost_test'),
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    beforeAccountChangePublication: (_tx: unknown, _accountIds: readonly string[], hook: (tx: any) => Promise<void>) => {
        boundary.beforePublicationHooks.push(hook);
    },
    markAccountChanged: vi.fn(async (tx: any) => {
        for (const hook of boundary.beforePublicationHooks) {
            await hook(tx);
        }
        return { resolveCursor: () => 1 };
    }),
    flushAccountChangesInTx: vi.fn(async () => {}),
}));

vi.mock('@/app/automations/automationChangePublisher', () => ({
    emitAutomationSourceStatusUpdated: vi.fn(),
}));

vi.mock('@/app/plugins/availability/currentDeclaration', () => ({
    resolveCurrentPluginDeclarationTx: vi.fn(async () => ({
        manifest: {
            schemaVersion: 2,
            id: 'com.acme.github',
            version: '1.0.0',
            displayName: 'GitHub',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: './dist/index.js' },
            contributes: {
                events: [{
                    kind: 'event',
                    id: 'repository-event',
                    title: 'Repo event',
                    payloadSchema: { type: 'object' },
                    automation: {
                        eligible: true,
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: ['checkpointedPull'],
                        },
                    },
                }],
            },
        },
    })),
}));

import { reportAutomationEventSourceStatusV1 } from './automationEventSourceStatusService';

const caller = {
    pluginId: 'com.acme.github',
    machineId: 'machine-1',
    machineInstallationId: 'install-1',
    materializationId: 'mat-1',
    sourceCustody: {
        kind: 'managed' as const,
        immutableGenerationId: 'gen-1',
        installSource: 'archive' as const,
    },
};

afterEach(() => {
    boundary.tx = {};
    boundary.beforePublicationHooks = [];
});

describe('reportAutomationEventSourceStatusV1 R3-3 cost contract', () => {
    it('reads Machine once during admission (not twice) and collapses trigger + existing source status into 1 query', async () => {
        let machineFindUniqueCalls = 0;
        let machineFindFirstCalls = 0;
        let triggerFindFirstCalls = 0;
        let sourceStatusFindUniqueCalls = 0;
        let sourceStatusCreated = false;

        boundary.tx = {
            machine: {
                findUnique: vi.fn(async () => {
                    machineFindUniqueCalls += 1;
                    return { pluginMaterializationRevision: 5n };
                }),
                findFirst: vi.fn(async () => {
                    machineFindFirstCalls += 1;
                    return {
                        pluginMaterializationRevision: 5n,
                        operationProtocolCapabilities: null,
                        operationProtocolCapabilitiesRevision: 0,
                        revokedAt: null,
                        replacedByMachineId: null,
                    };
                }),
            },
            pluginMachineMaterialization: {
                findFirst: vi.fn(async () => ({
                    serverIdentityId: 'srv_status_cost_test',
                    machineId: caller.machineId,
                    materializationId: caller.materializationId,
                    pluginId: caller.pluginId,
                    version: '1.0.0',
                    sourceClass: 'versionedArchive',
                    portableRelease: true,
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: 'trusted',
                    observedAt: new Date(),
                })),
            },
            accountPluginRelease: {
                findUnique: vi.fn(async () => ({
                    pluginId: caller.pluginId,
                    version: '1.0.0',
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    uiSlots: [],
                })),
            },
            automationTrigger: {
                findFirst: vi.fn(async () => {
                    triggerFindFirstCalls += 1;
                    return {
                        automation: { enabled: true, deletedAt: null },
                        enabled: true,
                        deletedAt: null,
                        revision: 7,
                        kind: 'pluginEvent',
                        eventPluginId: caller.pluginId,
                        eventLocalId: 'repository-event',
                        sourceSelectorId: '48d496d6-2105-465a-b363-a0ce80d6594f',
                        sourceContractVersion: 1,
                        observationTransport: 'checkpointedPull',
                        webhookEndpointId: null,
                        watcherMachineId: caller.machineId,
                        watcherMachineInstallationId: caller.machineInstallationId,
                        watcherPluginId: caller.pluginId,
                        watcherMaterializationId: caller.materializationId,
                        eventSourceStatus: null,
                    };
                }),
            },
            automationEventSourceStatus: {
                findUnique: vi.fn(async () => {
                    sourceStatusFindUniqueCalls += 1;
                    return null;
                }),
                create: vi.fn(async () => {
                    sourceStatusCreated = true;
                    return {};
                }),
            },
        };

        await reportAutomationEventSourceStatusV1({
            accountId: 'acct-1',
            caller,
            input: {
                kind: 'source',
                automationId: 'auto-1',
                triggerId: 'trigger-1',
                triggerRevision: 7,
                eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
                sourceSelectorId: '48d496d6-2105-465a-b363-a0ce80d6594f',
                state: 'observing',
                code: 'none',
                nextRetryAt: null,
                observedDelta: 1,
                admittedDelta: 1,
                skippedDelta: 0,
            },
        });

        expect(sourceStatusCreated).toBe(true);
        // 1 machine read for caller materialization admission (carrying pluginMaterializationRevision)
        // + 1 machine read inside beforeAccountChangePublication fence = 2 total (down from 3).
        expect(machineFindFirstCalls).toBe(1);
        expect(machineFindUniqueCalls).toBe(1);
        // Existing status is loaded via the trigger's eventSourceStatus relation (0 separate findUnique).
        expect(triggerFindFirstCalls).toBe(1);
        expect(sourceStatusFindUniqueCalls).toBe(0);
    });

    it('parallelizes catalog state and existing catalog status lookups in reportCatalogStatus', async () => {
        let catalogStarted = false;
        let existingStarted = false;
        let overlapped = false;
        let releaseCatalog!: () => void;
        const catalogBarrier = new Promise<void>((resolve) => { releaseCatalog = resolve; });

        boundary.tx = {
            machine: {
                findUnique: vi.fn(async () => ({ pluginMaterializationRevision: 5n })),
                findFirst: vi.fn(async () => ({
                    pluginMaterializationRevision: 5n,
                    operationProtocolCapabilities: null,
                    operationProtocolCapabilitiesRevision: 0,
                    revokedAt: null,
                    replacedByMachineId: null,
                })),
            },
            pluginMachineMaterialization: {
                findFirst: vi.fn(async () => ({
                    serverIdentityId: 'srv_status_cost_test',
                    machineId: caller.machineId,
                    materializationId: caller.materializationId,
                    pluginId: caller.pluginId,
                    version: '1.0.0',
                    sourceClass: 'versionedArchive',
                    portableRelease: true,
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: 'trusted',
                    observedAt: new Date(),
                })),
            },
            accountPluginRelease: {
                findUnique: vi.fn(async () => ({
                    pluginId: caller.pluginId,
                    version: '1.0.0',
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    uiSlots: [],
                })),
            },
            automationEventCatalogState: {
                findUnique: vi.fn(async () => {
                    catalogStarted = true;
                    if (existingStarted) overlapped = true;
                    await Promise.race([catalogBarrier, new Promise((r) => setTimeout(r, 25))]);
                    return { eventSourceDefinitionsRevision: 10n };
                }),
            },
            automationEventSourceCatalogStatus: {
                findUnique: vi.fn(async () => {
                    existingStarted = true;
                    if (catalogStarted) overlapped = true;
                    releaseCatalog();
                    return null;
                }),
                create: vi.fn(async () => ({})),
            },
        };

        await reportAutomationEventSourceStatusV1({
            accountId: 'acct-1',
            caller,
            input: {
                kind: 'catalogReconciliation',
                scope: { kind: 'checkpointedPull' },
                observedRevision: '10',
                adoptedRevision: '10',
                state: 'current',
                scanStartedAt: null,
                nextRetryAt: null,
            },
        });

        expect(overlapped).toBe(true);
    });
});

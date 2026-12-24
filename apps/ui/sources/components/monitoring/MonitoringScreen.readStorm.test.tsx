import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const offlineObserversModule = await import('@/components/projects/deployments/useServiceCheckOfflineObservers');
const storeKindsModule = await import('@/components/store/catalog/storeKinds');
const operationalInventoryModule = await import('@/components/store/inventory/managedOperationalInventory');
const attentionModule = await import('@/components/store/inventory/useManagedInventoryAttention');
const { MonitoringBody, MonitoringScreen } = await import('./MonitoringScreen');
const { ServiceCheckList } = await import('@/components/projects/deployments/ServiceCheckList');

const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
const { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');

const NOW = Date.UTC(2026, 10, 16, 10, 0, 0);
const SELECTION = { selectedKey: null, onSelect: () => {}, onSelectedRow: () => {} };

const checkRow = (scope: { serverId: string; accountId: string }, observerMachineId: string | null): ManagedConfiguredCheckRow => ({
    kind: 'configuredCheck',
    key: 'check-1',
    scope,
    automationId: 'a-1',
    triggerId: 't-1',
    native: { name: 'api.acme.dev availability', templateVersion: 1, enabled: true, triggers: [] } as never,
    definitionFacts: {
        kind: 'available',
        observerMachineId,
        checks: [{
            checkId: 'c-1',
            name: 'HTTP',
            targetLabel: 'api.acme.dev/health',
            titleTarget: { kind: 'host', label: 'api.acme.dev' },
            periodMs: 60_000,
            domainId: null,
        }],
    },
    lastResults: {
        kind: 'available',
        checks: [{
            checkId: 'c-1',
            result: { status: 'down', observedAt: NOW - 60_000, latencyMs: 900, evidence: { kind: 'none' } },
            recentResults: [{ status: 'down', observedAt: NOW - 60_000, latencyMs: 900, evidence: { kind: 'none' } }],
            recentResultsCoverage: 'complete',
            failingSince: NOW - 60_000,
            failureStreak: 1,
            history: { lastObservedAt: NOW, uptimePercent: 93.1, days: [] },
        }],
    },
}) as unknown as ManagedConfiguredCheckRow;

const healthCheckSummary = (id: string) => createAutomationDefinitionSummary({
    id,
    name: `Check ${id}`,
    description: null,
    enabled: true,
    targetType: 'existingSession',
    existingSessionId: 'session-1',
    templateVersion: 1,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    assignments: [],
    triggers: [{
        id: `33333333-3333-4333-8333-33333333333${id}`,
        revision: 1,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        kind: 'pluginEvent',
        eventRef: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-status' },
        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        sourceContractVersion: 1,
        observation: { kind: 'checkpointedPull', watcher: null },
        sourceStatus: null,
        sourceCatalogStatus: null,
    }],
} as never);

async function healthCheckDetail(id: string) {
    const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import(
        '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent'
    );
    const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
    const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
    const summary = healthCheckSummary(id);
    const { detail: _privateDetail, linkedExistingSessionId: _linkedSession, ...summaryInput } = summary;
    const trigger = summary.triggers[0]!;
    if (trigger.kind !== 'pluginEvent') throw new Error('Expected health Event fixture');
    return AutomationDefinitionDetailSchema.parse({
        ...summaryInput,
        targetType: null,
        existingSessionId: null,
        observationOnly: { kind: 'observationOnly', templateVersion: summary.templateVersion },
        triggers: [{
            ...trigger,
            triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain' as const,
                binding: {
                    v: 1,
                    automationId: summary.id,
                    triggerId: trigger.id,
                    triggerRevision: trigger.revision,
                    triggerKind: 'pluginEvent',
                    eventRef: trigger.eventRef,
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId),
                },
                definition: {
                    v: 1,
                    sourceInstanceId: `health:shop:${id}`,
                    displayLabel: `Check ${id}`,
                    sourceConfig: {
                        v: 1,
                        subject: { kind: 'environment', environmentId: 'shop' },
                        checks: [{
                            checkId: 'readiness',
                            kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                            binding: { kind: 'healthCheck' },
                            config: { endpoint: 'https://shop.example/ready', expectStatus: 204 },
                            periodMs: 300_000,
                            consecutiveFailuresBeforeAlerting: 1,
                        }],
                    },
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            })),
        }],
    });
}

describe('MonitoringScreen read-storm reductions (PATTERN-HIT #3)', () => {
    afterEach(async () => {
        vi.restoreAllMocks();
        standardCleanup();
        await account.reset();
        rpc.reset();
    });

    it('calls useServiceCheckOfflineObservers once across MonitoringBody + ServiceCheckList while preserving standalone ServiceCheckList', async () => {
        const observer = createMachineFixture({
            id: 'observer-1',
            active: false,
            activeAt: Date.now() - 3_600_000,
            storageMode: 'plain',
        });
        const scope = await account.restore({ machines: [observer] });
        storage.getState().applyMachineActivityUpdates(
            [{ id: observer.id, active: false, activeAt: Date.now() - 3_600_000 }],
            { sourceServerId: scope.serverId, sourceAccountId: scope.accountId },
        );
        const rows = [checkRow(scope, observer.id)];

        const observerSpy = vi.spyOn(offlineObserversModule, 'useServiceCheckOfflineObservers');
        const screen = await renderScreen(
            <MonitoringBody
                rows={rows}
                scope={scope}
                view="list"
                onView={() => {}}
                selection={SELECTION}
                pending={null}
                reading={false}
                more={null}
            />,
        );
        let monitoringBodyCalls = 0;
        try {
            monitoringBodyCalls = observerSpy.mock.calls.length;
            expect(monitoringBodyCalls).toBeGreaterThanOrEqual(1);
            expect(screen.getTextContent()).toContain('is offline');
        } finally {
            await screen.unmount();
        }

        // Passing precomputed offlineObservers to ServiceCheckList avoids calling useServiceCheckOfflineObservers entirely (0x).
        observerSpy.mockClear();
        const supplied = await renderScreen(
            <ServiceCheckList
                testID="supplied.checks"
                rows={rows}
                scope={scope}
                offlineObservers={new Set([observer.id])}
                selection={SELECTION}
                accessibilityLabel="Checks"
            />,
        );
        try {
            expect(observerSpy).toHaveBeenCalledTimes(0);
            expect(supplied.getTextContent()).toContain('is offline');
        } finally {
            await supplied.unmount();
        }

        // Standalone ServiceCheckList without offlineObservers prop calls it the exact same number of times (1x per render),
        // proving MonitoringBody + ServiceCheckList no longer double-subscribes (2x -> 1x).
        observerSpy.mockClear();
        const standalone = await renderScreen(
            <ServiceCheckList
                testID="standalone.checks"
                rows={rows}
                scope={scope}
                selection={SELECTION}
                accessibilityLabel="Checks"
            />,
        );
        try {
            expect(observerSpy).toHaveBeenCalledTimes(monitoringBodyCalls);
            expect(standalone.getTextContent()).toContain('is offline');
        } finally {
            await standalone.unmount();
        }
    });

    it('mounts only useManagedConfiguredChecks on MonitoringScreen without mounting the other 12 inventory family hooks or attention', async () => {
        await account.restore({
            serverIdentityId: 'srv_monitoring_lean_inventory',
            machines: [],
            httpAnswers: {
                'POST /v3/automations/query': {
                    body: { automations: [await healthCheckDetail('1')], nextCursor: null },
                },
            },
        });
        await act(async () => {
            storage.setState({
                automations: { '1': healthCheckSummary('1') },
                isDataReady: true,
                automationDefinitionNextCursor: null,
            });
        });

        const unrequestedSpies = {
            app: vi.spyOn(storeKindsModule.storeKinds.app, 'useInstalled'),
            browserExtension: vi.spyOn(storeKindsModule.storeKinds.browserExtension, 'useInstalled'),
            mcpServer: vi.spyOn(storeKindsModule.storeKinds.mcpServer, 'useInstalled'),
            skill: vi.spyOn(storeKindsModule.storeKinds.skill, 'useInstalled'),
            agent: vi.spyOn(storeKindsModule.storeKinds.agent, 'useInstalled'),
            provider: vi.spyOn(storeKindsModule.storeKinds.provider, 'useInstalled'),
            plugin: vi.spyOn(storeKindsModule.storeKinds.plugin, 'useInstalled'),
            software: vi.spyOn(storeKindsModule.storeKinds.software, 'useInstalled'),
            theme: vi.spyOn(storeKindsModule.storeKinds.theme, 'useInstalled'),
            watchedService: vi.spyOn(operationalInventoryModule, 'useManagedWatchedServices'),
            setup: vi.spyOn(operationalInventoryModule, 'useManagedSetup'),
            configuredBackup: vi.spyOn(operationalInventoryModule, 'useManagedConfiguredBackups'),
            attention: vi.spyOn(attentionModule, 'useManagedInventoryAttention'),
        };
        const checksSpy = vi.spyOn(operationalInventoryModule, 'useManagedConfiguredChecks');

        const checkRowId = `services.checks.row.1.${healthCheckSummary('1').triggers[0]!.id}.readiness`;
        const screen = await renderScreen(
            <InboxArtifactSourceBoundary>
                <AppPaneProvider>
                    <MonitoringScreen />
                </AppPaneProvider>
            </InboxArtifactSourceBoundary>,
        );
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(checkRowId)).not.toBeNull());
            expect(checksSpy).toHaveBeenCalled();
            for (const [name, spy] of Object.entries(unrequestedSpies)) {
                expect(spy, `expected ${name} not to be mounted on MonitoringScreen`).not.toHaveBeenCalled();
            }
        } finally {
            await screen.unmount();
        }
    });
});

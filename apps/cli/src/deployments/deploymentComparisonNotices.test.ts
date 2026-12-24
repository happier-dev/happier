import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { PushNotificationClient } from '@/api/pushNotifications';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeploymentDatabasesServiceForHost } from './targets/createDeploymentDatabasesServiceForHost';
import { createDeploymentTargetRoleAdmissionFixture } from './targets/deploymentTargetRoleAdmission.testkit';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

const channelId = 'selected-health-push';

/** The Environment's saved health checks, whose alert choice every notice about the Environment follows. */
function savedAlertChoice(environmentId: string, enabled: boolean) {
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
    const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
    const binding = { v: 1 as const, automationId: 'saved-health', triggerId, triggerRevision: 0,
        triggerKind: 'pluginEvent' as const, eventRef,
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
    return AutomationDefinitionDetailSchema.parse({ id: binding.automationId, name: 'Saved health', description: null,
        enabled: true, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], observationOnly: { kind: 'observationOnly', templateVersion: 1 }, triggers: [{ id: triggerId, revision: 0,
            enabled, createdAt: 1, updatedAt: 1, kind: 'pluginEvent', eventRef, sourceSelectorId: binding.sourceSelectorId,
            sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: { machineId: 'observer',
                machineInstallationId: 'observer-installation', pluginId: eventRef.pluginId, materializationId: 'services' } },
            sourceStatus: null, sourceCatalogStatus: null,
            triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ binding, mode: 'plain',
                definition: { v: 1, sourceInstanceId: createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId }),
                    sourceConfig: { v: 1, subject: { kind: 'environment', environmentId }, checks: [{ checkId: 'tcp',
                        kind: { pluginId: eventRef.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
                        config: { host: 'localhost', port: 5432 }, periodMs: 60000, consecutiveFailuresBeforeAlerting: 1 }],
                        alerts: { channels: [{ channelId }], phases: ['open', 'recovered'] } },
                    displayLabel: 'Saved health', filter: null, maximumObservationAgeMs: null } })) }] });
}

async function comparisonHost(alertsEnabled: boolean) {
    const account = createPlainAccountArtifactHttpBoundary();
    const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
    const environment = stored.state.environment.environment;
    environment.protection = 'production';
    const artifactPost = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, ...rest) => new URL(url).pathname.includes('/automations')
        ? { status: 200, data: { automations: [savedAlertChoice(environment.id, alertsEnabled)], nextCursor: null } }
        : artifactPost(url, ...rest));
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(account.credentials),
        notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [channelId, 'not-selected'].map(id =>
            NotificationChannelRecordV1Schema.parse({ v: 1, id, kind: 'expo_push', topics: { machines: true } })) } });
    const push = vi.spyOn(PushNotificationClient.prototype, 'sendToAllDevicesAsync').mockResolvedValue(true);
    const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
    const service = createDeploymentDatabasesServiceForHost({ seed: {
        correlationId: 'comparison', surface: 'cli', signal: new AbortController().signal,
        approvalContext: { ...stored.request.context, surface: 'cli', authority: 'account_automation' }, isOccurrenceCurrent: () => true,
    }, contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
        readHost: async () => ({ ...stored.host, credentials: account.credentials }),
        createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
    const publish = (deploymentId: string, outcome: 'regression' | 'clean', checkId = 'checkout-p95',
        measured: { changePercent?: number; percentFromZero?: number } = outcome === 'regression' ? { changePercent: 52.4 } : {}) =>
        service.publishDeploymentComparison({ serverId: 'home', environmentId: environment.id, deploymentId, checkId,
            label: 'checkout', outcome, ...measured });
    const notices = () => [...account.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header)));
    const bodies = () => JSON.stringify([...account.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.body))));
    return { push, publish, notices, bodies, environment, dispose: () => owners.dispose() };
}

it('tells the Environment\'s chosen channel about a regression once, reopens it after recovery, and says when it is over', async () => {
    const host = await comparisonHost(true);
    try {
        // A check that never failed has nothing to recover.
        await host.publish('first', 'clean');
        expect(host.notices()).toEqual([]);

        await host.publish('second', 'regression');
        expect(host.notices()).toEqual([expect.objectContaining({ type: 'blocked', healthPhase: 'open',
            source: { kind: 'host', topic: 'service_health', subject: { kind: 'healthCheck', checkId: 'checkout-p95',
                subject: { kind: 'environment', environmentId: host.environment.id } } },
            page: expect.objectContaining({ page: 'environment', deploymentId: 'second' }) })]);
        expect(host.push).toHaveBeenCalledTimes(1);

        await host.publish('third', 'regression');
        // Another measure that is fine does not close this one.
        await host.publish('third', 'clean', 'checkout-errors');
        expect(host.push).toHaveBeenCalledTimes(1);
        expect(host.notices()).toHaveLength(1);

        await host.publish('fourth', 'clean');
        await host.publish('fourth', 'clean');
        expect(host.notices()).toEqual([expect.objectContaining({ healthPhase: 'recovered' })]);
        expect(host.push).toHaveBeenCalledTimes(2);

        await host.publish('fifth', 'regression');
        expect(host.notices()).toEqual([expect.objectContaining({ healthPhase: 'open' })]);
        expect(host.push).toHaveBeenCalledTimes(3);
    } finally { await host.dispose(); }
});

it('names the measured rate when the release before had none, instead of inventing a relative change', async () => {
    const host = await comparisonHost(true);
    try {
        await host.publish('second', 'regression', 'checkout-errors', { percentFromZero: 0.25 });
        expect(host.bodies()).toContain('from 0% to 0.25%');
        await host.publish('third', 'clean', 'checkout-errors', { percentFromZero: 0 });
        expect(host.bodies()).toContain('stayed at 0%');
    } finally { await host.dispose(); }
});

it('keeps a regression in the App when the Environment\'s alerts are paused', async () => {
    const host = await comparisonHost(false);
    try {
        await host.publish('second', 'regression');
        expect(host.notices()).toEqual([expect.objectContaining({ healthPhase: 'open' })]);
        expect(host.push).not.toHaveBeenCalled();
    } finally { await host.dispose(); }
});

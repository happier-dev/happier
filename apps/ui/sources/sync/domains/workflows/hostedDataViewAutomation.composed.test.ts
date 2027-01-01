import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { encodeAnalyticsViewArtifact, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { resolveExternalActionTargetFromInputV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEW_ACTION_IDS } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { WorkflowAnomalyBacktestResultV1Schema } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { WorkflowSeriesConditionV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { runViewStatement } from '../../../../../../packages/plugins/analytics-views/src/actionIds';
import { manifest as authoredManifest } from '../../../../../../packages/plugins/analytics-views/src/manifest';
import { activateAccount } from '../../../../../../packages/plugins/analytics-views/src/viewAuthoringRuntime';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

const account = createProviderSettingsAccountHarness();
const { callWorkflowAction } = await import('./callWorkflowAction');
const { readHostedDataViewBacktestInput, readHostedDataViewBacktestSetup } = await import('./hostedDataViewAutomation');

it.each(['creating', 'reenabling'])('shows the Home’s exact first run before %s a recurring hosted View', async mode => {
    const [{ Platform }, { Modal }, { captureActiveServerAccountScopeLifetime }, { createWorkflowAutomationDetailFixture },
        { formatNextScheduledRunAccessibilityLabel }, { captureLazyActionAccountContext }, { bindUiBrokerAccount }, appConfig,
        { prepareHostedDataViewBrokerDelivery }, {
            newHostedDataViewAutomationDraft, renewHostedDataViewAutomation, saveHostedDataViewAutomation,
        }] = await Promise.all([
        import('react-native'),
        import('@/modal'),
        import('@/sync/domains/scope/activeServerAccountScope'),
        import('@/dev/testkit/harness/workflowAutomationHttpBoundary'),
        import('@/components/workflows/triggers/formatTriggerSummary'),
        import('@/sync/ops/actions/actionAccountContext'),
        import('@/sync/ops/connectedAccounts/connectedAccountBroker'),
        import('@/sync/runtime/appConfig'),
        import('./hostedDataViewDeliveryBroker'),
        import('./hostedDataViewAutomation'),
    ]);
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    onTestFinished(() => Object.defineProperty(Platform, 'OS', platform));
    const homeId = `srv_${'d'.repeat(32)}`;
    await account.restore({ serverIdentityId: homeId, currentAccount: true });
    onTestFinished(() => account.reset());
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = accountLifetime;
    const signal = new AbortController().signal;
    const actionAccount = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    onTestFinished(() => actionAccount.dispose());
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
    const appConfigOverride = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({
        ...appConfig.loadAppConfig(),
        happierCloudBrokerPin: {
            v: 1, brokerId: 'schedule-broker', homeId, homeOrigin: new URL(actionAccount.endpointUrl).origin,
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
            appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            wrappingKey: { keyId: 'schedule-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
            proofLifetimeMs: 30_000,
        },
    });
    onTestFinished(() => { appConfigOverride.mockRestore(); });

    const artifactId = 'audience-view';
    const environmentId = randomUUID();
    const trend = { operation: 'trend' as const, input: { environmentId, since: 0, until: 60_000, bucketMs: 60_000 } };
    const artifact = encodeAnalyticsViewArtifact({ title: 'Audience', source: { kind: 'product-analytics',
        query: { ...trend, input: { ...trend.input, serverId: scope.serverId } } },
        presentation: { kind: 'chart', measure: 'uniqueActors' } });
    account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({
        ...artifact, id: artifactId, sourceServerId: scope.serverId, title: 'Audience', isDecrypted: true,
        ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, scope.accountId));
    await account.home.setActionPolicy(scope.serverId, ['artifact.get', 'workflow.trigger.list'], 'ui', 'allowed');
    const schedule = { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } as const;
    const automationId = 'audience-schedule';
    const nextRunAt = Date.now() + schedule.everyMs + 120_000;
    if (mode === 'reenabling') {
        const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
        const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({
            id: automationId, revision: 1, triggerId,
        });
        const binding = bindUiBrokerAccount(actionAccount, signal);
        if (binding.kind !== 'bound') throw new Error('Expected the installed Broker for this Home');
        const target = { dataViewId: randomUUID(), revision: 1 };
        const { brokerDelivery, brokerDeliveryReview } = await prepareHostedDataViewBrokerDelivery(binding.broker, {
            automationId, triggerId, artifactId, target, triggerRevision: 1, schedule, startsAt: nextRunAt - 240_000,
            delivery: { kind: 'read' }, entries: [],
            source: { kind: 'analytics_view', projectId: randomUUID(), environmentId,
                definition: { ...trend, input: { ...trend.input, serverId: homeId }, measure: 'uniqueActors' } },
        });
        const row = AutomationDefinitionDetailSchema.parse({
            ...definition, enabled: false, hostedDataViewArtifactId: artifactId, assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery, brokerDeliveryReview },
            hostedDataViewDeliveryReview: { kind: 'broker_delivery', target, brokerDelivery, brokerDeliveryReview },
            triggers: definition.triggers.map(trigger => ({ ...trigger, enabled: false, schedule })),
        });
        account.home.answer(scope.serverId, `GET /v3/automations/${automationId}`, { select: (_raw, { url }) => {
            expect(new URL(url).searchParams.get('dataViewReview')).toBe('1');
            return { body: row };
        } });
    }
    account.home.answer(scope.serverId, 'POST /v3/automations/query', { select: input => {
        expect(input).toEqual({ proposedSchedule: schedule });
        return { body: { status: 'ready', nextRunAt } };
    } });
    const presented = Promise.withResolvers<Parameters<typeof Modal.show>[0]['props']>();
    vi.mocked(Modal.show).mockImplementationOnce(config => {
        presented.resolve(config.props);
        return 'hosted-terms-modal';
    });
    const draft = newHostedDataViewAutomationDraft(artifactId);
    const pending = mode === 'reenabling'
        ? renewHostedDataViewAutomation({ automationId, artifactId }, draft, { accountLifetime, signal }, true)
        : saveHostedDataViewAutomation(draft, { kind: 'schedule', enabled: true, schedule }, accountLifetime);
    const props = await Promise.race([presented.promise, pending.then(() => {
        throw new Error('Expected hosted terms before the save settled');
    })]);
    expect(typeof props?.onDecision).toBe('function');
    (props?.onDecision as (accepted: boolean) => void)(false);
    await expect(pending).resolves.toBe(false);
    expect(props?.consentLabel).toContain(formatNextScheduledRunAccessibilityLabel(nextRunAt));
});

it.each(['database', 'cold database', 'product analytics'] as const)('previews a saved %s View', async kind => {
    const cold = kind === 'cold database';
    const machineId = 'view-action-machine';
    const collectorMachineId = 'analytics-collector';
    const serverIdentityId = 'srv_data_view';
    await account.restore({ serverIdentityId, currentAccount: true,
        machines: cold ? [] : [
            createMachineFixture({ id: machineId, active: true, activeAt: Date.now() }),
            ...(kind === 'product analytics' ? [createMachineFixture({ id: collectorMachineId, active: true, activeAt: Date.now() })] : []),
        ],
        features: createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId } },
            features: { plugins: {
                enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
            } },
        }),
    });
    onTestFinished(() => account.reset());
    const [{ captureActiveServerAccountScopeLifetime }, { publishCommittedAppShellPluginUiProjection },
        { createPluginUiClientExecutableRegistrationIndex, createPluginUiClientExecutableComposition, publishAddressedAccountExecutables },
        { resolvePluginUiClientExecutablePlatform }, { EMPTY_PLUGIN_UI_PROJECTION }, { resolveCurrentContributedAction }] = await Promise.all([
        import('@/sync/domains/scope/activeServerAccountScope'),
        import('@/components/appShell/plugins/committedPluginUiProjection'),
        import('@/components/plugins/reactNative/clientExecutableContributions'),
        import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness'),
        import('@/sync/domains/plugins/ui/projection'),
        import('@/components/appShell/currentUiContext/contributedActionInvocation'),
    ]);
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = accountLifetime;
    const signal = new AbortController().signal;
    const manifest = PluginPortableReleaseManifestV1Schema.parse(authoredManifest);
    const pluginId = manifest.id;
    const accountOrigin = { ...scope, custodyId: 'data-view-account', sourceCustody: {
        kind: 'bundled_first_party' as const,
        packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-analytics-views' },
    } };
    const series = manifest.contributes.actions!.find(action => action.id === WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId)!;
    if (series.execution.target !== 'account') throw new Error('Expected the authored Account Action');
    const registrationIndex = createPluginUiClientExecutableRegistrationIndex();
    const composition = createPluginUiClientExecutableComposition({ registrationIndex });
    const registration = registrationIndex.createScope({ pluginId, pluginVersion: manifest.version, contributes: manifest.contributes,
        target: { realm: 'account', ...series.execution.account, platform: resolvePluginUiClientExecutablePlatform() },
        executionOrigin: null, occurrenceId: accountOrigin.custodyId, lifecycle: { signal, isCurrent: accountLifetime.isCurrent },
        authority: { kind: 'account', ...accountOrigin }, accountLifetime });
    onTestFinished(() => registration.unwind());
    await activateAccount(registration.api);
    registration.commit();
    onTestFinished(publishAddressedAccountExecutables(scope, composition));

    const projectAction = (identity: { pluginId: string; localId: string }, occurrenceId: string) => ({
        id: identity.localId, pluginId: identity.pluginId, occurrenceId, title: identity.localId, available: true,
        scopes: ['global' as const], surfaces: ['ui' as const, 'plugin' as const], placementBindings: [], dangerLevel: 'safe' as const,
        authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
    });
    const daemonAction = (identity: { pluginId: string; localId: string }) => {
        const executionOrigin = { serverIdentityId, sourceRef: { machineId, pluginId: identity.pluginId, sourceCustody: {
            kind: 'development' as const, registeredRootId: identity.pluginId,
        } } };
        return { ...projectAction(identity, identity.pluginId), execution: { target: 'daemon' as const }, executionOrigin,
            hostOrigin: { ...scope, machineId, phase: 'current' as const, interactionEnabled: true, executionOrigin } };
    };
    const preview = { pluginId, localId: ANALYTICS_VIEW_ACTION_IDS.read };
    const readSeries = { pluginId, localId: series.id };
    const projection: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: {
        [buildQualifiedPluginContributionKey(readSeries)]: { ...projectAction(readSeries, accountOrigin.custodyId),
            execution: series.execution, hostAccountOrigin: accountOrigin, accountActionDeclaration: series },
        [buildQualifiedPluginContributionKey(preview)]: daemonAction(preview),
        [buildQualifiedPluginContributionKey(SAVED_DATABASE_QUERY_READ_ACTION_V1)]: daemonAction(SAVED_DATABASE_QUERY_READ_ACTION_V1),
        [buildQualifiedPluginContributionKey(runViewStatement)]: daemonAction(runViewStatement),
    } };
    const { [buildQualifiedPluginContributionKey(preview)]: _preview, ...discoveredActions } = projection.actionsById;
    const discovering = { ...projection, actionsById: discoveredActions };
    let current = cold ? discovering : projection;
    let publishDiscovery: () => void = () => {};
    const discoveryStarted = Promise.withResolvers<void>();
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => current, undefined,
        listener => { publishDiscovery = listener; return () => {}; }, undefined, undefined, undefined, undefined,
        id => {
            if (id !== pluginId || current === projection) return false;
            discoveryStarted.resolve();
            return true;
        }, undefined, {
            read: () => ({ projection: current, platform: resolvePluginUiClientExecutablePlatform(),
                activation: { status: 'ready' }, accountLifetime }),
            subscribe: () => () => {},
        }));
    expect(resolveCurrentContributedAction(() => projection, readSeries)?.kind).toBe('account');
    expect(resolveCurrentContributedAction(() => projection, preview)).toMatchObject({ kind: 'machine', origin: { machineId } });

    const condition = WorkflowSeriesConditionV1Schema.parse({
        kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 10, cooldownMs: 0,
        series: { kind: 'result', producer: { blockId: 'read-series' } },
    });

    if (kind === 'product analytics') {
        const artifactId = 'daily-visitors-view';
        const day = 86_400_000;
        const artifact = encodeAnalyticsViewArtifact({ title: 'Daily visitors',
            source: { kind: 'product-analytics', collectorMachineId, query: { operation: 'trend',
                input: { serverId: scope.serverId, environmentId: 'shop', since: 0, until: 7 * day, bucketMs: day } } },
            presentation: { kind: 'chart', measure: 'uniqueActors' } });
        account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, id: artifactId,
            sourceServerId: scope.serverId, title: 'Daily visitors', isDecrypted: true, ownerAccountId: scope.accountId,
            access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));

        await expect(readHostedDataViewBacktestSetup(artifactId, condition, { accountLifetime, signal })).resolves.toMatchObject({
            unit: 'count', input: { machineId: collectorMachineId, granularity: day, viewRef: { artifactId } },
        });
        return;
    }

    const artifactId = 'hourly-sales-view';
    const queryRef = { ownerAccountId: scope.accountId, rowId: 'sales-query', revision: 1 };
    const artifact = encodeAnalyticsViewArtifact({ title: 'Hourly sales', source: { kind: 'database-query', savedQuery: queryRef },
        presentation: { kind: 'table', series: { periodColumn: 'period', measureColumn: 'sales', granularity: 'hour' } } });
    account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, id: artifactId,
        sourceServerId: scope.serverId, title: 'Hourly sales', isDecrypted: true, ownerAccountId: scope.accountId,
        access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
    const previewTo = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const period = previewTo - 3_600_000;
    const invokes: ReturnType<typeof ActionInvokeInputSchema.parse>[] = [];
    await answerExternalActionAccountForHome(account.home, scope.serverId, {
        actionId: ACTION_INVOKE_ACTION_ID_V1, machineId, tokenEpoch: 0, requesterInvocation: 'optional',
        execute(value, { target }) {
            const invocation = ActionInvokeInputSchema.parse(value);
            expect(target.machineId).toBe(machineId);
            invokes.push(invocation);
            switch (buildQualifiedPluginContributionKey(invocation.action)) {
                case buildQualifiedPluginContributionKey(SAVED_DATABASE_QUERY_READ_ACTION_V1):
                    return SavedDatabaseQueryReadResultV1Schema.parse({
                        ...queryRef, queryId: queryRef.rowId, label: 'Hourly sales',
                        connectionRef: { ownerAccountId: scope.accountId, connectionId: 'sales-db' },
                        parameters: [], visibility: 'private', status: 'verified', access: 'owner', contentDigest: 'a'.repeat(64),
                    });
                case buildQualifiedPluginContributionKey(runViewStatement):
                    return DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'statement.run', results: [{
                        columns: [
                            { name: 'period', nativeType: 'timestamp with time zone', semanticType: 'temporal' },
                            { name: 'sales', nativeType: 'bigint', semanticType: 'integer' },
                        ],
                        rows: [{ cells: [
                            { type: 'temporal', nativeType: 'timestamp with time zone', value: new Date(period).toISOString() },
                            { type: 'integer', value: '12' },
                        ] }],
                        completeness: { complete: true },
                    }] });
                default: throw new Error('Unexpected database Action ' + buildQualifiedPluginContributionKey(invocation.action));
            }
        },
    });
    const actionId = WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1;
    const checkNow = async () => {
        const actionInput = { ...await readHostedDataViewBacktestInput(artifactId, condition, { accountLifetime, signal }), previewTo };
        return callWorkflowAction({ actionId, input: actionInput, accountLifetime, signal,
            context: { externalActionTarget: resolveExternalActionTargetFromInputV1(actionId, actionInput) },
            parseResult: WorkflowAnomalyBacktestResultV1Schema.parse,
        });
    };
    const firstCheck = checkNow();
    if (cold) {
        // Release discovery once the press starts waiting, or let a premature refusal reach the test.
        await Promise.race([discoveryStarted.promise, firstCheck]);
        current = projection;
        publishDiscovery();
    }
    await expect(firstCheck).resolves.toMatchObject({
        kind: 'available', source: { periods: [{ period: { from: period, to: previewTo }, value: 12 }] },
    });
    expect(invokes).toEqual([
        expect.objectContaining({ action: runViewStatement, input: expect.objectContaining({ savedQuery: queryRef }) }),
    ]);
});

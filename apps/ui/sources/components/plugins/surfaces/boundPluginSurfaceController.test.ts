import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
    createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import {
    DATABASE_EDITS_APPLY_ACTION_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { manifest as documentPreviewsManifest } from '@happier-dev/plugins-document-previews/manifest';
import { PluginUiRendererV2Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import type { PluginUiActionControlEventV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import {
    DaemonPluginActionSchemasReadResponseSchema,
    type PluginProjectedActionV2} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import {
    type PluginResourceContextV1,
} from '@happier-dev/protocol/plugins/contributions/v2';
import { createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1, createWidgetActionInputResolverV1, readBuiltinWidgetDescriptorV1 } from '@happier-dev/protocol/widgets';
import type { HomeHubArtifactTransportV1 } from '@happier-dev/protocol/home';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createPluginActionInputSelectionFactsPublication } from './pluginActionInputSelectionFacts';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { EMPTY_PLUGIN_UI_PROJECTION, normalizePluginInstalledUiDeclarations, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability,
    replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { resolveNegotiatedPluginSurfaceHostApiMethods } from '@/components/plugins/hostApi/negotiatedMethods';
import { resolvePluginUiRendererTechnicalAdmission } from '@/sync/domains/plugins/ui/artifactAdoption';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    PLUGIN_UI_HOST_METHODS_V1,
    PluginUiJsonValueV1Schema,
    PluginUiSelectActionInputResultV1Schema,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiHostMethodV1,
    type PluginUiJsonValueV1,
    type PluginUiTargetedContributionsV1,
} from '@happier-dev/protocol/plugins/ui';
import { Linking, Platform } from 'react-native';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createAnsweredMachineFixture, createDeferred, createMachineFixture, renderHook, renderScreen } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { log } from '@/log';
import { t } from '@/text';
import { settlePluginSurfaceHostApiRequest } from './createPluginSurfaceHostApi';
import { registerShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { WidgetFrameBodyNoticeContext, type WidgetFrameBodyNoticeSource } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { storage } from '@/sync/domains/state/storageStore';
import { createPluginUiResourceProjection } from '@/dev/testkit/fixtures/pluginUiResourceProjection';
import {
    createBoundPluginSurfaceController,
    useBoundPluginSurfaceController,
    usePluginSurfaceDaemonInteraction,
    type BoundPluginSurfaceBinding,
    type BoundPluginSurfaceFacts,
    type BoundPluginSurfaceMountedHostApiHandlersFactory,
} from './boundPluginSurfaceController';
import { resolvePluginSidebarResourceContext } from './pluginSurfaceMountBinding';
import type { PluginSurfaceResourceReadTransport } from './pluginSurfaceResourceRead';
import type { PluginSurfaceResourceWatchTransport } from './pluginSurfaceResourceWatch';

import { Modal } from '@/modal';

const clipboard = vi.hoisted(() => ({
    getStringAsync: vi.fn(),
    setStringAsync: vi.fn(),
    setImageAsync: vi.fn(async () => undefined),
}));

vi.mock('expo-clipboard', () => clipboard);

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const CURRENT_ACCOUNT_LIFETIME = Object.freeze({
    scope: { serverId: 'server-1', accountId: 'account-a' },
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose: () => {} }),
});

function resolveDaemonTargetAction(
    identity: PluginContributionIdentityV1,
): PluginProjectedActionV2 {
    return {
        id: identity.localId,
        pluginId: identity.pluginId,
        occurrenceId: 'daemon-action-occurrence-a',
        title: identity.localId,
        scopes: ['session'],
        surfaces: ['ui'],
        execution: { target: 'daemon' },
        dangerLevel: 'safe',
        // The canonical daemon writer stamps `available` on every projected
        // Action (apps/cli/src/plugins/projection/registry/projection/v2.ts),
        // so an ordinary reachable fixture must carry it too. The deliberate
        // unavailable case lives in its own negative control below.
        available: true,
    };
}

function resolveClientTargetAction(
    identity: PluginContributionIdentityV1,
): PluginProjectedActionV2 {
    return {
        id: identity.localId,
        pluginId: identity.pluginId,
        occurrenceId: 'client-action-occurrence-a',
        title: identity.localId,
        scopes: ['session'],
        surfaces: ['ui'],
        execution: {
            target: 'client',
            client: {
                artifactId: 'client-action-bundle',
                exportName: 'execute',
            },
            platforms: ['web'],
        },
        dangerLevel: 'safe',
        available: true,
    };
}

/**
 * The exact same client target the daemon reports as not currently
 * registered. This is the negative control for the one fail-closed
 * executability rule (`isPluginProjectedActionExecutable`).
 */
function resolveUnavailableClientTargetAction(
    identity: PluginContributionIdentityV1,
): PluginProjectedActionV2 {
    return { ...resolveClientTargetAction(identity), available: false };
}

const FACTS = {
    actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: 'acme.browser' }),
    pluginId: 'acme.browser',
    contributionId: 'panel',
    surfaceId: 'surfacePlacement:acme.browser:panel',
    placement: 'browserSurface',
    rendererKind: 'reactNative',
    platform: 'web',
    channel: 'internal',
    machineId: 'machine_1',
    serverId: 'server-1',
    occurrenceId: 'acme.browser:12',
    executionOrigin: {
        serverIdentityId: 'srv_browser_fixture',
        materializationRef: {
            machineId: 'machine_1',
            materializationId: 'materialization-browser-current',
            pluginId: 'acme.browser',
        },
    },
    resourceCapability: { readable: true, dynamic: true },
    resolveContributedAction: resolveDaemonTargetAction,
    accountLifetime: CURRENT_ACCOUNT_LIFETIME,
    interactionEnabled: true,
    daemonInteractionEnabled: true,
} as const;

const TARGETED_RESOURCE_MOUNT_INSTANCE_KEY = 'targeted-surface:v1:review:mount-a';
/** The person's own Machine as Sync holds it: its published role lets them run Actions. */
const ownMachine = (id: string) => createHydratedPlainMachineFixture({ id, accountId: 'account-a', machine: { isShared: false } });
const TELEMETRY_PLUGIN_ID = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!.pluginId;
// The App reads its packaged declarations once, at the first Account publication, so they are installed for the file.
beforeAll(() => installBundledPluginUiDeclarationsForTests([
    { id: FACTS.pluginId, displayName: 'Browser', packageName: '@happier-dev/plugins-browser' },
    { id: TELEMETRY_PLUGIN_ID, displayName: 'Telemetry', packageName: '@happier-dev/plugins-telemetry' },
].map(({ id, displayName, packageName }) => ({ pluginId: id, pluginVersion: '1.0.0', displayName, packageName, entriesById: {},
    normalizedManifest: PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id, version: '1.0.0', displayName,
        runtime: { apiVersion: 1 }, contributes: {} }) }))));
beforeEach(() => {
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous));
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [ownMachine(FACTS.machineId)] },
        machineListStatusByServerId: { [FACTS.serverId]: 'idle' } });
});

it.each(['own', 'parent'] as const)('keeps a Can-use plugin view readable while withdrawing unscoped execution (%s binding)', async bindingOwner => {
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous));
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] }, machineListStatusByServerId: { [FACTS.serverId]: 'idle' } });
    const parent = bindingOwner === 'parent' ? createBoundPluginSurfaceController({ facts: FACTS }) : null;
    const controller = createBoundPluginSurfaceController({ facts: parent
        ? { ...FACTS, machineId: null, executionOrigin: null, parentLifetime: parent }
        : FACTS });
    onTestFinished(() => { controller.dispose(); parent?.dispose(); });
    expect(controller.installedMethods).toContain('readResource');
    expect(controller.installedMethods).toContain('context');
    expect(controller.installedMethods).not.toContain('executeAction');
    if (parent) {
        expect(controller.installedMethods).not.toContain('actionControl');
    } else {
        expect(controller.installedMethods).toContain('actionControl');
        await expect(Promise.resolve(controller.hostApi.handleRequest(request('actionControl', { kind: 'bind',
            subscriptionId: 'unscoped', action: 'projects.compute.exec', presentation: { title: 'Run' } }), {
            actionControlSubscription: { retain: () => {}, publish: () => {} },
        }))).resolves.toMatchObject({ code: 'unavailable' });
    }
    expect(controller.actionsReadOnly).toBe(true);
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [{ ...shared, access: { ...shared.access!, role: 'manage' } }] } });
    expect(controller.installedMethods).toContain('executeAction');
    expect(controller.actionsReadOnly).toBe(false);
});

it('says in words that an Action needs Manage on another person\'s Machine', async () => {
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] }, machineListStatusByServerId: { [FACTS.serverId]: 'idle' } });
    const onMachineUnavailable = vi.fn();
    const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, onMachineUnavailable } });
    onTestFinished(() => controller.dispose());
    const refused = await controller.hostApi.handleRequest(request('executeAction', {
        action: { pluginId: 'happier.design', localId: 'work/list-repo' }, input: {} }));
    expect(refused).toMatchObject({ code: 'unavailable', diagnostics: ['host_api_method_unavailable:executeAction'],
        message: t('toolView.actionOutcome.cause.machineManageRequired') });
    // The App's own Actions have another kind of name; they are refused the same way.
    expect(await controller.hostApi.handleRequest(request('executeAction', { action: 'projects.compute.exec', input: {} }))).toEqual(refused);
    // The Machine itself answers, so nothing is said about reaching it.
    expect(onMachineUnavailable).not.toHaveBeenCalled();
    const { code, message } = refused as { code: string; message: string };
    await expect(controller.hostApi.handleRequest(request('presentActionFailure', { ok: false, errorCode: code, message })))
        .resolves.toMatchObject({ reason: t('toolView.actionOutcome.cause.machineManageRequired') });
});

it('admits Can-use executeAction for an Environment database target and for the Actions Home opens to Machine Use', async () => {
    // P3 M7: Home carries an Environment database Action with Machine Use; the mount consumes the same
    // projector decision instead of withdrawing every Action for a chosen editor.
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous));
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] }, machineListStatusByServerId: { [FACTS.serverId]: 'idle' } });
    const controller = createBoundPluginSurfaceController({ facts: FACTS });
    onTestFinished(() => controller.dispose());
    const methodRefusal = { code: 'unavailable', diagnostics: ['host_api_method_unavailable:executeAction'] };
    const environmentTarget = { kind: 'deployment_service', environment: { serverId: 'home', projectSourceId: 'source',
        environmentId: 'environment' }, deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'database', database: 'app' };
    const database = (localId: string, input: unknown) => Promise.resolve(controller.hostApi.handleRequest(request('executeAction', {
        action: { pluginId: 'happier.database', localId }, input })));
    await expect(database('describe', { operation: 'describe', target: environmentTarget })).resolves.not.toMatchObject(methodRefusal);
    await expect(database('targets/list', { scope: { kind: 'environment', environment: environmentTarget.environment } }))
        .resolves.not.toMatchObject(methodRefusal);
    // A guest's own worktree: Home admits these Actions with Machine Use, so the mount may not refuse them first.
    const worktree = { kind: 'worktree', projectKey: 'project', workspace: { serverId: 'home', machineId: FACTS.machineId, workspaceId: 'w' } };
    await expect(database('describe', { operation: 'describe', target: worktree })).resolves.not.toMatchObject(methodRefusal);
    await expect(Promise.resolve(controller.hostApi.handleRequest(request('executeAction', { action: { pluginId: 'happier.telemetry',
        localId: 'capture/queries/list' }, input: { source: worktree } })))).resolves.not.toMatchObject(methodRefusal);
    await expect(database('targets/list', { scope: worktree })).resolves.not.toMatchObject(methodRefusal);
    await expect(database('targets/connect', { label: 'Shop' })).resolves.not.toMatchObject(methodRefusal);
    await expect(database('edits/apply', { target: worktree })).resolves.not.toMatchObject(methodRefusal);
    await expect(Promise.resolve(controller.hostApi.handleRequest(request('executeAction', { action: 'install', input: {} }))))
        .resolves.toMatchObject(methodRefusal);
});

it.each([['the person\'s own', true], ['the Machine\'s', false]] as const)('admits an Account Action declared by %s installation without Manage: %s', async (_owner, admitted) => {
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] }, machineListStatusByServerId: { [FACTS.serverId]: 'idle' } });
    const hostAccountOrigin = { ...CURRENT_ACCOUNT_LIFETIME.scope, custodyId: 'acme.browser:account',
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@acme/browser' } } };
    const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, resolveContributedAction: identity => ({
        id: identity.localId, pluginId: identity.pluginId, occurrenceId: 'acme.browser:12', available: true, title: 'Settings',
        scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
        execution: { target: 'account', account: { artifactId: 'runtime', exportName: 'activate' } },
        ...(admitted ? { hostAccountOrigin } : {}) }) as never } });
    onTestFinished(() => controller.dispose());
    const answer = await controller.hostApi.handleRequest(request('executeAction', { action: 'settings/read', input: {} }));
    expect(JSON.stringify(answer).includes('host_api_method_unavailable:executeAction')).toBe(!admitted);
    // The App's own button for the same Action follows the same decision: it is drawn and it answers a press.
    const events: PluginUiActionControlEventV1[] = [];
    const bound = await controller.hostApi.handleRequest(request('actionControl', { kind: 'bind', subscriptionId: 'save',
        action: 'settings/read', presentation: { title: 'Save' } }), {
        actionControlSubscription: { retain: () => {}, publish: event => { events.push(event); } } });
    expect(JSON.stringify(bound).includes('host_api_method_unavailable:actionControl')).toBe(!admitted);
    const drawn = controller.actionControls!.getSnapshot();
    expect(drawn).toHaveLength(admitted ? 1 : 0);
    expect(controller.actionControls!.getSnapshot()).toBe(drawn);
    void controller.actionControls!.press('save');
    expect(events.map(event => event.kind)).toEqual(admitted ? ['prepare'] : []);
});

it('admits a personal Account write without a daemon on a Can-use mount and refuses other writes', async () => {
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] } });
    const hostAccountOrigin = { ...CURRENT_ACCOUNT_LIFETIME.scope, custodyId: 'acme.browser:account',
        sourceCustody: { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'source_declaration' as const, packageName: '@acme/browser' } } };
    const resolveContributedAction: NonNullable<BoundPluginSurfaceFacts['resolveContributedAction']> = identity => identity.localId === 'settings/update' ? {
        id: identity.localId, pluginId: identity.pluginId, occurrenceId: hostAccountOrigin.custodyId, available: true, title: 'Update settings',
        scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
        execution: { target: 'account' as const, account: { artifactId: 'runtime', exportName: 'activate' } },
        hostAccountOrigin,
    } : resolveDaemonTargetAction(identity);
    const facts = { ...FACTS, daemonInteractionEnabled: false, resolveContributedAction };
    const ownPage = createBoundPluginSurfaceController({ facts });
    const foreignPage = createBoundPluginSurfaceController({ facts: { ...facts, rendererKind: 'hostedWeb' } });
    onTestFinished(() => { ownPage.dispose(); foreignPage.dispose(); });
    const accountWrite = request('admitAction', { action: 'settings/update', input: { enabled: true } });
    const machineWrite = request('admitAction', { action: 'refresh-index', input: {} });
    const refused = { code: 'unavailable', diagnostics: ['host_api_method_unavailable:admitAction'] };

    await expect(Promise.resolve(foreignPage.hostApi.handleRequest(accountWrite))).resolves.toMatchObject(refused);
    await expect(Promise.resolve(ownPage.hostApi.handleRequest(machineWrite))).resolves.toMatchObject(refused);
    await expect(Promise.resolve(ownPage.hostApi.handleRequest(accountWrite))).resolves.toEqual({ admitted: true });
});

it('runs and applies through a Can-use mount, including inline commits and typed refusals', async () => {
    const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
        access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
    const owned = storage.getState().machineListByServerId[FACTS.serverId]!;
    const runReference = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    const applyReference = parseQualifiedPluginActionId(DATABASE_EDITS_APPLY_ACTION_ID_V1);
    if (!runReference || !applyReference) throw new Error('Invalid database Action identity');
    const run = runReference;
    const apply = applyReference;
    const target = { kind: 'deployment_service', environment: { serverId: FACTS.serverId, projectSourceId: 'source',
        environmentId: 'environment' }, deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'database', database: 'app' };
    const statement = { target, mode: 'read', operation: 'statement.run',
        statement: { sql: 'SELECT 1', parameters: [] } };
    const manualStatement = { ...statement, target: {
        kind: 'manual', accountId: CURRENT_ACCOUNT_LIFETIME.scope.accountId,
        workspace: { serverId: FACTS.serverId, machineId: FACTS.machineId, workspaceId: 'workspace-a', rootPath: '/work' },
        installationId: 'installation', projectKey: 'project', savedSecretId: 'secret-ref',
    } };
    const manageRefusal = { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
        effectAttempted: false, failureCause: { phase: 'execution_authorization', errorClass: 'Error',
            errorCode: 'machine_manage_required', httpStatus: null } } as const;
    const reviewed = { target, operation: 'edits.apply', relation: { schema: 'public', name: 'dbw_f3' },
        changes: [{ kind: 'insert', values: [{ column: 'id', value: { kind: 'default' } }] }] };
    const { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createHomeHubArtifactHttpBoundary } = await import('@/dev/testkit/harness/homeHubArtifactHttpBoundary');
    installDisconnectedServerSocketBoundary();
    const accountId = CURRENT_ACCOUNT_LIFETIME.scope.accountId;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://workbench-guest-home.test',
        accountId, request: createHomeHubArtifactHttpBoundary(accountId).request });
    onTestFinished(connection.dispose);
    const accountLifetime = { ...CURRENT_ACCOUNT_LIFETIME, scope: { serverId: connection.home.id, accountId } };
    let revoked = false;
    const effects: string[] = [];
    const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
        invokeContributedAction: async ({ action, input, context }) => {
            expect(context).toMatchObject({ authority: 'present_user', actionCaller: { kind: 'host' } });
            expect(context).not.toHaveProperty('chosenMachine');
            if (sameStrictJsonValue(input, manualStatement)) return manageRefusal;
            if (action.localId === apply.localId) {
                expect(context.presentUserApproval).toMatchObject({ actionId: ACTION_INVOKE_ACTION_ID_V1 });
                if (revoked) return { ok: false, errorCode: 'database_not_an_editor', error: 'database_not_an_editor', effectAttempted: false };
            }
            effects.push(action.localId);
            return { ok: true, result: null };
        },
    }), CURRENT_ACCOUNT_LIFETIME.scope.accountId);
    const execute = createFrontDoorActionExecute(executor);
    async function exercise(editor: boolean) {
        storage.setState({ machineListByServerId: { [connection.home.id]: editor ? [shared] : owned } });
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, serverId: connection.home.id, accountLifetime, pluginId: run.pluginId, executionOrigin: {
                ...FACTS.executionOrigin, materializationRef: { ...FACTS.executionOrigin.materializationRef, pluginId: run.pluginId },
            }, resolveContributedAction: identity => ({
                ...resolveDaemonTargetAction(identity), occurrenceId: FACTS.occurrenceId,
                ...(identity.localId === apply.localId ? { confirmation: { title: 'Apply', mountedReview: 'exact_input' } } : {}),
            }) },
            binding: { executeHostAction: execute },
        });
        const controlRequest = (payload: unknown) => ({ ...request('actionControl', payload),
            surface: controller.surfaceContext });
        let input: PluginUiJsonValueV1 = statement;
        const events: PluginUiActionControlEventV1[] = [];
        async function bind(id: string, action: string, title: string) {
            const binding = await controller.hostApi.handleRequest(controlRequest({ kind: 'bind',
                subscriptionId: id, action, presentation: { title } }), { actionControlSubscription: {
                retain: () => {},
                publish: event => {
                    events.push(event);
                    if (event.kind === 'prepare') void controller.hostApi.handleRequest(controlRequest({ kind: 'prepared',
                        subscriptionId: id, requestId: event.requestId, preparation: { input } }));
                },
            } });
            expect(binding).toBeNull();
        }
        try {
            // Review evidence belongs to the Action's author, as in the linked Workbench.
            const controls = controller.actionControls!;
            await bind('run', run.localId, 'Run');
            await bind('apply', apply.localId, 'Apply to Production');
            expect(controls.getSnapshot()).toMatchObject([{ id: 'run' }, { id: 'apply' }]);
            await controls.press('run');
            expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({ kind: 'settled', execution: { ok: true } });
            input = reviewed;
            await controls.press('apply', reviewed);
            expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({ kind: 'settled', execution: { ok: true } });
            if (editor) {
                input = { ...reviewed, changes: [] };
                await controls.press('apply', reviewed);
                expect(events.at(-1)).toMatchObject({ execution: { ok: false, errorCode: 'approval_stale' } });
                input = manualStatement;
                await controls.press('run');
                expect(events.at(-1)).toMatchObject({ kind: 'settled', execution: manageRefusal });
                const inline = await controls.commit({
                    actions: { run: run.localId },
                    prepare: sql => ({ action: 'run', input: { ...statement, statement: { sql, parameters: [] } } }),
                    onSettled: execution => execution,
                }, 'SELECT 2');
                expect(inline).toMatchObject({ ok: true });
                revoked = true;
                input = reviewed;
                await controls.press('apply', reviewed);
                expect(events.at(-1)).toMatchObject({ kind: 'settled', execution: { ok: false, errorCode: 'database_not_an_editor' } });
            }
        } finally { controller.dispose(); }
    }
    await exercise(false);
    const appReview = vi.spyOn(Modal, 'show').mockImplementation(config => {
        const answer = config.props?.onAnswer;
        if (typeof answer !== 'function') throw new Error('Expected the App approval review');
        queueMicrotask(() => answer(true));
        return 'database-review';
    });
    try {
        await exercise(true);
        expect(appReview).toHaveBeenCalledTimes(2);
    } finally { appReview.mockRestore(); }
    expect(effects).toEqual([run.localId, apply.localId, run.localId, apply.localId, run.localId]);
});

describe('mounted host Resource admission', () => {
    it('reads global and surface Resources from an app page with partial declaration coverage', async () => {
        const page = normalizePluginUiDestinationBindingV1({ pluginId: FACTS.pluginId, destinationId: FACTS.contributionId,
            rendererId: 'native', container: 'appPage', target: { kind: 'app' }, instancePolicy: 'singleton' })!;
        const mount = resolvePluginSidebarResourceContext({ binding: page, launchInput: { view: 'coach' } })!;
        const declaration = (id: string, scope: 'global' | 'surface' | 'session') => ({
            id, pluginId: FACTS.pluginId, occurrenceId: FACTS.occurrenceId,
            resourceKind: 'config' as const, scope,
        });
        const finding = declaration('finding', 'global');
        const panel = declaration('panel-state', 'surface');
        const sessionOnly = declaration('session-state', 'session');
        const readResource: PluginSurfaceResourceReadTransport = async (_machineId, request) => {
            const expected = request.resource.localId === finding.id ? { kind: 'global' } : mount;
            if (!sameStrictJsonValue(request.context, expected)) {
                return { supported: true, result: { ok: false, code: 'plugin_resource_context_unavailable', reason: 'unavailable' } };
            }
            return { supported: true, result: { ok: true, resource: request.resource, kind: 'config',
                contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=' } };
        };
        const watchResource: PluginSurfaceResourceWatchTransport = {
            open: async (_machineId, request) => {
                if (!('context' in request) || request.context?.kind !== 'global') {
                    return { supported: true, result: { ok: false, code: 'plugin_resource_context_unavailable', reason: 'unavailable' } };
                }
                return { supported: true, result: { ok: true, subscriptionId: request.subscriptionId,
                    digest: `sha256:${'a'.repeat(64)}` } };
            },
            next: async () => await new Promise<never>(() => {}),
            close: async () => {},
        };
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, resourceContext: mount,
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById: {
                [`${FACTS.pluginId}/${finding.id}`]: finding,
                [`${FACTS.pluginId}/${panel.id}`]: panel,
                [`${FACTS.pluginId}/${sessionOnly.id}`]: sessionOnly,
            } },
        }, binding: { readResource, watchResource } });
        try {
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: panel.id })))
                .resolves.toMatchObject({ bytesBase64: 'e30=' });
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: finding.id })))
                .resolves.toMatchObject({ bytesBase64: 'e30=' });
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: sessionOnly.id })))
                .resolves.toMatchObject({ code: 'plugin_resource_context_unavailable' });
            await expect(controller.hostApi.handleRequest(request('watchResource', { resource: finding.id, subscriptionId: 'finding' })))
                .resolves.toMatchObject({ subscriptionId: 'finding' });
            await expect(controller.hostApi.handleRequest(request('watchResource', { resource: sessionOnly.id, subscriptionId: 'session-only' })))
                .resolves.toMatchObject({ code: 'plugin_resource_context_unavailable' });
        } finally { controller.dispose(); }
    });

    it('distinguishes complete current full-describe Resource sets from absent, partial and retired sources', async () => {
        const installed = { ...widgetInstalledPackage('acme.browser', 'Browser'), occurrenceId: FACTS.occurrenceId };
        const orphanRows = { 'acme.browser/stale': {
            id: 'stale', pluginId: 'acme.browser', resourceKind: 'config' as const, scope: 'global' as const,
        } };
        const cases = [
            { name: 'current full describe, known empty', complete: true,
                projection: widgetProjectionOf([], { 'acme.browser': installed }) },
            { name: 'plugin absent from the describe', complete: false,
                projection: { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById: orphanRows } },
            { name: 'partial installed UI declarations', complete: false,
                projection: normalizePluginInstalledUiDeclarations({}, 'web', installed) },
            { name: 'full describe from a retired occurrence', complete: false,
                projection: widgetProjectionOf([], { 'acme.browser': { ...installed, occurrenceId: 'retired-occurrence' } }, orphanRows) },
        ];
        for (const fixture of cases) {
            const readResource = vi.fn<PluginSurfaceResourceReadTransport>(async (_machineId, input) => ({
                supported: true, result: { ok: true, resource: input.resource, kind: 'asset', contentType: 'application/json',
                    digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=' },
            }));
            const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
                pluginUiProjection: fixture.projection,
            }, binding: { readResource } });
            try {
                const result = await controller.hostApi.handleRequest(request('readResource', { resource: 'state' }));
                expect(readResource.mock.calls.length, fixture.name).toBe(fixture.complete ? 0 : 1);
                expect(result, fixture.name).toMatchObject(fixture.complete
                    ? { code: 'plugin_resource_not_found', diagnostics: [] }
                    : { contentType: 'application/json', bytesBase64: 'e30=' });
            } finally { controller.dispose(); }
        }
    });

    it('uses a complete targeted empty Resource set instead of a stale full-describe declaration', async () => {
        const readResource = vi.fn<PluginSurfaceResourceReadTransport>(async (_machineId, input) => ({
            supported: true, result: { ok: true, resource: input.resource, kind: 'asset', contentType: 'application/json',
                digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=' },
        }));
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, resourcesById: { 'acme.browser/state': {
                id: 'state', pluginId: 'acme.browser', resourceKind: 'config', scope: 'global',
            } } },
            resourceDeclarations: {},
        }, binding: { readResource } });
        try {
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: 'state' }))).resolves.toMatchObject({
                code: 'plugin_resource_not_found', diagnostics: [],
            });
            expect(readResource).not.toHaveBeenCalled();
        } finally { controller.dispose(); }
    });

    it('separates ordinary Resource subscriptions for two mounts of the same surface', async () => {
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ isActionEnabled: () => false }));
        const opened: string[] = [];
        const watch: PluginSurfaceResourceWatchTransport = {
            open: async (_machineId, request) => {
                opened.push(request.subscriptionId);
                return { supported: true, result: { ok: true, subscriptionId: request.subscriptionId,
                    digest: `sha256:${'a'.repeat(64)}` } };
            },
            next: async () => await new Promise<never>(() => {}),
            close: async () => {},
        };
        const controllers = [0, 1].map(() => createBoundPluginSurfaceController({ facts: FACTS, binding: {
            executeHostAction: Object.assign(executor.execute, { prepare: executor.prepare }),
            readResource: async (_machineId, request) => ({ supported: true, result: { ok: true,
                resource: request.resource, kind: 'asset', contentType: 'application/json',
                digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=' } }),
            watchResource: watch,
        } }));
        const retire: (() => void)[] = [];
        try {
            for (const controller of controllers) {
                if (!controller.resourceStore) throw new Error('Expected mounted Resource store');
                retire.push(controller.resourceStore.getEntry('status').subscribe(() => {}, true));
            }
            await vi.waitFor(() => expect(opened).toHaveLength(2));
            expect(new Set(opened).size).toBe(2);
        } finally {
            retire.forEach(unsubscribe => unsubscribe());
            controllers.forEach(controller => controller.dispose());
        }
    });
    it('revalidates the selected execution origin without retiring machine-free context', async () => {
        let exactTargetCurrent = true;
        const executeContributedAction = vi.fn(async () => ({ supported: true as const, result: { ok: true as const, result: { accepted: true } } }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { executeContributedAction, isExecutionOriginCurrent: () => exactTargetCurrent },
        });
        exactTargetCurrent = false;
        await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: 'refresh' })).resolves.toMatchObject({ code: 'unavailable' });
        expect(executeContributedAction).not.toHaveBeenCalled();
        expect(controller.isCurrent()).toBe(true);
        expect(controller.installedMethods).toContain('context');
        controller.dispose();
    });
    it('offers host reads without a daemon Resource declaration and exposes no unadmitted bytes', () => {
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            isActionEnabled: () => false,
        }));
        const execute = Object.assign(executor.execute, { prepare: executor.prepare });
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: false, resourceCapability: undefined },
            binding: { executeHostAction: execute },
        });
        expect(controller.installedMethods).toContain('readResource');
        expect(controller.installedMethods).toContain('watchResource');
        expect(controller.resourceStore).toBeDefined();
        const entry = controller.resourceStore!.getEntry({ hostRead: 'usage.query', input: { queries: [{}] } });
        const snapshot = entry.getSnapshot();
        expect(snapshot.value).toBeUndefined();
        controller.dispose();
    });

    it('does not borrow an Account entry when the Action target names another Home', () => {
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, serverId: 'another-home', daemonInteractionEnabled: false, resourceCapability: undefined },
            binding: { executeHostAction: Object.assign(executor.execute, { prepare: executor.prepare }) },
        });
        expect(controller.resourceStore).toBeUndefined();
        controller.dispose();
    });
});

function createTargetedSurfaceResourceContext(
    launchInput: PluginUiJsonValueV1,
): PluginResourceContextV1 {
    return Object.freeze({
        kind: 'surface' as const,
        mountInstanceKey: TARGETED_RESOURCE_MOUNT_INSTANCE_KEY,
        launchInput,
    });
}

function request(method: PluginUiHostApiRequestEnvelopeV1['method'], payload?: unknown): PluginUiHostApiRequestEnvelopeV1 {
    return {
        version: 1,
        requestId: `req:${method}`,
        surface: {
            pluginId: FACTS.pluginId,
            contributionId: FACTS.contributionId,
            surfaceId: FACTS.surfaceId,
            placement: FACTS.placement,
            platform: FACTS.platform,
            channel: FACTS.channel,
            resourceScope: [],
            diagnostics: [],
        },
        method,
        ...(payload === undefined ? {} : { payload: PluginUiJsonValueV1Schema.parse(payload) }),
    };
}

describe('mounted checkout file picker', () => {
    function mount(kind: 'project' | 'session' | 'services' | 'app' = 'project', facts: Readonly<{ daemonInteractionEnabled?: boolean }> = {}) {
        const show = vi.spyOn(Modal, 'show').mockReturnValue('checkout-picker');
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        const project = { kind: 'project' as const, projectKey: 'project-a', checkout: {
            id: 'checkout-b', serverId: FACTS.serverId, machineId: 'checkout-machine',
            rootPath: 'C:\\Repos\\Worktree', createdAtMs: 1,
        } };
        const surfaceTarget = kind === 'project' ? project
            : kind === 'session' ? { kind, sessionId: 'session-a', project }
            : kind === 'services' ? { kind, project } : { kind };
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, ...facts, surfaceTarget } });
        onTestFinished(() => {
            controller.dispose();
            show.mockRestore();
            hide.mockRestore();
        });
        return { controller, show, hide };
    }

    it.each([
        ['services', 'c:/repos/worktree/Seeds/Init.sql', { kind: 'picked', relativePath: 'Seeds/Init.sql' }],
        ['session', 'C:/Repos/Worktree-other/Init.sql', { kind: 'unavailable', reason: 'outside_checkout' }],
        ['project', null, { kind: 'cancelled' }],
    ] as const)('settles a %s file picker selection or dismissal (%s)', async (kind, path, expected) => {
        const { controller, show } = mount(kind);
        const pending = controller.hostApi.handleRequest(request('pickWorkspaceFile', {}));
        expect(controller.hostApi.installedMethods).toContain('pickWorkspaceFile');
        const modal = show.mock.lastCall?.[0];
        expect(modal?.props).toMatchObject({
            machineId: 'checkout-machine', serverId: FACTS.serverId,
            rootDirectoryPath: 'C:/Repos/Worktree', selectionMode: 'file', allowMachineChange: false,
        });
        if (path === null) {
            modal?.onRequestClose?.();
        } else {
            const resolve = modal?.props && Reflect.get(modal.props, 'onResolve');
            if (typeof resolve === 'function') resolve(path);
        }
        await expect(pending).resolves.toEqual(expected);
    });

    it('reports an unavailable checkout without opening a browser', async () => {
        const { controller, show } = mount('app');
        await expect(controller.hostApi.handleRequest(request('pickWorkspaceFile', {})))
            .resolves.toEqual({ kind: 'unavailable', reason: 'checkout_unavailable' });
        expect(show).not.toHaveBeenCalled();
    });

    it('opens the files of the computer a kept file is changed on, only when asked for the file itself', async () => {
        const { controller, show } = mount('app');
        const pending = controller.hostApi.handleRequest(request('pickWorkspaceFile', { content: true }));
        const modal = show.mock.lastCall?.[0];
        expect(modal?.props).toMatchObject({
            machineId: FACTS.machineId, serverId: FACTS.serverId, selectionMode: 'file', allowMachineChange: false,
        });
        modal?.onRequestClose?.();
        await expect(pending).resolves.toEqual({ kind: 'cancelled' });
    });

    it('opens nothing while the computer of a kept file can’t be reached', async () => {
        const { controller, show } = mount('app', { daemonInteractionEnabled: false });
        await expect(controller.hostApi.handleRequest(request('pickWorkspaceFile', { content: true })))
            .resolves.toEqual({ kind: 'unavailable', reason: 'checkout_unavailable' });
        expect(show).not.toHaveBeenCalled();
    });

    it('retires the modal when its mount is disposed', async () => {
        const { controller, show, hide } = mount();
        const pending = controller.hostApi.handleRequest(request('pickWorkspaceFile', {}));
        expect(show).toHaveBeenCalled();
        controller.dispose();
        await expect(pending).resolves.toEqual({ kind: 'cancelled' });
        expect(hide).toHaveBeenCalledWith('checkout-picker');
    });
});

/** Until the test ends. */
function runInBrowser() {
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); vi.unstubAllGlobals(); });
}

function givePictureClipboard() {
    vi.stubGlobal('ClipboardItem', class {});
    vi.stubGlobal('navigator', { clipboard: { write: async () => undefined } });
}

describe('BoundPluginSurfaceController (§3.1)', () => {
    it('keeps page tab Actions on the parent owner while an embedded Session borrows chrome', async () => {
        const { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createHomeHubArtifactHttpBoundary } = await import('@/dev/testkit/harness/homeHubArtifactHttpBoundary');
        installDisconnectedServerSocketBoundary();
        const http = createHomeHubArtifactHttpBoundary('account-a');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://page-tabs-parent-home.test',
            accountId: 'account-a', request: http.request });
        storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId,
            [connection.home.id]: [ownMachine(FACTS.machineId)] },
            machineListStatusByServerId: { ...storage.getState().machineListStatusByServerId, [connection.home.id]: 'idle' } });
        let selected = 'session';
        const unregister = registerShellColumnActionOwner('main', () => ({ present: true, visible: true, available: true,
            tabs: ['chat'], activeTab: 'chat', selectTab: () => {}, setVisible: () => {} }));
        const pageOwner = { kind: 'shell.columns' as const, columns: { main: () => ({ present: true, visible: true, available: true,
            tabs: ['overview', 'session'], activeTab: selected, selectTab: (tab: string) => { selected = tab; }, setVisible: () => {} }) } };
        // Keep the default controller, scoped executor and scope Action owner real;
        // only the Account HTTP/socket boundary belongs to the fixture.
        const facts = { ...FACTS, serverId: connection.home.id, accountLifetime: { ...CURRENT_ACCOUNT_LIFETIME,
            scope: { serverId: connection.home.id, accountId: 'account-a' } } };
        const controllers = [false, true].map(addressed => createBoundPluginSurfaceController({ facts,
            binding: addressed ? { scopeActionOwner: pageOwner } : {} }));
        const invocation = request('executeAction', { action: 'shell.column.set', input: { column: 'main', visible: true, tab: 'overview' } });
        try {
            expect(await settlePluginSurfaceHostApiRequest(invocation, () => controllers[0]!.hostApi.handleRequest(invocation)))
                .toMatchObject({ kind: 'error', payload: { code: 'client_control_unavailable', diagnostics: ['client_control_unavailable'] } });
            expect(selected).toBe('session');
            expect(await settlePluginSurfaceHostApiRequest(invocation, () => controllers[1]!.hostApi.handleRequest(invocation)))
                .toMatchObject({ kind: 'result' });
            expect(selected).toBe('overview');
            controllers[1]!.dispose();
            expect(await settlePluginSurfaceHostApiRequest(invocation, () => controllers[1]!.hostApi.handleRequest(invocation)))
                .toMatchObject({ kind: 'error', payload: { code: 'stale_surface', diagnostics: ['plugin_surface_retired'] } });
        } finally { controllers.forEach(controller => controller.dispose()); unregister(); await connection.dispose(); }
    });
    it.each(['addressed', 'account-only'] as const)('reaches the Environment Collector from an %s Issue detail before its Action projection is loaded', async placement => {
        const { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createHomeHubArtifactHttpBoundary } = await import('@/dev/testkit/harness/homeHubArtifactHttpBoundary');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        installDisconnectedServerSocketBoundary();
        const accountId = 'account-a';
        const portableHome = 'srv_exception_collector';
        const collectorMachineId = 'environment-collector';
        const environmentId = 'selected-environment';
        const home = createHomeHubArtifactHttpBoundary(accountId);
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://exception-collector.test',
            serverIdentityId: portableHome, accountId,
            request: async (url, init) => {
                const target = new URL(String(url));
                if (target.pathname !== '/v1/deployments/environments') return home.request(url, init);
                const ids = target.searchParams.getAll('environmentIds');
                const rows = [createDeploymentEnvironmentHeaderV1({ id: 'another-environment', serverId: portableHome,
                    owner: { kind: 'account', accountId }, telemetryMachineId: 'another-collector' }),
                createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: portableHome,
                    owner: { kind: 'account', accountId }, telemetryMachineId: collectorMachineId })];
                return Response.json({ ok: true, items: ids.length ? rows.filter(row => ids.includes(row.id)) : rows, nextCursor: null });
            },
        });
        onTestFinished(() => connection.dispose());
        const accountLifetime = { ...CURRENT_ACCOUNT_LIFETIME, scope: { serverId: connection.home.id, accountId } };
        const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!;
        const { scope } = accountLifetime;
        const displayName = 'Telemetry';
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
        } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(action.pluginId);
        if (custody.kind !== 'available') throw new Error(`Telemetry Account fixture unavailable: ${custody.code}`);
        const operand = { serverId: portableHome, environmentId, issueId: 'mysql-issue', action: 'resolve' };
        const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            invokeContributedAction: async request => {
                // The transport has the collector's current Action even while the surface lacks its declaration.
                const target = request.context.externalActionTarget;
                if (target?.kind !== 'machine' || target.machineId !== collectorMachineId) {
                    return { ok: false, errorCode: 'contributed_action_unavailable', error: 'contributed_action_unavailable' };
                }
                expect(request.action).toEqual(action);
                expect(request.input).toEqual(operand);
                expect(request.context).toMatchObject({ authority: 'present_user', actionCaller: { kind: 'host' } });
                expect(request.context.expectedContributedActionOccurrenceId).toBeUndefined();
                return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                    details: { reviewDigest: 'fixture-review' }, effectAttempted: false };
            },
        }), accountId);
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, serverId: scope.serverId, accountLifetime,
                machineId: placement === 'addressed' ? collectorMachineId : null,
                pluginId: action.pluginId, occurrenceId: custody.custodyId, executionOrigin: undefined,
                accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
                resolveContributedAction: () => null },
            binding: { executeHostAction: createFrontDoorActionExecute(executor) },
        });
        try {
            const controlRequest = (payload: PluginUiJsonValueV1) => ({
                version: 1,
                requestId: 'req:actionControl',
                surface: controller.surfaceContext,
                method: 'actionControl',
                payload,
            } as const);
            const events: PluginUiActionControlEventV1[] = [];
            await controller.hostApi.handleRequest(controlRequest({
                kind: 'bind', subscriptionId: 'resolve', action, presentation: { title: 'Resolve' },
            }), { actionControlSubscription: {
                retain: () => {},
                publish: event => {
                    events.push(event);
                    if (event.kind === 'prepare') void controller.hostApi.handleRequest(controlRequest({
                        kind: 'prepared', subscriptionId: 'resolve', requestId: event.requestId, preparation: { input: operand },
                    }));
                },
            } });
            await controller.actionControls!.press('resolve');
            expect(events.at(-1)).toMatchObject({ kind: 'settled',
                execution: { ok: false, errorCode: 'action_interactive_review_required', effectAttempted: false } });
        } finally { controller.dispose(); }
    });

    it('preserves the mounted Account host through a Machine outage while withdrawing Machine execution', async () => {
        const { scope } = CURRENT_ACCOUNT_LIFETIME;
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
        } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(FACTS.pluginId);
        if (custody.kind !== 'available') throw new Error(`Browser Account fixture unavailable: ${custody.code}`);
        // Every read of the same Machine publishes its Action choices as a new object.
        const actionChoices = (title: string) => ({ hasPluginProjection: true, hasTargetedContributions: true, targetedContributions: null,
            selected: [{ pluginId: FACTS.pluginId, plugin: { id: FACTS.pluginId, title } as never, hasTranslations: false, bundles: null }] });
        const live = { ...FACTS, occurrenceId: custody.custodyId, daemonOccurrenceId: FACTS.occurrenceId,
            accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
            actionInputSelectionFactsKey: actionChoices('Browser') };
        const offline = { ...live, machineId: null, daemonOccurrenceId: undefined, executionOrigin: null,
            daemonInteractionEnabled: false, actionInputSelectionFactsKey: { hasPluginProjection: false,
                hasTargetedContributions: false, targetedContributions: null, selected: [] } };
        const hook = await renderHook<ReturnType<typeof useBoundPluginSurfaceController>, import('./boundPluginSurfaceController').BoundPluginSurfaceFacts & {
            actionInputSelectionFactsKey: typeof FACTS.actionInputSelectionFactsKey;
        }>(facts => useBoundPluginSurfaceController({ facts }), { initialProps: live });
        try {
            const mounted = hook.getCurrent();
            expect(mounted.readAdmittedMachineBinding?.()).toMatchObject({ machineId: FACTS.machineId,
                expectedOccurrenceId: FACTS.occurrenceId });
            const held = await hook.rerender({ ...offline, machinePresentationOrigin: live.executionOrigin });
            expect(held.hostApi).toBe(mounted.hostApi);
            expect(held.isRequesterAdmitted()).toBe(true);
            expect(held.readAdmittedMachineBinding?.()).toBeNull();
            expect(held.canInteractWithDaemon()).toBe(false);

            const reconnected = await hook.rerender({ ...live, actionInputSelectionFactsKey: actionChoices('Browser') });
            expect(reconnected.hostApi).toBe(mounted.hostApi);
            expect(reconnected.readAdmittedMachineBinding?.()).toMatchObject({ machineId: FACTS.machineId,
                expectedOccurrenceId: FACTS.occurrenceId });

            const removed = await hook.rerender(offline);
            expect(removed.hostApi).not.toBe(mounted.hostApi);
            expect(mounted.isCurrent()).toBe(false);
            expect(removed.readAdmittedMachineBinding?.()).toBeNull();
        } finally { await hook.unmount(); }
    });

    it('routes a cold Account control to the exact Machine Action after its binding arrives', async () => {
        const { scope } = CURRENT_ACCOUNT_LIFETIME;
        const action = { pluginId: FACTS.pluginId, localId: 'inspect' };
        const machine = createHydratedPlainMachineFixture({ id: FACTS.machineId, accountId: scope.accountId });
        storage.setState({ machineListByServerId: { [scope.serverId]: [machine] } });
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
        } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(action.pluginId);
        if (custody.kind !== 'available') throw new Error(`Browser Account fixture unavailable: ${custody.code}`);

        const declaration = { ...resolveDaemonTargetAction(action), occurrenceId: FACTS.occurrenceId };
        const effects: unknown[] = [];
        const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            invokeContributedAction: async ({ context, input }) => {
                const target = context.externalActionTarget;
                if (target?.kind !== 'machine') {
                    return { ok: false, errorCode: 'plugin_surface_action_projection_unavailable',
                        error: 'plugin_surface_action_projection_unavailable' };
                }
                effects.push({ machineId: target.machineId, occurrenceId: context.expectedContributedActionOccurrenceId, input });
                return { ok: true, result: { inspected: true } };
            },
        }), scope.accountId);
        const executeHostAction = createFrontDoorActionExecute(executor);
        const ready = {
            ...FACTS, occurrenceId: custody.custodyId, daemonOccurrenceId: FACTS.occurrenceId,
            accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
            resolveContributedAction: () => declaration, isDaemonConnectionPending: () => false,
        };
        const connecting = {
            ...ready, machineId: null, daemonOccurrenceId: undefined, executionOrigin: null,
            daemonInteractionEnabled: false, resolveContributedAction: () => null, isDaemonConnectionPending: () => true,
        };
        const hook = await renderHook<ReturnType<typeof useBoundPluginSurfaceController>, BoundPluginSurfaceFacts & {
            actionInputSelectionFactsKey: typeof FACTS.actionInputSelectionFactsKey;
        }>(
            facts => useBoundPluginSurfaceController({ facts, binding: { executeHostAction } }),
            { initialProps: connecting },
        );
        const mounted = hook.getCurrent();
        const events: PluginUiActionControlEventV1[] = [];
        const operand = { id: 'mounted-item' };
        const controlRequest = (payload: PluginUiJsonValueV1) => ({
            ...request('actionControl', payload), surface: mounted.surfaceContext,
        });
        try {
            expect(await mounted.hostApi.handleRequest(controlRequest({
                kind: 'bind', subscriptionId: 'inspect', action, presentation: { title: 'Inspect' },
            }), { actionControlSubscription: {
                retain() {},
                publish(event) {
                    events.push(event);
                    if (event.kind === 'prepare') void mounted.hostApi.handleRequest(controlRequest({
                        kind: 'prepared', subscriptionId: 'inspect', requestId: event.requestId, preparation: { input: operand },
                    }));
                },
            } })).toBeNull();

            await act(async () => { await mounted.actionControls!.press('inspect'); });
            expect(events.at(-1)).toMatchObject({
                kind: 'settled', execution: { ok: false, errorCode: 'plugin_surface_action_projection_unavailable' },
            });
            expect(effects).toEqual([]);

            expect((await hook.rerender(ready)).actionControls).toBe(mounted.actionControls);
            expect(mounted.actionControls!.getSnapshot()).toMatchObject([{ id: 'inspect', busy: false }]);
            expect(effects).toEqual([]);
            await act(async () => { await mounted.actionControls!.press('inspect'); });
            expect(events.at(-1)).toMatchObject({
                kind: 'settled', execution: { ok: true, result: { inspected: true } },
            });
            expect(effects).toEqual([{ machineId: FACTS.machineId, occurrenceId: FACTS.occurrenceId, input: operand }]);
        } finally { await hook.unmount(); }
    });

    it('withdraws a pending host preparation when the mounted Machine binding changes', async () => {
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [
            ownMachine(FACTS.machineId),
            ownMachine('machine_2'),
        ] } });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        const binding = { executeHostAction: executor.execute };
        let machineId = 'machine_1';
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, readActionInputFacts: () => ({ machineId }) }, binding,
        });
        const events: import('@happier-dev/protocol/plugins/ui').PluginUiActionControlEventV1[] = [];
        let pending: Promise<void> | undefined;
        try {
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'bind', subscriptionId: 'run',
                action: 'projects.compute.exec', presentation: { title: 'Run' } }), { actionControlSubscription: {
                retain: () => {}, publish: event => { events.push(event); },
            } });
            pending = controller.actionControls!.press('run');
            expect(events[0]).toMatchObject({ kind: 'prepare' });
            machineId = 'machine_2';
            expect(controller.updateMountedBindings?.({})).toBe(true);
            await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'settled',
                execution: { ok: false, errorCode: 'stale_surface' } }));
            await pending;
            expect(controller.actionControls!.getSnapshot()).toMatchObject([{ id: 'run', busy: false }]);
        } finally { controller.dispose(); await pending; }
    });
    it.each([false, true])('awaits one inline preparation and respects cancellation before admission (%s)', async cancelled => {
        let effects = 0;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ projectAction: async () => {
            effects++; return { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed' };
        } }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const input = { workspace: { serverId: 'server-1', machineId: 'machine_1', workspaceId: 'workspace-a', rootPath: '/work' },
            executable: 'act', argv: [], cwd: '/work' };
        let prepare!: (value: { input: typeof input }) => void;
        const preparation = new Promise<{ input: typeof input }>(resolve => { prepare = resolve; });
        const settled: unknown[] = [];
        const pending = controller.actionControls!.commit({ action: 'projects.compute.exec', prepare: () => preparation,
            onSettled: execution => { settled.push(execution); return execution.ok; } }, 'done');
        try {
            await Promise.resolve();
            expect(effects).toBe(0);
            if (cancelled) controller.dispose();
            prepare({ input });
            expect(await pending).toBe(!cancelled);
            expect(effects).toBe(cancelled ? 0 : 1);
            expect(settled).toHaveLength(1);
        } finally { controller.dispose(); }
    });
    it.each(['stop', 'withdraw'] as const)('cancels inline async preparation on %s without admitting an effect', async mode => {
        let effects = 0;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ invokeContributedAction: async () => {
            effects++; return { ok: true, result: null };
        } }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const stop = new AbortController(); const withdrawal = new AbortController();
        let finish!: (value: { input: {} }) => void;
        const held = new Promise<{ input: {} }>(resolve => { finish = resolve; });
        let preparationSignal: AbortSignal | undefined;
        const settled: unknown[] = [];
        const pending = controller.actionControls!.commit({ action: { pluginId: FACTS.pluginId, localId: 'labels.setColor' },
            signal: stop.signal, prepare: (_value, options) => { preparationSignal = options?.signal; return held; },
            onSettled: execution => { settled.push(execution); return execution.ok; },
        }, 'done', { signal: withdrawal.signal });
        try {
            expect(preparationSignal).toBeInstanceOf(AbortSignal);
            (mode === 'stop' ? stop : withdrawal).abort();
            expect(preparationSignal?.aborted).toBe(true);
            finish({ input: {} });
            expect(await pending).toBe(false);
            expect(effects).toBe(0);
            expect(settled).toEqual([expect.objectContaining({ ok: false, errorCode: 'aborted' })]);
        } finally { finish({ input: {} }); await pending; controller.dispose(); }
    });
    it('lets Stop cancel an admitted inline Action while withdrawal only retires preparation', async () => {
        const stop = new AbortController(); const withdrawal = new AbortController();
        let executionSignal: AbortSignal | undefined; let finish!: () => void;
        const held = new Promise<void>(resolve => { finish = resolve; });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ invokeContributedAction: async ({ context }) => {
            executionSignal = context.signal; await held;
            return { ok: true, result: null };
        } }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const settled: unknown[] = [];
        const pending = controller.actionControls!.commit({ action: { pluginId: FACTS.pluginId, localId: 'labels/set-color' },
            signal: stop.signal, prepare: () => ({ input: {} }), onSettled: execution => { settled.push(execution); return execution.ok; },
        }, 'done', { signal: withdrawal.signal });
        try {
            await vi.waitFor(() => { expect(settled).toEqual([]); expect(executionSignal).toBeDefined(); });
            withdrawal.abort(); expect(executionSignal?.aborted).toBe(false);
            stop.abort(); expect(executionSignal?.aborted).toBe(true);
            finish(); await pending; expect(settled).toHaveLength(1);
        } finally { finish(); await pending; controller.dispose(); }
    });
    it.each([false, true])('returns an admitted control settlement after withdrawal without retaining press authority (Stop=%s)', async stopped => {
        let effects = 0;
        let finish!: () => void;
        let actionSignal: AbortSignal | undefined;
        const stop = new AbortController();
        const held = new Promise<void>(resolve => { finish = resolve; });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ projectAction: async ({ context }) => {
            effects++; actionSignal = context.signal;
            await held;
            return { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed' };
        } }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const input = { workspace: { serverId: 'server-1', machineId: 'machine_1', workspaceId: 'workspace-a', rootPath: '/work' },
            executable: 'act', argv: [], cwd: '/work' };
        let withdraw!: () => void;
        let response: Promise<unknown> | undefined;
        try {
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'bind', subscriptionId: 'save',
                action: 'projects.compute.exec', presentation: { title: 'Save' } }), { actionControlSubscription: {
                retain: release => { withdraw = release; }, publish: event => {
                    if (event.kind === 'prepare') response = Promise.resolve(controller.hostApi.handleRequest(request('actionControl', {
                        kind: 'prepared', subscriptionId: 'save', requestId: event.requestId, preparation: { input },
                    }), { signal: stop.signal }));
                },
            } });
            const pressed = controller.actionControls!.press('save');
            await vi.waitFor(() => expect(effects).toBe(1));
            withdraw();
            expect(controller.actionControls!.getSnapshot()).toEqual([]);
            await controller.actionControls!.press('save');
            expect(effects).toBe(1);
            expect(actionSignal?.aborted).toBe(false);
            if (stopped) { stop.abort(); expect(actionSignal?.aborted).toBe(true); }
            finish();
            await pressed;
            expect(await response).toMatchObject({ ok: true });
        } finally { finish(); controller.dispose(); }
    });
    it.each(['set', 'clear', 'undeclared', 'toString'] as const)('selects only declared Action keys (%s)', async key => {
        const invoked: string[] = [];
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ invokeContributedAction: async ({ action }) => {
            invoked.push(action.localId); return { ok: true, result: null };
        } }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const settled: unknown[] = [];
        try {
            const result = await controller.actionControls!.commit({ actions: {
                set: { pluginId: FACTS.pluginId, localId: 'labels/set-color' },
                clear: { pluginId: FACTS.pluginId, localId: 'labels/clear-color' },
            }, prepare: () => ({ action: key, input: {} }), onSettled: execution => {
                settled.push(execution); return execution.ok;
            } }, key);
            if (key === 'set' || key === 'clear') expect(settled).toEqual([{ ok: true, result: null }]);
            expect(result).toBe(key === 'set' || key === 'clear');
            expect(invoked).toEqual(key === 'set' ? ['labels/set-color'] : key === 'clear' ? ['labels/clear-color'] : []);
            expect(settled).toHaveLength(1);
            if (key === 'undeclared' || key === 'toString') expect(settled[0]).toMatchObject({ ok: false, errorCode: 'invalid_action' });
        } finally { controller.dispose(); }
    });
    it('commits an inline host binding through person admission while raw execution stays automation', async () => {
        let effects = 0;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            projectAction: async () => { effects++; return { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed-setup' }; },
        }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const input = { workspace: { serverId: 'server-1', machineId: 'machine_1', workspaceId: 'workspace-a', rootPath: '/work' },
            executable: 'act', argv: [], cwd: '/work' };
        let prepared = 0;
        let settled: unknown;
        const binding = { action: 'projects.compute.exec' as const,
            prepare(value: string) { prepared++; expect(value).toBe('done'); return { input }; },
            onSettled(execution: unknown) { settled = execution; return execution; } };
        try {
            expect(effects).toBe(0);
            await controller.actionControls!.commit(binding, 'done');
            expect(prepared).toBe(1);
            expect(effects).toBe(1);
            expect(settled).toMatchObject({ ok: true });
            const raw = request('executeAction', { action: binding.action, input });
            await settlePluginSurfaceHostApiRequest(raw, () => controller.hostApi.handleRequest(raw));
            expect(effects).toBe(1);
        } finally { controller.dispose(); }
    });
    it('prepares one person invocation from a mounted host control while raw requests retain approval', async () => {
        let launches = 0;
        const setupHold = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'reviewed-setup' } as const;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            projectAction: async () => { launches += 1; return setupHold; },
        }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS,
            binding: { executeHostAction: executor.execute } });
        try {
            expect(controller.installedMethods).toContain('actionControl');
            const input = { workspace: { serverId: 'server-1', machineId: 'machine_1', workspaceId: 'workspace-a', rootPath: '/work' },
                executable: 'act', argv: ['--rm=true', '--reuse=false'], cwd: '/work' };
            const events: import('@happier-dev/protocol/plugins/ui').PluginUiActionControlEventV1[] = [];
            let prepared = 0;
            const release: (() => void)[] = [];
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'bind', subscriptionId: 'run',
                action: 'projects.compute.exec', presentation: { title: 'Run' } }), { actionControlSubscription: {
                retain: cleanup => release.push(cleanup),
                publish: event => {
                    events.push(event);
                    if (event.kind === 'prepare') {
                        prepared += 1;
                        void controller.hostApi.handleRequest(request('actionControl', { kind: 'prepared', subscriptionId: 'run',
                            requestId: event.requestId, preparation: { input } }));
                    }
                },
            } });
            expect(launches).toBe(0);
            expect(prepared).toBe(0);
            const snapshot = controller.actionControls!.getSnapshot();
            const publication = vi.fn();
            const unsubscribe = controller.actionControls!.subscribe(publication);
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'update', subscriptionId: 'run', presentation: { title: 'Run' } }));
            expect(controller.actionControls!.getSnapshot()).toBe(snapshot);
            expect(publication).not.toHaveBeenCalled();
            unsubscribe();
            const managed = storage.getState().machineListByServerId[FACTS.serverId]!;
            const useOnly = createMachineFixture({ id: FACTS.machineId, isShared: true,
                access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
            storage.setState({ machineListByServerId: { [FACTS.serverId]: [useOnly] } });
            expect(controller.actionControls!.getSnapshot()).toHaveLength(0);
            await controller.actionControls!.press('run');
            expect(prepared).toBe(0);
            storage.setState({ machineListByServerId: { [FACTS.serverId]: managed } });
            expect(controller.actionControls!.getSnapshot()).toBe(snapshot);
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'prepared', subscriptionId: 'run',
                requestId: 'forged', preparation: { input } }));
            expect(launches).toBe(0);
            await expect(controller.hostApi.handleRequest(request('executeAction', { action: 'projects.compute.exec', input })))
                .resolves.toMatchObject({ code: 'approvals_not_supported', diagnostics: ['approvals_not_supported'] });
            await controller.actionControls!.press('run');
            expect(prepared).toBe(1);
            expect(launches).toBe(1);
            expect(events.at(-1)).toMatchObject({ kind: 'settled', execution: { ok: true, result: setupHold } });
            release.forEach(cleanup => cleanup());
            expect(controller.actionControls!.getSnapshot()).toHaveLength(0);
        } finally { controller.dispose(); }
    });
    it.each(['cancel', 'misbound', 'retire'] as const)('never executes a withdrawn or mis-bound host preparation (%s)', async disposition => {
        let effects = 0;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            projectAction: async () => { effects += 1; return { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'setup' }; },
        }));
        const controller = createBoundPluginSurfaceController({ facts: FACTS, binding: { executeHostAction: executor.execute } });
        const events: import('@happier-dev/protocol/plugins/ui').PluginUiActionControlEventV1[] = [];
        try {
            await controller.hostApi.handleRequest(request('actionControl', { kind: 'bind', subscriptionId: 'run',
                action: 'projects.compute.exec', presentation: { title: 'Run' } }), { actionControlSubscription: {
                retain: () => {}, publish: event => { events.push(event); },
            } });
            const pending = controller.actionControls!.press('run');
            const event = events[0]!;
            if (event.kind !== 'prepare') throw new Error('Host did not request preparation');
            const reply = { kind: 'prepared', subscriptionId: 'run', requestId: event.requestId,
                preparation: { input: { workspace: { serverId: 'server-1', machineId: 'machine_1', workspaceId: 'workspace-a', rootPath: '/work' },
                    executable: 'act', argv: [], cwd: '/work' } } };
            if (disposition === 'retire') {
                controller.retire();
                expect(await controller.hostApi.handleRequest(request('actionControl', reply))).toMatchObject({ code: 'stale_surface' });
                controller.dispose();
            } else {
                if (disposition === 'misbound') {
                    expect(await controller.hostApi.handleRequest(request('actionControl', { ...reply, requestId: 'other-gesture' })))
                        .toMatchObject({ code: 'invalid_payload' });
                    expect(effects).toBe(0);
                }
                await controller.hostApi.handleRequest(request('actionControl', { ...reply, preparation: null }));
            }
            await pending;
            expect(effects).toBe(0);
            expect(events.filter(event => event.kind === 'settled')).toEqual([]);
        } finally { controller.dispose(); }
    });
    it('answers an external plugin call entered while connecting after the committed connection settles', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const, result: { ok: true as const, result: { refreshed: true } },
        }));
        const hook = await renderHook((connecting: boolean) => useBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: !connecting, isDaemonConnectionPending: () => connecting },
            binding: { executeContributedAction },
        }), { initialProps: true });
        try {
            const controller = hook.getCurrent();
            let settled = false;
            const result = controller.dispatchAction({ pluginId: FACTS.pluginId, localId: 'refresh-index' }, {})
                .then(value => { settled = true; return value; });
            await act(async () => {});
            expect(settled).toBe(false);
            expect(executeContributedAction).not.toHaveBeenCalled();
            expect(await hook.rerender(false)).toBe(controller);
            await expect(result).resolves.toEqual({ refreshed: true });
            expect(executeContributedAction).toHaveBeenCalledTimes(1);
        } finally { await hook.unmount(); }
    });

    it('holds host readiness without changing settled caller refusals or Account activity', async () => {
        for (const occurrenceId of [null, FACTS.occurrenceId]) {
            let connecting = true;
            const facts = { ...FACTS, occurrenceId, executionOrigin: null, daemonInteractionEnabled: false,
                isDaemonConnectionPending: () => connecting };
            const controller = createBoundPluginSurfaceController({ facts });
            try {
                const invocation = request('executeAction', { action: 'refresh-index', input: {} });
                const read = () => settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
                const original = occurrenceId ? ['plugin_surface_contributed_action_unavailable', 'plugin_surface_contributed_action_unavailable:interaction_disabled']
                    : ['plugin_mounted_caller_unavailable'];
                const waiting = read();
                expect(controller.interactive).toBe(true);
                expect(controller.hostApi.handleRequest(request('context'))).toMatchObject({ pluginId: FACTS.pluginId });
                const localInvocation = request('executeAction', { action: 'plugins.reload', input: {} });
                const localResult = await settlePluginSurfaceHostApiRequest(localInvocation,
                    () => controller.hostApi.handleRequest(localInvocation));
                if (localResult.kind === 'error') {
                    expect(localResult.payload.diagnostics).not.toContain('plugin_surface_connection_pending');
                }
                // The same refusal during an actual outage is terminal. A code
                // allowlist alone cannot infer that a host is still connecting.
                connecting = false;
                controller.hostApi.notifyConnectionSettled?.();
                expect(await waiting).toMatchObject({ kind: 'error', payload: { code: 'unavailable', diagnostics: original } });
                expect(await read()).toMatchObject({ kind: 'error', payload: { code: 'unavailable', diagnostics: original } });
            } finally { controller.dispose(); }
        }
    });

    it('keeps supported Machine methods structurally admitted without an execution target', async () => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, occurrenceId: null, executionOrigin: null, daemonInteractionEnabled: false,
            executionOriginSelectionKind: 'selectionRequired',
        } });
        try {
            for (const method of ['readStoredImage', 'watchLiveStream', 'readResource', 'watchResource'] as const) {
                expect(controller.admissionMethods).toContain(method);
                expect(controller.installedMethods).not.toContain(method);
                const invocation = request(method);
                await expect(settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation)))
                    .resolves.toMatchObject({ kind: 'error', payload: {
                        code: 'unavailable', diagnostics: [`host_api_method_unavailable:${method}`],
                        message: t('settingsPlugins.targetSelection.selectionRequired'),
                    } });
            }
            expect(controller.admissionMethods).not.toContain('readOpenableContent');
            expect(controller.admissionMethods).not.toContain('statOpenableContent');
            expect(controller.interactive).toBe(true);
            const withoutResources = createBoundPluginSurfaceController({ facts: {
                ...FACTS, machineId: null, occurrenceId: null, executionOrigin: null,
                resourceCapability: undefined, daemonInteractionEnabled: false,
            } });
            expect(withoutResources.admissionMethods).not.toContain('readResource');
            expect(withoutResources.admissionMethods).not.toContain('watchResource');
            withoutResources.dispose();
        } finally { controller.dispose(); }
    });

    it.each([
        { occurrenceId: FACTS.occurrenceId, machineDisplayName: 'Studio Mac' },
        { occurrenceId: null, machineDisplayName: 'Studio Mac' },
        { occurrenceId: null, machineDisplayName: null },
    ])('names the unavailable target in real Action and Resource refusals while keeping Account content interactive (%j)', async ({ occurrenceId, machineDisplayName }) => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, occurrenceId, executionOrigin: null, machineDisplayName, daemonInteractionEnabled: false,
        } });
        try {
            for (const [method, payload, diagnostics] of [
                ['executeAction', { action: 'refresh-index', input: {} }, occurrenceId ? ['plugin_surface_contributed_action_unavailable', 'plugin_surface_contributed_action_unavailable:interaction_disabled'] : ['plugin_mounted_caller_unavailable']],
                ['readResource', { resource: 'status' }, [occurrenceId ? 'plugin_resource_transport_unavailable' : 'host_api_method_unavailable:readResource']],
            ] as const) {
                const invocation = request(method, payload);
                const result = await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
                expect(result).toMatchObject({ kind: 'error', payload: {
                    code: 'unavailable', diagnostics: [...diagnostics], message: expect.stringContaining(machineDisplayName ?? t('machine.thisMachineInSentence')),
                } });
                // A Machine whose name has not loaded is "this machine" in a sentence, never its raw id.
                expect((result as { payload: { message: string } }).payload.message).not.toContain(FACTS.machineId);
            }
            expect(controller.interactive).toBe(true);
            expect(controller.isCurrent()).toBe(true);
            expect(controller.hostApi.handleRequest(request('context'))).toMatchObject({ pluginId: FACTS.pluginId });
        } finally { controller.dispose(); }
    });

    it('names the unavailable Run-on Machine supplied by the surface host without a bound execution origin', async () => {
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [
            ownMachine('machine_pinned_offline'),
        ] } });
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: 'machine_pinned_offline', machineDisplayName: 'Old laptop',
            occurrenceId: null, executionOrigin: null, daemonInteractionEnabled: false,
            executionOriginSelectionKind: 'unavailable',
        } });
        try {
            const invocation = request('executeAction', { action: 'refresh-index', input: {} });
            const result = await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
            expect(result).toMatchObject({ kind: 'error', payload: { code: 'unavailable',
                message: t('settingsPlugins.surfaces.machineCapabilityUnavailable', { machine: 'Old laptop' }) } });
        } finally {
            controller.dispose();
        }
    });

    it('does not diagnose a reachable Machine as unavailable when declaration admission refuses an Action', async () => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineDisplayName: 'Studio Mac', daemonReachable: true,
            daemonInteractionEnabled: false,
        } });
        try {
            const invocation = request('executeAction', { action: 'refresh-index', input: {} });
            const result = await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
            expect(result).toMatchObject({ kind: 'error', payload: {
                code: 'unavailable', diagnostics: expect.arrayContaining(['plugin_surface_contributed_action_unavailable']),
            } });
            expect(result).not.toHaveProperty('payload.message');
        } finally { controller.dispose(); }
    });

    it('preserves a failed target read through Action and Resource refusals instead of claiming Machine incapability', async () => {
        let failed = true;
        let pending = true;
        const facts = {
            ...FACTS,
            machineDisplayName: 'Studio Mac',
            isDaemonConnectionPending: () => pending,
            get daemonInteractionEnabled() { return !failed; },
            get daemonConnectionFailure() {
                return failed ? { code: 'timeout' as const, reasonCode: 'targeted_contributions_timeout',
                    layer: 'target' as const, phase: 'admission' as const, retryable: true } : undefined;
            },
        };
        const executeContributedAction = vi.fn(async () => ({ supported: true as const, result: { ok: true as const, result: { refreshed: true } } }));
        const controller = createBoundPluginSurfaceController({ facts, binding: { executeContributedAction } });
        try {
            const waiting = request('executeAction', { action: 'refresh-index', input: {} });
            const waitingResult = settlePluginSurfaceHostApiRequest(waiting, () => controller.hostApi.handleRequest(waiting));
            pending = false;
            controller.hostApi.notifyConnectionSettled?.();
            await expect(waitingResult).resolves.toMatchObject({ kind: 'error', payload: { code: 'targeted_contributions_timeout',
                layer: 'target', phase: 'admission', retryable: true,
                diagnostics: expect.arrayContaining(['targeted_contributions_timeout']) } });
            for (const [method, payload] of [
                ['executeAction', { action: 'refresh-index', input: {} }],
                ['readResource', { resource: 'status' }],
            ] as const) {
                const invocation = request(method, payload);
                const result = await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
                expect(result).toMatchObject({ kind: 'error', payload: {
                    code: 'targeted_contributions_timeout', diagnostics: expect.arrayContaining(['targeted_contributions_timeout']),
                    message: t('pluginRuntime.transportUnavailable'),
                } });
            }
            expect(executeContributedAction).not.toHaveBeenCalled();
            expect(controller.isCurrent()).toBe(true);
            failed = false;
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: 'refresh-index' }, {}))
                .resolves.toEqual({ refreshed: true });
        } finally { controller.dispose(); }
    });

    it('says once what to do when no Machine exists at all, instead of naming a Machine that is not there', async () => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
            daemonInteractionEnabled: false, executionOriginSelectionKind: 'unavailable',
        } });
        try {
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: 'refresh-index' })).resolves.toMatchObject({
                code: 'unavailable', message: t('settingsPlugins.targetSelection.noMachine'),
            });
        } finally { controller.dispose(); }
    });

    it('names the unreachable Machine when an Account-mounted page calls its own daemon Action while no Machine projects it', async () => {
        const { isPluginActionHandlerInvocationNotStartedAdvisory } = await import('@happier-dev/plugin-sdk/actions');
        const { createCanonicalPluginReactNativeHostApiAdapter } = await import('../reactNative/hostApi');
        const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
        const { scope } = CURRENT_ACCOUNT_LIFETIME;
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
        } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(FACTS.pluginId);
        if (custody.kind !== 'available') throw new Error(`Browser Account fixture unavailable: ${custody.code}`);
        const execute = vi.fn<NonNullable<BoundPluginSurfaceBinding['executeContributedAction']>>();
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, occurrenceId: custody.custodyId,
            accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
            machineId: null, executionOrigin: null, daemonInteractionEnabled: false, machineDisplayName: 'Studio Mac',
            homeMachineOutage: { kind: 'offline', sentence: 'Studio Mac is offline.' },
            resolveContributedAction: () => null,
        }, binding: { executeContributedAction: execute } });
        onTestFinished(controller.dispose);
        const carrier = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: FACTS.pluginId, localId: FACTS.contributionId }, container: 'appPage' },
            }),
            requestSurface: controller.surfaceContext,
            handleRequest: controller.hostApi.handleRequest,
            installedMethods: controller.installedMethods,
            isCurrent: controller.isCurrent,
        });
        onTestFinished(carrier.dispose);
        const error: unknown = await carrier.api.executeAction('refresh-index', {}).catch(error => error);
        expect(error).toMatchObject({ code: 'machine_offline', message: 'Studio Mac is offline.',
            data: { diagnostics: [{ code: 'plugin_surface_action_projection_unavailable', severity: 'error' }] } });
        expect(execute).not.toHaveBeenCalled();
        expect(isPluginActionHandlerInvocationNotStartedAdvisory(error)).toBe(true);
    });

    it('lends the Machine sentence it gave a refusal to the enclosing widget frame, and withdraws it when the mount ends', async () => {
        const lend = vi.fn();
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            ...FACTS, occurrenceId: null, executionOrigin: null, machineDisplayName: 'Studio Mac', daemonInteractionEnabled: false,
        } }), { wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
        const controller = hook.getCurrent();
        // Account-owned content is not a Machine refusal: nothing to say.
        controller.hostApi.handleRequest(request('context'));
        expect(lend).not.toHaveBeenCalled();
        const invocation = request('executeAction', { action: 'refresh-index', input: {} });
        await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
        // Lent once, as a way to word it that follows the Machine's state.
        await settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation));
        expect(lend).toHaveBeenCalledTimes(1);
        const describe = lend.mock.calls[0]![0] as WidgetFrameBodyNoticeSource;
        expect(describe()).toEqual({ sentence: t('settingsPlugins.surfaces.machineCapabilityUnavailable', { machine: 'Studio Mac' }) });
        await hook.unmount();
        expect(lend).toHaveBeenLastCalledWith(null);
    });

    it('tells the widget frame that no Machine exists, so it leads to adding one instead of retrying', async () => {
        const lend = vi.fn();
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
            daemonInteractionEnabled: false, executionOriginSelectionKind: 'unavailable',
        } }), { wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
        const invocation = request('executeAction', { action: 'refresh-index', input: {} });
        await settlePluginSurfaceHostApiRequest(invocation, () => hook.getCurrent().hostApi.handleRequest(invocation));
        const describe = lend.mock.calls[0]![0] as WidgetFrameBodyNoticeSource;
        expect(describe()).toEqual({ sentence: t('settingsPlugins.targetSelection.noMachine'), addMachine: true });
        await hook.unmount();
    });

    it('lends the no-Machine notice to its widget frame as soon as no Machine can run it, without waiting for a refused call (owner 1111)', async () => {
        // A fresh Account's glance knows nothing will load and asks nothing; its frame still learns what to say.
        const lend = vi.fn();
        type Phase = 'connecting' | 'settled' | 'interactive';
        const facts = (phase: Phase) => ({
            ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
            daemonInteractionEnabled: phase === 'interactive', executionOriginSelectionKind: 'unavailable' as const,
            isDaemonConnectionPending: () => phase === 'connecting',
        });
        const hook = await renderHook((phase: Phase) => useBoundPluginSurfaceController({ facts: facts(phase) }),
            { initialProps: 'connecting' as Phase, wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
        // While it is still connecting there is nothing to say yet.
        expect(lend.mock.calls.filter(([source]) => typeof source === 'function')).toHaveLength(0);
        await hook.rerender('settled');
        const lent = lend.mock.calls.map(([source]) => source).filter((source): source is WidgetFrameBodyNoticeSource => typeof source === 'function');
        expect(lent).toHaveLength(1);
        expect(lent[0]!()).toEqual({ sentence: t('settingsPlugins.targetSelection.noMachine'), addMachine: true });
        // Once the mount can interact (its glance reads what it has), the notice it lent leaves the frame.
        await hook.rerender('interactive');
        expect(lend).toHaveBeenLastCalledWith(null);
        await hook.unmount();
        expect(lend).toHaveBeenLastCalledWith(null);
    });

    it('says none of the Home’s machines runs the plugin, and leads to the plugin, when machines exist but none can', async () => {
        const lend = vi.fn();
        const hook = await renderHook(() => useBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
            daemonInteractionEnabled: false, executionOriginSelectionKind: 'unavailable',
            homeMachineAvailability: { kind: 'present' }, pluginDisplayName: 'PRs & Issues',
        } }), { wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
        const invocation = request('executeAction', { action: 'refresh-index', input: {} });
        await settlePluginSurfaceHostApiRequest(invocation, () => hook.getCurrent().hostApi.handleRequest(invocation));
        const describe = lend.mock.calls[0]![0] as WidgetFrameBodyNoticeSource;
        expect(describe()).toEqual({ sentence: t('settingsPlugins.surfaces.noMachineRunsPlugin', { plugin: 'PRs & Issues' }), managePluginId: FACTS.pluginId });
        await hook.unmount();
    });

    it('carries the settled two-computer outage on an Action refusal without a selected Machine', async () => {
        const outage = { kind: 'unreachable' as const, sentence: t('widgetGlances.appUnlistedMany', { count: 2 }) };
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
            daemonInteractionEnabled: false, executionOriginSelectionKind: 'unavailable',
            homeMachineAvailability: { kind: 'unreachable', outage }, homeMachineOutage: outage,
            pluginDisplayName: 'Database', resolveContributedAction: () => null,
        } });
        try {
            const invocation = request('executeAction', { action: 'refresh-index', input: {} });
            await expect(settlePluginSurfaceHostApiRequest(invocation, () => controller.hostApi.handleRequest(invocation)))
                .resolves.toMatchObject({ kind: 'error', payload: { code: 'machine_unreachable',
                    actionHandlerInvocation: 'notStarted', message: outage.sentence } });
        } finally { controller.dispose(); }
    });

    it.each([
        ['offline', 'machine_offline'],
        ['unreachable', 'machine_unreachable'],
    ] as const)('carries a selected Machine’s %s cause to the mounted Action guest', async (kind, code) => {
        const machine = createMachineFixture({ id: FACTS.machineId, active: false, isShared: false,
            access: { role: 'manage', resourceMode: 'plain', accessState: 'ready',
                custodian: { accountId: CURRENT_ACCOUNT_LIFETIME.scope.accountId, displayName: 'Owner' } } });
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [machine] } });
        const outage = { kind, sentence: 'Studio Mac cannot answer.' };
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineDisplayName: 'Studio Mac', daemonInteractionEnabled: false, daemonReachable: false,
            homeMachineAvailability: { kind: 'present' }, homeMachineOutage: outage,
        } });
        try {
            const resource = request('readResource', { resource: 'status' });
            await expect(settlePluginSurfaceHostApiRequest(resource, () => controller.hostApi.handleRequest(resource)))
                .resolves.toMatchObject({ kind: 'error', payload: { code: 'unavailable' } });

            const action = request('executeAction', { action: 'refresh-index', input: {} });
            await expect(settlePluginSurfaceHostApiRequest(action, () => controller.hostApi.handleRequest(action)))
                .resolves.toMatchObject({ kind: 'error', payload: { code, message: outage.sentence } });
        } finally { controller.dispose(); }
    });

    it('names the plugin and Machine behind a refused Collection write, and leads to the plugin to update it', async () => {
        const lend = vi.fn();
        const executeContributedAction = vi.fn(async () => ({ supported: true as const,
            result: { ok: false as const, code: 'collection_writer_contract_unavailable' } }));
        const hook = await renderHook(() => useBoundPluginSurfaceController({
            facts: { ...FACTS, machineDisplayName: 'Studio Mac', pluginDisplayName: 'PRs & Issues' },
            binding: { executeContributedAction },
        }), { wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
        const sentence = t('settingsPlugins.surfaces.pluginNeedsUpdate', { plugin: 'PRs & Issues', machine: 'Studio Mac' });
        try {
            const invocation = request('executeAction', { action: 'refresh-index', input: {} });
            await expect(settlePluginSurfaceHostApiRequest(invocation, () => hook.getCurrent().hostApi.handleRequest(invocation)))
                .resolves.toMatchObject({ kind: 'error', payload: { code: 'collection_writer_contract_unavailable',
                    diagnostics: expect.arrayContaining(['collection_writer_contract_unavailable']), message: sentence } });
            expect(executeContributedAction).toHaveBeenCalledTimes(1);
            expect(lend).toHaveBeenCalledTimes(1);
            expect((lend.mock.calls[0]![0] as WidgetFrameBodyNoticeSource)()).toEqual({ sentence, managePluginId: FACTS.pluginId });
        } finally { await hook.unmount(); }
        expect(lend).toHaveBeenLastCalledWith(null);
    });

    describe('a Machine that has the plugin but cannot run it', () => {
        const refused = (executionOriginRefusal: NonNullable<BoundPluginSurfaceFacts['executionOriginRefusal']>) => {
            const lend = vi.fn();
            const mounted = renderHook(() => useBoundPluginSurfaceController({ facts: {
                ...FACTS, machineId: null, machineDisplayName: null, occurrenceId: null, executionOrigin: null,
                daemonInteractionEnabled: false, executionOriginSelectionKind: 'unavailable',
                homeMachineAvailability: { kind: 'present' }, pluginDisplayName: 'PRs & Issues', executionOriginRefusal,
            } }), { wrapper: ({ children }) => React.createElement(WidgetFrameBodyNoticeContext.Provider, { value: lend }, children) });
            return { lend, mounted };
        };
        const noticeFor = async (executionOriginRefusal: NonNullable<BoundPluginSurfaceFacts['executionOriginRefusal']>) => {
            const { lend, mounted } = refused(executionOriginRefusal);
            const hook = await mounted;
            const invocation = request('executeAction', { action: 'refresh-index', input: {} });
            await settlePluginSurfaceHostApiRequest(invocation, () => hook.getCurrent().hostApi.handleRequest(invocation));
            const notice = (lend.mock.calls[0]![0] as WidgetFrameBodyNoticeSource)();
            await hook.unmount();
            return notice;
        };

        it.each([
            [['activation_refused'], 'pluginCouldNotStart', undefined],
            [['offline'], 'pluginMachineUnreachable', undefined],
            [['untrusted'], 'pluginNotReady', FACTS.pluginId],
            [['activation_refused', 'offline'], 'pluginNotReady', FACTS.pluginId],
        ] as const)('words %j for the Machine it names, never as "install it"', async (reasons, key, managePluginId) => {
            const notice = await noticeFor({ reasons, machineDisplayName: 'QA Machine' });
            expect(notice).toEqual({
                sentence: t(`settingsPlugins.surfaces.${key}`, { plugin: 'PRs & Issues', machine: 'QA Machine' }),
                ...(managePluginId ? { managePluginId } : {}),
            });
            expect(notice?.sentence).not.toBe(t('settingsPlugins.surfaces.noMachineRunsPlugin', { plugin: 'PRs & Issues' }));
        });

        it('says the plugin could not start on the Machine, in words, with the way forward', async () => {
            const notice = await noticeFor({ reasons: ['activation_refused'], machineDisplayName: 'QA Machine' });
            expect(notice?.sentence).toBe('PRs & Issues couldn’t start on QA Machine. Restart Happier there, or choose another machine.');
        });

        it('names the confirmation command to the Machine owner, and sends a member of a shared Machine to that owner', async () => {
            const refusal = { reasons: ['account_mode_downgrade_unverified' as const], machineDisplayName: 'QA Machine' };
            expect((await noticeFor({ ...refusal, machineShared: false }))?.sentence).toContain('happier auth keep-encryption-keys');
            expect((await noticeFor({ ...refusal, machineShared: true }))?.sentence)
                .toBe(t('machineDetailPage.recovery.enrollmentMember'));
        });

        it('does not name one Machine when several refused', async () => {
            const notice = await noticeFor({ reasons: ['activation_refused', 'offline'] });
            expect(notice).toEqual({
                sentence: t('settingsPlugins.surfaces.pluginNotReadyAnywhere', { plugin: 'PRs & Issues' }),
                managePluginId: FACTS.pluginId,
            });
        });

        it('still leads to installing when no Machine has it', async () => {
            const notice = await noticeFor({ reasons: ['no_materialization'] });
            expect(notice).toEqual({ sentence: t('settingsPlugins.surfaces.noMachineRunsPlugin', { plugin: 'PRs & Issues' }), managePluginId: FACTS.pluginId });
        });
    });

    it.each(['selectionRequired', 'conflict'] as const)('asks for a target only when Administration reports %s', async executionOriginSelectionKind => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, machineId: null, executionOrigin: null, daemonInteractionEnabled: false,
            executionOriginSelectionKind,
        } });
        try {
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: 'refresh-index' })).resolves.toMatchObject({
                code: 'unavailable', diagnostics: ['plugin_mounted_caller_unavailable'],
                message: t('settingsPlugins.targetSelection.selectionRequired'),
            });
            expect(controller.isCurrent()).toBe(true);
        } finally { controller.dispose(); }
    });

    it('does not reinterpret a local host Action custody refusal as Machine unavailability', async () => {
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS, occurrenceId: null, executionOrigin: null, machineDisplayName: 'Studio Mac', daemonInteractionEnabled: false,
        } });
        try {
            await expect(controller.hostApi.handleRequest(request('executeAction', { action: 'plugins.reload', input: {} }))).resolves.toEqual({
                code: 'unavailable', diagnostics: ['plugin_mounted_caller_unavailable'],
            });
        } finally { controller.dispose(); }
    });

    it('hydrates the unavailable target label without replacing its mounted controller', async () => {
        const hook = await renderHook((machineDisplayName: string | null) => useBoundPluginSurfaceController({ facts: {
            ...FACTS, occurrenceId: null, executionOrigin: null, machineDisplayName, daemonInteractionEnabled: false,
        } }), { initialProps: null as string | null });
        try {
            const first = hook.getCurrent();
            const action = { pluginId: FACTS.pluginId, localId: 'refresh-index' };
            await expect(first.dispatchAction(action)).resolves.toMatchObject({ message: t('settingsPlugins.surfaces.machineCapabilityUnavailable', { machine: t('machine.thisMachineInSentence') }) });
            const updated = await hook.rerender('Studio Mac');
            expect(updated).toBe(first);
            expect(first.isCurrent()).toBe(true);
            await expect(first.dispatchAction(action)).resolves.toMatchObject({ message: expect.stringContaining('Studio Mac') });
        } finally { await hook.unmount(); }
    });

    it('refuses an existing mounted Host API when its containing document admission is withdrawn', () => {
        let documentCurrent = true;
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, isHostCurrent: () => documentCurrent } });
        expect(controller.isCurrent()).toBe(true);
        expect(controller.hostApi.handleRequest(request('context'))).not.toMatchObject({ code: 'stale_surface' });
        documentCurrent = false;
        expect(controller.hostApi.handleRequest(request('context'))).toEqual({ code: 'stale_surface', diagnostics: ['plugin_surface_retired'] });
        expect(controller.isCurrent()).toBe(false);
        const renewed = createBoundPluginSurfaceController({ facts: { ...FACTS, isHostCurrent: () => true } });
        expect(renewed.hostApi.handleRequest(request('context'))).not.toMatchObject({ code: 'stale_surface' });
        controller.dispose();
        renewed.dispose();
    });
    it.each([false, true])('keeps human area edits distinct from plugin and agent requests, honoring explicit Ask (%s)', async ask => {
        const scope = CURRENT_ACCOUNT_LIFETIME.scope;
        const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
        const surface = { ...scope, owner: { kind: 'pluginArea', pluginId: FACTS.pluginId, pageId: FACTS.contributionId, area: 'pinned' } } as const;
        const store = createWidgetSurfaceArtifactPortV1(boundary.forAccount(scope.accountId), { surface, isCurrent: () => true });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ widgetAccountScope: () => scope,
            widgetSurfaceActions: { pluginArea: createWidgetAreaActionPortV1(() => store) },
            widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async request => readBuiltinWidgetDescriptorV1(request.instance.definition),
                readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
                resolveOptions: async () => [{ value: { serverId: scope.serverId, sessionId: 'readable-session' } }] }),
        }));
        const settings = normalizeActionsSettingsV1(ask ? { v: 1, actions: {
            'widgets.item.add': { approvalRequiredSurfaces: ['ui'] }, 'widgets.item.remove': { approvalRequiredSurfaces: ['ui'] },
        } } : { v: 1 });
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
            widgetAreas: [{ name: 'pinned', contextSchema: { type: 'object', additionalProperties: false } }],
        }, binding: { executeHostAction: (id, input, context) => executor.execute(id, input, { ...context, actionsSettings: settings }) } });
        const instance = { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'session_summary' }, bindings: {
            session: { kind: 'value', value: { serverId: scope.serverId, sessionId: 'readable-session' } },
        } } as const;
        const add = { area: 'pinned', operation: { actionId: 'widgets.item.add', instance } } as const;
        const remove = { area: 'pinned', operation: { actionId: 'widgets.item.remove', instanceId: instance.id } } as const;
        try {
            // The public plugin transport cannot inherit the person's UI authority.
            expect(await controller.hostApi.handleRequest(request('widgetArea', add)))
                .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(await controller.hostApi.handleRequest(request('executeAction', { action: 'widgets.item.add', input: { surface, instance } })))
                .toMatchObject({ code: 'approvals_not_supported', diagnostics: ['approvals_not_supported'] });
            expect(await executor.execute('widgets.item.add', { surface, instance }, { surface: 'agent', authority: 'account_automation' }))
                .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(boundary.rows.size).toBe(0);
            const added = await controller.widgetArea!(add);
            if (ask) {
                // The person's own press is asked in place; this host has nobody to ask, so nothing changes.
                expect(added).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
                expect(boundary.rows.size).toBe(0);
                await store.apply({ kind: 'add', instance });
            } else {
                expect(added).toMatchObject({ ok: true, result: { instance } });
            }
            expect((await store.read()).items).toHaveLength(1);
            expect(await controller.hostApi.handleRequest(request('widgetArea', remove)))
                .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(await controller.hostApi.handleRequest(request('executeAction', { action: 'widgets.item.remove', input: { ref: { surface, instanceId: instance.id } } })))
                .toMatchObject({ code: 'approvals_not_supported', diagnostics: ['approvals_not_supported'] });
            expect(await executor.execute('widgets.item.remove', { ref: { surface, instanceId: instance.id } },
                { surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            const removed = await controller.widgetArea!(remove);
            expect(removed).toMatchObject(ask ? { ok: false, errorCode: 'action_interactive_review_required' } : { ok: true, result: { instance: null } });
            expect((await store.read()).items).toHaveLength(ask ? 1 : 0);
            controller.retire();
            expect(await controller.widgetArea!(add)).toMatchObject({ code: 'stale_surface' });
        } finally { controller.dispose(); }
    });
    it.each(['available', 'pending', 'unavailable'] as const)('installs a declared page area independently of Machine availability and preserves Action custody (target: %s)', async (targetState) => {
        const scope = CURRENT_ACCOUNT_LIFETIME.scope;
        let row: Awaited<ReturnType<HomeHubArtifactTransportV1['read']>> = null;
        let onRead: (() => void) | undefined;
        const transport: HomeHubArtifactTransportV1 = {
            read: async () => { onRead?.(); return row; },
            create: async input => { row = { artifactId: input.artifactId, ownerAccountId: scope.accountId, access: 'owner', header: input.header,
                body: input.body, revision: { headerVersion: 1, bodyVersion: 1 } }; return row; },
            update: async input => { const revision = { headerVersion: 2, bodyVersion: 2 }; row = { artifactId: input.artifactId,
                ownerAccountId: scope.accountId, access: 'owner', header: input.header!, body: input.body!, revision }; return { ok: true, revision }; },
        };
        const area = createWidgetAreaActionPortV1(surface => createWidgetSurfaceArtifactPortV1(transport, { surface, isCurrent: () => true }));
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ widgetAccountScope: () => scope, widgetSurfaceActions: { pluginArea: area },
            widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async request => readBuiltinWidgetDescriptorV1(request.instance.definition),
                readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
                resolveOptions: async () => [{ value: { serverId: scope.serverId, sessionId: 'readable-session' } }] }) }));
        const facts = { ...FACTS,
            ...(targetState !== 'available' ? { occurrenceId: null, executionOrigin: null, daemonInteractionEnabled: false } : {}),
            isDaemonConnectionPending: () => targetState === 'pending',
            widgetAreas: [{ name: 'pinned', contextSchema: { type: 'object' as const, additionalProperties: false as const } }],
        };
        const controller = createBoundPluginSurfaceController({ facts, binding: { executeHostAction: (id, input, context) =>
            executor.execute(id, input, { ...context, bypassApprovals: true }) } });
        expect(controller.admissionMethods).toContain('widgetArea');
        expect(controller.installedMethods).toContain('widgetArea');
        const instance = { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'session_summary' }, bindings: {
            session: { kind: 'value', value: { serverId: scope.serverId, sessionId: 'readable-session' } },
        } };
        const added = await controller.hostApi.handleRequest(request('widgetArea', { area: 'pinned', operation: { actionId: 'widgets.item.add', instance } }));
        if (targetState !== 'available') {
            const errorCode = targetState === 'pending' ? 'plugin_surface_connection_pending' : 'plugin_mounted_caller_unavailable';
            expect(await controller.hostApi.handleRequest(request('widgetArea', { area: 'pinned', operation: { actionId: 'widgets.item.list' } })))
                .toMatchObject({ ok: false, errorCode });
            expect(added).toMatchObject({ ok: false, errorCode });
            expect(row).toBeNull();
            expect(controller.interactive).toBe(true);
            controller.dispose();
            return;
        }
        if (added && typeof added === 'object' && !Array.isArray(added) && 'ok' in added && added.ok === false) throw new Error(JSON.stringify(added));
        expect(added)
            .toMatchObject({ ok: true, result: { instance, ref: { surface: { ...scope, owner: { kind: 'pluginArea', pluginId: FACTS.pluginId, pageId: FACTS.contributionId, area: 'pinned' } } } } });
        expect((await transport.read('singleton'))?.body).toContain('copy');
        const before = row;
        // Retirement during the real Artifact read must prevent the subsequent write.
        onRead = () => controller.dispose();
        await controller.hostApi.handleRequest(request('widgetArea', { area: 'pinned', operation: { actionId: 'widgets.item.remove', instanceId: 'copy' } }));
        expect(row).toBe(before);
        expect(await controller.hostApi.handleRequest(request('widgetArea', { area: 'pinned', operation: { actionId: 'widgets.item.remove', instanceId: 'copy' } })))
            .toMatchObject({ code: 'stale_surface' });
        expect(row).toBe(before);
        expect(createBoundPluginSurfaceController({ facts: FACTS }).installedMethods).not.toContain('widgetArea');
    });
    it.each(['absent', 'retired'] as const)('settles an initially missing mounted Action without replay after %s', async settlement => {
        const executeContributedAction = vi.fn<NonNullable<BoundPluginSurfaceBinding['executeContributedAction']>>(
            async () => ({ supported: true, result: { ok: true, result: null } }));
        const hook = await renderHook((pending: boolean) => useBoundPluginSurfaceController({ facts: {
            ...FACTS, isDaemonConnectionPending: () => pending, resolveContributedAction: () => null,
        }, binding: { executeContributedAction } }), { initialProps: true });
        try {
            const controller = hook.getCurrent();
            let settled = false;
            const read = Promise.resolve(controller.hostApi.handleRequest(request('executeAction', { action: 'missing', input: {} })));
            void read.then(() => { settled = true; });
            await act(async () => {});
            expect(settled).toBe(false);
            if (settlement === 'retired') controller.dispose();
            else expect(await hook.rerender(false)).toBe(controller);
            await expect(read).resolves.toEqual(settlement === 'retired'
                ? { code: 'stale_surface', diagnostics: ['plugin_surface_retired'] }
                : { code: 'unavailable', diagnostics: ['plugin_surface_action_projection_unavailable'], actionHandlerInvocation: 'notStarted' });
            controller.hostApi.notifyConnectionSettled?.();
            controller.hostApi.notifyConnectionSettled?.();
            expect(executeContributedAction).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
    });

    it('settles an omitted cross-plugin Action while the mounted Machine remains reachable and pending', async () => {
        const executeContributedAction = vi.fn<NonNullable<BoundPluginSurfaceBinding['executeContributedAction']>>(
            async () => ({ supported: true, result: { ok: true, result: null } }));
        const controller = createBoundPluginSurfaceController({ facts: {
            ...FACTS,
            daemonReachable: true,
            isDaemonConnectionPending: () => true,
            resolveContributedAction: identity => identity.pluginId === FACTS.pluginId ? resolveDaemonTargetAction(identity) : null,
        }, binding: { executeContributedAction } });
        try {
            let settled = false;
            const read = Promise.resolve(controller.hostApi.handleRequest(request('executeAction', {
                action: { pluginId: 'acme.social', localId: 'list-scheduled' }, input: {},
            })));
            void read.then(() => { settled = true; });
            await act(async () => {});
            expect(settled).toBe(true);
            await expect(read).resolves.toEqual({
                code: 'unavailable',
                diagnostics: ['plugin_surface_action_projection_unavailable'],
                actionHandlerInvocation: 'notStarted',
            });
            controller.hostApi.notifyConnectionSettled?.();
            expect(executeContributedAction).not.toHaveBeenCalled();
        } finally { controller.dispose(); }
    });

    it('runs a parked missing Action once its projection arrives while the Machine is still connecting', async () => {
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [createMachineFixture({ id: FACTS.machineId, isShared: false,
            access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } })] } });
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const, result: { ok: true as const, result: { refreshed: true } },
        }));
        const hook = await renderHook((projected: boolean) => useBoundPluginSurfaceController({ facts: {
            ...FACTS, isDaemonConnectionPending: () => true,
            resolveContributedAction: projected ? resolveDaemonTargetAction : () => null,
        }, binding: { executeContributedAction } }), { initialProps: false });
        try {
            const controller = hook.getCurrent();
            let settled = false;
            const read = Promise.resolve(controller.hostApi.handleRequest(request('executeAction', { action: 'refresh-index', input: {} })));
            void read.then(() => { settled = true; });
            await act(async () => {});
            expect(settled).toBe(false);
            // The refusal was the absent projection; its arrival, not an unrelated Machine prerequisite, releases the call.
            expect(await hook.rerender(true)).toBe(controller);
            await act(async () => {});
            expect(settled).toBe(true);
            await expect(read).resolves.toEqual({ refreshed: true });
            expect(executeContributedAction).toHaveBeenCalledTimes(1);
        } finally { await hook.unmount(); }
    });

    it.each(['equal', 'replacement'] as const)('fences Action admission by executable identity rather than descriptor allocation (%s)', async change => {
        let occurrenceId = 'daemon-action-occurrence-a';
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), occurrenceId }),
        } });
        try {
            const admission = controller.hostApi.handleRequest({ version: 1, requestId: 'exact-action-admission',
                surface: controller.surfaceContext, method: 'admitAction', payload: { action: 'refresh-index', input: {} } });
            if (change === 'replacement') occurrenceId = 'daemon-action-occurrence-b';
            await expect(admission).resolves.toEqual(change === 'equal' ? { admitted: true }
                : { code: 'stale_surface', diagnostics: ['plugin_ui_generation_retired'], actionHandlerInvocation: 'notStarted' });
        } finally { controller.dispose(); }
    });

    it('passes the raw client target to the canonical dispatcher before daemon availability', async () => {
        const executeContributedAction = vi.fn();
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                daemonInteractionEnabled: false,
                resolveContributedAction: resolveClientTargetAction,
            },
            binding: { executeContributedAction: executeContributedAction as never },
        });

        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'refresh-index',
            input: {},
        }))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_client_action_unavailable'],
            message: expect.any(String),
        });
        expect(executeContributedAction).not.toHaveBeenCalled();
    });

    it('refuses an Action the daemon projection reports as not currently available', async () => {
        const executeContributedAction = vi.fn();
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                daemonInteractionEnabled: false,
                resolveContributedAction: resolveUnavailableClientTargetAction,
            },
            binding: { executeContributedAction: executeContributedAction as never },
        });

        // Same identity, same target, same transport state as the positive
        // twin above — only `available` differs, so this discriminates the
        // fail-closed executability rule from every other refusal.
        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'refresh-index',
            input: {},
        }))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_action_projection_unavailable'],
            actionHandlerInvocation: 'notStarted',
        });
        expect(executeContributedAction).not.toHaveBeenCalled();
    });

    it('reads daemon reachability for an admitted Home with a cold vault', async () => {
        const { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createHomeHubArtifactHttpBoundary } = await import('@/dev/testkit/harness/homeHubArtifactHttpBoundary');
        installDisconnectedServerSocketBoundary();
        const http = createHomeHubArtifactHttpBoundary('account-a');
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://bound-controller-home',
            accountId: 'account-a', request: http.request });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { recordMachineRequestFailed, resolveMachineReachability } = await import('@/sync/domains/machines/reachability/machineReachability');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const previousState = storage.getState();
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        const machineId = 'machine_1';
        const getCredentials = TokenStorage.getCredentialsForServerUrl;
        const vault = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
            if (url === connection.home.serverUrl && options?.storageReadFailure === 'surface') return null;
            return getCredentials(url, options);
        });
        try {
            if (!accountLifetime?.isCurrent()) throw new Error('Expected the signed Home Account to be current');
            const { scope } = accountLifetime;
            const machine = createAnsweredMachineFixture({ id: machineId, active: true, activeAt: Date.now() });
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    endpointStatus: 'online',
                    machines: { ...state.machines, [machineId]: machine },
                    machineListByServerId: { ...state.machineListByServerId, [scope.serverId]: [machine] },
                    machineListStatusByServerId: { ...state.machineListStatusByServerId, [scope.serverId]: 'idle' },
                }));
            });
            expect(resolveMachineReachability(scope, machine)).toBe('reachable');
            const input = { machineId, serverId: scope.serverId, accountLifetime };
            recordMachineRequestFailed({ ...scope, accountId: 'other-account', machineId });
            const hook = await renderHook(() => usePluginSurfaceDaemonInteraction(input));
            try {
                const state = hook.getCurrent();
                expect(state.endpointOnline).toBe(true);
                expect(state.hasAddressedMachine).toBe(true);
                expect(state.daemonReachable).toBe(true);
                await act(async () => { recordMachineRequestFailed({ ...scope, machineId }); });
                expect(hook.getCurrent().daemonReachable).toBe(false);
            } finally {
                await hook.unmount();
            }
        } finally {
            vault.mockRestore();
            await act(async () => {
                storage.setState(previousState);
            });
            await connection.dispose();
        }
    });

    it('fails closed when the mount has no captured active Account lifetime', () => {
        const executeContributedAction = vi.fn();
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, accountLifetime: null },
            binding: { executeContributedAction: executeContributedAction as never,
                executeHostAction: Object.assign(executor.execute, { prepare: executor.prepare }) },
        });

        // An absent Account scope is not an implicit global lifetime. The facade
        // must neither advertise handlers nor answer even its local context.
        expect(controller.isCurrent()).toBe(false);
        expect(controller.installedMethods).toEqual([]);
        expect(controller.resourceStore).toBeUndefined();
        expect(controller.interactive).toBe(false);
        expect(controller.hostApi.handleRequest(request('context'))).toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
        expect(executeContributedAction).not.toHaveBeenCalled();
    });

    it('publishes qualified data through the exact mounted Host API and distinguishes null from an absent payload', async () => {
        const publication = {
            publish: vi.fn(() => true),
            clear: vi.fn(),
            restore: vi.fn(),
            dispose: vi.fn(),
        };
        const createMountedHostApiHandlers = vi.fn(() => ({
            handlers: {},
            currentUiContext: publication,
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { createMountedHostApiHandlers } as never,
        });
        const enrichment = {
            entity: {
                kind: 'issue',
                label: 'Issue A',
                reference: { number: 1 },
            },
            detail: { state: 'open' },
            commands: [{
                title: 'Open issue B',
                description: 'Navigate to the related issue',
                command: {
                    kind: 'openSurface',
                    destination: 'issues',
                    input: { issueNumber: 2 },
                },
            }],
        };

        expect(controller.installedMethods).toContain('publishCurrentUiContext');
        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment,
        })))).resolves.toBeNull();
        expect(publication.publish).toHaveBeenCalledWith({
            entity: enrichment.entity,
            detail: enrichment.detail,
            commands: [{
                title: 'Open issue B',
                description: 'Navigate to the related issue',
                command: {
                    kind: 'openSurface',
                    destination: { pluginId: FACTS.pluginId, localId: 'issues' },
                    input: { issueNumber: 2 },
                },
            }],
        });

        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: null,
        })))).resolves.toBeNull();
        expect(publication.publish).toHaveBeenLastCalledWith(null);

        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {})))).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['plugin_current_ui_context_payload_invalid'],
        });
        expect(publication.publish).toHaveBeenCalledTimes(2);

        controller.clearCurrentUiContext();
        expect(publication.clear).toHaveBeenCalledTimes(1);
        controller.dispose();
        expect(publication.dispose).toHaveBeenCalledTimes(1);
    });

    it('offers an agent edit to the Session that made it and reverses it through the surface\'s own Action', async () => {
        const publication = { publish: vi.fn((_enrichment: CurrentUiContextMountedEnrichment | null) => true),
            clear: vi.fn(), restore: vi.fn(), dispose: vi.fn() };
        let settlement: unknown = { ok: true, result: { frameRevision: 6 } };
        let lostReply = false;
        const executeContributedAction = vi.fn(async (_machineId: string, _request: unknown) => lostReply
            ? { supported: false as const, reason: 'outcomeUnknown' as const } : { supported: true as const, result: settlement });
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity),
                approvalScope: 'environment', confirmationWhen: { presentUserUi: false } }),
        }, binding: {
            createMountedHostApiHandlers: () => ({ handlers: {}, currentUiContext: publication }),
            executeContributedAction: executeContributedAction as never,
        } });
        const delivered = vi.fn();
        await controller.hostApi.handleRequest(request('watchCurrentUiAction', { subscriptionId: 'edits' }), {
            currentUiActionSubscription: { publish: delivered, retain: () => {} } });
        const input = { frameId: 'slide-2', expectedFrameRevision: 5 };
        const agentEdit = { title: '3 layers changed', detail: 'Saved as revision 5', state: 'applied', action: 'layers-edit', input };
        const publish = async (edit: unknown, selection = 'none') => {
            expect(await controller.hostApi.handleRequest(request('publishCurrentUiContext', { enrichment: {
                recordRef: { kind: 'design-work', id: 'work' }, detail: { selection }, ...(edit ? { agentEdit: edit } : {}),
            } }))).toBeNull();
            return publication.publish.mock.lastCall![0]!;
        };
        const mounted = await publish(undefined);
        const event = { action: 'layers-edit', input: { frameId: 'slide-2' }, result: { frameRevision: 5 } };
        mounted.onActionResult!(event, 'chat-a');
        expect(delivered).toHaveBeenLastCalledWith(event);
        // Another Session runs a different Action before the surface publishes the edit: the edit stays with its own Session.
        mounted.onActionResult!({ ...event, action: 'proposals-create' }, 'chat-b');
        const offer = (await publish(agentEdit)).agentEdit!;
        expect(offer).toMatchObject({ sessionId: 'chat-a', title: '3 layers changed', detail: 'Saved as revision 5', state: 'applied' });
        // Another Session's later edit does not take over the offer while the surface still publishes this one.
        mounted.onActionResult!(event, 'chat-b');
        expect((await publish(agentEdit, 'headline')).agentEdit).toBe(offer);

        await expect(offer.redo()).resolves.toBe('unavailable');
        expect(executeContributedAction).not.toHaveBeenCalled();
        await expect(offer.undo()).resolves.toBe('done');
        expect.soft(executeContributedAction.mock.calls[0]?.[1], 'Undo uses the active page’s present-person admission')
            .toMatchObject({ qualifiedActionId: `${FACTS.pluginId}/layers-edit`, input, executionSurface: 'ui', mountedHostedUiAction: true });
        expect(delivered).toHaveBeenLastCalledWith({ action: 'layers-edit', input, result: { frameRevision: 6 } });
        // The undone edit still belongs to the Session that made it.
        const redoInput = { ...input, expectedFrameRevision: 6 };
        const undone = (await publish({ ...agentEdit, state: 'undone', input: redoInput })).agentEdit!;
        expect(undone).toMatchObject({ sessionId: 'chat-a', state: 'undone' });
        await expect(offer.redo()).resolves.toBe('done');
        expect.soft(executeContributedAction.mock.calls[1]?.[1], 'Redo uses the active page’s present-person admission')
            .toMatchObject({ qualifiedActionId: `${FACTS.pluginId}/layers-edit`, input: redoInput, executionSurface: 'ui', mountedHostedUiAction: true });
        // Keep the original callback as the Side Chat notice does. A later canvas edit
        // has the same Action and title but a different, currently valid inverse.
        const newer = (await publish({ ...agentEdit, input: { ...input, expectedFrameRevision: 7 } })).agentEdit!;
        await expect(newer.undo()).resolves.toBe('done');
        const undoneNewer = (await publish({ ...agentEdit, state: 'undone',
            input: { ...input, expectedFrameRevision: 8 } })).agentEdit!;
        const beforeStaleRedo = executeContributedAction.mock.calls.length;
        await expect.soft(offer.redo()).resolves.toBe('stale');
        expect.soft(executeContributedAction).toHaveBeenCalledTimes(beforeStaleRedo);
        await expect(undoneNewer.redo()).resolves.toBe('done');
        const current = (await publish(agentEdit)).agentEdit!;

        // The Action is the one judge of a newer change; its other refusals keep their own words.
        settlement = { ok: false, code: 'version_mismatch', message: 'The Design work changed.' };
        await expect(current.undo()).resolves.toBe('stale');
        settlement = { ok: false, code: 'design_layer_locked', message: 'Design layer "Logo" is locked.' };
        await expect(current.undo()).resolves.toEqual({ refused: 'Design layer "Logo" is locked.' });
        // A lost reply may have saved the Undo, so it never reads as "nothing changed".
        lostReply = true;
        await expect(current.undo()).resolves.toEqual({ refused: t('ui.pluginUi.actionNoAnswer') });
        lostReply = false;
        settlement = { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'layers-edit' } };
        const deliveries = delivered.mock.calls.length;
        await expect(current.undo()).resolves.toBe('approvalRequested');
        expect(delivered).toHaveBeenCalledTimes(deliveries);
        // Voice and other callers without a Session own no Side Chat, so their edit is offered in none.
        mounted.onActionResult!(event, null);
        expect((await publish({ ...agentEdit, title: '1 layer changed' })).agentEdit).toBeUndefined();
        mounted.onActionResult!(event, 'chat-b');
        const observed = (await publish({ ...agentEdit, observedSessionId: 'chat-a' })).agentEdit!;
        expect(observed.sessionId).toBe('chat-a');
        settlement = { ok: true, result: { frameRevision: 6 } };
        await expect(observed.undo()).resolves.toBe('done');
        expect(delivered).toHaveBeenLastCalledWith({ action: 'layers-edit', input, result: { frameRevision: 6 } });
        controller.dispose();
        await expect(offer.undo()).resolves.not.toBe('done');
    });

    it('does not admit a competing mounted publish handler without the controller-bound publication capability', async () => {
        const forbiddenPublish = vi.fn(() => ({ accepted: true }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: {
                mountedHostApiHandlers: {
                    publishCurrentUiContext: forbiddenPublish,
                },
            },
        });

        expect(controller.installedMethods).not.toContain('publishCurrentUiContext');
        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Bypass' } },
        })))).resolves.toEqual({
            code: 'unsupported_method',
            diagnostics: ['host_api_method_not_installed:publishCurrentUiContext'],
        });
        expect(forbiddenPublish).not.toHaveBeenCalled();
    });

    it('retires an A publication before B can publish and fences late A work', async () => {
        const publications: Array<{
            publish: ReturnType<typeof vi.fn>;
            clear: ReturnType<typeof vi.fn>;
            restore: ReturnType<typeof vi.fn>;
            dispose: ReturnType<typeof vi.fn>;
        }> = [];
        const createMountedHostApiHandlers = vi.fn(() => {
            const publication = {
                publish: vi.fn(() => true),
                clear: vi.fn(),
                restore: vi.fn(),
                dispose: vi.fn(),
            };
            publications.push(publication);
            return {
                handlers: {},
                currentUiContext: publication,
            };
        });
        const binding = { createMountedHostApiHandlers } as never;
        const hook = await renderHook(
            (sessionId: string) => useBoundPluginSurfaceController({
                facts: { ...FACTS, sessionId },
                binding,
            }),
            { initialProps: 'session-a' },
        );
        const first = hook.getCurrent();

        await expect(Promise.resolve(first.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Issue A' } },
        })))).resolves.toBeNull();
        expect(publications[0]?.publish).toHaveBeenCalledTimes(1);

        const second = await hook.rerender('session-b');
        expect(first.isCurrent()).toBe(false);
        expect(publications[0]?.dispose).toHaveBeenCalledTimes(1);
        await expect(Promise.resolve(first.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Late A' } },
        })))).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
        expect(publications[0]?.publish).toHaveBeenCalledTimes(1);

        await expect(Promise.resolve(second.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Issue B' } },
        })))).resolves.toBeNull();
        expect(publications[1]?.publish).toHaveBeenCalledTimes(1);
        await hook.unmount();
        expect(publications[1]?.dispose).toHaveBeenCalledTimes(1);
    });

    it('keeps the facade while interaction and the current Action resolver change, and refuses withdrawn Actions', async () => {
        const execute = vi.fn<NonNullable<BoundPluginSurfaceBinding['executeContributedAction']>>();
        const hook = await renderHook((input: Readonly<{ enabled: boolean; available: boolean }>) => (
            useBoundPluginSurfaceController({
                facts: { ...FACTS, interactionEnabled: input.enabled, daemonInteractionEnabled: false,
                    resolveContributedAction: input.available ? resolveClientTargetAction : resolveUnavailableClientTargetAction },
                binding: { executeContributedAction: execute },
            })
        ), { initialProps: { enabled: true, available: true } });
        const first = hook.getCurrent();
        await hook.rerender({ enabled: false, available: true });
        expect(hook.getCurrent()).toBe(first);
        expect(await first.hostApi.handleRequest(request('executeAction', { action: 'refresh-index', input: {} })))
            .toMatchObject({ code: 'unavailable' });
        await hook.rerender({ enabled: true, available: false });
        expect(hook.getCurrent()).toBe(first);
        expect(await first.hostApi.handleRequest(request('executeAction', { action: 'refresh-index', input: {} })))
            .toEqual({ code: 'unavailable', diagnostics: ['plugin_surface_action_projection_unavailable'], actionHandlerInvocation: 'notStarted' });
        expect(execute).not.toHaveBeenCalled();
    });

    it.each([false, true])('keeps a cold mount current through projection admission without freezing selection facts (operations: %s)', async (hasOperations) => {
        const contributor = { pluginId: 'acme.provider', contributionId: 'setup', occurrenceId: 'provider-a',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' } };
        const operation = { point: { pointId: 'providers', protocol: { id: 'providers', version: 1 } },
            contributor, role: 'setup' as const, action: { pluginId: contributor.pluginId, localId: 'configure' } };
        const target: PluginUiTargetedContributionsV1 = {
            target: { pluginId: FACTS.pluginId, occurrenceId: FACTS.occurrenceId,
                sourceCustody: { kind: 'development', registeredRootId: 'browser-root' } },
            points: hasOperations ? [{ pointId: operation.point.pointId, protocols: [{
                protocol: operation.point.protocol, contributions: [{ contributor,
                    protocol: operation.point.protocol, operations: [operation], surfaces: [] }],
            }] }] : [],
        };
        const publication = createPluginActionInputSelectionFactsPublication();
        const hook = await renderHook((admitted: boolean) => useBoundPluginSurfaceController({ facts: {
            ...FACTS, targetedContributions: target, pluginProjectionById: admitted ? {} : null,
            actionInputSelectionFactsKey: publication.publish({ targetPluginId: FACTS.pluginId,
                targetedContributions: target, pluginProjectionById: admitted ? {} : null }),
        } }), { initialProps: false });
        const first = hook.getCurrent();
        expect(await first.hostApi.handleRequest(request('selectActionInput', { operation })))
            .toMatchObject({ code: 'unavailable', diagnostics: ['host_unavailable'] });

        const admitted = await hook.rerender(true);
        expect(admitted).toBe(first);
        expect(first.isCurrent()).toBe(true);
        expect(await first.hostApi.handleRequest(request('selectActionInput', { operation })))
            .toMatchObject(hasOperations
                ? { code: 'stale_surface', diagnostics: ['action_retired'] }
                : { code: 'unavailable', diagnostics: ['action_not_found'] });
        const withdrawn = await hook.rerender(false);
        if (hasOperations) {
            expect(withdrawn).not.toBe(first);
            expect(first.isCurrent()).toBe(false);
        } else {
            expect(withdrawn).toBe(first);
            expect(await first.hostApi.handleRequest(request('selectActionInput', { operation })))
                .toMatchObject({ code: 'unavailable', diagnostics: ['host_unavailable'] });
        }
        await hook.unmount();
    });

    it('keeps a replacement Session controller through its own first projection admission', async () => {
        const contributor = { pluginId: 'acme.provider', contributionId: 'setup', occurrenceId: 'provider-a',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' } };
        const operation = { point: { pointId: 'providers', protocol: { id: 'providers', version: 1 } },
            contributor, role: 'setup' as const, action: { pluginId: contributor.pluginId, localId: 'configure' } };
        const target: PluginUiTargetedContributionsV1 = {
            target: { pluginId: FACTS.pluginId, occurrenceId: FACTS.occurrenceId,
                sourceCustody: { kind: 'development', registeredRootId: 'browser-root' } },
            points: [{ pointId: operation.point.pointId, protocols: [{
                protocol: operation.point.protocol, contributions: [{ contributor,
                    protocol: operation.point.protocol, operations: [operation], surfaces: [] }],
            }] }],
        };
        const publication = createPluginActionInputSelectionFactsPublication();
        const hook = await renderHook((props: { sessionId: string; admitted: boolean }) => useBoundPluginSurfaceController({ facts: {
            ...FACTS, sessionId: props.sessionId, targetedContributions: target,
            pluginProjectionById: props.admitted ? {} : null,
            actionInputSelectionFactsKey: publication.publish({ targetPluginId: FACTS.pluginId,
                targetedContributions: target, pluginProjectionById: props.admitted ? {} : null }),
        } }), { initialProps: { sessionId: 'session-a', admitted: true } });
        const first = hook.getCurrent();

        const coldReplacement = await hook.rerender({ sessionId: 'session-b', admitted: false });
        expect(coldReplacement).not.toBe(first);
        expect(first.isCurrent()).toBe(false);
        expect(await coldReplacement.hostApi.handleRequest(request('selectActionInput', { operation })))
            .toMatchObject({ code: 'unavailable', diagnostics: ['host_unavailable'] });

        const admittedReplacement = await hook.rerender({ sessionId: 'session-b', admitted: true });
        expect(admittedReplacement).toBe(coldReplacement);
        expect(coldReplacement.isCurrent()).toBe(true);
        expect(await coldReplacement.hostApi.handleRequest(request('selectActionInput', { operation })))
            .toMatchObject({ code: 'stale_surface', diagnostics: ['action_retired'] });
        await hook.unmount();
    });

    it('replaces and retires the controller when its exact Session identity changes', async () => {
        const hook = await renderHook(
            (sessionId: string) => useBoundPluginSurfaceController({
                facts: { ...FACTS, sessionId },
            }),
            { initialProps: 'session-1' },
        );
        const first = hook.getCurrent();

        const second = await hook.rerender('session-2');

        expect(second).not.toBe(first);
        expect(first.isCurrent()).toBe(false);
        expect(second.surfaceContext.sessionId).toBe('session-2');
    });

    it('replaces and retires the controller when its private target authority changes under one Session', async () => {
        const hook = await renderHook(
            (targetAuthorityKey: string) => useBoundPluginSurfaceController({
                facts: {
                    ...FACTS,
                    sessionId: 'session-1',
                    targetAuthorityKey,
                },
            }),
            { initialProps: '["browser","target-a",null]' },
        );
        const first = hook.getCurrent();

        const second = await hook.rerender('["browser","target-b",null]');

        expect(second).not.toBe(first);
        expect(first.isCurrent()).toBe(false);
        // The private key fences the facade only; it must not mutate the
        // controller's public Protocol surface identity into a second target
        // representation.
        expect(second.surfaceContext.sessionId).toBe('session-1');
    });

    it('keeps one controller for equivalent daemon target snapshots and retires it for semantic projection or target-generation replacement', async () => {
        let projectionTraversals = 0;
        const selectedBundleInput = { en: { 'action.title': 'Configure browser' } };
        const objectKeys = vi.spyOn(Object, 'keys');
        const objectDescriptors = vi.spyOn(Object, 'getOwnPropertyDescriptors');
        onTestFinished(() => { objectKeys.mockRestore(); objectDescriptors.mockRestore(); });
        const selectedBundles = projectNativeJsonValueForTransport(selectedBundleInput) as typeof selectedBundleInput;
        const unrelatedBundleInput = { en: Object.fromEntries(
            Array.from({ length: 1024 }, (_, index) => [`unrelated.${index}`, 'Unrelated catalog text '.repeat(8)]),
        ) };
        const unrelatedBundles = projectNativeJsonValueForTransport(unrelatedBundleInput) as typeof unrelatedBundleInput;
        const pluginUiProjection: PluginUiProjectionModel = Object.freeze({
            ...EMPTY_PLUGIN_UI_PROJECTION,
            translationsByPluginId: Object.freeze({
                'acme.browser': { id: 'translations:acme.browser', pluginId: 'acme.browser',
                    contributionKind: 'translations' as const, locales: ['en'], bundles: selectedBundles },
                'acme.unrelated': { id: 'translations:acme.unrelated', pluginId: 'acme.unrelated',
                    contributionKind: 'translations' as const, locales: ['en'], bundles: unrelatedBundles },
            }),
            // Observe real materialization of an immutable public input, not
            // the serializer implementation or an incidental invocation count.
            unknownEntriesById: new Proxy(EMPTY_PLUGIN_UI_PROJECTION.unknownEntriesById, {
                ownKeys(target) {
                    projectionTraversals += 1;
                    return Reflect.ownKeys(target);
                },
            }),
        });
        // One real boundary preparation is necessary; no renderer/selector
        // may rewalk that prepared bundle. Both spies delegate unchanged.
        const selectedTranslationTraversals = () => objectKeys.mock.calls.filter(([value]) => value === selectedBundles).length
            + objectDescriptors.mock.calls.filter(([value]) => value === selectedBundleInput).length;
        const unrelatedTranslationTraversals = () => objectKeys.mock.calls.filter(([value]) => value === unrelatedBundles).length;
        const sourcePublication = createPluginActionInputSelectionFactsPublication();
        const publishFacts = (facts: Readonly<{
            targetedContributions: PluginUiTargetedContributionsV1;
            pluginProjectionById: Readonly<Record<string, PluginProjectionEntry>>;
            pluginUiProjection: PluginUiProjectionModel;
        }>) => ({ ...facts, actionInputSelectionFactsKey: sourcePublication.publish({
            targetPluginId: FACTS.pluginId, targetedContributions: facts.targetedContributions,
            pluginProjectionById: facts.pluginProjectionById,
            translationsByPluginId: facts.pluginUiProjection.translationsByPluginId,
        }) });
        const daemonFactsFor = (input: Readonly<{
            targetGeneration: string;
            actionTitle: string;
            unrelatedTitle: string;
        }>) => {
            const operation = {
                point: { pointId: 'review', protocol: { id: 'review', version: 1 } },
                contributor: {
                    pluginId: FACTS.pluginId,
                    contributionId: 'review',
                    occurrenceId: 'review-contributor-generation-a',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'browser-root' },
                },
                role: 'setup' as const,
                action: { pluginId: FACTS.pluginId, localId: 'configure' },
            };
            const targetedContributions = {
                target: {
                    pluginId: FACTS.pluginId,
                    occurrenceId: input.targetGeneration,
                    sourceCustody: { kind: 'development', registeredRootId: 'browser-root' },
                },
                points: [{
                    pointId: operation.point.pointId,
                    protocols: [{
                        protocol: operation.point.protocol,
                        contributions: [{
                            contributor: operation.contributor,
                            protocol: operation.point.protocol,
                            operations: [operation],
                            surfaces: [],
                        }],
                    }],
                }],
            } satisfies PluginUiTargetedContributionsV1;
            const pluginProjectionById = {
                [FACTS.pluginId]: {
                    pluginId: FACTS.pluginId,
                    immutableGenerationId: input.targetGeneration,
                    title: 'Browser',
                    description: null,
                    version: '1.0.0',
                    enabled: true,
                    generation: 12,
                    generationLabel: '12',
                    status: null,
                    provenance: null,
                    diagnostics: [],
                    actions: [{
                        id: operation.action.localId,
                        occurrenceId: 'review-contributor-generation-a',
                        title: input.actionTitle,
                        description: null,
                        icon: null,
                        scopes: [],
                        surfaces: ['plugin'],
                        placementBindings: [],
                        inputHints: null,
                        slash: null,
                        priority: null,
                        dangerLevel: 'safe',
                        confirmation: null,
                        available: true,
                    }],
                    resources: [],
                    editableSettingsGroups: [],
                },
                'acme.unrelated': {
                    pluginId: 'acme.unrelated',
                    immutableGenerationId: 'unrelated-generation-a',
                    title: input.unrelatedTitle,
                    description: null,
                    version: '1.0.0',
                    enabled: true,
                    generation: 12,
                    generationLabel: '12',
                    status: null,
                    provenance: null,
                    diagnostics: [],
                    actions: [],
                    resources: [],
                    editableSettingsGroups: [],
                },
            } satisfies Readonly<Record<string, PluginProjectionEntry>>;
            return publishFacts({
                targetedContributions: projectNativeJsonValueForTransport(targetedContributions) as typeof targetedContributions,
                pluginProjectionById: projectNativeJsonValueForTransport(pluginProjectionById) as typeof pluginProjectionById,
                pluginUiProjection,
            });
        };
        const initialDaemonFacts = daemonFactsFor({
            targetGeneration: 'browser-generation-a',
            actionTitle: 'Configure browser',
            unrelatedTitle: 'Unrelated initial',
        });
        const hook = await renderHook(
            (daemonFacts: ReturnType<typeof daemonFactsFor>) => useBoundPluginSurfaceController({
                facts: { ...FACTS, ...daemonFacts },
            }),
            { initialProps: initialDaemonFacts },
        );
        const first = hook.getCurrent();
        const firstRetirement = vi.fn();
        first.onRetire(firstRetirement);

        const initialTraversals = projectionTraversals;
        expect(initialTraversals).toBe(0);
        // A mounted selector cannot consume another plugin's translations.
        // Catalog growth must not grow its render-time serialization work.
        expect(unrelatedTranslationTraversals()).toBe(0);
        const selectedTraversals = selectedTranslationTraversals();
        expect(selectedTraversals).toBeLessThanOrEqual(1);
        const unchanged = await hook.rerender(initialDaemonFacts);
        // Settled parent refreshes must not repeatedly walk an unchanged
        // projection, and must preserve its mounted interaction lifetime.
        expect(projectionTraversals).toBe(initialTraversals);
        expect(unchanged).toBe(first);
        expect(first.isCurrent()).toBe(true);
        expect(firstRetirement).not.toHaveBeenCalled();

        for (let index = 0; index < 12; index += 1) {
            const refreshed = await hook.rerender(publishFacts({
                ...initialDaemonFacts,
                pluginUiProjection: { ...pluginUiProjection, generation: index },
            }));
            expect(refreshed).toBe(first);
        }
        // Producer delivery changes retain the same consumed immutable inputs.
        expect(selectedTranslationTraversals()).toBe(selectedTraversals);
        expect(unrelatedTranslationTraversals()).toBe(0);

        for (let index = 0; index < 100; index += 1) {
            const refreshed = await hook.rerender(publishFacts({
                ...initialDaemonFacts,
                pluginProjectionById: {
                    ...initialDaemonFacts.pluginProjectionById,
                    'acme.unrelated': { ...initialDaemonFacts.pluginProjectionById['acme.unrelated'], title: `Unrelated ${index}` },
                },
            }));
            expect(refreshed).toBe(first);
        }
        // A publication for an unrelated contributor does not change this
        // selector's immutable target, Action declarations or text bundles.
        expect(selectedTranslationTraversals()).toBe(selectedTraversals);
        expect(unrelatedTranslationTraversals()).toBe(0);

        const equivalentDaemonFacts = daemonFactsFor({
            targetGeneration: 'browser-generation-a',
            actionTitle: 'Configure browser',
            unrelatedTitle: 'Unrelated initial',
        });
        expect(equivalentDaemonFacts.targetedContributions).not.toBe(initialDaemonFacts.targetedContributions);
        expect(equivalentDaemonFacts.pluginProjectionById).not.toBe(initialDaemonFacts.pluginProjectionById);
        const equivalent = await hook.rerender(equivalentDaemonFacts);

        // Daemon responses reconstruct maps and target snapshots. Object identity
        // is not a currentness fact: the mount, facade, and subscriptions remain.
        expect(equivalent).toBe(first);
        expect(equivalent.hostApi).toBe(first.hostApi);
        expect(first.isCurrent()).toBe(true);
        expect(firstRetirement).not.toHaveBeenCalled();

        const unrelatedDaemonFacts = daemonFactsFor({
            targetGeneration: 'browser-generation-a',
            actionTitle: 'Configure browser',
            unrelatedTitle: 'Unrelated revised',
        });
        const unrelatedProjectionRefresh = await hook.rerender(unrelatedDaemonFacts);
        // The target snapshot cannot select this plugin, so its independent
        // projection update must not retire the mount or its subscriptions.
        expect(unrelatedProjectionRefresh).toBe(first);
        expect(first.isCurrent()).toBe(true);
        expect(firstRetirement).not.toHaveBeenCalled();

        const projectionReplacementFacts = publishFacts({
            ...unrelatedDaemonFacts,
            pluginProjectionById: daemonFactsFor({
                targetGeneration: 'browser-generation-a',
                actionTitle: 'Configure revised browser',
                unrelatedTitle: 'Unrelated revised',
            }).pluginProjectionById,
        });
        const projectionReplacement = await hook.rerender(projectionReplacementFacts);
        expect(projectionReplacement).not.toBe(first);
        expect(first.isCurrent()).toBe(false);
        expect(firstRetirement).toHaveBeenCalledTimes(1);

        const targetReplacementFacts = publishFacts({
            ...projectionReplacementFacts,
            targetedContributions: daemonFactsFor({
                targetGeneration: 'browser-generation-b',
                actionTitle: 'Configure revised browser',
                unrelatedTitle: 'Unrelated revised',
            }).targetedContributions,
        });
        const targetReplacement = await hook.rerender(targetReplacementFacts);
        expect(targetReplacement).not.toBe(projectionReplacement);
        expect(projectionReplacement.isCurrent()).toBe(false);
        expect(targetReplacement.isCurrent()).toBe(true);

        const uiProjectionReplacement = await hook.rerender(publishFacts({
            ...targetReplacementFacts,
            pluginUiProjection: Object.freeze({
                ...pluginUiProjection,
                unknownEntriesById: Object.freeze({ 'future-entry': Object.freeze({ title: 'New projection fact' }) }),
            }),
        }));
        // Unknown future entries are not Action-input presentation facts and
        // must not retire the surface. Its consumed translation bundle is.
        expect(uiProjectionReplacement).toBe(targetReplacement);
        expect(targetReplacement.isCurrent()).toBe(true);
        expect(uiProjectionReplacement.isCurrent()).toBe(true);
        const translatedFacts = publishFacts({
            ...targetReplacementFacts,
            pluginUiProjection: { ...pluginUiProjection, translationsByPluginId: {
                'acme.browser': { id: 'translations:acme.browser', pluginId: 'acme.browser',
                    contributionKind: 'translations', locales: ['en'], bundles: { en: { 'action.title': 'Configure revised browser' } } },
            } },
        });
        const translatedProjection = await hook.rerender(translatedFacts);
        expect(translatedProjection).not.toBe(targetReplacement);
        expect(targetReplacement.isCurrent()).toBe(false);
        const selectedPlugin = translatedFacts.pluginProjectionById[FACTS.pluginId]!;
        const changedHints = await hook.rerender(publishFacts({ ...translatedFacts, pluginProjectionById: {
            ...translatedFacts.pluginProjectionById,
            [FACTS.pluginId]: { ...selectedPlugin, actions: selectedPlugin.actions.map(action => ({ ...action,
                inputHints: { fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }] },
            })) },
        } }));
        expect(changedHints).not.toBe(translatedProjection);
        expect(translatedProjection.isCurrent()).toBe(false);
        expect(changedHints.isCurrent()).toBe(true);
        await hook.unmount();
    });

    it('retires a no-operation controller when caller custody changes under the same origin and occurrence', async () => {
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'caller-root-a' };
        const targetedContributions = { target: { pluginId: FACTS.pluginId, occurrenceId: FACTS.occurrenceId,
            sourceCustody }, points: [] };
        const source = { ...FACTS, targetedContributions, targetSourceCustody: sourceCustody,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publishEmpty({
                hasPluginProjection: true, hasTargetedContributions: true,
            }) };
        const hook = await renderHook((facts: typeof source) => useBoundPluginSurfaceController({ facts }), { initialProps: source });
        const initial = hook.getCurrent();
        const unchanged = await hook.rerender({ ...source });
        expect(unchanged).toBe(initial);
        const replacementCustody = { kind: 'development' as const, registeredRootId: 'caller-root-b' };
        const changed = await hook.rerender({ ...source, targetSourceCustody: replacementCustody,
            targetedContributions: { ...targetedContributions, target: { ...targetedContributions.target, sourceCustody: replacementCustody } } });
        expect(changed).not.toBe(initial);
        expect(initial.isCurrent()).toBe(false);
        expect(changed.isCurrent()).toBe(true);
        expect(changed.surfaceContext).toEqual(initial.surfaceContext);
        await hook.unmount();
    });

    it('keeps the physical caller while replacing only the targeted Resource view for changed launch input', async () => {
        const hook = await renderHook(
            (launchInput: PluginUiJsonValueV1) => {
                const facts = {
                    ...FACTS,
                    resourceContext: createTargetedSurfaceResourceContext(launchInput),
                };
                return useBoundPluginSurfaceController({ facts });
            },
            { initialProps: { reviewId: 'review-a' } },
        );
        const first = hook.getCurrent();
        const firstStore = first.resourceStore;

        const same = await hook.rerender({ reviewId: 'review-a' });

        // A parent refresh must not replace the existing Resource watch just
        // because it reconstructed equivalent JSON input.
        expect(same).toBe(first);
        expect(same.resourceStore).toBe(firstStore);

        const replacement = await hook.rerender({ reviewId: 'review-b' });

        expect(replacement).toBe(first);
        expect(replacement.resourceStore).not.toBe(firstStore);
        expect(first.isCurrent()).toBe(true);
        await hook.unmount();
    });

    it('forwards the exact host-stamped targeted Resource context through a mounted snapshot read', async () => {
        const requests: unknown[] = [];
        const context = createTargetedSurfaceResourceContext({ reviewId: 'review-a' });
        const read: PluginSurfaceResourceReadTransport = async (machineId, options) => {
            requests.push({ machineId, ...options });
            return {
                supported: true,
                result: {
                    ok: true,
                    resource: options.resource,
                    kind: 'asset',
                    contentType: 'text/plain',
                    digest: `sha256:${'a'.repeat(64)}`,
                    bytesBase64: 'b2s=',
                },
            };
        };
        const facts = { ...FACTS, resourceContext: context };
        const controller = createBoundPluginSurfaceController({
            facts,
            binding: { readResource: read },
        });

        await expect(controller.hostApi.handleRequest(request('readResource', {
            resource: 'review-summary',
        }))).resolves.toMatchObject({ contentType: 'text/plain' });
        expect(requests).toEqual([expect.objectContaining({
            machineId: 'machine_1',
            callerPluginId: FACTS.pluginId,
            expectedCallerOccurrenceId: FACTS.occurrenceId,
            resource: { pluginId: FACTS.pluginId, localId: 'review-summary' },
            context,
        })]);
        controller.dispose();
    });

    it('refreshes repeated legacy contextual protocol reads while retaining the existing Resource entry', async () => {
        const initialBytes = 'e30=';
        const refreshedBytes = 'eyJyZXZpc2lvbiI6Mn0=';
        const read = vi.fn<PluginSurfaceResourceReadTransport>(async (_machineId, options) => ({ supported: true,
            result: { ok: true, resource: options.resource, kind: 'asset', contentType: 'application/json',
                digest: `sha256:${'a'.repeat(64)}`, bytesBase64: initialBytes } }));
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS,
            resourceContext: createTargetedSurfaceResourceContext({ reviewId: 'review-a' }),
        }, binding: { readResource: read } });
        const entry = controller.resourceStore!.getEntry('review-summary');
        const release = entry.subscribe(() => {}, false);
        try {
            await vi.waitFor(() => expect(entry.getSnapshot().value).toBeDefined());
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: 'review-summary' })))
                .resolves.toMatchObject({ bytesBase64: initialBytes });
            read.mockClear();
            read.mockImplementation(async (_machineId, options) => ({ supported: true,
                result: { ok: true, resource: options.resource, kind: 'asset', contentType: 'application/json',
                    digest: `sha256:${'b'.repeat(64)}`, bytesBase64: refreshedBytes } }));
            await expect(controller.hostApi.handleRequest(request('readResource', { resource: 'review-summary' })))
                .resolves.toMatchObject({ bytesBase64: refreshedBytes });
            expect(read).toHaveBeenCalledTimes(1);
            expect(controller.resourceStore!.getEntry('review-summary')).toBe(entry);
            expect(new TextDecoder().decode(entry.getSnapshot().value!.bytes)).toBe('{"revision":2}');
        } finally { release(); controller.dispose(); }
    });

    it('fences a targeted Resource read that settles after same-mount launch input replacement', async () => {
        let settle: ((value: unknown) => void) | undefined;
        const read = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
        const hook = await renderHook(
            (launchInput: PluginUiJsonValueV1) => {
                const facts = {
                    ...FACTS,
                    resourceContext: createTargetedSurfaceResourceContext(launchInput),
                };
                return useBoundPluginSurfaceController({
                    facts,
                    binding: { readResource: read as never },
                });
            },
            { initialProps: { reviewId: 'review-a' } },
        );
        const original = hook.getCurrent();
        const pending = original.hostApi.handleRequest(request('readResource', {
            resource: 'review-summary',
        }));
        expect(read).toHaveBeenCalledTimes(1);

        await hook.rerender({ reviewId: 'review-b' });
        expect(hook.getCurrent()).toBe(original);
        expect(original.isCurrent()).toBe(true);
        settle!({
            supported: true,
            result: {
                ok: true,
                contentType: 'text/plain',
                digest: `sha256:${'b'.repeat(64)}`,
                bytesBase64: 'b2s=',
            },
        });

        await expect(pending).resolves.toEqual({
            code: 'plugin_surface_retired',
            diagnostics: [],
            message: 'plugin_surface_retired',
        });
        await hook.unmount();
    });

    it('aborts an in-flight unscoped contextual Resource read when input changes without retiring its controller', async () => {
        let resourceSignal: AbortSignal | undefined;
        const read: PluginSurfaceResourceReadTransport = async (_machineId, options) => {
            resourceSignal = options.signal;
            return await new Promise((resolve) => {
                options.signal?.addEventListener('abort', () => {
                    resolve({ supported: false, reason: 'aborted' });
                }, { once: true });
            });
        };
        const hook = await renderHook(
            (launchInput: PluginUiJsonValueV1) => {
                const facts = {
                    ...FACTS,
                    resourceContext: createTargetedSurfaceResourceContext(launchInput),
                };
                return useBoundPluginSurfaceController({
                    facts,
                    binding: { readResource: read },
                });
            },
            { initialProps: { reviewId: 'review-a' } },
        );
        const original = hook.getCurrent();
        const pending = original.hostApi.handleRequest(request('readResource', {
            resource: 'review-summary',
        }));
        await vi.waitFor(() => { expect(resourceSignal).toBeDefined(); });

        await hook.rerender({ reviewId: 'review-b' });

        expect(hook.getCurrent()).toBe(original);
        expect(original.isCurrent()).toBe(true);
        expect(resourceSignal?.aborted).toBe(true);
        await expect(pending).resolves.toEqual({
            code: 'plugin_surface_retired',
            diagnostics: [],
            message: 'plugin_surface_retired',
        });
        await hook.unmount();
    });

    it('composes caller cancellation into an otherwise-current targeted Resource read', async () => {
        let resourceSignal: AbortSignal | undefined;
        const read: PluginSurfaceResourceReadTransport = async (_machineId, options) => {
            resourceSignal = options.signal;
            return await new Promise((resolve) => {
                options.signal?.addEventListener('abort', () => {
                    resolve({ supported: false, reason: 'aborted' });
                }, { once: true });
            });
        };
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                resourceContext: createTargetedSurfaceResourceContext({ reviewId: 'review-a' }),
            },
            binding: { readResource: read },
        });
        const caller = new AbortController();
        const pending = controller.hostApi.handleRequest(
            request('readResource', { resource: 'review-summary' }),
            { signal: caller.signal },
        );
        await vi.waitFor(() => { expect(resourceSignal).toBeDefined(); });
        expect(controller.isCurrent()).toBe(true);

        caller.abort();

        expect(resourceSignal?.aborted).toBe(true);
        await expect(pending).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_resource_aborted'],
        });
        expect(controller.isCurrent()).toBe(true);
        controller.dispose();
    });

    it.each([false, true])('host-stamps the currently admitted exact machine for detached execution.run Actions (initially ready: %s)', async initiallyReady => {
        let daemonReady = initiallyReady;
        const executeHostAction = vi.fn(async () => ({ ok: true as const, result: { runId: 'run_1' } }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, isDaemonInteractionEnabled: () => daemonReady },
            binding: { executeHostAction },
        });

        daemonReady = true;
        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'execution.run.start',
            input: {
                sessionId: null,
                intent: 'delegate',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                permissionMode: 'read_only',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
            },
        }))).resolves.toEqual({ runId: 'run_1' });

        expect(executeHostAction).toHaveBeenCalledWith(
            'execution.run.start',
            expect.objectContaining({ sessionId: null }),
            expect.objectContaining({
                serverId: 'server-1',
                executionRunTargetMachineId: 'machine_1',
                surface: 'plugin',
                actionCaller: {
                    kind: 'plugin',
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                    materialization: FACTS.executionOrigin.materializationRef,
                },
            }),
        );
        daemonReady = false;
        await controller.dispatchAction('session.board.get', {});
        expect(executeHostAction).toHaveBeenLastCalledWith('session.board.get', {},
            expect.not.objectContaining({ executionRunTargetMachineId: 'machine_1' }));
        controller.dispose();
    });

    it('preserves exact source custody in mounted host Action provenance', async () => {
        const sourceCustody = { kind: 'development' as const, registeredRootId: 'source-root' };
        const executeHostAction = vi.fn(async () => ({ ok: true as const, result: { items: [] } }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, sessionId: 'session-mounted', executionOrigin: { serverIdentityId: 'server-1', sourceRef: {
                machineId: 'machine_1', pluginId: FACTS.pluginId, sourceCustody,
            } } },
            binding: { executeHostAction },
        });
        await expect(controller.dispatchAction('session.board.get', {})).resolves.toEqual({ items: [] });
        expect(executeHostAction).toHaveBeenCalledWith('session.board.get', {}, expect.objectContaining({
            actionCaller: { kind: 'plugin', pluginId: FACTS.pluginId, contributionLocalId: FACTS.contributionId,
                occurrenceId: FACTS.occurrenceId, sourceCustody },
        }));
        controller.dispose();
    });

    it('dispatches an originless bundled self-check by its exact mounted occurrence', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { ok: true } },
        }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, executionOrigin: null },
            binding: { executeContributedAction: executeContributedAction as never },
        });

        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: { pluginId: FACTS.pluginId, localId: 'self-check' },
            input: {},
        }))).resolves.toEqual({ ok: true });

        expect(executeContributedAction).toHaveBeenCalledWith('machine_1', {
            serverId: 'server-1',
            accountLifetime: CURRENT_ACCOUNT_LIFETIME,
            expectedContributorOccurrenceId: 'daemon-action-occurrence-a',
            qualifiedActionId: `${FACTS.pluginId}/self-check`,
            requestId: 'req:executeAction',
            signal: expect.any(AbortSignal),
            isCurrent: expect.any(Function),
            input: {},
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: {
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                },
            },
        });
    });

    it('host-stamps the mounted exact Session for contextual Board Actions', async () => {
        const executeHostAction = vi.fn(async () => ({ ok: true as const, result: { items: [] } }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, sessionId: 'session-mounted' },
            binding: { executeHostAction },
        });

        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'session.board.get',
            input: {},
        }))).resolves.toEqual({ items: [] });

        expect(executeHostAction).toHaveBeenCalledWith(
            'session.board.get',
            {},
            expect.objectContaining({
                serverId: 'server-1',
                defaultSessionId: 'session-mounted',
                surface: 'plugin',
                actionCaller: {
                    kind: 'plugin',
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                    materialization: FACTS.executionOrigin.materializationRef,
                },
            }),
        );
    });

    it('keeps the exact mounted caller for a local host Action when daemon transport is unavailable', async () => {
        const executeHostAction = vi.fn(async () => ({ ok: true as const, result: { reloaded: true } }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: false },
            binding: { executeHostAction },
        });

        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'plugins.reload',
            input: {},
        }))).resolves.toEqual({ reloaded: true });

        expect(executeHostAction).toHaveBeenCalledWith('plugins.reload', {}, {
            signal: expect.any(AbortSignal),
            actionRequestId: 'req:executeAction',
            externalActionTarget: { kind: 'machine', machineId: FACTS.machineId },
            serverId: 'server-1',
            surface: 'plugin',
            authority: 'account_automation',
            actionCaller: {
                kind: 'plugin',
                pluginId: FACTS.pluginId,
                contributionLocalId: FACTS.contributionId,
                occurrenceId: FACTS.occurrenceId,
                materialization: FACTS.executionOrigin.materializationRef,
            },
        });
    });

    it('refuses a mounted Action when its origin no longer matches the mounted plugin', async () => {
        const executeHostAction = vi.fn(async () => ({ ok: true as const, result: { shouldNotRun: true } }));
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                executionOrigin: {
                    ...FACTS.executionOrigin,
                    materializationRef: {
                        ...FACTS.executionOrigin.materializationRef,
                        pluginId: 'acme.replaced',
                    },
                },
            },
            binding: { executeHostAction },
        });

        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'plugins.reload',
            input: {},
        }))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_mounted_caller_unavailable'],
        });
        expect(executeHostAction).not.toHaveBeenCalled();
    });

    it('fences an in-flight daemon read behind the mount lifetime it owns', async () => {
        let settle: ((value: unknown) => void) | undefined;
        const read = vi.fn(() => new Promise((resolve) => {
            settle = resolve;
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { readResource: read as never },
        });

        const pending = controller.hostApi.handleRequest(request('readResource', { resource: 'index' }));
        expect(read).toHaveBeenCalledTimes(1);

        // The surface retires while the daemon is still reading. The bytes it
        // eventually returns must not be disclosed to a mount that no longer
        // exists — a controller that installed the handlers without its own
        // lifetime would resolve them.
        controller.dispose();
        settle!({
            supported: true,
            result: {
                ok: true,
                contentType: 'application/json',
                digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
                bytesBase64: 'e30=',
            },
        });

        await expect(pending).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_retired'],
        });
    });

    it('installs openSurface only where the placement owns a destination selector', () => {
        const withoutDestination = createBoundPluginSurfaceController({ facts: FACTS });
        expect(withoutDestination.installedMethods).not.toContain('openSurface');

        const withDestination = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { openSurface: () => ({ ok: true }) },
        });
        expect(withDestination.installedMethods).toContain('openSurface');
    });

    it('installs the closed Session draft selector for every exact daemon mount while retaining target scope for contributed selection', () => {
        const pluginProjectionById = {
            'acme.provider': {
                pluginId: 'acme.provider',
                title: 'Provider',
                description: null,
                version: '1.0.0',
                enabled: true,
                generation: 12,
                generationLabel: '12',
                status: null,
                provenance: null,
                diagnostics: [],
                actions: [{
                    id: 'connection/prepare-v1',
                    occurrenceId: 'provider-generation-a',
                    title: 'Prepare',
                    description: null,
                    icon: null,
                    scopes: ['settings'],
                    surfaces: ['plugin'],
                    placementBindings: [],
                    inputSchema: null,
                    inputHints: null,
                    slash: null,
                    priority: null,
                    dangerLevel: 'safe',
                    confirmation: null,
                    available: true,
                }],
                resources: [],
                editableSettingsGroups: [],
            },
        } as const;
        const targetedContributions: PluginUiTargetedContributionsV1 = {
            target: {
                pluginId: FACTS.pluginId,
                occurrenceId: 'browser-generation-a',
                sourceCustody: { kind: 'development', registeredRootId: 'browser-root' },
            },
            points: [{
                pointId: 'connection',
                protocols: [{
                    protocol: { id: 'provider', version: 1 },
                    contributions: [{
                        contributor: {
                            pluginId: 'acme.provider',
                            contributionId: 'provider',
                            occurrenceId: 'provider-generation-a',
                            sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
                        },
                        protocol: { id: 'provider', version: 1 },
                        operations: [{
                            point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
                            contributor: {
                                pluginId: 'acme.provider',
                                contributionId: 'provider',
                                occurrenceId: 'provider-generation-a',
                                sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
                            },
                            role: 'setup',
                            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
                        }],
                        surfaces: [],
                    }],
                }],
            }],
        };

        const withoutSnapshot = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                pluginProjectionById,
            },
        });
        expect(withoutSnapshot.installedMethods).toContain('selectActionInput');

        const withMountedSnapshot = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                pluginProjectionById,
                targetedContributions,
            },
        });
        expect(withMountedSnapshot.installedMethods).toContain('selectActionInput');

        const wrongTarget = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                pluginProjectionById,
                targetedContributions: {
                    ...targetedContributions,
                    target: { ...targetedContributions.target, pluginId: 'acme.other-target' },
                },
            },
        });
        expect(wrongTarget.installedMethods).toContain('selectActionInput');
    });

    it.each(['ready', 'late', 'refresh'] as const)('keeps the mounted Channels caller binding while its %s provider form consumes only host-resolved Connected Account options', async (delivery) => {
        const account = {
            service: { pluginId: 'happier.channel.discord', localId: 'discord-bot' },
            accountId: 'account-discord-a',
        } as const;
        const operation = {
            point: { pointId: 'providers', protocol: { id: 'happier.channels/providers', version: 1 } },
            contributor: {
                pluginId: 'happier.channel.discord',
                contributionId: 'discord-provider',
                occurrenceId: 'discord-generation-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'discord-root' },
            },
            role: 'setup',
            action: { pluginId: 'happier.channel.discord', localId: 'channels/setup-v1' },
        } as const;
        const channelsFacts = {
            ...FACTS,
            pluginId: 'happier.channels',
            contributionId: 'settings',
            surfaceId: 'surfacePlacement:happier.channels:settings',
            executionOrigin: {
                ...FACTS.executionOrigin,
                materializationRef: {
                    ...FACTS.executionOrigin.materializationRef,
                    materializationId: 'channels-materialization-a',
                    pluginId: 'happier.channels',
                },
            },
        } as const;
        const pluginProjectionById: Readonly<Record<string, PluginProjectionEntry>> = {
            'happier.channel.discord': {
                pluginId: 'happier.channel.discord',
                immutableGenerationId: 'discord-generation-a',
                title: 'Discord Channels',
                description: null,
                version: '1.0.0',
                enabled: true,
                generation: 12,
                generationLabel: '12',
                status: null,
                provenance: null,
                diagnostics: [],
                actions: [{
                    id: 'channels/setup-v1',
                    occurrenceId: 'discord-generation-a',
                    title: 'Set up Discord Channels',
                    description: null,
                    icon: null,
                    scopes: ['settings'],
                    surfaces: ['plugin'],
                    placementBindings: [],
                    inputHints: {
                        fields: [{
                            path: 'credentialRef',
                            title: 'Discord bot account',
                            widget: 'select',
                            connectedAccountOptions: true,
                            required: true,
                        }],
                    },
                    slash: null,
                    priority: null,
                    dangerLevel: 'safe',
                    confirmation: null,
                    available: true,
                }],
                resources: [],
                editableSettingsGroups: [],
            },
        };
        const targetedContributions: PluginUiTargetedContributionsV1 = {
            target: {
                pluginId: channelsFacts.pluginId,
                occurrenceId: 'channels-generation-a',
                sourceCustody: { kind: 'development', registeredRootId: 'channels-root' },
            },
            points: [{
                pointId: operation.point.pointId,
                protocols: [{
                    protocol: operation.point.protocol,
                    contributions: [{
                        contributor: operation.contributor,
                        protocol: operation.point.protocol,
                        operations: [operation],
                        surfaces: [],
                    }],
                }],
            }],
        };
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { prepared: true } },
        }));
        const optionsTransport = await import('@/sync/ops/machineContributionRegistryProjection');
        // The daemon owns exact Action schemas; selection and validation remain real.
        const readSchemas = vi.spyOn(optionsTransport, 'machinePluginActionSchemasRead').mockResolvedValue({
            supported: true,
            result: DaemonPluginActionSchemasReadResponseSchema.parse({
                ok: true,
                inputSchema: {
                    type: 'object', additionalProperties: false, required: ['credentialRef'],
                    properties: {
                        label: { type: 'string' },
                        credentialRef: {
                            type: 'object', additionalProperties: false, required: ['service', 'accountId'],
                            properties: {
                                service: {
                                    type: 'object', additionalProperties: false, required: ['pluginId', 'localId'],
                                    properties: { pluginId: { type: 'string' }, localId: { type: 'string' } },
                                },
                                accountId: { type: 'string' },
                            },
                        },
                    },
                },
            }),
        });
        const resolveOptions = vi.spyOn(
            optionsTransport,
            'machinePluginActionFormConnectedAccountOptionsResolve',
        ).mockResolvedValue({
            supported: true,
            result: {
                ok: true,
                options: [{ value: account, label: 'Discord bot' }],
            },
        });
        const { Modal } = await import('@/modal');
        type PresentedForm = Readonly<{
            replaceInput(input: Readonly<Record<string, unknown>>): void;
            submit(): Promise<unknown>;
            getInput(): Readonly<Record<string, unknown>>;
        }>;
        let form: PresentedForm | undefined;
        const show = vi.spyOn(Modal, 'show').mockImplementation((config) => {
            form = (config as unknown as Readonly<{ props: Readonly<{ form: PresentedForm }> }>).props.form;
            return 'channels-provider-setup-form';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            let currentSelection: Partial<BoundPluginSurfaceFacts> = delivery === 'late'
                ? { pluginProjectionById: null, targetedContributions: null, machineId: null,
                    executionOrigin: null, daemonOccurrenceId: null }
                : { pluginProjectionById, targetedContributions };
            let machineReady = delivery !== 'late';
            const binding = { executeContributedAction: executeContributedAction as never };
            const publication = createPluginActionInputSelectionFactsPublication();
            const refreshInput = { pluginProjectionById, targetedContributions };
            const mounted = delivery === 'refresh' ? await renderHook(
                (snapshot: typeof refreshInput) => useBoundPluginSurfaceController({
                    facts: {
                        ...channelsFacts, ...snapshot, machineDisplayName: 'Development Mac',
                        actionInputSelectionFactsKey: publication.publish({
                            ...snapshot, targetPluginId: channelsFacts.pluginId,
                        }),
                    },
                    binding,
                }),
                { initialProps: refreshInput },
            ) : null;
            if (mounted) onTestFinished(() => mounted.unmount());
            const controller = mounted?.getCurrent() ?? createBoundPluginSurfaceController({
                facts: {
                    ...channelsFacts,
                    machineDisplayName: 'Development Mac',
                    readActionInputFacts: () => currentSelection,
                    isDaemonInteractionEnabled: () => machineReady,
                },
                binding,
            });
            const channelsRequest = (method: string, payload?: unknown) => ({
                version: 1 as const,
                requestId: `channels:${method}`,
                surface: {
                    pluginId: channelsFacts.pluginId,
                    contributionId: channelsFacts.contributionId,
                    surfaceId: channelsFacts.surfaceId,
                    placement: channelsFacts.placement,
                    platform: channelsFacts.platform,
                    channel: channelsFacts.channel,
                    resourceScope: [],
                    diagnostics: [],
                },
                method,
                ...(payload === undefined ? {} : { payload }),
            }) as never;

            if (delivery === 'late') {
                expect(show).not.toHaveBeenCalled();
                currentSelection = { ...channelsFacts, pluginProjectionById, targetedContributions };
                machineReady = true;
                controller.updateMountedBindings?.({});
            }
            const selecting = controller.hostApi.handleRequest(channelsRequest('selectActionInput', { operation }));
            await vi.waitFor(() => expect(form).toBeDefined());
            form!.replaceInput({ credentialRef: account });
            if (mounted) {
                form!.replaceInput({ credentialRef: account, label: 'My draft channel' });
                const candidate = pluginProjectionById[operation.action.pluginId]!;
                await mounted.rerender({
                    targetedContributions,
                    pluginProjectionById: {
                        [candidate.pluginId]: { ...candidate, generation: 13, generationLabel: '13' },
                    },
                });
                expect(hide).not.toHaveBeenCalled();
                expect(form!.getInput()).toEqual({ credentialRef: account, label: 'My draft channel' });

                const replacementOccurrence = 'discord-generation-b';
                const replacementContributor = { ...operation.contributor, occurrenceId: replacementOccurrence };
                await mounted.rerender({
                    targetedContributions: {
                        ...targetedContributions,
                        points: [{ pointId: operation.point.pointId, protocols: [{
                            protocol: operation.point.protocol,
                            contributions: [{
                                contributor: replacementContributor,
                                protocol: operation.point.protocol,
                                operations: [{ ...operation, contributor: replacementContributor }],
                                surfaces: [],
                            }],
                        }] }],
                    },
                    pluginProjectionById: {
                        [candidate.pluginId]: {
                            ...candidate, generation: 14, generationLabel: '14', immutableGenerationId: replacementOccurrence,
                            actions: candidate.actions.map(action => ({ ...action, occurrenceId: replacementOccurrence })),
                        },
                    },
                });
                expect(hide).toHaveBeenCalledWith('channels-provider-setup-form');
                expect(await selecting).toMatchObject({ code: 'stale_surface' });
                return;
            }
            await form!.submit();

            const selection = PluginUiSelectActionInputResultV1Schema.parse(await selecting);
            if (selection.kind !== 'submitted') {
                throw new Error('Expected a submitted provider selection.');
            }
            expect(selection).toEqual({
                kind: 'submitted',
                action: operation.action,
                input: {},
                selection: {
                    target: {
                        pluginId: targetedContributions.target.pluginId,
                        sourceCustody: targetedContributions.target.sourceCustody,
                    },
                    point: operation.point,
                    contributor: {
                        pluginId: operation.contributor.pluginId,
                        contributionId: operation.contributor.contributionId,
                        sourceCustody: operation.contributor.sourceCustody,
                    },
                },
                connectedAccount: { kind: 'selected', ref: account, fieldPath: 'credentialRef' },
                presentation: {
                    connectedAccountLabel: 'Discord bot',
                    machineDisplayName: 'Development Mac',
                },
            });
            expect(resolveOptions).toHaveBeenCalledWith('machine_1', expect.objectContaining({
                serverId: 'server-1',
                expectedOccurrenceId: 'discord-generation-a',
                qualifiedActionId: 'happier.channel.discord/channels/setup-v1',
                fieldPath: 'credentialRef',
            }));
            expect(form!.getInput()).toEqual({});

            await expect(controller.hostApi.handleRequest(channelsRequest('executeAction', {
                action: 'connection/prepare-v1',
                input: {
                    providerSelection: selection.selection,
                    providerSetupInput: selection.input,
                    credentialRef: account,
                },
            }), { targetedOperation: operation, selectedActionInput: selection })).resolves.toEqual({ prepared: true });
            expect(executeContributedAction).toHaveBeenCalledWith('machine_1', {
                serverId: 'server-1',
                accountLifetime: CURRENT_ACCOUNT_LIFETIME,
                expectedContributorOccurrenceId: 'daemon-action-occurrence-a',
                qualifiedActionId: 'happier.channels/connection/prepare-v1',
                requestId: 'channels:executeAction',
                selectedActionInputCarrier: { operation, result: selection },
                signal: expect.any(AbortSignal),
                isCurrent: expect.any(Function),
                input: {
                    providerSelection: selection.selection,
                    providerSetupInput: selection.input,
                    credentialRef: account,
                },
                executionSurface: 'ui',
                invocation: {
                    kind: 'mountedPluginSurface',
                    mountedBinding: {
                        pluginId: channelsFacts.pluginId,
                        contributionLocalId: 'settings',
                        occurrenceId: channelsFacts.occurrenceId,
                        materializationRef: channelsFacts.executionOrigin.materializationRef,
                    },
                },
            });
        } finally {
            hide.mockRestore();
            show.mockRestore();
            resolveOptions.mockRestore();
            readSchemas.mockRestore();
        }
    });

    it('withholds the targeted provider form when the admitted operation names a client Action whose registration has not committed', async () => {
        const operation = {
            point: { pointId: 'providers', protocol: { id: 'happier.channels/providers', version: 1 } },
            contributor: {
                pluginId: 'happier.channel.discord',
                contributionId: 'discord-provider',
                occurrenceId: 'discord-generation-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'discord-root' },
            },
            role: 'setup',
            action: { pluginId: 'happier.channel.discord', localId: 'channels/setup-v1' },
        } as const;
        const channelsFacts = {
            ...FACTS,
            pluginId: 'happier.channels',
            contributionId: 'settings',
            surfaceId: 'surfacePlacement:happier.channels:settings',
            resolveContributedAction: resolveClientTargetAction,
            executionOrigin: {
                ...FACTS.executionOrigin,
                materializationRef: {
                    ...FACTS.executionOrigin.materializationRef,
                    materializationId: 'channels-materialization-a',
                    pluginId: 'happier.channels',
                },
            },
        } as const;
        const pluginProjectionById: Readonly<Record<string, PluginProjectionEntry>> = {
            'happier.channel.discord': {
                pluginId: 'happier.channel.discord',
                immutableGenerationId: 'discord-generation-a',
                title: 'Discord Channels',
                description: null,
                version: '1.0.0',
                enabled: true,
                generation: 12,
                generationLabel: '12',
                status: null,
                provenance: null,
                diagnostics: [],
                actions: [{
                    id: 'channels/setup-v1',
                    occurrenceId: 'discord-generation-a',
                    title: 'Set up Discord Channels',
                    description: null,
                    icon: null,
                    scopes: ['settings'],
                    surfaces: ['plugin'],
                    placementBindings: [],
                    inputHints: {
                        fields: [{
                            path: 'workspace',
                            title: 'Workspace',
                            widget: 'text',
                            required: true,
                        }],
                    },
                    slash: null,
                    priority: null,
                    dangerLevel: 'safe',
                    confirmation: null,
                    available: true,
                }],
                resources: [],
                editableSettingsGroups: [],
            },
        };
        const targetedContributions: PluginUiTargetedContributionsV1 = {
            target: {
                pluginId: channelsFacts.pluginId,
                occurrenceId: 'channels-generation-a',
                sourceCustody: { kind: 'development', registeredRootId: 'channels-root' },
            },
            points: [{
                pointId: operation.point.pointId,
                protocols: [{
                    protocol: operation.point.protocol,
                    contributions: [{
                        contributor: operation.contributor,
                        protocol: operation.point.protocol,
                        operations: [operation],
                        surfaces: [],
                    }],
                }],
            }],
        };
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'unexpected-form');
        try {
            const controller = createBoundPluginSurfaceController({
                facts: {
                    ...channelsFacts,
                    pluginProjectionById,
                    targetedContributions,
                },
            });

            await expect(controller.hostApi.handleRequest({
                version: 1 as const,
                requestId: 'channels:selectActionInput',
                surface: {
                    pluginId: channelsFacts.pluginId,
                    contributionId: channelsFacts.contributionId,
                    surfaceId: channelsFacts.surfaceId,
                    placement: channelsFacts.placement,
                    platform: channelsFacts.platform,
                    channel: channelsFacts.channel,
                    resourceScope: [],
                    diagnostics: [],
                },
                method: 'selectActionInput',
                payload: { operation },
            } as never)).resolves.toEqual({
                code: 'stale_surface',
                diagnostics: ['action_retired'],
            });
            expect(show).not.toHaveBeenCalled();
        } finally {
            show.mockRestore();
        }
    });

    it('preserves structural Action admission without dispatching from a retained inactive projection', async () => {
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, interactionEnabled: false, daemonInteractionEnabled: false },
        });

        expect(controller.admissionMethods).toContain('executeAction');
        expect(controller.installedMethods).not.toContain('executeAction');
        await expect(Promise.resolve(controller.hostApi.handleRequest(request('executeAction', {
            action: 'save',
            input: {},
        })))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['host_api_method_unavailable:executeAction'],
        });
        controller.dispose();
        expect(controller.admissionMethods).toEqual([]);
    });

    it('keeps placement-local openSurface available when daemon interaction is inactive', async () => {
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, interactionEnabled: false, daemonInteractionEnabled: false },
            binding: { openSurface },
        });

        // Navigation is owned by the selected destination/pane, not the daemon
        // Action/Resource transport. A disconnected Account must therefore not
        // make an already-admitted local page destination unreachable.
        expect(controller.installedMethods).toContain('openSurface');
        expect(controller.interactive).toBe(true);
        await expect(controller.hostApi.handleRequest(request('openSurface', {
            destination: { pluginId: 'acme.browser', localId: 'settings' },
        }))).resolves.toBeNull();
        expect(openSurface).toHaveBeenCalledWith({
            destination: { pluginId: 'acme.browser', localId: 'settings' },
        });
        expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'save',
            input: {},
        }))).toEqual({
            code: 'unavailable',
            diagnostics: ['host_api_method_unavailable:executeAction'],
        });

        await expect(controller.applyComposer(
            { kind: 'session', sessionId: 'session-offline' },
            { expectedRevision: 0, operations: [{ kind: 'text.clear' }] },
        )).resolves.toEqual({
            code: 'unsupported_method',
            diagnostics: ['host_api_method_not_installed:applyComposer'],
        });
    });

    it('does not infer a Run-on choice request from the absence of a bound Machine', async () => {
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, machineId: null, daemonInteractionEnabled: false },
        });
        try {
            expect(await controller.hostApi.handleRequest(request('readResource', {
                resource: { pluginId: FACTS.pluginId, localId: 'latest' },
            }))).toMatchObject({ code: 'unavailable',
                message: t('settingsPlugins.surfaces.machineCapabilityUnavailable', { machine: t('machine.thisMachineInSentence') }) });
        } finally { controller.dispose(); }
    });

    it('keeps canonical Connected Accounts navigation available without daemon interaction', async () => {
        const openConnectedAccounts = vi.fn(async () => ({ kind: 'dismissed' as const }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, interactionEnabled: false, daemonInteractionEnabled: false },
            binding: { openConnectedAccounts },
        });

        expect(controller.installedMethods).toContain('openConnectedAccounts');
        await expect(controller.hostApi.handleRequest(request('openConnectedAccounts', {
            service: { pluginId: 'happier.scm.github', localId: 'github-account' },
            accountId: 'github:work',
        }))).resolves.toEqual({ kind: 'dismissed' });
        expect(openConnectedAccounts).toHaveBeenCalledWith({
            service: { pluginId: 'happier.scm.github', localId: 'github-account' },
            accountId: 'github:work',
        });
    });

    it('updates Connected Accounts navigation only on commit without replacing its physical caller', async () => {
        const firstOpen = vi.fn(async () => ({ kind: 'dismissed' as const }));
        const secondOpen = vi.fn(async () => ({ kind: 'dismissed' as const }));
        let openConnectedAccounts = firstOpen;
        let suspend = false;
        let attempted = 0;
        const pending = createDeferred<void>();
        let current: ReturnType<typeof useBoundPluginSurfaceController> | undefined;
        function Surface() {
            current = useBoundPluginSurfaceController({ facts: FACTS, binding: { openConnectedAccounts } });
            return null;
        }
        function Gate(): null {
            if (suspend) { attempted += 1; throw pending.promise; }
            return null;
        }
        const render = () => React.createElement(React.Suspense, { fallback: React.createElement('View', { testID: 'pending-navigation' }) },
            React.createElement(Surface), React.createElement(Gate));
        const screen = await renderScreen(render());
        const first = current!;
        const payload = { service: { pluginId: 'acme.accounts', localId: 'forge' } };
        try {
            openConnectedAccounts = secondOpen;
            suspend = true;
            await act(async () => {
                let update: Promise<void> | undefined;
                React.startTransition(() => { update = screen.update(render()); });
                await update;
            });
            expect(attempted).toBeGreaterThan(0);
            expect(screen.findHostByTestId('pending-navigation')).toBeNull();
            await expect(first.hostApi.handleRequest(request('openConnectedAccounts', payload))).resolves.toEqual({ kind: 'dismissed' });
            expect(firstOpen).toHaveBeenCalledOnce();
            expect(secondOpen).not.toHaveBeenCalled();
            suspend = false;
            openConnectedAccounts = firstOpen;
            await screen.update(render());
            expect(current).toBe(first);
            openConnectedAccounts = secondOpen;
            await screen.update(render());
            expect(current).toBe(first);
            await expect(first.hostApi.handleRequest(request('openConnectedAccounts', payload))).resolves.toEqual({ kind: 'dismissed' });
            expect(firstOpen).toHaveBeenCalledOnce();
            expect(secondOpen).toHaveBeenCalledExactlyOnceWith(payload);
        } finally {
            await screen.unmount();
            await act(async () => { pending.resolve(); });
        }
    });

    it('opens typed resources through the same core preference owner from a plugin mount', async () => {
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => createPluginUiResourceProjection()));
        const previous = storage.getState().settings;
        storage.setState({ settings: { ...previous, scmResourceOpenLocation: 'happier' } });
        onTestFinished(() => storage.setState({ settings: previous }));
        const launches: unknown[] = [];
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION },
            binding: { resourceNavigation: { targetKind: 'session', openSurface: launch => {
                launches.push(launch); return { ok: true };
            } } },
        });
        onTestFinished(() => controller.dispose());
        const resource = { kind: 'pullRequest', url: 'https://forge.example/acme/repo/pull/42' };
        await expect(controller.hostApi.handleRequest(request('openResource', resource))).resolves.toBeNull();
        expect(launches).toEqual([{ destination: { pluginId: 'acme.forge', localId: 'details' },
            instanceKey: resource.url, input: { resource } }]);
        await expect(controller.hostApi.handleRequest(request('openResource', { ...resource, kind: 'repository' })))
            .resolves.toMatchObject({ code: 'invalid_payload' });
        expect(launches).toHaveLength(1);
    });

    it('keeps locally served host methods when only the daemon binding is unavailable', async () => {
        const executeContributedAction = vi.fn();
        clipboard.getStringAsync.mockReset();
        clipboard.setStringAsync.mockReset();
        clipboard.getStringAsync.mockResolvedValue('  copied review link  ');
        clipboard.setStringAsync.mockResolvedValue(true);
        const diagnosticLog = vi.spyOn(log, 'log').mockImplementation(() => {});
        const openUrl = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        vi.stubGlobal('open', undefined);
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: false },
            binding: { executeContributedAction: executeContributedAction as never },
        });

        // A mount with a current Account but no exact daemon target still owns
        // local context, feedback and host-Action presentation. It must not
        // advertise a daemon-contributed Action merely because the renderer is
        // mounted; that binding requires the exact daemon admission separately.
        // `selectActionInput` and `openNewSession` are locally served from the current Account lifetime,
        // so they stay installed beside the other local methods, as are the
        // client-realm linked-Session methods served from the Account's own
        // Session store.
        expect(controller.installedMethods).toEqual([
            'presentActionFailure',
            'context',
            'executeAction',
            'actionControl',
            'admitAction',
            'readResource',
            'watchResource',
            'openResource',
            'pickWorkspaceFile',
            'deviceState',
            'notify',
            'confirm',
            'diagnostic',
            'readClipboard',
            'writeClipboard',
            'openExternalLink',
            'selectActionInput',
            'openNewSession',
            'openAutomationEvent',
            'readSession',
            'readMachineDisplayName',
            'revealSessionInput',
            'watchSession',
            'watchPresence',
            'respondToSessionPermission',
        ]);
        expect(controller.interactive).toBe(true);
        await expect(controller.hostApi.handleRequest(request('executeAction', {
            action: 'plugin-owned-action',
            input: {},
        }))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_contributed_action_unavailable', 'plugin_surface_contributed_action_unavailable:interaction_disabled'],
            actionHandlerInvocation: 'notStarted',
            message: t('settingsPlugins.surfaces.machineCapabilityUnavailable', { machine: t('machine.thisMachineInSentence') }),
        });
        expect(executeContributedAction).not.toHaveBeenCalled();
        expect(controller.hostApi.handleRequest(request('diagnostic', {
            code: 'plugin.ui.ready',
            severity: 'warning',
            message: 'aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        }))).toBeNull();
        expect(diagnosticLog).toHaveBeenCalledTimes(1);
        const diagnosticText = diagnosticLog.mock.calls[0]?.[0] ?? '';
        expect(diagnosticText).toContain('plugin.ui.ready');
        expect(diagnosticText).not.toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
        await expect(controller.hostApi.handleRequest(request('readClipboard'))).resolves.toEqual({
            value: '  copied review link  ',
        });
        clipboard.getStringAsync.mockRejectedValueOnce(new Error('clipboard is unavailable'));
        await expect(controller.hostApi.handleRequest(request('readClipboard'))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_clipboard_unavailable'],
        });
        await expect(controller.hostApi.handleRequest(request('writeClipboard', {
            value: 'review link',
        }))).rejects.toMatchObject({ message: 'action_home_not_found' });
        // Native copies retain Action settings/approval even without a daemon.
        // This mount has no registered Home for admitting that Action.
        expect(clipboard.setStringAsync).not.toHaveBeenCalled();
        await expect(controller.hostApi.handleRequest(request('openExternalLink', {
            url: 'https://example.test/reviews/7',
        }))).rejects.toMatchObject({ message: 'action_home_not_found' });
        // Being locally installed is not approval or an authenticated Action binding.
        expect(openUrl).not.toHaveBeenCalled();
        diagnosticLog.mockRestore();
        openUrl.mockRestore();
        vi.unstubAllGlobals();
    });

    it('keeps a non-interactive factual method set mountable for typed host refusal', () => {
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                interactionEnabled: false,
            },
        });

        // The facade is still useful even though it has no semantic producer:
        // the SDK can read its exact context and receives the canonical typed
        // refusal for every omitted method. Suppressing this facade turns the
        // controller's factual handler set into a renderer-local decision.
        expect(controller.installedMethods).toEqual(['presentActionFailure', 'context']);
        expect(controller.interactive).toBe(true);
    });

    it('fences clipboard reads behind the exact mounted lifetime and caller cancellation', async () => {
        let settleRetiredRead: ((value: string) => void) | undefined;
        clipboard.getStringAsync.mockReset();
        clipboard.getStringAsync.mockImplementationOnce(() => new Promise<string>((resolve) => {
            settleRetiredRead = resolve;
        }));
        const retiredController = createBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: false },
        });
        const retiredRead = retiredController.hostApi.handleRequest(request('readClipboard'));
        retiredController.dispose();
        settleRetiredRead!('late clipboard value');
        await expect(retiredRead).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });

        let settleCancelledRead: ((value: string) => void) | undefined;
        clipboard.getStringAsync.mockImplementationOnce(() => new Promise<string>((resolve) => {
            settleCancelledRead = resolve;
        }));
        const cancelledController = createBoundPluginSurfaceController({
            facts: { ...FACTS, daemonInteractionEnabled: false },
        });
        const cancellation = new AbortController();
        const cancelledRead = cancelledController.hostApi.handleRequest(
            request('readClipboard'),
            { signal: cancellation.signal },
        );
        cancellation.abort();
        settleCancelledRead!('late clipboard value');
        await expect(cancelledRead).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_surface_clipboard_read_cancelled'],
        });
        cancelledController.dispose();
    });

    it('preserves a known openSurface success when its mount retires after settlement wins', async () => {
        let settle: ((value: { ok: true }) => void) | undefined;
        const openSurface = vi.fn(() => new Promise<{ ok: true }>((resolve) => {
            settle = resolve;
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { openSurface },
        });

        const pending = controller.hostApi.handleRequest(request('openSurface', {
            destination: { pluginId: 'acme.browser', localId: 'settings' },
        }));
        expect(openSurface).toHaveBeenCalledTimes(1);

        settle!({ ok: true });

        await expect(pending).resolves.toBeNull();
        controller.dispose();
    });

    it('rejects openSurface before its outward effect is admitted after mount retirement', async () => {
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { openSurface },
        });

        controller.dispose();

        // A retired mount refuses synchronously, so the host result is
        // normalised the same way every other refusal assertion in this file
        // is — the contract is the value, not whether it was awaited.
        await expect(Promise.resolve(controller.hostApi.handleRequest(request('openSurface', {
            destination: { pluginId: 'acme.browser', localId: 'settings' },
        })))).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
        expect(openSurface).not.toHaveBeenCalled();
    });

    it('preserves a known Action success when its mount retires after settlement wins', async () => {
        let settle: ((value: unknown) => void) | undefined;
        let signalAdmission: () => void = () => {};
        const admitted = new Promise<void>((resolve) => { signalAdmission = resolve; });
        const executeContributedAction = vi.fn(() => new Promise((resolve) => {
            settle = resolve;
            signalAdmission();
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { executeContributedAction: executeContributedAction as never },
        });

        const pending = controller.hostApi.handleRequest(request('executeAction', {
            action: 'refresh-index',
            input: {},
        }));
        await admitted;
        expect(executeContributedAction).toHaveBeenCalledTimes(1);

        controller.dispose();
        settle!({
            supported: true,
            result: { ok: true, result: { applied: true } },
        });

        await expect(pending).resolves.toEqual({ applied: true });
    });

    it('routes a declarative action through this mount\'s one bound host facade', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true,
            result: { ok: true as const, result: { applied: true } },
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { executeContributedAction: executeContributedAction as never },
        });

        await expect(controller.dispatchAction(
            { pluginId: FACTS.pluginId, localId: 'save' },
            null,
        )).resolves.toEqual({ applied: true });

        expect(executeContributedAction).toHaveBeenCalledWith('machine_1', {
            serverId: 'server-1',
            accountLifetime: CURRENT_ACCOUNT_LIFETIME,
            expectedContributorOccurrenceId: 'daemon-action-occurrence-a',
            qualifiedActionId: 'acme.browser/save',
            requestId: 'bound-surface-action:1',
            signal: expect.any(AbortSignal),
            isCurrent: expect.any(Function),
            input: null,
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: {
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                    materializationRef: FACTS.executionOrigin.materializationRef,
                },
            },
        });
    });

    it('refuses an uncommitted declarative Action before presenting an input form or dispatching', async () => {
        const action = {
            id: 'launch', occurrenceId: null, title: 'Launch a worker',
            description: null, icon: null, scopes: ['session'], surfaces: ['ui', 'plugin'],
            placementBindings: [], slash: null, priority: null, dangerLevel: 'safe',
            confirmation: null, available: true,
            inputHints: { fields: [{ path: 'name', title: 'Name', widget: 'text', required: true }] },
        } satisfies PluginProjectionEntry['actions'][number];
        const plugin = {
            pluginId: FACTS.pluginId, immutableGenerationId: FACTS.occurrenceId,
            title: 'Worker tools', description: null, version: '1.0.0', enabled: true,
            generation: 12, generationLabel: '12', status: null, provenance: null,
            diagnostics: [], actions: [action], resources: [], editableSettingsGroups: [],
        } satisfies PluginProjectionEntry;
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'unexpected-action-input');
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const, result: { ok: true as const, result: { launched: true } },
        }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, sessionId: 'session-worker', pluginProjectionById: { [FACTS.pluginId]: plugin },
                resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity),
                    surfaces: ['ui', 'plugin'], inputHints: action.inputHints }) },
            binding: { executeContributedAction },
        });
        try {
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: action.id }))
                .resolves.toEqual({ code: 'unavailable', diagnostics: ['action_retired'] });
            expect(show).not.toHaveBeenCalled();
            expect(executeContributedAction).not.toHaveBeenCalled();
        } finally {
            controller.dispose();
            show.mockRestore();
        }
    });

    it('forwards a Connected Account options refusal through the mounted declarative Action', async () => {
        const inputHints = { fields: [{ path: 'credentialRef', title: 'Account', widget: 'select' as const, connectedAccountOptions: true as const }] };
        const action = { id: 'connect', occurrenceId: 'daemon-action-occurrence-a', title: 'Connect',
            description: null, icon: null, scopes: ['session'], surfaces: ['ui'], placementBindings: [], slash: null,
            priority: null, dangerLevel: 'safe', confirmation: null, available: true, inputHints } satisfies PluginProjectionEntry['actions'][number];
        const plugin = { pluginId: FACTS.pluginId, immutableGenerationId: FACTS.occurrenceId, title: 'Connections',
            description: null, version: '1.0.0', enabled: true, generation: 12, generationLabel: '12', status: null,
            provenance: null, diagnostics: [], actions: [action], resources: [], editableSettingsGroups: [] } satisfies PluginProjectionEntry;
        const rpc = await import('@/sync/ops/machineContributionRegistryProjection');
        const schemas = vi.spyOn(rpc, 'machinePluginActionSchemasRead').mockResolvedValue({ supported: true,
            result: DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: { type: 'object' } }) });
        const options = vi.spyOn(rpc, 'machinePluginActionFormConnectedAccountOptionsResolve').mockResolvedValue({
            supported: true, result: { ok: true, options: [] },
        });
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            (config.props as Readonly<{ form: import('@/components/plugins/actions/pluginContributedActionController').PluginContributedActionSelectionForm }>).form.cancel();
            return 'connected-account-picker';
        });
        const controller = createBoundPluginSurfaceController({ facts: { ...FACTS, sessionId: 'session-connect',
            pluginProjectionById: { [FACTS.pluginId]: plugin },
            resolveContributedAction: identity => ({ ...resolveDaemonTargetAction(identity), inputHints }) } });
        try {
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: action.id })).resolves.toBeNull();
            options.mockResolvedValue({ supported: true, result: { ok: false, code: 'credential_scope_denied' } });
            await expect(controller.dispatchAction({ pluginId: FACTS.pluginId, localId: action.id }))
                .resolves.toMatchObject({ code: 'credential_scope_denied', diagnostics: ['credential_scope_denied'] });
        } finally {
            controller.dispose(); schemas.mockRestore(); options.mockRestore(); show.mockRestore();
        }
    });

    it.each(['submit', 'cancel', 'retire', 'hydrate', 'unavailable'] as const)('collects omitted declarative Action input before mounted dispatch (%s)', async (settlement) => {
        const action = {
            id: 'launch', occurrenceId: 'daemon-action-occurrence-a', title: 'Launch a worker',
            description: null, icon: null, scopes: ['session'], surfaces: ['ui'],
            placementBindings: [], slash: null, priority: null, dangerLevel: 'safe',
            confirmation: null, available: true,
            inputHints: { fields: [{ path: 'name', title: 'Name', widget: 'text', required: true }] },
        } satisfies PluginProjectionEntry['actions'][number];
        const plugin = {
            pluginId: FACTS.pluginId, immutableGenerationId: FACTS.occurrenceId,
            title: 'Worker tools', description: null, version: '1.0.0', enabled: true,
            generation: 12, generationLabel: '12', status: null, provenance: null,
            diagnostics: [], actions: [action], resources: [], editableSettingsGroups: [],
        } satisfies PluginProjectionEntry;
        const rpc = await import('@/sync/ops/machineContributionRegistryProjection');
        // The daemon's exact schema read and the app-shell modal are system boundaries.
        const readSchemas = vi.spyOn(rpc, 'machinePluginActionSchemasRead').mockResolvedValue({
            supported: true, result: DaemonPluginActionSchemasReadResponseSchema.parse({
                ok: true, inputSchema: { type: 'object', additionalProperties: false,
                    properties: { name: { type: 'string', minLength: 1 } }, required: ['name'] },
            }),
        });
        const { Modal } = await import('@/modal');
        type Form = import('@/components/plugins/actions/pluginContributedActionController').PluginContributedActionSelectionForm;
        let form: Form | undefined;
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            form = (config.props as Readonly<{ form: Form }>).form;
            return 'declarative-worker-input';
        });
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        const executeContributedAction = vi.fn(async () => ({
            supported: true as const, result: { ok: true as const, result: { launched: true } },
        }));
        const actionFacts = { pluginProjectionById: { [FACTS.pluginId]: plugin },
            resolveContributedAction: (identity: PluginContributionIdentityV1) => ({ ...resolveDaemonTargetAction(identity),
                inputHints: action.inputHints }) };
        let currentActionFacts: Pick<BoundPluginSurfaceFacts, 'pluginProjectionById' | 'resolveContributedAction'> =
            settlement === 'hydrate' ? { ...actionFacts, pluginProjectionById: null } : actionFacts;
        const triggerAnchor = { kind: 'rect', rect: { left: 16, top: 48, width: 120, height: 32 } } as const;
        let currentAnchor: import('@/components/ui/popover').PopoverAnchor | undefined = triggerAnchor;
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, ...currentActionFacts, sessionId: 'session-worker',
                daemonInteractionEnabled: settlement !== 'unavailable',
                readActionInputFacts: () => currentActionFacts },
            binding: { executeContributedAction, readActionInputAnchor: () => currentAnchor },
        });
        try {
            currentActionFacts = actionFacts;
            const pending = controller.dispatchAction({ pluginId: FACTS.pluginId, localId: action.id });
            // The press ends while schema admission is pending; presentation keeps its captured anchor.
            currentAnchor = undefined;
            if (settlement === 'unavailable') {
                await expect(pending).resolves.toEqual({ code: 'unavailable', diagnostics: ['plugin_mounted_caller_unavailable'] });
                expect(show).not.toHaveBeenCalled();
                expect(readSchemas).not.toHaveBeenCalled();
                expect(executeContributedAction).not.toHaveBeenCalled();
                return;
            }
            await vi.waitFor(() => expect(form).toBeDefined());
            expect(form!.getFields().map(field => field.path)).toEqual(['name']);
            expect(show.mock.calls[0]?.[0].chrome).toMatchObject({ anchor: triggerAnchor, phonePresentation: 'sheet' });
            expect(executeContributedAction).not.toHaveBeenCalled();
            if (settlement === 'submit') {
                form!.replaceInput({ name: 'Research' });
                await form!.submit();
                await expect(pending).resolves.toEqual({ launched: true });
                expect(executeContributedAction).toHaveBeenCalledOnce();
                expect(executeContributedAction).toHaveBeenCalledWith('machine_1', expect.objectContaining({
                    input: { name: 'Research' }, sessionId: 'session-worker',
                    invocation: { kind: 'mountedPluginSurface', mountedBinding: expect.objectContaining({
                        occurrenceId: FACTS.occurrenceId, materializationRef: FACTS.executionOrigin.materializationRef,
                    }) },
                }));
            } else {
                if (settlement === 'cancel' || settlement === 'hydrate') form!.cancel();
                else controller.dispose();
                await pending;
                expect(executeContributedAction).not.toHaveBeenCalled();
                expect(form!.isRetired()).toBe(true);
            }
        } finally {
            controller.dispose();
            readSchemas.mockRestore(); show.mockRestore(); hide.mockRestore();
        }
    });

    it('routes declarative composerApply through the mounted Host API with the host-owned Composer ref', async () => {
        const applyComposer = vi.fn(async () => ({ status: 'applied' as const, revision: 8 }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { mountedHostApiHandlers: { applyComposer } },
        });
        const composer = { kind: 'session' as const, sessionId: 'session-composer-bound' };
        const transaction = {
            expectedRevision: 7,
            operations: [{ kind: 'text.set' as const, text: 'Review the incident' }],
        };

        await expect((controller as unknown as Readonly<{
            applyComposer: (ref: typeof composer, value: typeof transaction) => Promise<unknown>;
        }>).applyComposer(composer, transaction)).resolves.toEqual({ status: 'applied', revision: 8 });

        expect(applyComposer).toHaveBeenCalledWith(expect.objectContaining({
            version: 1,
            method: 'applyComposer',
            surface: controller.surfaceContext,
            payload: { ref: composer, transaction },
        }), undefined);
    });

    it('routes a declarative destination through this mount\'s one bound host facade', async () => {
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { openSurface },
        });

        await expect(controller.openSurface(
            { pluginId: FACTS.pluginId, localId: 'settings' },
        )).resolves.toBeNull();

        expect(openSurface).toHaveBeenCalledWith({
            destination: { pluginId: FACTS.pluginId, localId: 'settings' },
        });
    });

    it('keeps the mounted caller when that surface invokes a cross-plugin action', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true,
            result: { ok: true as const, result: { applied: true } },
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { executeContributedAction: executeContributedAction as never },
        });

        await expect(controller.dispatchAction(
            { pluginId: 'acme.reviewer', localId: 'publish' },
            { source: 'mounted-surface' },
        )).resolves.toEqual({ applied: true });

        expect(executeContributedAction).toHaveBeenCalledWith('machine_1', {
            serverId: 'server-1',
            accountLifetime: CURRENT_ACCOUNT_LIFETIME,
            expectedContributorOccurrenceId: 'daemon-action-occurrence-a',
            qualifiedActionId: 'acme.reviewer/publish',
            requestId: 'bound-surface-action:1',
            input: { source: 'mounted-surface' },
            signal: expect.any(AbortSignal),
            isCurrent: expect.any(Function),
            executionSurface: 'ui',
            // The bound placement, never the target, supplies this claim; the
            // daemon revalidates it before deriving caller provenance.
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: {
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                    materializationRef: FACTS.executionOrigin.materializationRef,
                },
            },
        });
    });

    it('carries the bound Session into the canonical contributed Action binding', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true,
            result: { ok: true as const, result: { applied: true } },
        }));
        const controller = createBoundPluginSurfaceController({
            facts: { ...FACTS, sessionId: 'session-bound' },
            binding: { executeContributedAction: executeContributedAction as never },
        });

        await expect(controller.dispatchAction(
            { pluginId: 'acme.reviewer', localId: 'publish' },
            { source: 'bound-session' },
        )).resolves.toEqual({ applied: true });

        expect(executeContributedAction).toHaveBeenCalledWith('machine_1', {
            serverId: 'server-1',
            accountLifetime: CURRENT_ACCOUNT_LIFETIME,
            expectedContributorOccurrenceId: 'daemon-action-occurrence-a',
            qualifiedActionId: 'acme.reviewer/publish',
            requestId: 'bound-surface-action:1',
            input: { source: 'bound-session' },
            signal: expect.any(AbortSignal),
            isCurrent: expect.any(Function),
            executionSurface: 'ui',
            sessionId: 'session-bound',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: {
                    pluginId: FACTS.pluginId,
                    contributionLocalId: FACTS.contributionId,
                    occurrenceId: FACTS.occurrenceId,
                    materializationRef: FACTS.executionOrigin.materializationRef,
                },
            },
        });
    });

    it('gives the mounted Database Workbench its existing connection Resource transport', () => {
        const pluginId = 'happier.database';
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS, pluginId, contributionId: 'sqlite-project-file', placement: 'projectSurface',
                surfaceTarget: { kind: 'project', installationId: 'installation', projectKey: 'project',
                    checkout: { id: 'checkout', serverId: FACTS.serverId, machineId: FACTS.machineId, rootPath: '/repo', createdAtMs: 1 } },
                executionOrigin: { ...FACTS.executionOrigin,
                    materializationRef: { ...FACTS.executionOrigin.materializationRef, pluginId } },
            },
            binding: {
                openableContent: {
                    ref: { kind: 'workspaceFile', handle: 'workspaceFile_opaque' },
                    workspaceFile: { target: { machineId: FACTS.machineId, rootPath: '/repo' }, path: 'example.db' },
                    stat: async () => ({ status: 'unsupported' }),
                    read: async () => ({ status: 'unsupported' }),
                },
            },
        });
        try {
            expect(controller.admissionMethods).toEqual(expect.arrayContaining(['readResource', 'watchResource', 'executeAction']));
        } finally { controller.dispose(); }
    });

    it('installs bounded openable-content handlers only for the selected reference', async () => {
        const stat = vi.fn(async () => ({
            status: 'ready' as const,
            contentClass: 'text' as const,
            mimeType: 'text/plain',
            extension: '.md',
            sizeBytes: 5,
            revision: 'workspace-file:5:100',
        }));
        const read = vi.fn(async () => ({
            status: 'ready' as const,
            content: { kind: 'utf8' as const, text: 'hello' },
            revision: 'workspace-file:5:100',
        }));
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            // The public method must be installed only from a host-created
            // binding. Before the producer exists, the controller must keep
            // rejecting the methods rather than fabricate a path-bearing read.
            binding: {
                ...{
                    openableContent: {
                        ref: { kind: 'workspaceFile', handle: 'workspaceFile_opaque' },
                        stat,
                        read,
                    },
                },
            },
        });

        expect(controller.installedMethods).toEqual([
            'presentActionFailure',
            'context',
            'statOpenableContent',
            'readOpenableContent',
        ]);

        await expect(controller.hostApi.handleRequest(request('statOpenableContent', {
            ref: {
                kind: 'workspaceFile',
                handle: 'workspaceFile_opaque',
            },
        }))).resolves.toEqual({
            status: 'ready',
            contentClass: 'text',
            mimeType: 'text/plain',
            extension: '.md',
            sizeBytes: 5,
            revision: 'workspace-file:5:100',
        });

        await expect(controller.hostApi.handleRequest(request('readOpenableContent', {
            ref: { kind: 'workspaceFile', handle: 'workspaceFile_other' },
            expectedRevision: 'workspace-file:5:100',
        }))).resolves.toEqual({ status: 'unsupported' });
        expect(read).not.toHaveBeenCalled();

        await expect(controller.hostApi.handleRequest(request('readOpenableContent', {
            ref: { kind: 'workspaceFile', handle: 'workspaceFile_opaque' },
            expectedRevision: 'workspace-file:5:100',
            maxBytes: 5,
        }))).resolves.toEqual({
            status: 'ready',
            content: { kind: 'utf8', text: 'hello' },
            revision: 'workspace-file:5:100',
        });
        expect(read).toHaveBeenCalledWith({
            ref: { kind: 'workspaceFile', handle: 'workspaceFile_opaque' },
            expectedRevision: 'workspace-file:5:100',
            maxBytes: 5,
        }, undefined);
    });

    it('narrows an opaque file viewer to context and openable-content methods without narrowing the same renderer elsewhere', async () => {
        const executeContributedAction = vi.fn(async () => ({
            supported: true,
            result: { ok: true as const, result: { applied: true } },
        }));
        const readComposer = vi.fn(() => ({
            status: 'unavailable' as const,
            reason: 'scopeClosed' as const,
        }));
        const openableBinding = {
            ref: { kind: 'workspaceFile' as const, handle: 'workspaceFile_opaque' },
            stat: async () => ({
                status: 'ready' as const,
                contentClass: 'text' as const,
                mimeType: 'text/plain',
                sizeBytes: 5,
                revision: 'workspace-file:5:100',
            }),
            read: async () => ({ status: 'unsupported' as const }),
        };
        const fileViewer = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: {
                executeContributedAction: executeContributedAction as never,
                openableContent: openableBinding,
                // A renderer declaration can request a generic mounted Host
                // API method, but the selected file-viewer role is factual:
                // only the host-owned opaque read/stat pair is installed.
                mountedHostApiHandlers: { readComposer },
            },
        });

        expect(fileViewer.installedMethods).toEqual([
            'presentActionFailure',
            'context',
            'statOpenableContent',
            'readOpenableContent',
        ]);
        for (const method of [
            'executeAction',
            'readClipboard',
            'writeClipboard',
            'openExternalLink',
            'notify',
            'readResource',
            'watchResource',
            'openSurface',
            'selectActionInput',
            'readComposer',
        ] as const) {
            await expect(Promise.resolve(fileViewer.hostApi.handleRequest(request(method, {})))).resolves.toEqual({
                code: 'unsupported_method',
                diagnostics: [`host_api_method_not_installed:${method}`],
            });
        }
        expect(executeContributedAction).not.toHaveBeenCalled();
        expect(readComposer).not.toHaveBeenCalled();
        await expect(fileViewer.dispatchAction(
            { pluginId: FACTS.pluginId, localId: 'save' },
            null,
        )).resolves.toEqual({
            code: 'unsupported_method',
            diagnostics: ['host_api_method_not_installed:executeAction'],
        });

        const appPage = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: { executeContributedAction: executeContributedAction as never },
        });
        expect(appPage.installedMethods).toContain('executeAction');
        await expect(appPage.dispatchAction(
            { pluginId: FACTS.pluginId, localId: 'save' },
            null,
        )).resolves.toEqual({ applied: true });
    });

    it('lets a page that may copy copy a picture where the browser has a clipboard for one, and passes a refusal on', async () => {
        let shown = true;
        const mount = (openableContentRequiredHostMethods: readonly PluginUiHostMethodV1[]) => {
            const viewer = createBoundPluginSurfaceController({
                facts: { ...FACTS, openableContentRequiredHostMethods, isInteractionEnabled: () => shown },
                binding: { openableContent: { ref: { kind: 'workspaceFile', handle: 'deck' },
                    stat: async () => ({ status: 'unsupported' as const }), read: async () => ({ status: 'unsupported' as const }) } },
            });
            onTestFinished(() => viewer.dispose());
            return viewer.hostApi;
        };
        expect(mount(['writeClipboard']).installedMethods).not.toContain('writeClipboardImage');
        runInBrowser();
        expect(mount(['writeClipboard']).installedMethods).not.toContain('writeClipboardImage');
        givePictureClipboard();
        expect(mount(['readClipboard']).installedMethods).not.toContain('writeClipboardImage');
        const host = mount(['writeClipboard']);
        expect(host.installedMethods).toContain('writeClipboardImage');
        const pngBase64 = 'iVBORw0KGgo=';
        await expect(host.handleRequest(request('writeClipboardImage', { pngBase64 }))).resolves.toBeNull();
        expect(clipboard.setImageAsync).toHaveBeenCalledWith(pngBase64);
        clipboard.setImageAsync.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
        await expect(host.handleRequest(request('writeClipboardImage', { pngBase64 }))).resolves.toMatchObject({
            code: 'unavailable', diagnostics: ['plugin_surface_clipboard_unavailable'] });
        await expect(host.handleRequest(request('writeClipboardImage', { pngBase64: 'R0lGODlh' }))).resolves.toMatchObject({ code: 'invalid_payload' });
        clipboard.setImageAsync.mockClear();
        shown = false;
        expect(await host.handleRequest(request('writeClipboardImage', { pngBase64 }))).toMatchObject({
            code: 'unavailable', diagnostics: ['host_api_method_unavailable:writeClipboardImage'] });
        expect(clipboard.setImageAsync).not.toHaveBeenCalled();
    });

    it('uses the declared composer and Action owners for a mounted workspace-file viewer', async () => {
        const kind = 'workspaceFile' as const;
        const composerRef = { kind: 'session' as const, sessionId: 'session-1' };
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, openableContentRequiredHostMethods: ['activeComposer', 'executeAction', 'writeClipboard', 'readClipboard'] },
            binding: {
                openableContent: {
                    ref: { kind, handle: `${kind}_opaque` },
                    stat: async () => ({ status: 'unsupported' as const }),
                    read: async () => ({ status: 'unsupported' as const }),
                },
                createMountedHostApiHandlers: () => ({ handlers: { activeComposer: () => composerRef, readComposer: () => null } }),
                executeContributedAction: async () => ({
                    supported: true,
                    result: { ok: true as const, result: { applied: true } },
                }),
            },
        });

        onTestFinished(() => viewer.dispose());
        await expect(Promise.resolve(viewer.hostApi.handleRequest(request('activeComposer', {})))).resolves.toEqual(composerRef);
        await expect(viewer.dispatchAction({ pluginId: FACTS.pluginId, localId: 'save' }, null)).resolves.toEqual({ applied: true });
        // The page is only opened where all it declares is offered.
        expect(viewer.hostApi.admissionMethods).toContain('writeClipboard');
        await expect(Promise.resolve(viewer.hostApi.handleRequest(request('writeClipboard', {})))).resolves.toMatchObject({
            diagnostics: ['plugin_surface_clipboard_write_payload_invalid'],
        });
        for (const method of ['readComposer', 'readClipboard', 'downloadFile', 'pickWorkspaceFile'] as const) {
            await expect(Promise.resolve(viewer.hostApi.handleRequest(request(method, {})))).resolves.toEqual({
                code: 'unsupported_method',
                diagnostics: [`host_api_method_not_installed:${method}`],
            });
        }
    });

    it('tells a file page that may read the message when it changes, until the page stops listening', async () => {
        const watchComposer = vi.fn(() => null);
        const disposeHostResource = vi.fn(() => null);
        const mount = (method: 'readComposer' | 'activeComposer') => {
            const viewer = createBoundPluginSurfaceController({
                facts: { ...FACTS, openableContentRequiredHostMethods: [method] },
                binding: {
                    openableContent: {
                        ref: { kind: 'workspaceFile', handle: 'opened_file' },
                        stat: async () => ({ status: 'unsupported' as const }),
                        read: async () => ({ status: 'unsupported' as const }),
                    },
                    createMountedHostApiHandlers: () => ({ handlers: {
                        activeComposer: () => null, readComposer: () => null, watchComposer, disposeHostResource,
                    } }),
                },
            });
            onTestFinished(() => viewer.dispose());
            return viewer;
        };
        const watch = request('watchComposer', { ref: { kind: 'session', sessionId: 'session-1' }, subscriptionId: 'sent' });

        const reader = mount('readComposer');
        expect(reader.installedMethods).toContain('watchComposer');
        await expect(Promise.resolve(reader.hostApi.handleRequest(watch))).resolves.toBeNull();
        await expect(Promise.resolve(reader.hostApi.handleRequest(request('disposeHostResource', { subscriptionId: 'sent' })))).resolves.toBeNull();
        expect(watchComposer).toHaveBeenCalledTimes(1);
        expect(disposeHostResource).toHaveBeenCalledTimes(1);

        await expect(Promise.resolve(mount('activeComposer').hostApi.handleRequest(watch))).resolves.toMatchObject({ code: 'unsupported_method' });
        expect(watchComposer).toHaveBeenCalledTimes(1);
    });

    it('neither reads nor tells the message to a file page whose code comes from another person\'s computer', async () => {
        const readComposer = vi.fn(() => null);
        const watchComposer = vi.fn(() => null);
        const mount = () => {
            const viewer = createBoundPluginSurfaceController({
                facts: { ...FACTS, rendererKind: 'hostedWeb', openableContentRequiredHostMethods: ['readComposer'] },
                binding: {
                    openableContent: {
                        ref: { kind: 'workspaceFile', handle: 'opened_file' },
                        stat: async () => ({ status: 'unsupported' as const }),
                        read: async () => ({ status: 'unsupported' as const }),
                    },
                    createMountedHostApiHandlers: () => ({ handlers: { readComposer, watchComposer, disposeHostResource: () => null } }),
                },
            });
            onTestFinished(() => viewer.dispose());
            return viewer;
        };
        const ref = { kind: 'session', sessionId: 'session-1' };
        const read = request('readComposer', { ref });
        const watch = request('watchComposer', { ref, subscriptionId: 'sent' });

        const own = mount();
        await own.hostApi.handleRequest(read);
        await expect(Promise.resolve(own.hostApi.handleRequest(watch))).resolves.toBeNull();
        expect([readComposer.mock.calls.length, watchComposer.mock.calls.length]).toEqual([1, 1]);

        const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
            access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] } });
        const foreign = mount();
        await expect(Promise.resolve(foreign.hostApi.handleRequest(read))).resolves.toHaveProperty('code');
        await expect(Promise.resolve(foreign.hostApi.handleRequest(watch))).resolves.toHaveProperty('code');
        expect([readComposer.mock.calls.length, watchComposer.mock.calls.length]).toEqual([1, 1]);
    });

    it('validates the hosted File head and delivers presses only to the mounted page', async () => {
        const { createPluginSurfaceHostedFileHead } = await import('./pluginSurfaceHostedFileHead');
        const fileHead = createPluginSurfaceHostedFileHead();
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, rendererKind: 'hostedWeb' },
            binding: {
                fileHead,
                openableContent: {
                    ref: { kind: 'workspaceFile', handle: 'opened_file' },
                    stat: async () => ({ status: 'unsupported' as const }),
                    read: async () => ({ status: 'unsupported' as const }),
                },
            },
        });
        onTestFinished(() => viewer.dispose());
        expect(viewer.installedMethods).toEqual(expect.arrayContaining(['setHead', 'onHeadPress']));
        const head = { mode: 'view', edit: true, find: true };
        await viewer.hostApi.handleRequest(request('setHead', { head }));
        await viewer.hostApi.handleRequest(request('setHead', { head: { ...head, menu: [{ id: 'preview', label: { html: '<b>Preview</b>' } }] } }));
        await viewer.hostApi.handleRequest(request('setHead', { head: { mode: 'unknown' } }));
        expect(fileHead.read()).toEqual(head);

        const publish = vi.fn();
        const retain = vi.fn<(release: () => void) => void>();
        await viewer.hostApi.handleRequest(request('onHeadPress', {}), { headPressSubscription: { publish, retain } });
        fileHead.press({ press: 'edit' });
        expect(publish.mock.calls).toEqual([[{ press: 'edit' }]]);
        const release = retain.mock.lastCall?.[0];
        expect(release).toBeTypeOf('function');
        release?.();
        expect(fileHead.read()).toBeNull();
        fileHead.press({ press: 'find' });
        expect(publish).toHaveBeenCalledTimes(1);
        await viewer.hostApi.handleRequest(request('setHead', { head: { mode: 'editing', unsaved: true } }));
        viewer.dispose();
        expect(fileHead.read()).toBeNull();
    });

    it('opens and reads a file whose page asks for nothing and has no head while the computer is off', async () => {
        const ref = { kind: 'workspaceFile' as const, handle: 'opened_file' };
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, rendererKind: 'hostedWeb', interactionEnabled: true, daemonInteractionEnabled: false },
            binding: { openableContent: { ref,
                stat: async () => ({ status: 'tooLarge' as const, sizeBytes: 1 }), read: async () => ({ status: 'changed' as const }) } },
        });
        onTestFinished(() => viewer.dispose());
        expect([...viewer.installedMethods].sort()).toEqual(['context', 'presentActionFailure', 'readOpenableContent', 'statOpenableContent']);
        await expect(Promise.resolve(viewer.hostApi.handleRequest(request('statOpenableContent', { ref })))).resolves.toEqual({ status: 'tooLarge', sizeBytes: 1 });
        await expect(Promise.resolve(viewer.hostApi.handleRequest(request('readOpenableContent', { ref, expectedRevision: 'opened' })))).resolves.toEqual({ status: 'changed' });
    });

    it('takes what is pointed at in a kept file, and offers it no head of its own', async () => {
        const { createPluginSurfaceHostedFileHead } = await import('./pluginSurfaceHostedFileHead');
        const pointedAt = createPluginSurfaceHostedFileHead({ presses: false });
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, rendererKind: 'hostedWeb' },
            binding: { fileHead: pointedAt, openableContent: {
                ref: { kind: 'artifact', handle: 'kept_file' },
                stat: async () => ({ status: 'unsupported' as const }), read: async () => ({ status: 'unsupported' as const }),
            } },
        });
        onTestFinished(() => viewer.dispose());
        expect(viewer.installedMethods).toContain('setHead');
        expect(viewer.installedMethods).not.toContain('onHeadPress');
        const selection = { attachmentLocalId: 'office-selection', value: { key: 'title', value: { slide: 2 }, presentation: { label: 'Title, slide 3' } } };
        await viewer.hostApi.handleRequest(request('setHead', { head: { mode: 'view', selection } }));
        expect(pointedAt.read()?.selection).toEqual(selection);
        await viewer.hostApi.handleRequest(request('setHead', { head: { mode: 'view', selection: { ...selection, pluginId: 'somebody.else' } } }));
        expect(pointedAt.read()?.selection).toEqual(selection);
        viewer.dispose();
        expect(pointedAt.read()).toBeNull();
    });

    const officeHostedViews = (documentPreviewsManifest.contributes?.ui?.renderers ?? []).map(renderer => PluginUiRendererV2Schema.parse(renderer))
        .flatMap(renderer => renderer.kind === 'hostedWeb'
            ? (documentPreviewsManifest.contributes?.ui?.views ?? []).filter(view => view.renderer === renderer.id).map(view => ({
                view: view.id, renderer: renderer.id, kind: view.target.kind === 'app' ? 'artifact' as const : 'workspaceFile' as const,
                requiredHostMethods: renderer.requiredHostMethods ?? null,
            })) : []);
    async function mountOfficePage({ kind, requiredHostMethods }: Omit<typeof officeHostedViews[number], 'view' | 'renderer'>) {
        const { createPluginSurfaceHostedFileHead } = await import('./pluginSurfaceHostedFileHead');
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, rendererKind: 'hostedWeb', openableContentRequiredHostMethods: requiredHostMethods },
            binding: {
                fileHead: createPluginSurfaceHostedFileHead(),
                openableContent: {
                    ref: { kind, handle: `${kind}_opaque` },
                    stat: async () => ({ status: 'unsupported' as const }),
                    read: async () => ({ status: 'unsupported' as const }),
                    save: async () => ({ status: 'unsupported' as const }),
                    watch: () => () => undefined,
                },
                // What the composer beside the page brings; everything else has to come from the page's own host.
                createMountedHostApiHandlers: () => ({ handlers: {
                    activeComposer: () => null, readComposer: () => null, applyComposer: () => null, focusComposer: () => null,
                    watchComposer: () => null, disposeHostResource: () => null, updateEntityDragDrop: () => null,
                } }),
            },
        });
        onTestFinished(() => viewer.dispose());
        return viewer;
    }

    it.each(officeHostedViews)('offers the hosted page of $view every host method it requires', async page => {
        const viewer = await mountOfficePage(page);
        expect(resolvePluginUiRendererTechnicalAdmission({
            requiredHostMethods: page.requiredHostMethods,
            structuralHostMethods: resolveNegotiatedPluginSurfaceHostApiMethods({ installedMethods: viewer.admissionMethods, canPushToSurface: true }),
            resolveSourceAdmission: () => 'page',
        })).toEqual({ kind: 'available', sourceAdmission: 'page' });
    });

    // The page works around a method it doesn't get, so nothing else shows that the App never offers one.
    it.each(officeHostedViews)('offers the hosted page of $view every host method its code calls', async page => {
        const source = resolve(import.meta.dirname, '../../../../../../packages/plugins/document-previews/src');
        const files = (await readdir(source, { recursive: true })).filter(file => /\.tsx?$/u.test(file));
        const code = (await Promise.all(files.map(file => readFile(resolve(source, file), 'utf8')))).join('\n');
        const called = PLUGIN_UI_HOST_METHODS_V1.filter(method => new RegExp(`\\b(?:host|hostApi)\\??\\.${method}\\b`, 'u').test(code));
        expect(called).toEqual(expect.arrayContaining(['statOpenableContent', 'saveOpenableContent', 'watchComposer']));

        runInBrowser();
        givePictureClipboard();
        const { admissionMethods } = await mountOfficePage(page);
        // Only a kept letter is handed to a Session, after its computer was chosen.
        const keptOnly = page.renderer === 'office-kept-word' ? [] : ['selectActionInput', 'attachOpenableContentToSession'];
        // Only a deck takes another picture from Files.
        const deckOnly = page.renderer === 'office-pptx' || page.renderer === 'office-pptx-kept' ? [] : ['pickWorkspaceFile'];
        expect(called.filter(method => !admissionMethods.includes(method)
            && !keptOnly.includes(method) && !deckOnly.includes(method))).toEqual([]);
    });

    it('keeps a file viewer supplied by another person within its existing read scope', async () => {
        const shared = createMachineFixture({ id: FACTS.machineId, isShared: true,
            access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } } });
        storage.setState({ machineListByServerId: { [FACTS.serverId]: [shared] } });
        const ref = { kind: 'workspaceFile' as const, handle: 'opened_file' };
        const viewer = createBoundPluginSurfaceController({
            facts: { ...FACTS, rendererKind: 'hostedWeb', openableContentRequiredHostMethods: ['activeComposer'] },
            binding: {
                openableContent: {
                    ref,
                    stat: async () => ({ status: 'unsupported' as const }),
                    read: async () => ({ status: 'unsupported' as const }),
                },
                createMountedHostApiHandlers: () => ({ handlers: {
                    activeComposer: () => ({ kind: 'session' as const, sessionId: 'my-composer' }),
                } }),
            },
        });
        onTestFinished(() => viewer.dispose());
        expect(viewer.hostApi.admissionMethods).toContain('statOpenableContent');
        expect(await viewer.hostApi.handleRequest(request('activeComposer', {}))).toEqual({
            code: 'unsupported_method', diagnostics: ['host_api_method_not_installed:activeComposer'],
        });
        expect(viewer.hostApi.admissionMethods).not.toContain('activeComposer');
    });

    it('uses the checkout picker for a mounted workspace-file viewer that declares it', async () => {
        const kind = 'workspaceFile' as const;
        const show = vi.spyOn(Modal, 'show').mockReturnValue('viewer-picker');
        onTestFinished(() => show.mockRestore());
        const viewer = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                surfaceTarget: { kind: 'project', projectKey: 'project-a', checkout: {
                    id: 'checkout-b', serverId: FACTS.serverId, machineId: 'checkout-machine',
                    rootPath: '/work/repo', createdAtMs: 1,
                } },
                openableContentRequiredHostMethods: ['pickWorkspaceFile'],
            },
            binding: { openableContent: {
                ref: { kind, handle: `${kind}_opaque` },
                stat: async () => ({ status: 'unsupported' as const }),
                read: async () => ({ status: 'unsupported' as const }),
            } },
        });
        onTestFinished(() => viewer.dispose());
        const pending = viewer.hostApi.handleRequest(request('pickWorkspaceFile', {}));
        expect(show.mock.lastCall?.[0]?.props).toMatchObject({
            machineId: 'checkout-machine', rootDirectoryPath: '/work/repo', allowMachineChange: false,
        });
        const resolve = show.mock.lastCall?.[0]?.props?.onResolve;
        if (typeof resolve === 'function') resolve('/work/repo/another.png');
        await expect(pending).resolves.toEqual({ kind: 'picked', relativePath: 'another.png' });
    });

    it('builds mounted semantic handlers from the controller lifetime and never invokes that factory for an opaque viewer without semantic methods', () => {
        const dispose = vi.fn();
        const buildMountedHandlers = vi.fn((input: Readonly<{ isCurrent: () => boolean }>) => {
            expect(input.isCurrent()).toBe(true);
            return {
                handlers: {
                    readComposer: () => ({ status: 'unavailable' as const, reason: 'scopeClosed' as const }),
                },
                dispose,
            };
        });
        const generic = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: {
                createMountedHostApiHandlers: buildMountedHandlers,
            } as never,
        });

        expect(buildMountedHandlers).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            isCurrent: expect.any(Function),
        }));
        expect(generic.installedMethods).toContain('readComposer');
        generic.dispose();
        expect(dispose).toHaveBeenCalledTimes(1);

        const viewerFactory = vi.fn((input: Parameters<typeof buildMountedHandlers>[0]) => buildMountedHandlers(input));
        const fileViewer = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: {
                openableContent: {
                    ref: { kind: 'workspaceFile', handle: 'workspaceFile_opaque' },
                    stat: async () => ({ status: 'unsupported' as const }),
                    read: async () => ({ status: 'unsupported' as const }),
                },
                createMountedHostApiHandlers: viewerFactory,
            } as never,
        });

        expect(viewerFactory).not.toHaveBeenCalled();
        expect(fileViewer.installedMethods).not.toContain('readComposer');
    });

    it('retires and disposes a whole controller unmounted while Suspense keeps its source current', async () => {
        const suspended = createDeferred<void>();
        let hidden = false;
        let current: ReturnType<typeof useBoundPluginSurfaceController> | undefined;
        const dispose = vi.fn();
        const factory: BoundPluginSurfaceMountedHostApiHandlersFactory = () => ({ handlers: {}, dispose });
        function Surface() {
            current = useBoundPluginSurfaceController({ facts: FACTS, binding: { createMountedHostApiHandlers: factory } });
            return null;
        }
        function Gate(): null {
            if (hidden) throw suspended.promise;
            return null;
        }
        const render = () => React.createElement(React.Suspense, { fallback: React.createElement('View', { testID: 'suspended-controller' }) },
            React.createElement(Surface), React.createElement(Gate));
        const screen = await renderScreen(render());
        const controller = current!;
        const retired = vi.fn();
        const observation = controller.onRetire(retired);
        onTestFinished(async () => {
            observation.dispose();
            controller.dispose();
            await act(async () => { suspended.resolve(); });
        });
        expect(controller.isCurrent()).toBe(true);
        hidden = true;
        await screen.update(render());
        expect(screen.findByTestId('suspended-controller')).toBeTruthy();
        expect(CURRENT_ACCOUNT_LIFETIME.isCurrent()).toBe(true);
        expect(controller.isCurrent()).toBe(true);
        expect(retired).not.toHaveBeenCalled();
        expect(dispose).not.toHaveBeenCalled();
        await screen.unmount();
        expect(CURRENT_ACCOUNT_LIFETIME.isCurrent()).toBe(true);
        expect.soft(controller.isCurrent()).toBe(false);
        expect.soft(retired).toHaveBeenCalledTimes(1);
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('updates mounted handler bundles without withdrawing an entered request or the physical controller', async () => {
        let finish: (value: null) => void = () => {};
        const pending = new Promise<null>(resolve => { finish = resolve; });
        const firstDispose = vi.fn();
        const firstFactory: BoundPluginSurfaceMountedHostApiHandlersFactory = () => ({ handlers: { readComposer: () => pending }, dispose: firstDispose });
        const secondFactory: BoundPluginSurfaceMountedHostApiHandlersFactory = () => ({ handlers: { readComposer: () => null } });
        const hook = await renderHook((factory: BoundPluginSurfaceMountedHostApiHandlersFactory) =>
            useBoundPluginSurfaceController({ facts: FACTS, binding: { createMountedHostApiHandlers: factory } }),
        { initialProps: firstFactory });
        try {
            const incumbent = hook.getCurrent();
            const entered = incumbent.hostApi.handleRequest(request('readComposer', {}));
            const current = await hook.rerender(secondFactory);
            expect(current).toBe(incumbent);
            expect(incumbent.isCurrent()).toBe(true);
            expect(firstDispose).toHaveBeenCalledOnce();
            expect(await current.hostApi.handleRequest(request('readComposer', {}))).toBeNull();
            finish(null);
            expect(await entered).toBeNull();
        } finally { finish(null); await hook.unmount(); }
    });

    it('readmits added mounted methods and withdraws removed methods in the committed render', async () => {
        const readFactory: BoundPluginSurfaceMountedHostApiHandlersFactory = () => ({ handlers: { readComposer: () => null } });
        const focusFactory: BoundPluginSurfaceMountedHostApiHandlersFactory = () => ({ handlers: { focusComposer: () => null } });
        const hook = await renderHook((factory: BoundPluginSurfaceBinding['createMountedHostApiHandlers']) => {
            const controller = useBoundPluginSurfaceController({ facts: FACTS, binding: { createMountedHostApiHandlers: factory } });
            return { controller, renderedMethods: controller.admissionMethods };
        }, { initialProps: readFactory });
        try {
            const initial = hook.getCurrent();
            const current = await hook.rerender(focusFactory);
            expect(current.controller).toBe(initial.controller);
            expect(current.renderedMethods).toContain('focusComposer');
            expect(current.renderedMethods).not.toContain('readComposer');
            expect(current.controller.installedMethods).toContain('focusComposer');
        } finally { await hook.unmount(); }
    });

    it('renders the current presentation binding after a same-method bundle replacement without a render loop', async () => {
        let presentation: { isCurrent(): boolean } | undefined;
        const makeFactory = () => () => {
            let current = true;
            presentation = { isCurrent: () => current };
            return { handlers: {}, dispose: () => { current = false; } };
        };
        let renders = 0;
        const firstFactory = makeFactory();
        const secondFactory = makeFactory();
        const hook = await renderHook((factory: BoundPluginSurfaceBinding['createMountedHostApiHandlers']) => {
            renders += 1;
            const controller = useBoundPluginSurfaceController({ facts: FACTS, binding: { createMountedHostApiHandlers: factory } });
            // The physical Host captures its entity-drag presentation binding
            // after constructing the controller, before committed layout work.
            return { controller, presentation };
        }, { initialProps: firstFactory });
        try {
            const first = hook.getCurrent();
            const before = renders;
            const second = await hook.rerender(secondFactory);
            expect(second.controller).toBe(first.controller);
            expect(first.presentation?.isCurrent()).toBe(false);
            expect(second.presentation?.isCurrent()).toBe(true);
            expect(renders - before).toBe(2);
            const committed = renders;
            await hook.rerender(secondFactory);
            expect(renders - committed).toBe(1);
        } finally { await hook.unmount(); }
    });

    it('activates and updates a mounted current-UI handler only after its controller commits, then retires it with that controller', async () => {
        const activate = vi.fn();
        const setCurrentUiContextEligibility = vi.fn();
        const dispose = vi.fn();
        const buildMountedHandlers = vi.fn(() => Object.freeze({
            handlers: {},
            activate,
            setCurrentUiContextEligibility,
            dispose,
        }));

        const hook = await renderHook(
            (focusEligible: boolean) => {
                const controller = useBoundPluginSurfaceController({
                    facts: FACTS,
                    binding: {
                        createMountedHostApiHandlers: buildMountedHandlers as never,
                    },
                });
                // This mirrors the physical host's post-commit focus observer.
                // It must update data on the exact committed controller rather
                // than replace the controller or retain plugin enrichment.
                React.useEffect(() => {
                    (controller as unknown as Readonly<{
                        setCurrentUiContextEligibility?: (eligible: boolean) => void;
                    }>).setCurrentUiContextEligibility?.(focusEligible);
                }, [controller, focusEligible]);
                return controller;
            },
            { initialProps: true },
        );

        expect(buildMountedHandlers).toHaveBeenCalledTimes(1);
        expect(activate).toHaveBeenCalledTimes(1);
        expect(setCurrentUiContextEligibility).toHaveBeenLastCalledWith(true);

        await hook.rerender(false);
        expect(buildMountedHandlers).toHaveBeenCalledTimes(1);
        expect(setCurrentUiContextEligibility).toHaveBeenLastCalledWith(false);

        await hook.unmount();
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('does not activate a mounted handler while constructing an uncommitted controller', () => {
        const activate = vi.fn();
        const dispose = vi.fn();
        const controller = createBoundPluginSurfaceController({
            facts: FACTS,
            binding: {
                createMountedHostApiHandlers: (() => Object.freeze({
                    handlers: {},
                    activate,
                    dispose,
                })) as never,
            },
        });

        // Controller construction is the same render-time work an abandoned
        // React render performs. Registration must wait for the hook effect.
        expect(activate).not.toHaveBeenCalled();
        controller.dispose();
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('does not admit plugin Resources when only host reads have a readable capability', async () => {
        const controller = createBoundPluginSurfaceController({
            // The selected-member capability is an admission fact. A sibling
            // projection cannot make this mount read or watch Resources.
            facts: {
                ...FACTS,
                resourceCapability: { readable: false, dynamic: false },
            },
        });

        expect(controller.installedMethods).toContain('readResource');
        expect(controller.installedMethods).toContain('watchResource');
        await expect(controller.hostApi.handleRequest(request('readResource', {
            resource: 'sibling-or-static-resource',
        }))).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['plugin_resource_transport_unavailable'],
        });
    });

    it('installs only snapshot reads for a readable non-dynamic selected Resource capability', async () => {
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                resourceCapability: { readable: true, dynamic: false },
            },
        });

        expect(controller.installedMethods).toContain('readResource');
        expect(controller.installedMethods).toContain('watchResource');
        await expect(controller.hostApi.handleRequest(request('watchResource', {
            resource: 'static-resource', subscriptionId: 'static-plugin-watch',
        }))).resolves.toMatchObject({ code: 'unavailable' });
        // This remains an envelope-only transport operation, so it is never
        // advertised in `version().methods`; without watch ownership it is not
        // installed behind that transport path either.
        expect(controller.installedMethods).not.toContain('unsubscribeResource');
        const unsupportedRequest = {
            ...request('disposeHostResource', { subscriptionId: 'static-resource' }),
            method: 'unsubscribeResource',
        };
        expect(Reflect.apply(controller.hostApi.handleRequest, controller.hostApi, [unsupportedRequest])).toEqual({
            code: 'unsupported_method',
            diagnostics: ['host_api_method_not_installed:unsubscribeResource'],
        });
    });

    it('installs snapshot and invalidation methods only for a dynamic selected Resource capability', async () => {
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                resourceCapability: { readable: true, dynamic: true },
            },
        });

        expect(controller.installedMethods).toContain('readResource');
        expect(controller.installedMethods).toContain('watchResource');
        // Disposal is intentionally a transport operation rather than an
        // advertised author method. Dynamic capability installs its handler
        // behind that private envelope path.
        expect(controller.installedMethods).not.toContain('unsubscribeResource');
        await expect(controller.hostApi.handleRequest(request('disposeHostResource', {
            subscriptionId: 'dynamic-resource',
        }))).resolves.toBeNull();
    });

    it('settles pending Send and Resource calls on Account retirement and serves the next calls in the same mount', async () => {
        const { useActiveServerAccountScopeLifetime } = await import('@/sync/store/hooks');
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot }
            = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { createCanonicalPluginReactNativeHostApiAdapter } = await import('../reactNative/hostApi');
        const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        onTestFinished(() => {
            retireActiveServerAccountScopeLifetime();
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailability);
        });
        storage.setState({ profileScope: CURRENT_ACCOUNT_LIFETIME.scope });
        publishAppliedActiveServerSnapshot({ serverId: FACTS.serverId, serverUrl: 'https://bound-host.test', generation: 1 });

        const sent = { supported: true, result: { ok: true, result: { sent: true } } } as const;
        const read = { supported: true, result: { ok: true,
            resource: { pluginId: FACTS.pluginId, localId: 'review-summary' }, kind: 'asset',
            contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=',
        } } as const;
        const pendingSend = createDeferred<typeof sent>();
        const pendingRead = createDeferred<typeof read>();
        const executeContributedAction = vi.fn<NonNullable<BoundPluginSurfaceBinding['executeContributedAction']>>()
            .mockImplementationOnce(() => pendingSend.promise).mockResolvedValue(sent);
        const readResource = vi.fn<PluginSurfaceResourceReadTransport>()
            .mockImplementationOnce(() => pendingRead.promise).mockResolvedValue(read);
        const hook = await renderHook(() => {
            const accountLifetime = useActiveServerAccountScopeLifetime();
            const controller = useBoundPluginSurfaceController({
                facts: { ...FACTS, accountLifetime },
                binding: { executeContributedAction, readResource },
            });
            return React.useMemo(() => createCanonicalPluginReactNativeHostApiAdapter({
                surface: createPluginSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: FACTS.pluginId, localId: FACTS.contributionId }, container: 'appPage' },
                }),
                requestSurface: controller.surfaceContext,
                handleRequest: controller.hostApi.handleRequest,
                installedMethods: controller.installedMethods,
                isCurrent: controller.isCurrent,
            }), [controller]);
        });
        const old = hook.getCurrent();
        let sendOutcome: unknown = 'pending';
        let readOutcome: unknown = 'pending';
        const send = (api: typeof old.api) => api.executeAction('send', {});
        const readSummary = (api: typeof old.api) => api.readResource('review-summary');
        try {
            const oldSend = send(old.api).then(value => { sendOutcome = value; }, error => { sendOutcome = error; });
            const oldRead = readSummary(old.api).then(value => { readOutcome = value; }, error => { readOutcome = error; });
            await act(async () => {});
            expect(executeContributedAction).toHaveBeenCalledTimes(1);
            expect(readResource).toHaveBeenCalledTimes(1);
            expect(sendOutcome).toBe('pending');
            expect(readOutcome).toBe('pending');

            await act(async () => { retireActiveServerAccountScopeLifetime(); });
            expect.soft(sendOutcome).toMatchObject({ code: 'stale_surface' });
            expect.soft(readOutcome).toMatchObject({ code: 'stale_surface' });
            await expect(send(old.api)).rejects.toMatchObject({ code: 'stale_surface' });
            const rebound = hook.getCurrent();
            await expect(send(rebound.api)).resolves.toEqual({ sent: true });
            await expect(readSummary(rebound.api)).resolves.toMatchObject({ bytes: new Uint8Array([123, 125]) });
            expect(executeContributedAction).toHaveBeenCalledTimes(2);
            expect(readResource).toHaveBeenCalledTimes(2);

            pendingSend.resolve(sent);
            pendingRead.resolve(read);
            await Promise.all([oldSend, oldRead]);
            expect(sendOutcome).toMatchObject({ code: 'stale_surface' });
            expect(readOutcome).toMatchObject({ code: 'stale_surface' });
            rebound.dispose();
        } finally {
            pendingSend.resolve(sent);
            pendingRead.resolve(read);
            old.dispose();
            await hook.unmount();
        }
    });

    it('fences the facade when the captured Account lifetime retires', async () => {
        let accountCurrent = true;
        let retireController: (() => void) | undefined;
        const publication = {
            publish: vi.fn(() => true),
            clear: vi.fn(),
            restore: vi.fn(),
            dispose: vi.fn(),
        };
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                accountLifetime: {
                    scope: { serverId: 'server-1', accountId: 'account-a' },
                    isCurrent: () => accountCurrent,
                    onRetire: (cancel) => {
                        retireController = cancel;
                        return { dispose() {} };
                    },
                },
            },
            binding: {
                createMountedHostApiHandlers: (() => ({
                    handlers: {},
                    currentUiContext: publication,
                })) as never,
            },
        });

        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Account-scoped issue' } },
        })))).resolves.toBeNull();

        accountCurrent = false;
        expect(retireController).toBeTypeOf('function');
        retireController!();

        expect(controller.hostApi.handleRequest(request('context'))).toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
        expect(publication.dispose).toHaveBeenCalledTimes(1);
    });

    it('inherits parent mount retirement so a retained targeted child aborts its own Resource work', async () => {
        let parentCurrent = true;
        let retireParent: (() => void) | undefined;
        let resourceSignal: AbortSignal | undefined;
        let settleRead: ((value: Awaited<ReturnType<PluginSurfaceResourceReadTransport>>) => void) | undefined;
        const publication = {
            publish: vi.fn(() => true),
            clear: vi.fn(),
            restore: vi.fn(),
            dispose: vi.fn(),
        };
        const controller = createBoundPluginSurfaceController({
            facts: {
                ...FACTS,
                parentLifetime: {
                    isCurrent: () => parentCurrent,
                    onRetire: (cancel) => {
                        retireParent = cancel;
                        return { dispose() {} };
                    },
                },
            },
            binding: {
                readResource: ((_machineId, options) => {
                    resourceSignal = options.signal;
                    return new Promise((resolve) => { settleRead = resolve; });
                }) as PluginSurfaceResourceReadTransport,
                createMountedHostApiHandlers: (() => ({
                    handlers: {},
                    currentUiContext: publication,
                })) as never,
            },
        });

        await expect(Promise.resolve(controller.hostApi.handleRequest(request('publishCurrentUiContext', {
            enrichment: { entity: { kind: 'issue', label: 'Parent-scoped issue' } },
        })))).resolves.toBeNull();

        const pending = Promise.resolve(controller.hostApi.handleRequest(request('readResource', {
            resource: 'review-summary',
        })));
        expect(resourceSignal?.aborted).toBe(false);

        parentCurrent = false;
        expect(retireParent).toBeTypeOf('function');
        retireParent!();

        // A parent callback retained during offline presentation must not leave
        // B's mounted transport live. The child owns its abort controller, but
        // its sole parent lifetime source is the incumbent controller.
        expect(resourceSignal?.aborted).toBe(true);
        expect(controller.hostApi.handleRequest(request('context'))).toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
        expect(publication.dispose).toHaveBeenCalledTimes(1);

        settleRead!({
            supported: true,
            result: {
                ok: true,
                resource: { pluginId: FACTS.pluginId, localId: 'review-summary' },
                kind: 'asset',
                contentType: 'application/json',
                digest: `sha256:${'a'.repeat(64)}`,
                bytesBase64: 'e30=',
            },
        });
        await expect(pending).resolves.toEqual({
            // Existing Resource cancellation maps to unavailable, while a new
            // post-retirement request above is the typed stale-surface path.
            code: 'unavailable',
            diagnostics: ['plugin_surface_retired'],
        });
    });
});

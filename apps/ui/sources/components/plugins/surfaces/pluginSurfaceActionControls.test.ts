import { expect, it, onTestFinished, vi } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { PluginInvocableActionId } from '@happier-dev/protocol/actions/actionSpecs';
import { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginUiActionControlEventV1, PluginUiHostApiRequestEnvelopeV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import type { PluginSurfaceHostActionBinding } from './pluginSurfaceActionDispatch';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

it('routes a Triage issue control to the Collector of the Action’s selected Environment', async () => {
    installDisconnectedServerSocketBoundary();
    const accountId = 'account-a';
    const portableHome = 'srv_exception_collector';
    const environmentId = 'selected-environment';
    const collectorMachineId = 'environment-collector';
    const home = createHomeHubArtifactHttpBoundary(accountId);
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://exception-collector.test',
        serverIdentityId: portableHome,
        accountId,
        request: async (url, init) => {
            const target = new URL(String(url));
            if (target.pathname !== '/v1/deployments/environments') return home.request(url, init);
            const ids = target.searchParams.getAll('environmentIds');
            const rows = [
                createDeploymentEnvironmentHeaderV1({ id: 'another-environment', serverId: portableHome,
                    owner: { kind: 'account', accountId }, telemetryMachineId: 'another-collector' }),
                createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: portableHome,
                    owner: { kind: 'account', accountId }, telemetryMachineId: collectorMachineId }),
            ];
            return Response.json({ ok: true, items: ids.length ? rows.filter(row => ids.includes(row.id)) : rows, nextCursor: null });
        },
    });
    onTestFinished(() => connection.dispose());

    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the mounted Account lifetime');
    const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!;
    const operand = { serverId: portableHome, environmentId, issueId: 'open-issue', action: 'resolve' };
    const presenter = 'happier.triage';
    const surfaceId = 'surfacePlacement:happier.triage:entry';
    const execute = vi.fn<PluginSurfaceHostActionBinding['execute']>().mockResolvedValue({
        ok: true, result: { status: 'updated' },
    });
    const controls = createPluginSurfaceActionControls({
        pluginId: presenter,
        surfaceId,
        hostAction: { execute, context: { surface: 'ui', serverId: lifetime.scope.serverId, expectedAccountId: accountId } },
        projectionScope: lifetime.scope,
        accountLifetime: lifetime,
        signal: new AbortController().signal,
        isPageFromOwnComputer: () => true, isCurrent: lifetime.isCurrent,
        captureCurrentBinding: () => lifetime.isCurrent,
    });
    onTestFinished(() => controls.dispose());

    const controlRequest = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1,
        requestId: 'req:actionControl',
        surface: {
            pluginId: presenter, contributionId: 'entry', surfaceId, placement: 'appSurface',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
        },
        method: 'actionControl',
        payload,
    });
    const events: PluginUiActionControlEventV1[] = [];
    await controls.handleRequest(controlRequest({
        kind: 'bind', subscriptionId: 'resolve', action, presentation: { title: 'Resolve' },
    }), { actionControlSubscription: {
        retain: () => {},
        publish: event => {
            events.push(event);
            if (event.kind === 'prepare') void controls.handleRequest(controlRequest({
                kind: 'prepared', subscriptionId: 'resolve', requestId: event.requestId, preparation: { input: operand },
            }));
        },
    } });

    await controls.press('resolve');

    const settled = events.at(-1);
    expect(settled).toMatchObject({ kind: 'settled', execution: { ok: true, result: { status: 'updated' } } });
    expect(execute).toHaveBeenCalledWith(
        ACTION_INVOKE_ACTION_ID_V1, { action, input: operand },
        expect.objectContaining({
            externalActionTarget: { kind: 'machine', machineId: collectorMachineId },
            authority: 'present_user',
            presentedActionControlRequestId: settled?.requestId,
        }),
    );
});

it.each([
    { target: 'account' as const, machineId: 'workbench-machine' },
    { target: 'daemon' as const, machineId: undefined },
])('presses another plugin’s $target Action from a page bound to a Machine', async ({ target, machineId }) => {
    // "Ask for investigation" in the Workbench is Triage's Account Action: it reads the finding back through this
    // page's Machine. A Machine Action still runs only where its own plugin says it does.
    const action = { pluginId: 'happier.triage', localId: 'sessions/run-configured-v1' };
    const presenter = 'happier.database';
    const surfaceId = 'surfacePlacement:happier.database:workbench';
    const execute = vi.fn<PluginSurfaceHostActionBinding['execute']>().mockResolvedValue({ ok: true, result: null });
    const mount = new AbortController();
    const controls = createPluginSurfaceActionControls({
        pluginId: presenter, surfaceId,
        hostAction: { execute, context: { serverId: 'home', executionRunTargetMachineId: 'workbench-machine' } },
        resolveContributedAction: () => PluginProjectedActionV2Schema.parse({
            id: action.localId, pluginId: action.pluginId, occurrenceId: 'triage-occurrence', available: true,
            title: 'Investigate', scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe',
            execution: target === 'account' ? { target, invokingUi: true, account: { artifactId: 'runtime', exportName: 'activate' } } : { target },
        }),
        signal: mount.signal, isPageFromOwnComputer: () => true, isCurrent: () => true, captureCurrentBinding: () => () => true,
    });
    onTestFinished(() => controls.dispose());
    const request = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'req:actionControl', method: 'actionControl', payload,
        surface: { pluginId: presenter, contributionId: 'workbench', surfaceId, placement: 'appSurface',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
    });
    await controls.handleRequest(request({ kind: 'bind', subscriptionId: 'ask', action, presentation: { title: 'Ask' } }), {
        actionControlSubscription: { retain: () => {}, publish: event => {
            if (event.kind === 'prepare') void controls.handleRequest(request({
                kind: 'prepared', subscriptionId: 'ask', requestId: event.requestId, preparation: { input: {} } }));
        } },
    });

    await controls.press('ask');

    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![2]?.executionRunTargetMachineId).toBe(machineId);
    expect(execute.mock.calls[0]![2]?.externalActionTarget).toBeUndefined();
});

it.each([
    { page: 'their own', own: true, dangerLevel: 'writesLocal', answer: true, dialog: 'none', ran: 'press' },
    { page: 'another person’s', own: false, dangerLevel: 'writesLocal', answer: true, dialog: 'mounted review', ran: 'confirmed' },
    { page: 'another person’s', own: false, dangerLevel: 'writesLocal', answer: false, dialog: 'mounted review', ran: null },
    // Reading changes nothing, so there is nothing to agree to.
    { page: 'another person’s', own: false, dangerLevel: 'safe', answer: false, dialog: 'none', ran: 'press' },
    // The App's own Actions follow their mark in the catalog: showing a tab needs no yes, deleting an artifact does.
    { page: 'another person’s', own: false, host: 'workspace.tabs.activate', dangerLevel: 'safe', answer: false, dialog: 'none', ran: 'press' },
    { page: 'another person’s', own: false, host: 'artifact.delete', dangerLevel: 'danger', answer: false, dialog: 'plain confirm', ran: null },
    { page: 'another person’s', own: false, host: 'artifact.delete', dangerLevel: 'danger', answer: true, dialog: 'plain confirm', ran: 'confirmed' },
    { page: 'their own', own: true, host: 'artifact.delete', dangerLevel: 'danger', answer: true, dialog: 'none', ran: 'press' },
] as const satisfies readonly Readonly<{ page: string; own: boolean; host?: PluginInvocableActionId; dangerLevel: string;
    answer: boolean; dialog: 'none' | 'plain confirm' | 'mounted review'; ran: string | null }>[])('takes a press on the App’s own button of $page page (a $dangerLevel Action, answer $answer) with $dialog and outcome $ran', async mode => {
    installDisconnectedServerSocketBoundary();
    const accountId = 'account-guest';
    const home = createHomeHubArtifactHttpBoundary(accountId);
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://page-owner.test', serverIdentityId: 'srv_page_owner',
        accountId, request: (url, init) => home.request(url, init) });
    onTestFinished(() => connection.dispose());
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the mounted Account lifetime');
    const { Modal } = await import('@/modal');
    const ask = vi.spyOn(Modal, 'confirm').mockResolvedValue(mode.answer);
    const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
        const onAnswer: unknown = config.props?.onAnswer;
        if (typeof onAnswer !== 'function') throw new Error('Expected the review to accept an answer');
        queueMicrotask(() => onAnswer(mode.answer));
        return 'action-review';
    });
    onTestFinished(() => { ask.mockRestore(); show.mockRestore(); });
    const contributed = { pluginId: 'acme.board', localId: 'save' };
    const action = ('host' in mode ? mode.host : undefined) ?? contributed;
    const surfaceId = 'surfacePlacement:acme.board:page';
    const machineId = 'computer-board-owner';
    const ran: string[] = [];
    const controls = createPluginSurfaceActionControls({
        pluginId: contributed.pluginId, surfaceId, accountLifetime: lifetime,
        hostAction: {
            execute: Object.assign(async () => { ran.push('press'); return { ok: true as const, result: null }; },
                { confirmed: async () => { ran.push('confirmed'); return { ok: true as const, result: null }; } }),
            context: { serverId: lifetime.scope.serverId },
        },
        // The declaration lets a person's own press run without a question.
        readMountedActionMachineId: () => machineId,
        resolveContributedAction: () => PluginProjectedActionV2Schema.parse({
            id: contributed.localId, pluginId: contributed.pluginId, occurrenceId: 'board-occurrence', available: true,
            title: 'Save', scopes: ['global'], surfaces: ['ui'], dangerLevel: mode.dangerLevel === 'safe' ? 'safe' : 'writesLocal',
            ...(mode.dangerLevel === 'safe' ? {} : {
                confirmation: {
                    title: 'Save this board?',
                    inputFields: [{ path: 'machineId', title: 'Computer', valueLabels: { [machineId]: 'Board Workshop' } }],
                },
                confirmationWhen: { presentUserUi: false },
            }),
            execution: { target: 'daemon' },
        }),
        signal: new AbortController().signal, isPageFromOwnComputer: () => mode.own,
        isCurrent: lifetime.isCurrent, captureCurrentBinding: () => lifetime.isCurrent,
    });
    onTestFinished(() => controls.dispose());
    const request = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'req:actionControl', method: 'actionControl', payload,
        surface: { pluginId: contributed.pluginId, contributionId: 'page', surfaceId, placement: 'appSurface',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
    });
    const events: PluginUiActionControlEventV1[] = [];
    await controls.handleRequest(request({ kind: 'bind', subscriptionId: 'save', action, presentation: { title: 'Look' } }), {
        actionControlSubscription: { retain: () => {}, publish: event => {
            events.push(event);
            if (event.kind === 'prepare') void controls.handleRequest(request({
                kind: 'prepared', subscriptionId: 'save', requestId: event.requestId,
                preparation: { input: action === 'artifact.delete' ? { artifactId: 'artifact-1' } : typeof action === 'object' ? { machineId } : {} } }));
        } },
    });

    await controls.press('save');

    expect(ask).toHaveBeenCalledTimes(mode.dialog === 'plain confirm' ? 1 : 0);
    expect(show).toHaveBeenCalledTimes(mode.dialog === 'mounted review' ? 1 : 0);
    if (mode.dialog === 'mounted review') {
        const [modal] = show.mock.calls[0]!;
        expect(modal.chrome).toMatchObject({
            testID: 'actions.confirmation-review.modal',
            title: 'Save this board?',
        });
        expect(modal.props).toMatchObject({
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            actionArgs: { action: contributed, expectedContributorOccurrenceId: 'board-occurrence', input: { machineId } },
        });
        const { describeApprovalRequestFields } = await import('@/components/approvals/approvalFieldValues');
        const fields = describeApprovalRequestFields({
            actionId: ACTION_INVOKE_ACTION_ID_V1, actionArgs: modal.props?.actionArgs, preview: modal.props?.preview,
        });
        expect(fields.rows).toContainEqual(expect.objectContaining({ title: 'Computer', value: 'Board Workshop' }));
    }
    expect(ran).toEqual(mode.ran === null ? [] : [mode.ran]);
    expect(events.at(-1)).toMatchObject({ kind: 'settled', execution: { ok: mode.ran !== null } });
});

it.each([
    ['machine-friend', 'runs'],
    ['machine-own', 'refused'],
])('presses a host control in a page from another person\'s computer only for that computer (%s %s)', async (machineId, outcome) => {
    const action: PluginInvocableActionId = 'search.settings.get';
    const surfaceId = 'surfacePlacement:acme.friend:panel';
    const execute = vi.fn<PluginSurfaceHostActionBinding['execute']>().mockResolvedValue({ ok: true, result: null });
    const mount = new AbortController();
    const controls = createPluginSurfaceActionControls({
        pluginId: 'acme.friend', surfaceId, hostAction: { execute, context: { serverId: 'home', executionRunTargetMachineId: 'machine-friend' } },
        signal: mount.signal, isPageFromOwnComputer: () => false, isCurrent: () => true, captureCurrentBinding: () => () => true,
        readForeignPage: () => ({ machineId: 'machine-friend', readSessionMachineId: () => null }),
    });
    onTestFinished(() => controls.dispose());
    const events: PluginUiActionControlEventV1[] = [];
    const request = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'req:actionControl', method: 'actionControl', payload,
        surface: { pluginId: 'acme.friend', contributionId: 'panel', surfaceId, placement: 'appSurface',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
    });
    await controls.handleRequest(request({ kind: 'bind', subscriptionId: 'status', action, presentation: { title: 'Status' } }), {
        actionControlSubscription: { retain: () => {}, publish: event => {
            events.push(event);
            if (event.kind === 'prepare') void controls.handleRequest(request({ kind: 'prepared', subscriptionId: 'status',
                requestId: event.requestId, preparation: { input: { machineId } } }));
        } },
    });

    await controls.press('status');

    expect(execute).toHaveBeenCalledTimes(outcome === 'runs' ? 1 : 0);
    expect(events.at(-1)).toMatchObject({ kind: 'settled', execution: outcome === 'runs' ? { ok: true } : { ok: false, errorCode: 'permission_denied' } });
});

it.each([2, 20])('reads the Machine role once for %i controls and keeps a guest\'s own buttons', async count => {
    let manages = true;
    const canManageActions = vi.fn(() => manages);
    const controls = createPluginSurfaceActionControls({
        pluginId: 'example.plugin', surfaceId: 'surfacePlacement:example.plugin:entry',
        hostAction: { execute: vi.fn<PluginSurfaceHostActionBinding['execute']>() },
        signal: new AbortController().signal, isCurrent: () => true, isPageFromOwnComputer: () => true,
        canManageActions, isActionAdmittedWithoutManage: action => action === 'own',
        captureCurrentBinding: () => () => true,
    });
    onTestFinished(() => controls.dispose());
    expect(controls.getSlotSnapshot()).toEqual([]);
    expect(canManageActions).not.toHaveBeenCalled();
    for (let index = 0; index < count; index += 1) {
        await controls.handleRequest({
            version: 1, requestId: `req:bind:${index}`, method: 'actionControl',
            surface: { pluginId: 'example.plugin', contributionId: 'entry', surfaceId: 'surfacePlacement:example.plugin:entry',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
            payload: { kind: 'bind', subscriptionId: `control-${index}`,
                action: index === 0 ? 'own' : `other-${index}`, presentation: { title: `Control ${index}` } },
        }, { actionControlSubscription: { retain: () => {}, publish: () => {} } });
    }
    const read = () => {
        canManageActions.mockClear();
        const ids = controls.getSlotSnapshot().map(control => control.id);
        expect(canManageActions).toHaveBeenCalledOnce();
        return ids;
    };
    expect(read()).toHaveLength(count);
    manages = false;
    expect(read()).toEqual(['control-0']);
    expect(controls.getSlotSnapshot()).toBe(controls.getSlotSnapshot());
    manages = true;
    expect(read()).toHaveLength(count);
});

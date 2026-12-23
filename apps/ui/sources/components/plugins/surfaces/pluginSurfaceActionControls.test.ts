import { expect, it, onTestFinished, vi } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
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
        isCurrent: lifetime.isCurrent,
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

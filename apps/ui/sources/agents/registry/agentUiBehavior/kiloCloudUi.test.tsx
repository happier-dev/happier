import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installNewSessionComponentsCommonModuleMocks } from '@/components/sessions/new/components/newSessionComponentsTestHelpers';

installNewSessionComponentsCommonModuleMocks();
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);
const controllerAction = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...original,
        createFrontDoorActionExecute: () => original.createFrontDoorActionExecute({ execute: controllerAction }),
    };
});
// The person chose no connected account, so Kilo's own sign-in pays. AgentCloudReadiness.test.tsx reads that choice for real.
vi.mock('@/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness', () => ({
    readControllerConnectedAccountReadiness: async () => ({ kind: 'unselected' }),
}));
vi.mock('@/sync/ops/actions/actionAccountContext', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>(),
    captureLazyActionAccountContext: async () => ({ assertCurrent() {}, dispose() {} }),
}));
const { resolveAgentUiBehavior } = await import('../registryUiBehavior');
const { AgentCloudReadiness } = await import('../AgentCloudReadiness');
const { AgentCloudEnvironmentFields } = await import('@/components/sessions/new/placement/AgentCloudEnvironmentFields');

describe('Kilo Cloud Where', () => {
    it('shows the selected Controller’s payer and collects the repository and branch', async () => {
        controllerAction.mockResolvedValue({ ok: true, result: { items: [{
            targetKey: 'backend:kilo', enabled: true, label: 'Kilo', readiness: 'ready',
            cloudSupport: 'supported', cloudPayerScope: 'organization',
        }] } });
        const declaration = resolveAgentUiBehavior('kilo').cloud;
        if (!declaration) throw new Error('Expected the mounted Kilo repository placement');
        const translate = (key: string) => key;
        const draftChange = vi.fn();
        const screen = await renderScreen(<>
            <AgentCloudReadiness declaration={declaration} translate={translate} controllerProps={{
                machineId: 'controller', scope: { serverId: 'home', accountId: 'account' }, targetKey: 'backend:kilo',
                controller: 'ready', awaitingWake: false, awaitingPreparation: false, openAgentSetup() {},
            }} />
            <AgentCloudEnvironmentFields environment={declaration.environment} savedId="" onSelection={draftChange} translate={translate} />
        </>);
        expect(screen.getTextContent()).toContain('newSession.kiloCloud.organization');
        await React.act(async () => screen.changeTextByTestId('new-session-kilo-cloud-repository', 'example-org/repo'));
        await React.act(async () => screen.changeTextByTestId('new-session-kilo-cloud-branch', 'feature/ref'));
        expect(draftChange).toHaveBeenLastCalledWith({ repository: { repo: 'example-org/repo', branch: 'feature/ref' } });
        expect(controllerAction).toHaveBeenCalledTimes(1);
        expect(controllerAction).toHaveBeenCalledWith('agents.backends.list', {
            machineId: 'controller', cloudTargetKey: 'backend:kilo',
        }, expect.objectContaining({ serverId: 'home' }));
        await screen.unmount();
    });
});

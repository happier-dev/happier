import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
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
const { resolveCloudPlacementUi } = await import('../agentCloudUi');

describe('Kilo Cloud Where', () => {
    it('shows the selected Controller’s payer and collects the repository and branch', async () => {
        controllerAction.mockResolvedValue({ ok: true, result: { items: [{
            targetKey: 'backend:kilo', enabled: true, label: 'Kilo', readiness: 'ready',
            cloudSupport: 'supported', cloudPayerScope: 'organization',
        }] } });
        const contribution = resolveCloudPlacementUi({ cloudSession: true, identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.kilo });
        expect(contribution?.Repository).toBeDefined();
        if (!contribution?.Repository) throw new Error('Expected the mounted Kilo repository placement');
        const draftChange = vi.fn();
        const screen = await renderScreen(<>
            <contribution.Readiness machineId="controller" scope={{ serverId: 'home', accountId: 'account' }}
                targetKey="backend:kilo" controller="ready" awaitingWake={false} awaitingPreparation={false} openAgentSetup={() => {}} />
            <contribution.Repository value={undefined} onChange={draftChange} />
        </>);
        expect(screen.getTextContent()).toContain('newSession.kiloCloud.organization');
        await React.act(async () => screen.changeTextByTestId('new-session-kilo-cloud-repository', 'example-org/repo'));
        await React.act(async () => screen.changeTextByTestId('new-session-kilo-cloud-branch', 'feature/ref'));
        expect(draftChange).toHaveBeenLastCalledWith({ repo: 'example-org/repo', branch: 'feature/ref' });
        expect(controllerAction).toHaveBeenCalledTimes(1);
        expect(controllerAction).toHaveBeenCalledWith('agents.backends.list', {
            machineId: 'controller', cloudTargetKey: 'backend:kilo',
        }, expect.objectContaining({ serverId: 'home' }));
        await screen.unmount();
    });
});

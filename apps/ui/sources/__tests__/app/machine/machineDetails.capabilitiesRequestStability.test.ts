import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installTerminalRouteCommonModuleMocks } from '@/__tests__/routes/(app)/terminal/terminalRouteTestHelpers';
import { arrangeMachineDetailsHomeForTests, initializeMachineDetailsRuntimeForTests } from './machineDetailsRuntimeHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { CHECKLIST_IDS } from '@happier-dev/protocol/checklists';

// The machine's detected tools are the Terminal sub-page's to ask for (MPG-10).
const route = { params: { id: 'machine-1', page: 'terminal' } as Record<string, string> };
installTerminalRouteCommonModuleMocks({
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => route.params }).module,
});
const network = await initializeMachineDetailsRuntimeForTests();
const MachineDetailScreen = (await import('@/components/machines/page/MachineSubPageScreen')).MachineSubPageScreen;
const { MachinePageScreen } = await import('@/components/machines/page/MachinePageScreen');
const { buildMachineTerminalCapabilitiesRequest } = await import('@/capabilities/requests');

let home: Awaited<ReturnType<typeof arrangeMachineDetailsHomeForTests>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await home?.dispose();
    home = undefined;
    route.params = { id: 'machine-1', page: 'terminal' };
    network.resetRequests();
});

// The Terminal page asks only for its own tools (156a3e73a80), and only once presence answers reachable.
// The legacy whole-Machine checklist must stay unasked everywhere.
const detailsRequests = () => network.requests.filter(request =>
    request.method === RPC_METHODS.CAPABILITIES_DETECT
    && request.payload !== null && typeof request.payload === 'object'
    && (('checklistId' in request.payload && request.payload.checklistId === CHECKLIST_IDS.MACHINE_DETAILS)
        || ('requests' in request.payload && JSON.stringify(request.payload.requests).includes('tool.tmux'))),
);

describe('MachineDetailScreen capabilities request', () => {
    it('asks for the Terminal tools without issuing another detection on unchanged renders', async () => {
        const machine = createMachineFixture({ activeAt: Date.now() });
        home = await arrangeMachineDetailsHomeForTests(network, {
            serverUrl: 'https://machine-capabilities-stable.example.test',
            machines: [machine],
        });
        // Republish the Machine as Sync hydrated it: a bare fixture row has no content mode, so its Machine RPC is refused.
        const hydrated = () => home!.storage.getState().machines[machine.id] ?? machine;
        await publishMachineInventoryForTest({ serverId: home.home.id, accountId: home.home.accountId }, [hydrated()]);
        network.respond(RPC_METHODS.CAPABILITIES_DETECT, { protocolVersion: 1, results: {} });
        const screen = await home.render(MachineDetailScreen);
        // Mounting refreshes the Home's Machine list, which leaves presence unanswered until the next ingress;
        // the test stands in for the pushed presence answer until the refresh has settled.
        await vi.waitFor(async () => {
            await publishMachineInventoryForTest({ serverId: home!.home.id, accountId: home!.home.accountId }, [hydrated()]);
            expect(detailsRequests()).toHaveLength(1);
        }, { timeout: 5000 });
        await flushHookEffects({ cycles: 3, turns: 2 });
        expect(detailsRequests()).toHaveLength(1);
        expect(detailsRequests()[0]).toMatchObject({ serverUrl: home.home.serverUrl, targetId: 'machine-1', payload: buildMachineTerminalCapabilitiesRequest(machine.metadata?.platform) });
        expect(screen.findAllByProps({ testID: 'machine-sub-page-header-terminal' }).length).toBeGreaterThan(0);
        await screen.update(home.element(MachineDetailScreen));
        await flushHookEffects({ cycles: 3, turns: 2 });
        await screen.update(home.element(MachineDetailScreen));
        await flushHookEffects({ cycles: 3, turns: 2 });
        expect(detailsRequests()).toHaveLength(1);
    });

    it('detects capabilities on the requested Home rather than the previously focused Home', async () => {
        home = await arrangeMachineDetailsHomeForTests(network, {
            serverUrl: 'https://machine-capabilities-focused.example.test',
            machines: [createMachineFixture({ activeAt: Date.now() })],
        });
        const target = await network.addHome('https://machine-capabilities-requested.example.test', 'machine-viewer');
        await publishMachineInventoryForTest(
            { serverId: target.id, accountId: target.accountId },
            [createMachineFixture({ activeAt: Date.now() })],
        );
        route.params = { id: 'machine-1', serverId: target.id, page: 'terminal' };
        network.respond(RPC_METHODS.CAPABILITIES_DETECT, { protocolVersion: 1, results: {} });
        const screen = await home.render(MachineDetailScreen);
        await flushHookEffects({ cycles: 6, turns: 3 });
        expect(detailsRequests().length).toBeGreaterThan(0);
        expect(detailsRequests().map(request => ({
            requestedHome: request.serverUrl === target.serverUrl,
            requestedPrincipal: request.token === target.token,
        }))).toEqual(detailsRequests().map(() => ({
            requestedHome: true,
            requestedPrincipal: true,
        })));
        expect(screen.findAllByProps({ testID: 'machine-sub-page-header-terminal' }).length).toBeGreaterThan(0);
    });

    it('leaves detection to the Terminal page: the Overview asks the machine for none', async () => {
        home = await arrangeMachineDetailsHomeForTests(network, {
            serverUrl: 'https://machine-capabilities-overview.example.test',
            machines: [createMachineFixture({ activeAt: Date.now() })],
        });
        route.params = { id: 'machine-1' };
        network.respond(RPC_METHODS.CAPABILITIES_DETECT, { protocolVersion: 1, results: {} });
        const screen = await home.render(MachinePageScreen);
        await flushHookEffects({ cycles: 3, turns: 2 });
        // Settings owns the Terminal card since machine-surfaces-1204 b5 (166ab778ced).
        expect(screen.findAllByProps({ testID: 'machine-page-tab-body.overview' }).length).toBeGreaterThan(0);
        expect(screen.findAllByProps({ testID: 'machine-settings-terminal.card' })).toHaveLength(0);
        expect(detailsRequests()).toHaveLength(0);
    });
});

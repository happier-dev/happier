import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MachineAgentInventoryItemSchema} from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { AgentInstallJobSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

// Keep inventory, Account admission, setup, and row actions real beneath daemon HTTP/Socket.IO.
const network = await installSessionOpsNetworkBoundary();
const { createMachineAdministrationTargetSelectionMock } = await import('@/dev/testkit/mocks/machineAdministrationTargetSelection');
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
const { refreshMachineAgents } = await import('@/agents/machineAgents/useMachineAgents');
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { AgentMachinesSection } = await import('./AgentMachinesSection');
const { AgentSourceAndUpdatesSection } = await import('./AgentSourceAndUpdatesSection');
const { MachineAgentsSection } = await import('@/components/machines/agents/MachineAgentsSection');
const { AgentSetupForm } = await import('@/components/machines/agents/AgentSetupForm');

beforeEach(() => network.resetRequests());
afterEach(async () => {
    standardCleanup();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
    storage.setState(storage.getInitialState(), true);
});
afterAll(() => network.dispose());

it('offers retry after a cold inventory projection failure and recovers to the detected agent', async () => {
    const home = await network.addHome('https://agent-detail-cold-failure.example.test', 'cold-account');
    const scope = { serverId: home.id, accountId: 'cold-account' };
    const machine = createHydratedPlainMachineFixture({ id: 'cold-machine', accountId: scope.accountId, machine: { activeAt: Date.now() } });
    const emptyMachine = createHydratedPlainMachineFixture({ id: 'empty-machine', accountId: scope.accountId, machine: { activeAt: Date.now() } });
    storage.setState({ machineListByServerId: { [home.id]: [machine, emptyMachine] }, profileScope: scope });
    publishMachineActivityForTest([machine, emptyMachine]);
    let failed = true;
    const projection = PluginProjectionV2Schema.parse({
        v: 2, generation: 1, installedPackagesById: {},
        agentsById: { review: { id: 'review', title: 'Review', capabilities: {
            surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
        } } },
        actionsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
    });
    network.setRpcResponder(async ({ method, targetId }) => {
        if (method.includes('contributionRegistryProjection.describe')) {
            if (targetId === emptyMachine.id) return { protocolVersion: 1, projection: { ...projection, agentsById: {} } };
            if (failed) throw new Error('transport disconnected');
            return { protocolVersion: 1, projection };
        }
        if (method === 'capabilities.detect') return { protocolVersion: 1, results: {
            'cli.review': { ok: true, checkedAt: 12, data: MachineAgentInventoryItemSchema.parse({
                agentId: 'review', title: 'Review', managed: true, installed: false, version: null, latestVersion: null,
                update: { supported: false, command: null },
                signIn: { status: 'signedOut', required: true, loginSupport: 'login_terminal' },
                platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
            }) },
        } };
        return { jobs: [] };
    });
    const selection = createMachineAdministrationTargetSelectionMock({
        serverId: home.id, serverIdentityId: home.id, machines: [
            { machineId: machine.id, displayName: 'Workstation' }, { machineId: emptyMachine.id, displayName: 'Spare workstation' },
        ],
    });
    function Detail() {
        const targetSelection = selection.module.useMachineAdministrationTargetSelection('agents');
        return <AgentMachinesSection agentTitle="Review" agentId="review" pinnedVersion={null}
            serverId={home.id} targetSelection={targetSelection} testID="cold-agents" />;
    }
    const screen = await renderScreen(<Detail />);
    await vi.waitFor(() => expect(machineAgentInventoryStore.read(serverAccountScopedResourceKey(scope, 'machine-agents', machine.id)))
        .toMatchObject({ status: 'error', agents: [] }));
    await vi.waitFor(() => expect(machineAgentInventoryStore.read(serverAccountScopedResourceKey(scope, 'machine-agents', emptyMachine.id)))
        .toMatchObject({ status: 'ready', agents: [] }));
    await vi.waitFor(() => expect(screen.findByTestId('cold-agents:machine:cold-machine:action:checkAgain')).toBeTruthy());
    expect(screen.getTextContent()).not.toContain('machineAgents.checking');
    failed = false;
    await screen.pressByTestIdAsync('cold-agents:machine:cold-machine:action:checkAgain');
    await vi.waitFor(() => expect(screen.findByTestId('cold-agents:machine:cold-machine:action:install')).toBeTruthy());
    expect(screen.findByTestId('cold-agents:machine:cold-machine:action:checkAgain')).toBeNull();
});

it.each([
    ['settings', 'agents:machine:manual-machine:action:checkAgain'],
    ['machine', 'machine-agents.review.action.checkAgain'],
    ['setup', 'setup.failure.checkAgain'],
] as const)('recovers a refused update on the %s surface once the person updated it and checks again', async (surface, checkAgain) => {
    const home = await network.addHome(`https://manual-update-${surface}.example.test`, 'manual-account');
    const scope = { serverId: home.id, accountId: 'manual-account' };
    const machine = createHydratedPlainMachineFixture({ id: 'manual-machine', accountId: scope.accountId, machine: { activeAt: Date.now() } });
    storage.setState({ machineListByServerId: { [home.id]: [machine] }, profileScope: scope });
    publishMachineActivityForTest([machine]);
    let installed = { version: '1.0', checkedAt: 200 };
    const projection = PluginProjectionV2Schema.parse({
        v: 2, generation: 1, installedPackagesById: {},
        agentsById: { review: { id: 'review', title: 'Review', capabilities: {
            surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
        } } },
        actionsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
    });
    network.setRpcResponder(async ({ method }) => {
        if (method.includes('contributionRegistryProjection.describe')) return { protocolVersion: 1, projection };
        if (method === 'capabilities.detect') return { protocolVersion: 1, results: {
            'cli.review': { ok: true, checkedAt: installed.checkedAt, data: MachineAgentInventoryItemSchema.parse({
                agentId: 'review', title: 'Review', managed: false, installed: true, version: installed.version, latestVersion: '2.0',
                update: { supported: false, command: null },
                signIn: { status: 'signedIn', required: true, loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
            }) },
        } };
        if (method === 'daemon.agents.install.list') return { ok: true, jobs: [AgentInstallJobSchema.parse({
            jobId: 'refused-update', agentId: 'review', intent: 'update', executionScope: 'machine', startedAt: 100, steps: [], progress: [],
            done: true, outcome: { kind: 'failed', code: 'update_not_available', stepId: 'cli', message: 'Refused' },
        })] };
        return {};
    });
    const selection = createMachineAdministrationTargetSelectionMock({ serverId: home.id, serverIdentityId: home.id,
        machines: [{ machineId: machine.id, displayName: 'Workstation' }] });
    function Surface() {
        const targetSelection = selection.module.useMachineAdministrationTargetSelection('agents');
        if (surface === 'settings') return <AgentMachinesSection agentTitle="Review" agentId="review" pinnedVersion={null}
            serverId={home.id} targetSelection={targetSelection} testID="agents" />;
        if (surface === 'machine') return <MachineAgentsSection serverId={home.id} machineId={machine.id} machineName="Workstation" />;
        return <AgentSetupForm serverId={home.id} machineId={machine.id} machineName="Workstation" agentId="review" layout="full" testID="setup" />;
    }
    const screen = await renderScreen(<Surface />);
    await vi.waitFor(() => expect(screen.findByTestId(checkAgain)).toBeTruthy());
    const snapshot = () => machineAgentInventoryStore.read(serverAccountScopedResourceKey(scope, 'machine-agents', machine.id));
    const read = () => snapshot().agents[0];

    // Asking before the update is done changes nothing: the failure and its action stay.
    installed = { version: '1.0', checkedAt: 300 };
    await screen.pressByTestIdAsync(checkAgain);
    await vi.waitFor(() => expect(snapshot()).toMatchObject({ status: 'ready', lastCheckedAt: 300 }));
    expect(screen.findByTestId(checkAgain)).toBeTruthy();
    expect(read()?.job?.outcome?.kind).toBe('failed');

    installed = { version: '2.0', checkedAt: 400 };
    await screen.pressByTestIdAsync(checkAgain);
    await vi.waitFor(() => expect(read()).toMatchObject({ version: '2.0', state: 'ready', job: null }));
    await vi.waitFor(() => expect(screen.findByTestId(checkAgain)).toBeNull());
});

it('says a failed check once for several machines: one Try again in the section, none on the rows, and it asks them all again', async () => {
    const home = await network.addHome('https://agent-detail-many-failures.example.test', 'many-account');
    const scope = { serverId: home.id, accountId: 'many-account' };
    const first = createHydratedPlainMachineFixture({ id: 'first-machine', accountId: scope.accountId, machine: { activeAt: Date.now() } });
    const second = createHydratedPlainMachineFixture({ id: 'second-machine', accountId: scope.accountId, machine: { activeAt: Date.now() } });
    storage.setState({ machineListByServerId: { [home.id]: [first, second] }, profileScope: scope });
    publishMachineActivityForTest([first, second]);
    let failed = true;
    const projection = PluginProjectionV2Schema.parse({
        v: 2, generation: 1, installedPackagesById: {},
        agentsById: { review: { id: 'review', title: 'Review', capabilities: {
            surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
        } } },
        actionsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
    });
    network.setRpcResponder(async ({ method }) => {
        if (method.includes('contributionRegistryProjection.describe')) {
            if (failed) throw new Error('transport disconnected');
            return { protocolVersion: 1, projection };
        }
        if (method === 'capabilities.detect') return { protocolVersion: 1, results: {
            'cli.review': { ok: true, checkedAt: 12, data: MachineAgentInventoryItemSchema.parse({
                agentId: 'review', title: 'Review', managed: true, installed: false, version: null, latestVersion: null,
                update: { supported: false, command: null },
                signIn: { status: 'signedOut', required: true, loginSupport: 'login_terminal' },
                platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
            }) },
        } };
        return { jobs: [] };
    });
    const selection = createMachineAdministrationTargetSelectionMock({
        serverId: home.id, serverIdentityId: home.id, machines: [
            { machineId: first.id, displayName: 'Workstation' }, { machineId: second.id, displayName: 'Spare workstation' },
        ],
    });
    function Detail() {
        const targetSelection = selection.module.useMachineAdministrationTargetSelection('agents');
        return <ListPresentationProvider value="page"><AgentMachinesSection agentTitle="Review" agentId="review" pinnedVersion={null}
            serverId={home.id} targetSelection={targetSelection} testID="many-agents" /></ListPresentationProvider>;
    }
    const screen = await renderScreen(<Detail />);
    for (const id of [first.id, second.id]) {
        await vi.waitFor(() => expect(machineAgentInventoryStore.read(serverAccountScopedResourceKey(scope, 'machine-agents', id)))
            .toMatchObject({ status: 'error', agents: [] }));
    }
    await vi.waitFor(() => expect(screen.findByTestId('many-agents:action')).toBeTruthy());
    expect(screen.findByTestId('many-agents:machine:first-machine:action:checkAgain')).toBeNull();
    expect(screen.findByTestId('many-agents:machine:second-machine:action:checkAgain')).toBeNull();
    failed = false;
    await screen.pressByTestIdAsync('many-agents:action');
    await vi.waitFor(() => expect(screen.findByTestId('many-agents:machine:first-machine:action:install')).toBeTruthy());
    expect(screen.findByTestId('many-agents:machine:second-machine:action:install')).toBeTruthy();
    expect(screen.findByTestId('many-agents:action')).toBeNull();
});

it('shows each machine’s Install, Update, Remove and Sign in and opens that machine’s setup form', async () => {
    const home = await network.addHome('https://agent-detail-sections.example.test', 'detail-account');
    const scope = { serverId: home.id, accountId: 'detail-account' };
    // Install, Update and Remove are Manage actions: the person's own hydrated Machines carry that role.
    const machines = ['install', 'update', 'signin'].map(id => createHydratedPlainMachineFixture({ id, accountId: scope.accountId, machine: {
        activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, displayName: `Machine ${id}`, host: id },
    } }));
    storage.setState({ machineListByServerId: { [home.id]: machines }, profileScope: scope });
    // A direct snapshot carries rows only; the Machine ingress also answers their presence.
    publishMachineActivityForTest(machines);
    const projection = PluginProjectionV2Schema.parse({
        v: 2, generation: 1, installedPackagesById: {},
        agentsById: { review: { id: 'review', title: 'Review', capabilities: {
            surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
        } } },
        actionsById: {}, resourcesById: {},
        settingsById: {}, familiesById: {}, diagnostics: [],
    });
    network.setRpcResponder(async ({ method, targetId }) => {
        if (method.includes('contributionRegistryProjection.describe')) return { protocolVersion: 1, projection };
        if (method === 'capabilities.detect') return { protocolVersion: 1, results: {
            'cli.review': { ok: true, checkedAt: 12, data: MachineAgentInventoryItemSchema.parse({
                agentId: 'review', title: 'Review', managed: true, installed: targetId !== 'install',
                version: targetId === 'install' ? null : '1.0', latestVersion: targetId === 'update' ? '2.0' : '1.0',
                update: { supported: true, command: null },
                signIn: { status: targetId === 'signin' ? 'signedOut' : 'signedIn', required: true, loginSupport: 'login_terminal' },
                platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
            }) },
        } };
        return { jobs: [] };
    });
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    await Promise.all(machines.map(machine => refreshMachineAgents({
        serverId: home.id, machineId: machine.id, accountLifetime: lifetime,
    })));
    const selection = createMachineAdministrationTargetSelectionMock({
        serverId: home.id, serverIdentityId: home.id,
        machines: machines.map(machine => ({ machineId: machine.id, displayName: machine.metadata!.displayName! })),
    });
    function Detail() {
        const targetSelection = selection.module.useMachineAdministrationTargetSelection('agents');
        return <AgentMachinesSection agentTitle="Review" agentId="review" pinnedVersion="2.0"
            serverId={home.id} targetSelection={targetSelection} testID="agent-machines" />;
    }
    const screen = await renderScreen(<Detail />);
    await vi.waitFor(() => expect(screen.findByTestId('agent-machines:machine:signin:action:signIn')).toBeTruthy());
    expect(screen.findByTestId('agent-machines:machine:install:action:install')).toBeTruthy();
    expect(screen.findByTestId('agent-machines:machine:update:action:update')).toBeTruthy();
    expect(screen.findByTestId('agent-machines:machine:update:action:remove')).toBeTruthy();
    expect(screen.findByTestId('agent-machines:machine:install:action:remove')).toBeNull();
    expect(screen.findHostByTestId('agent-machines:machine:signin:setup')).toBeNull();
    await screen.pressByTestIdAsync('agent-machines:machine:signin:action:signIn');
    await vi.waitFor(() => expect(screen.findHostByTestId('agent-machines:machine:signin:setup')).toBeTruthy());
    expect(screen.findByTestId('agent-machines:machine:signin:setup.openTerminal')).toBeTruthy();
    // The open form is the sign-in; the row's own Sign in would only repeat it.
    expect(screen.findByTestId('agent-machines:machine:signin:action:signIn')).toBeNull();
    expect(selection.controller.selectedTargets).toEqual([{ serverIdentityId: home.id, machineId: 'signin' }]);
    expect(screen.findHostByTestId('agent-machines:machine:install:setup')).toBeNull();
});

it('shows registry source, pinned version and checksum and offers checking then the available update', async () => {
    const definition = AcpBackendDefinitionV1Schema.parse({
        id: 'registry-review', name: 'review', title: 'Review',
        launch: { kind: 'archive', version: '1.0', args: [], assetsByPlatform: {
            'linux-x64': { archiveUrl: 'https://registry.example.test/review.tar.gz', executableSubpath: 'review' },
            'darwin-arm64': { archiveUrl: 'https://registry.example.test/review-mac.tar.gz', executableSubpath: 'review', sha256: 'a'.repeat(64) },
        } },
        env: {}, createdAt: 1, updatedAt: 1,
        origin: { kind: 'registry', publisher: 'Review authors', provenance: {
            sourceId: 'acp-registry', format: 'acp-registry', sourceUrl: 'https://registry.example.test',
            itemId: 'review', ref: { kind: 'version', version: '1.0' }, importedAt: 1,
        } },
    });
    const checkNow = vi.fn();
    const update = vi.fn();
    const props = { definition, check: { checking: false, failed: false, checkedAt: null, results: [] },
        onCheckNow: checkNow, onUpdate: update, updating: false, testID: 'agent-source' };
    const screen = await renderScreen(<AgentSourceAndUpdatesSection {...props} />);
    expect(screen.findByTestId('agent-source:registry')).toBeTruthy();
    expect(screen.getTextContent()).toContain('1.0');
    expect(screen.getTextContent()).toContain('settingsAgents.detailPage.checksumNotPublished');
    expect(screen.getTextContent()).not.toContain('settingsAgents.detailPage.checksumVerified');
    await screen.pressByTestIdAsync('agent-source:checkNow');
    expect(checkNow).toHaveBeenCalled();
    await act(async () => screen.update(<AgentSourceAndUpdatesSection {...props} definition={{
        ...definition, origin: { ...definition.origin!, upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } },
    }} />));
    await screen.pressByTestIdAsync('agent-source:update');
    expect(update).toHaveBeenCalledWith('2.0');
    await screen.pressByTestIdAsync('agent-source:checkNow');
    expect(checkNow).toHaveBeenCalledTimes(2);
});

it('says what the check on the page found, and calls a version the latest only when the check said so', async () => {
    const definition = AcpBackendDefinitionV1Schema.parse({ id: 'registry-review', name: 'review', title: 'Review',
        launch: { kind: 'npm', package: '@review/agent', version: '1.0', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
        origin: { kind: 'registry', upstream: { state: 'current' }, provenance: { sourceId: 'acp-registry', format: 'acp-registry',
            sourceUrl: 'https://registry.example.test', itemId: 'review', ref: { kind: 'version', version: '1.0' }, importedAt: 1 } } });
    const render = (results: React.ComponentProps<typeof AgentSourceAndUpdatesSection>['check']['results'], failed = false) => renderScreen(
        <AgentSourceAndUpdatesSection definition={definition} check={{ checking: false, failed, checkedAt: failed ? null : 5, results }}
            onCheckNow={() => {}} onUpdate={() => {}} updating={false} testID="agent-source" />);
    const LATEST = 'settingsAgents.detailPage.versionLatestChecked';
    const found = await render([{ kind: 'agent', key: 'registry-review', upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }]);
    expect(found.findByTestId('agent-source:update')).not.toBeNull();
    expect(found.getTextContent()).not.toContain(LATEST);
    // The check answered without this agent: nothing says its version is the latest.
    expect((await render([])).getTextContent()).not.toContain(LATEST);
    expect((await render([{ kind: 'agent', key: 'registry-review', upstream: { state: 'unchecked', reason: { state: 'unreachable' } } }], true))
        .getTextContent()).toContain('settingsAgents.detailPage.versionCheckFailed');
    expect((await render([{ kind: 'agent', key: 'registry-review', upstream: { state: 'current' } }])).getTextContent()).toContain(LATEST);
});

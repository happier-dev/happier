import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    PROJECT_DEFINITION_INSPECT_ACTION_ID,
    PROJECT_DEFINITION_ACTION_RPC_METHODS_V1,
} from '@happier-dev/protocol/actions/projectDefinitionActionIdsV1';
import {
    ProjectDefinitionInspectInputSchema,
    ProjectDefinitionInspectOutputSchema,
} from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { DaemonLocalServiceLauncherSnapshotRequestV1Schema, DaemonLocalServiceLauncherSnapshotResponseV1Schema, LocalServiceLaunchTargetV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { createBuiltinPaneDestination } from '@/components/appShell/panes/model/selectedPaneDestination';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { storage } from '@/sync/domains/state/storage';

installSessionDetailsPanelNonRnModuleMocks();
vi.mock('react-native', async () => {
    const windowDimensions = () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 });
    const native = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: windowDimensions,
    });
    return { ...native, Dimensions: { ...native.Dimensions, get: windowDimensions } };
});

const machineId = 'm1';
const scopeId = 'project:wr_services';
const ports = { kind: 'ready' as const, assignment: { ports: [5173], listenerPorts: {} } };
let answer: ((url: URL, init: RequestInit | undefined) => Promise<Response | null>) | undefined;
let daemon: ((method: string, input: unknown) => unknown) | undefined;

// Keep the Services owners and Home admission real; only the network replies are supplied.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const runtime = installSessionPaneRuntimeTestHarness({
    scopeId,
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse({
        features: { localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true } } },
    }),
    request: async (url, init) => await answer?.(new URL(String(url)), init) ?? null,
    rpc: async (method, input) => daemon?.(method, input) ?? { success: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND },
});

type Surface = 'page' | 'rail';

async function openServices(surface: Surface) {
    const { ProjectPageCatalogProvider } = await import('@/components/projects/navigation/useProjectPageCatalog');
    const { ProjectCockpitShell } = await import('./ProjectCockpitShell');
    const { ProjectRightPanel } = await import('@/components/projects/detail/ProjectRightPanel');
    const { WorktreePortsLine } = await import('@/components/sessions/localServices/WorktreePortsLine');
    const { ServiceRowView } = await import('@/components/sessions/localServices/ServiceRowView');
    const workspaceRef = { id: 'wr_services', serverId: runtime.serverId, machineId,
        projectKey: 'web-app', rootPath: '/repo', createdAtMs: 1 };
    const sibling = { ...workspaceRef, id: 'wr_feature', rootPath: '/worktrees/feature' };
    const unregisteredRoot = '/worktrees/unregistered';
    const workspaces = [workspaceRef, sibling];
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'account-a', machine: { activeAt: Date.now() } });
    const discoveredRoots = new Set<string>();
    const accountRows = createPlainProjectAccountRowListFixture({ workspaceRefs: workspaces });
    const address = (ref: typeof workspaceRef): WorkspaceAddressV1 => ({
        serverId: ref.serverId, machineId: ref.machineId, workspaceId: ref.id, rootPath: ref.rootPath,
    });
    const inspected: WorkspaceAddressV1[] = [];
    const bindingsRead = new Set<string>();
    const inspect = (input: unknown) => {
        const { workspace, read } = ProjectDefinitionInspectInputSchema.parse(input);
        if (read?.kind === 'services') inspected.push(workspace);
        const ref = workspaces.find(ref => ref.rootPath === workspace.rootPath && ref.id === workspace.workspaceId);
        if (!ref) return { ok: false, errorCode: 'project_workspace_changed', error: 'project_workspace_changed' };
        const target = ref === sibling ? 'serve-feature' : 'serve-main';
        const source = { kind: 'native', tool: ref === sibling ? 'make' : 'package_script', file: ref === sibling ? 'client/Makefile' : 'package.json', target };
        return ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                version: 1, services: { web: { source, execution: 'portable' } },
            })) },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
            importCandidates: [],
            commands: [{ name: 'web', usage: 'service', source, availability: 'available', invocation: { tool: ref === sibling ? 'make' : 'npm', args: ref === sibling ? [target] : ['run', target], cwd: '.' } }],
        });
    };
    const common = { serverUrl: 'https://session-pane.test', serverIdentityId: 'srv_session_pane', accountId: 'account-a',
        machineId, tokenEpoch: 0, requesterInvocation: 'none' as const };
    const inspection = await createExternalActionAccountHttpBoundary({ ...common, actionId: PROJECT_DEFINITION_INSPECT_ACTION_ID,
        execute: inspect, failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null });
    answer = async (url, init) => {
        const row = createPlainMachineRowFixture({ id: machineId, accountId: 'account-a', machine });
        if (url.pathname === '/v1/machines') return Response.json([row]);
        if (url.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machineId ? row : null);
        if (url.pathname === `/v1/machines/${machineId}`) return Response.json({ machine: row });
        if (url.pathname === '/v1/account/project-rows/list') return Response.json(accountRows);
        if (url.pathname === '/v1/projects/execution/config/read') return Response.json({ status: 'absent' });
        return await inspection.handle(url, init);
    };
    const declarationId = (id: string) => `declared:${id}`;
    daemon = (method, input) => {
        if (method === PROJECT_DEFINITION_ACTION_RPC_METHODS_V1[PROJECT_DEFINITION_INSPECT_ACTION_ID]) return inspect(input);
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT) {
            return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
        }
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) return new Promise(() => {});
        if (method !== RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
            throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
        }
        const { workspaceRoot, scope, projection } = DaemonLocalServiceLauncherSnapshotRequestV1Schema.parse(input);
        const selected = workspaces.find(ref => ref.rootPath === workspaceRoot);
        if (workspaceRoot) (projection ? bindingsRead : discoveredRoots).add(workspaceRoot);
        const targets = (scope === 'machine' ? workspaces : selected ? [selected] : []).map(ref => LocalServiceLaunchTargetV1Schema.parse({
            id: projection ? `running:${ref.id}` : declarationId(ref.id), source: 'managed_service', machineId,
            workspaceId: ref.id, workspace: address(ref), cwd: ref.rootPath, title: 'web',
            declaration: { workspaceRefId: ref.id, selection: { kind: 'manifest', name: 'web' } },
            confidence: 'high', state: 'available', serviceState: projection ? 'running' : 'stopped',
            ...(scope === 'machine' && ref === workspaceRef ? { commandPreview: 'npm run serve-main' } : {}),
            endpointUrl: ref === sibling ? 'http://localhost:5174' : 'http://localhost:5173',
            ...(projection ? { sourceClass: { kind: 'managed_service', managedServiceId: `instance:${ref.id}` }, readiness: 'ready' } : {}),
            actions: [projection ? 'manage' : 'start'],
        }));
        if (workspaceRoot === unregisteredRoot) targets.push(LocalServiceLaunchTargetV1Schema.parse({
            id: 'detected:unregistered', source: 'inventory_entry', machineId, cwd: unregisteredRoot,
            title: 'Unregistered listener', endpointUrl: 'http://localhost:5175', confidence: 'high', state: 'available', actions: [],
        }));
        return DaemonLocalServiceLauncherSnapshotResponseV1Schema.parse({ protocolVersion: 1, snapshot: { v: 1, machineId, updatedAt: 1, targets,
            ...(scope === 'workspace' && !projection && workspaceRoot ? { worktreePorts: { rootPath: workspaceRoot, result: ports } } : {}) } });
    };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: workspaces });
    storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
    storage.getState().markMachineListSettled(runtime.serverId);
    const screen = await renderScreen(<runtime.Wrapper />);
    if (surface === 'rail') await act(async () => runtime.pane.selectRightDestination(createBuiltinPaneDestination('services')));
    const show = async (activeRootPath: string) => {
        const props = { workspaceRef, scopeId, activeRootPath, onSelectRootPath: () => {} };
        await screen.update(<runtime.Wrapper>
            <ProjectPageCatalogProvider {...props}>
                {surface === 'page' ? <ProjectCockpitShell {...props} surface="services" isFocused />
                    : <ProjectRightPanel {...props} activePage="overview" />}
            </ProjectPageCatalogProvider>
        </runtime.Wrapper>);
    };
    const prefix = surface === 'page' ? 'project-services-page' : 'project-rightpanel-services';
    const row = (ref: typeof workspaceRef) => screen.findAllByType(ServiceRowView)
        .find(node => node.props.row.target.workspaceId === ref.id)?.props.row;
    const showRow = async (ref: typeof workspaceRef) => {
        await show(ref.rootPath);
        await vi.waitFor(() => expect(row(ref)).toBeDefined());
    };
    const close = async () => {
        await screen.unmount();
        answer = undefined;
        daemon = undefined;
    };
    return { screen, show, showRow, row, workspaceRef, sibling, unregisteredRoot, address, inspected, WorktreePortsLine, bindingsRead, discoveredRoots, declarationId, prefix, close };
}

describe.each(['page', 'rail'] as const)('Project Services %s checkout', surface => {
    it('inspects the selected checkout and keeps same-name commands and source files apart', async () => {
        const test = await openServices(surface);
        const { screen, workspaceRef, sibling, inspected, address, prefix, WorktreePortsLine, unregisteredRoot, discoveredRoots } = test;
        try {
            await test.showRow(workspaceRef);
            await vi.waitFor(() => expect(test.row(workspaceRef)).toMatchObject({ processLabel: 'npm run serve-main', sourceBadge: 'package.json' }));
            await test.showRow(sibling);
            await vi.waitFor(() => expect(inspected.some(workspace => workspace.rootPath === sibling.rootPath)).toBe(true));
            expect.soft(inspected.filter(workspace => workspace.rootPath === sibling.rootPath)).toContainEqual(address(sibling));
            const featureDetails = { processLabel: 'make serve-feature', sourceBadge: 'Makefile' };
            if (inspected.some(workspace => workspace.workspaceId === sibling.id)) {
                await vi.waitFor(() => expect(test.row(sibling)).toMatchObject(featureDetails));
            } else {
                expect.soft(test.row(sibling)).toMatchObject(featureDetails);
            }
            expect.soft(screen.findAllByType(WorktreePortsLine)[0]?.props.workspace).toEqual(address(sibling));
            await test.show(unregisteredRoot);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Unregistered listener'));
            expect(discoveredRoots.has(unregisteredRoot)).toBe(true);
            expect.soft(Boolean(screen.findByTestId(`${prefix}-worktree-ports-reassign`))).toBe(false);
            expect.soft(inspected.some(workspace => workspace.rootPath === unregisteredRoot)).toBe(false);
            await test.showRow(sibling);
            await screen.pressByTestIdAsync(`${prefix}-scope-toggle:machine`);
            await vi.waitFor(() => expect(test.row(workspaceRef)).toBeDefined());
            expect(test.row(workspaceRef)?.processLabel).not.toBe('make serve-feature');
        } finally {
            await test.close();
        }
    });

    it('offers Runs on for the selected declaration and observes its own binding', async () => {
        const test = await openServices(surface);
        const { screen, workspaceRef, sibling, bindingsRead, declarationId, prefix } = test;
        const openRow = (id: string) => screen.pressByTestIdAsync(`${prefix}-row:${declarationId(id)}-item`);
        try {
            await test.showRow(workspaceRef);
            await vi.waitFor(() => expect(test.row(workspaceRef)?.target.id).toBe(`running:${workspaceRef.id}`));
            await openRow(workspaceRef.id);
            expect(screen.findByTestId('project-service-placement:web.runsOn')).not.toBeNull();
            await test.showRow(sibling);
            await vi.waitFor(() => expect(bindingsRead.has(sibling.rootPath), 'selected checkout binding snapshot').toBe(true), { timeout: 2500 });
            await vi.waitFor(() => expect(test.row(sibling)?.target.id).toBe(`running:${sibling.id}`));
            await openRow(sibling.id);
            expect(screen.findByTestId('project-service-placement:web.runsOn')).not.toBeNull();
            expect(test.row(workspaceRef)).toBeUndefined();
        } finally {
            await test.close();
        }
    });
});

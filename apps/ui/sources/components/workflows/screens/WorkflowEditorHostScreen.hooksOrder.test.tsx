import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/**
 * Regression test for React error #310 ("Rendered more hooks than during the
 * previous render") in WorkflowEditorHostScreenReady when transitioning from
 * early-return states (loading / hydration error) to the ready editor body.
 */

let restoreWebGlobals: (() => void) | undefined;
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();

const machineRpc = vi.hoisted(() => vi.fn(async () => {
    throw new Error('Machine capability RPC unavailable in this fixture');
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const dimensions = { width: 1440, height: 900, scale: 1, fontScale: 1 };
    const native = await createReactNativeWebMock({ useWindowDimensions: () => dimensions });
    return { ...native, Dimensions: { ...native.Dimensions, get: () => dimensions } };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: machineRpc,
}));
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);

const { storage } = await import('@/sync/domains/state/storageStore');
const { WorkflowEditorHostScreen } = await import('./WorkflowEditorHostScreen');
const { WorkflowEditorBody } = await import('./WorkflowEditorBody');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');

const DEFINITION_ID = '00000000-0000-4000-8000-000000000310';
let serverId: string;

function EditorWrapper({ children }: React.PropsWithChildren) {
    return <AppPaneProvider><ModalProvider>{children}</ModalProvider></AppPaneProvider>;
}

beforeEach(async () => {
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Hooks order', serverUrl: 'https://hooks-order.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    restoreWebGlobals = withPopoverWebGlobals();
    storage.setState({
        profileScope: { serverId, accountId: 'account-a' },
        settingsScope: { serverId, accountId: 'account-a' },
        isDataReady: true,
        isSessionDraftsReady: true,
        settings: settingsDefaults,
        authoringMemory: { ...authoringMemoryDefaults, recentMachinePaths: [{ machineId: 'machine-1', path: '/repo/project' }] },
        machines: { 'machine-1': createMachineFixture({ id: 'machine-1' }) },
        machineListByServerId: {},
    });
    machineRpc.mockClear();
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    await createWorkflowDefinition({
        definitionId: DEFINITION_ID,
        metadata: { title: 'Saved hooks-order workflow' },
        definition: createWorkflowDefinitionFixture({
            defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            },
            blocks: [{
                kind: 'step',
                id: 'check',
                document: { text: 'Run checks', references: [], attachments: [] },
                input: [],
                result: { kind: 'text' },
            }],
        }),
    });
    home.requests.splice(0);
});

afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
    restoreWebGlobals?.();
});

describe('WorkflowEditorHostScreen hooks order', () => {
    it('transitions an existing saved Workflow from loading to ready without throwing React #310', async () => {
        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID }} />,
            { wrapper: EditorWrapper },
        );

        await vi.waitFor(() => {
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1);
        });
        expect(screen.findByTestId('workflow-editor-loading')).toBeNull();
        expect(screen.findByTestId('workflow-work-period:today')).toBeNull();
        expect(home.requestsFor('/v3/automations/runs/workflow-storage').filter(({ input }) =>
            (input as { request?: { triggerId?: string } }).request?.triggerId !== undefined)).toHaveLength(0);
        expect(screen.findByType(WorkflowEditorBody).props.draftStore.get()?.name).toBe('Saved hooks-order workflow');
    });

    it('transitions an existing saved Workflow from hydration error through retry to ready without throwing React #310', async () => {
        const artifactGetPath = `/v1/artifacts/${DEFINITION_ID}`;
        home.answer(serverId, artifactGetPath, { status: 503, body: { error: 'storage_unavailable' } });
        home.answer(serverId, '/v1/artifacts/read', { status: 503, body: { error: 'storage_unavailable' } });

        const screen = await renderScreen(
            <WorkflowEditorHostScreen source={{ kind: 'saved', definitionId: DEFINITION_ID }} />,
            { wrapper: EditorWrapper },
        );

        await vi.waitFor(() => {
            expect(screen.findByTestId('workflow-editor-error-action')).not.toBeNull();
        }, { timeout: 10_000 });
        expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(0);

        const record = home.findByServerUrl('https://hooks-order.test');
        record?.answers.delete(artifactGetPath);
        record?.answers.delete('/v1/artifacts/read');
        await screen.pressByTestIdAsync('workflow-editor-error-action');

        await vi.waitFor(() => {
            expect(screen.findAllByType(WorkflowEditorBody)).toHaveLength(1);
        }, { timeout: 10_000 });
        expect(screen.findByTestId('workflow-editor-error')).toBeNull();
        expect(screen.findByType(WorkflowEditorBody).props.draftStore.get()?.name).toBe('Saved hooks-order workflow');
    });
});

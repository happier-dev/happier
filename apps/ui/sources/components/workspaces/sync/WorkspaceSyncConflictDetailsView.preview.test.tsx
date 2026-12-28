import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { expandDisclosureAsync, installBrowserClipboardBoundary, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkspaceSyncHarness } from '@/dev/testkit/harness/workspaceSyncHarness';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
const workspace = createWorkspaceSyncHarness(request => machineRpc(request));
await workspace.ready;
const { WorkspaceSyncConflictInspectRpcRequestV1Schema, WorkspaceSyncConflictInspectRpcResultV1Schema } =
    await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');

const a = { kind: 'file' as const, digest: 'a'.repeat(40), executable: false, size: 3 };
const b = { kind: 'file' as const, digest: 'b'.repeat(40), executable: false, size: 3 };
const c = { kind: 'file' as const, digest: 'c'.repeat(40), executable: false, size: 3 };

describe('workspace sync selected previews', () => {
    beforeEach(async () => { await workspace.reset(); });
    afterEach(async () => {
        standardCleanup();
        machineRpc.mockReset();
        await workspace.dispose();
    });

    it('shows the owner refusal after applying a reviewed version', async () => {
        const inspection = WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path: 'src/tool',
            endpoints: [
                { workspaceRefId: 'hub', outcome: 'observed', observation: a, selections: [] },
                { workspaceRefId: 'spoke', outcome: 'observed', observation: b, selections: [] },
            ],
            versions: [
                { endpointWorkspaceRefIds: ['hub'], entry: a },
                { endpointWorkspaceRefIds: ['spoke'], entry: b },
            ], coverage: { complete: true },
        });
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: unknown }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                const request = WorkspaceSyncConflictInspectRpcRequestV1Schema.parse(payload);
                if (!request.preview) return inspection;
                const workspaceRefId = request.preview.workspaceRefId;
                const entry = workspaceRefId === 'hub' ? a : b;
                return { ...inspection, versions: inspection.versions.map(version => ({ ...version,
                    ...(version.endpointWorkspaceRefIds.includes(workspaceRefId) ? { preview: { workspaceRefId,
                        preview: { status: 'text', text: workspaceRefId === 'hub' ? 'one' : 'two', digest: entry.digest, size: entry.size },
                    } } : {}),
                })) };
            }
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null,
                conflicts: [{ relationshipId: 'link-1', path: 'src/tool', alpha: a, beta: b }],
            };
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE) return {
                error: 'refused', errorCode: 'credential_scope_denied', effectAttempted: false,
                failureCause: { phase: 'rpc.handler', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null },
            };
            return {};
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { t } = await import('@/text');
        const screen = await renderScreen(React.createElement(WorkspaceSyncConflictDetailsView, { resource: {
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'src/tool',
        } }));
        const apply = () => screen.findAllByType(RoundButton).find(button => !button.props.disabled && button.props.controlRef);
        await vi.waitFor(() => expect(apply()).toBeDefined());
        await act(async () => { apply()!.props.onPress(); });
        await vi.waitFor(() => expect(machineRpc.mock.calls.some(([request]) => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toBe(true));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.error.manageRequired')));
        expect(screen.getTextContent()).not.toContain('rpc.handler');
        await expandDisclosureAsync(screen.findAllByTestId('workspace-sync-conflict-resolution-technical-details'), 'conflict refusal details');
        expect(screen.getTextContent()).toContain('rpc.handler');
        expect(screen.getTextContent()).toContain('credential_scope_denied');
        expect(screen.getTextContent()).toContain('machine_manage_required');
        await screen.unmount();
    });

    const deep = '/tmp/claude-1001/-home-someone--workspace/1815bd97-e454-487a-adac-99c18433e5d7/two';
    it.each([
        { name: 'two folders of one computer', machines: ['machine-a', 'machine-a'],
            paths: [`${deep}/work-a/browser5-src`, `${deep}/work-b/browser5-dst`],
            shown: ['machine-a · …/browser5-src', 'machine-a · …/browser5-dst'] },
        { name: 'two folders of one computer with one name', machines: ['machine-a', 'machine-a'],
            paths: [`${deep}/work-a/app`, `${deep}/work-b/app`],
            shown: ['machine-a · …/work-a/app', 'machine-a · …/work-b/app'] },
        { name: 'two folders of one computer with one label', machines: ['machine-a', 'machine-a'], label: 'Website',
            paths: [`${deep}/work-a/app`, `${deep}/work-b/app`],
            shown: ['machine-a · …/work-a/app', 'machine-a · …/work-b/app'] },
        { name: 'one labelled path on two computers', machines: ['machine-a', 'machine-b'], label: 'Website',
            paths: [`${deep}/app`, `${deep}/app`], shown: ['machine-a · Website', 'machine-b · Website'] },
        { name: 'one path on two computers', machines: ['machine-a', 'machine-b'],
            paths: [`${deep}/app`, `${deep}/app`], shown: ['machine-a · …/app', 'machine-b · …/app'] },
        { name: 'short paths', machines: ['machine-a', 'machine-b'],
            paths: ['/work/left', '~/right'], shown: ['machine-a · /work/left', 'machine-b · ~/right'] },
        { name: 'Windows paths', machines: ['machine-a', 'machine-a'],
            paths: ['C:\\Users\\someone\\work-a\\app', 'C:\\Users\\someone\\work-b\\app'],
            shown: ['machine-a · …\\work-a\\app', 'machine-a · …\\work-b\\app'] },
    ])('tells $name apart by the end of the path, and still gives the whole path', async ({ machines, paths, shown, label }) => {
        const copied = vi.fn(async (_text: string) => {});
        installBrowserClipboardBoundary(copied);
        const { storage } = await import('@/sync/domains/state/storage');
        applyProjectAccountRowsFixture(storage, { relationships: [...storage.getState().projectAccountRows?.relationships ?? []],
            workspaceRefs: ['hub', 'spoke'].map((id, index) => ({ id, serverId: workspace.serverId, machineId: machines[index]!,
                rootPath: paths[index]!, createdAtMs: 1, ...(label ? { label } : {}) })) });
        const decision = { status: 'included' as const };
        const inspection = WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path: 'notes.txt',
            endpoints: [
                { workspaceRefId: 'hub', outcome: 'observed', observation: a, selections: [{ relationshipId: 'link-1', side: 'alpha', decision }] },
                { workspaceRefId: 'spoke', outcome: 'observed', observation: b, selections: [{ relationshipId: 'link-1', side: 'beta', decision }] },
            ],
            versions: [{ endpointWorkspaceRefIds: ['hub'], entry: a }, { endpointWorkspaceRefIds: ['spoke'], entry: b }],
            coverage: { complete: true },
        });
        machineRpc.mockImplementation(async ({ method }: { method: string }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) return inspection;
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return { status: 'page', relationshipId: 'link-1',
                totalCount: 1, nextCursor: null, conflicts: [{ relationshipId: 'link-1', path: 'notes.txt', alpha: a, beta: b }] };
            return {};
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const { t } = await import('@/text');
        const screen = await renderScreen(React.createElement(WorkspaceSyncConflictDetailsView, { resource: {
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'notes.txt',
        } }));
        const radios = () => screen.findAll(node => typeof node.type === 'string' && node.props.role === 'radio');
        await vi.waitFor(() => expect(radios()).toHaveLength(2));
        for (const side of [0, 1]) {
            await act(async () => { radios()[side]!.props.onClick?.({ preventDefault() {}, stopPropagation() {} }); radios()[side]!.props.onPress?.(); });
            expect(radios()[side]!.props['aria-checked']).toBe(true);
            // The chosen side is named the same way in its card and on the action that replaces files.
            expect(screen.findAll(node => node.props.role === 'radio' || node.props.accessibilityRole === 'radio')
                .some(node => node.props.title === shown[side])).toBe(true);
            const action = screen.find(node => node.props.title === t('workspaceSync.review.useNamedVersion', { name: shown[side]! }));
            expect(action.props.accessibilityLabel).toContain(label ?? paths[side]);
            expect(radios()[side]!.props['aria-label'] ?? radios()[side]!.props.accessibilityLabel).toContain(label ?? paths[side]);
        }
        // A folder's own row under the link hands out its whole path.
        const decided = `${shown[0]} ↔ ${shown[1]} · ${t('workspaceSync.review.selectionIncluded')}`;
        const copyRow = screen.findAll(node => typeof node.type === 'string' && typeof node.props.onPress === 'function'
            && node.findAll(child => child.props.children === decided).length > 0 && node.props.role !== 'radio').at(-1);
        await act(async () => { copyRow!.props.onPress(); });
        await vi.waitFor(() => expect(copied).toHaveBeenCalledWith(paths[1]));
        // The whole path is written once for each side, not again in every row that names it.
        const writtenOut = screen.getTextContent().split(paths[0]!).length - 1;
        if (shown[0]!.endsWith(paths[0]!)) expect(writtenOut).toBeGreaterThan(0);
        else expect(writtenOut).toBe(paths[0] === paths[1] ? 2 : 1);
        await screen.unmount();
    });

    it('says a resolved path is settled and keeps its action above the phone bar', async () => {
        const conflicted = {
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path: 'src/tool',
            endpoints: [
                { workspaceRefId: 'hub', outcome: 'observed', observation: a, selections: [] },
                { workspaceRefId: 'spoke', outcome: 'observed', observation: b, selections: [] },
            ],
            versions: [
                { endpointWorkspaceRefIds: ['hub'], entry: a },
                { endpointWorkspaceRefIds: ['spoke'], entry: b },
            ], coverage: { complete: true },
        };
        const settled = { ...conflicted, endpoints: conflicted.endpoints.map(endpoint => ({ ...endpoint, observation: a })),
            versions: [{ endpointWorkspaceRefIds: ['hub', 'spoke'], entry: a }] };
        let resolved = false;
        machineRpc.mockImplementation(async ({ method }: { method: string }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) return resolved ? settled : conflicted;
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: resolved ? 0 : 1, nextCursor: null,
                conflicts: resolved ? [] : [{ relationshipId: 'link-1', path: 'src/tool', alpha: a, beta: b }],
            };
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE) {
                resolved = true;
                return { endpoints: [{ workspaceRefId: 'spoke', status: 'applied' }] };
            }
            return {};
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { t } = await import('@/text');
        const screen = await renderScreen(<SessionCockpitBottomChromeHeightContext.Provider value={90}>
            <WorkspaceSyncConflictDetailsView resource={{
                kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
                controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'src/tool',
            }} />
        </SessionCockpitBottomChromeHeightContext.Provider>);
        try {
            const apply = () => screen.findAllByType(RoundButton).find(button => !button.props.disabled && button.props.controlRef);
            await vi.waitFor(() => expect(apply()).toBeDefined());
            let clearance = 0;
            for (let node = apply()!.parent; node; node = node.parent) {
                clearance = Math.max(clearance, Number(StyleSheet.flatten(node.props.style)?.paddingBottom) || 0);
            }
            expect(clearance).toBeGreaterThanOrEqual(90);
            await act(async () => { apply()!.props.onPress(); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.review.applied')));
            await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('workspaceSync.review.unknown')));
            expect(screen.getTextContent()).not.toContain(t('workspaceSync.review.coverageIncomplete'));
        } finally { await screen.unmount(); }
    });

    it.each(['inspection', 'preview'] as const)('carries a typed %s refusal into the conflict view', async failedRead => {
        const path = `src/${failedRead}`;
        const inspection = WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path,
            endpoints: [
                { workspaceRefId: 'hub', outcome: 'observed', observation: a, selections: [] },
                { workspaceRefId: 'spoke', outcome: 'observed', observation: b, selections: [] },
            ],
            versions: [
                { endpointWorkspaceRefIds: ['hub'], entry: a },
                { endpointWorkspaceRefIds: ['spoke'], entry: b },
            ],
            coverage: { complete: true },
        });
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: unknown }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null,
                conflicts: [{ relationshipId: 'link-1', path, alpha: a, beta: b }],
            };
            if (method !== RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) return {};
            const { preview } = WorkspaceSyncConflictInspectRpcRequestV1Schema.parse(payload);
            if ((!preview && failedRead === 'inspection') || (preview?.workspaceRefId === 'hub' && failedRead === 'preview')) {
                return { error: 'Refused', errorCode: 'credential_scope_denied',
                    failureCause: { phase: 'rpc.handler', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } };
            }
            if (!preview) return inspection;
            return { ...inspection, versions: inspection.versions.map(version => version.endpointWorkspaceRefIds.includes(preview.workspaceRefId)
                ? { ...version, preview: { workspaceRefId: preview.workspaceRefId,
                    preview: { status: 'text', text: 'comparison text', digest: b.digest, size: b.size } } }
                : version) };
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const { t } = await import('@/text');
        const screen = await renderScreen(React.createElement(WorkspaceSyncConflictDetailsView, { resource: {
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: path,
        } }));
        try {
            await vi.waitFor(() => expect(machineRpc.mock.calls.some(([request]) => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT
                && Boolean(request.payload.preview) === (failedRead === 'preview'))).toBe(true));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.error.manageRequired')));
            if (failedRead === 'preview') await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.fileState.text')));
            expect(screen.getTextContent()).not.toContain('rpc.handler');
            await expandDisclosureAsync(screen.findAllByTestId(`workspace-sync-conflict-${failedRead}-technical-details`), 'conflict read refusal details');
            expect(screen.getTextContent()).toContain('rpc.handler');
            expect(screen.getTextContent()).toContain('machine_manage_required');
        } finally { await screen.unmount(); }
    });

    it('refreshes only the failed preview when the file versions are unchanged', async () => {
        const path = 'src/recovery';
        const inspection = WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path,
            endpoints: [
                { workspaceRefId: 'hub', outcome: 'observed', observation: a, selections: [] },
                { workspaceRefId: 'spoke', outcome: 'observed', observation: b, selections: [] },
            ],
            versions: [
                { endpointWorkspaceRefIds: ['hub'], entry: a },
                { endpointWorkspaceRefIds: ['spoke'], entry: b },
            ],
            coverage: { complete: true },
        });
        let recovered = false;
        const previews: string[] = [];
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: unknown }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null,
                conflicts: [{ relationshipId: 'link-1', path, alpha: a, beta: b }],
            };
            if (method !== RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) return {};
            const { preview } = WorkspaceSyncConflictInspectRpcRequestV1Schema.parse(payload);
            if (!preview) return inspection;
            previews.push(preview.workspaceRefId);
            if (preview.workspaceRefId === 'hub' && !recovered) {
                return { error: 'Refused', errorCode: 'credential_scope_denied',
                    failureCause: { phase: 'rpc.handler', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } };
            }
            const entry = preview.workspaceRefId === 'hub' ? a : b;
            return { ...inspection, versions: inspection.versions.map(version => version.endpointWorkspaceRefIds.includes(preview.workspaceRefId)
                ? { ...version, preview: { workspaceRefId: preview.workspaceRefId, preview: { status: 'text',
                    text: preview.workspaceRefId === 'hub' ? 'one' : 'two', digest: entry.digest, size: entry.size } } }
                : version) };
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const { IconButton } = await import('@/components/ui/buttons/IconButton');
        const { t } = await import('@/text');
        const screen = await renderScreen(React.createElement(WorkspaceSyncConflictDetailsView, { resource: {
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: path,
        } }));
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.error.manageRequired')));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workspaceSync.fileState.text')));
            expect([...previews].sort()).toEqual(['hub', 'spoke']);
            recovered = true;
            const refresh = screen.findAllByType(IconButton).find(button => button.props.accessibilityLabel === t('workspaceSync.actions.refresh'));
            expect(refresh).toBeDefined();
            await act(async () => { refresh!.props.onPress(); });
            await vi.waitFor(() => expect(previews.slice(2)).toEqual(['hub']));
            await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('workspaceSync.error.manageRequired')));
        } finally { await screen.unmount(); }
    });

    it('reads only the selected two versions and keeps one useful when the other endpoint fails', async () => {
        machineRpc.mockImplementation(async (input: { payload: { preview: { workspaceRefId: string } } }) => {
            const id = input.payload.preview.workspaceRefId;
            if (id === 'workspace-b') throw new Error('endpoint offline');
            return WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
                controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/tool',
                endpoints: [
                    { workspaceRefId: 'workspace-a', outcome: 'observed', observation: a, selections: [] },
                    { workspaceRefId: 'workspace-b', outcome: 'observed', observation: b, selections: [] },
                    { workspaceRefId: 'workspace-c', outcome: 'observed', observation: c, selections: [] },
                ],
                versions: [
                    { endpointWorkspaceRefIds: ['workspace-a'], entry: a,
                        preview: { workspaceRefId: 'workspace-a', preview: { status: 'text', text: 'one', digest: a.digest, size: 3 } } },
                    { endpointWorkspaceRefIds: ['workspace-b'], entry: b },
                    { endpointWorkspaceRefIds: ['workspace-c'], entry: c },
                ], coverage: { complete: true },
            });
        });
        const { useSelectedPreview } = await import('./WorkspaceSyncConflictDetailsView');
        const hook = await renderHook(() => ({
            first: useSelectedPreview({ controllerMachineId: 'machine-a', serverId: workspace.serverId, path: 'src/tool', workspaceRefId: 'workspace-a', entry: a }),
            second: useSelectedPreview({ controllerMachineId: 'machine-a', serverId: workspace.serverId, path: 'src/tool', workspaceRefId: 'workspace-b', entry: b }),
        }));
        await act(async () => { await Promise.resolve(); });
        expect(machineRpc.mock.calls.every(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT)).toBe(true);
        await vi.waitFor(() => {
            expect(machineRpc.mock.calls.map(([input]) => input.payload.preview.workspaceRefId).sort()).toEqual(['workspace-a', 'workspace-b']);
            expect(hook.getCurrent().first).toMatchObject({ phase: 'ready', value: { status: 'text', text: 'one' } });
            expect(hook.getCurrent().second).toMatchObject({ phase: 'error', value: null });
        });
        await hook.unmount();
    });

    it('keeps the last readable text marked stale while refreshing the same selected endpoint', async () => {
        const replacement = { ...a, digest: 'd'.repeat(40) };
        const pendingRefresh: { complete: ((value: unknown) => void) | null } = { complete: null };
        const responseFor = (entry: typeof a, text: string) => ({
            controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/tool',
            endpoints: [{ workspaceRefId: 'workspace-a', outcome: 'observed', observation: entry, selections: [] }],
            versions: [{ endpointWorkspaceRefIds: ['workspace-a'], entry,
                preview: { workspaceRefId: 'workspace-a', preview: { status: 'text', text, digest: entry.digest, size: 3 } } }],
            coverage: { complete: true },
        });
        machineRpc.mockResolvedValueOnce(responseFor(a, 'old'));
        machineRpc.mockImplementationOnce(() => new Promise((resolve) => { pendingRefresh.complete = resolve; }));
        const { useSelectedPreview } = await import('./WorkspaceSyncConflictDetailsView');
        const hook = await renderHook(({ entry }: { entry: typeof a }) => useSelectedPreview({
            controllerMachineId: 'machine-a', serverId: workspace.serverId, path: 'src/tool', workspaceRefId: 'workspace-a', entry,
        }), { initialProps: { entry: a } });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: 'ready', value: { text: 'old' } }));
        await hook.rerender({ entry: replacement });
        expect(hook.getCurrent()).toMatchObject({ phase: 'refreshing', value: { text: 'old' } });
        await act(async () => { pendingRefresh.complete?.(responseFor(replacement, 'new')); });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: 'ready', value: { text: 'new' } }));
        await hook.unmount();
    });
});

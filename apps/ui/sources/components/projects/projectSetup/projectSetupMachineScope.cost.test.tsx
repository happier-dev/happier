import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { PluginUiNewSessionSeedOriginV1 } from '@happier-dev/protocol/plugins/ui';
import {
    ProjectManifestFileSnapshotSchema,
    readProjectManifestDocument,
} from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import {
    WorkspaceRefV1WriteSchema,
    type WorkspaceAddressV1,
} from '@happier-dev/protocol/workspaces/workspaceRefV1';

import {
    createMachineFixture,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { readUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@/components/ui/code/editor/CodeEditor', async () => {
    const ReactModule = await import('react');
    return {
        CodeEditor: ReactModule.forwardRef((props: Record<string, unknown>, _ref: unknown) =>
            ReactModule.createElement('CodeEditor', props),
        ),
    };
});

import { useWorkspaceWorkerPreference } from '@/components/projects/workers/WorkspaceWorkerSettings';
import { ProjectManifestEditor } from './ProjectManifestEditor';
import { createProjectManifestActionClient } from './projectManifestActionClient';
import { ProjectScriptsContent } from './ProjectScriptsBody';
import { ProjectSetupDraftFootnote, ProjectSetupDraftHeader } from './ProjectSetupReturn';
import type { ProjectDefinitionInspection } from './useProjectDefinitionInspection';
import { useProjectScriptsController } from './useProjectScriptsController';
import { useProjectSetupMachine } from './useProjectSetupMachine';

const initialState = storage.getState();
const previousAppliedSnapshot = getAppliedActiveServerSnapshot();
const previousAppliedAvailable = isAppliedActiveServerRuntimeAvailable();
let homeId = '';
let homeId2 = '';

beforeEach(async () => {
    storage.setState(initialState, true);
    homeId = (await upsertServerProfile({ serverUrl: 'https://project-setup-scope.example.test', name: 'Setup Home' })).id;
    homeId2 = (await upsertServerProfile({ serverUrl: 'https://project-setup-scope-2.example.test', name: 'Setup Home Two' })).id;
});

afterEach(async () => {
    await standardCleanup();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousAppliedAvailable);
    storage.setState(initialState, true);
    if (homeId) {
        await removeServerProfile(homeId);
        homeId = '';
    }
    if (homeId2) {
        await removeServerProfile(homeId2);
        homeId2 = '';
    }
});

function createNamedMachine(id: string, displayName: string) {
    return createMachineFixture({
        id,
        activeAt: 100,
        seq: 1,
        metadataVersion: 1,
        metadata: {
            ...createMachineFixture().metadata!,
            displayName,
        },
    });
}

async function publishMachineHeartbeats(
    serverId: string,
    baseMachine: ReturnType<typeof createMachineFixture>,
    count: number,
    startSeq = 1,
) {
    for (let step = 1; step <= count; step += 1) {
        await act(async () => {
            storage.getState().applyMachines([{
                ...baseMachine,
                seq: startSeq + step,
                activeAt: 100 + (startSeq + step) * 1_000,
                updatedAt: 100 + (startSeq + step) * 1_000,
                daemonStateVersion: startSeq + step,
                daemonState: { contributionRegistryProjectionRevision: startSeq + step },
            }], false, { sourceServerId: serverId });
        });
    }
}

function SetupMachineHost(props: Readonly<{
    serverId: string | null;
    machineId: string | null;
    onFacts: (facts: ReturnType<typeof useProjectSetupMachine>) => void;
}>) {
    const facts = useProjectSetupMachine(props.serverId, props.machineId);
    props.onFacts(facts);
    return null;
}

function ScriptsContentHost(props: Readonly<{
    workspace: WorkspaceAddressV1;
    inspection: ProjectDefinitionInspection;
    onRender: React.ProfilerOnRenderCallback;
}>) {
    const controller = useProjectScriptsController(props.workspace, () => undefined, null, {
        environmentBindingsEnabled: false,
    });
    const workers = useWorkspaceWorkerPreference(props.workspace, { enabled: false });
    return (
        <React.Profiler id="project-scripts-content" onRender={props.onRender}>
            <ProjectScriptsContent
                workspace={props.workspace}
                inspection={props.inspection}
                controller={controller}
                workers={workers}
                page
                testID="scripts-content"
                onEdit={null}
                onRetry={() => undefined}
            />
        </React.Profiler>
    );
}

describe('project setup machine presence cost contracts', () => {
    it('keeps useProjectSetupMachine at 0 commits on machine heartbeats while preserving rename, isolation, home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
        });

        let commits = 0;
        const factsRef: { current: ReturnType<typeof useProjectSetupMachine> | null } = { current: null };
        const onRender = () => {
            commits += 1;
        };
        const onFacts = (facts: ReturnType<typeof useProjectSetupMachine>) => {
            factsRef.current = facts;
        };

        const screen = await renderScreen(
            <React.Profiler id="project-setup-machine" onRender={onRender}>
                <SetupMachineHost serverId={homeId} machineId="m1" onFacts={onFacts} />
            </React.Profiler>,
        );
        try {
            expect(factsRef.current).toEqual({
                machineName: 'Studio Mac',
                sharedRunAs: null,
                sharedTrustDetail: null,
            });

            // 1. Unrelated store mutations (machine runtime/daemon-state heartbeats) -> 0 commits.
            commits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12);
            expect(commits).toBe(0);

            // 2. Changed-row positive controls (rename + shared isolation update).
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machine1,
                    seq: 30,
                    activeAt: 30_000,
                    metadataVersion: 2,
                    metadata: {
                        ...machine1.metadata!,
                        displayName: 'Renamed Mac',
                    },
                }], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(factsRef.current?.machineName).toBe('Renamed Mac');

            const commitsBeforeShare = commits;
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machine1,
                    seq: 31,
                    activeAt: 31_000,
                    isShared: true,
                    metadataVersion: 3,
                    metadata: {
                        ...machine1.metadata!,
                        displayName: 'Renamed Mac',
                        username: 'owner',
                        platform: 'linux',
                        agentIsolation: { enabled: true },
                    },
                    daemonStateVersion: 31,
                    daemonState: {
                        agentIsolation: {
                            kind: 'effective',
                            platform: 'linux',
                            agentUser: 'happier-agent',
                        },
                    },
                }], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(commitsBeforeShare);
            expect(factsRef.current?.sharedRunAs).toBe('happier-agent');
            expect(factsRef.current?.sharedTrustDetail).toBeTruthy();

            // 3. Scope / Home switch control -> switch to homeId2/m2 with zero stale values and 0 commits on churn.
            await screen.update(
                <React.Profiler id="project-setup-machine" onRender={onRender}>
                    <SetupMachineHost serverId={homeId2} machineId="m2" onFacts={onFacts} />
                </React.Profiler>,
            );
            expect(factsRef.current).toEqual({
                machineName: 'Build Box',
                sharedRunAs: null,
                sharedTrustDetail: null,
            });

            commits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, machine1, 6, 40);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 falls back to id; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(factsRef.current?.machineName).toBe('m2');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: {
                    ...machine2.metadata!,
                    displayName: 'Recovered Build Box',
                },
            };
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(factsRef.current?.machineName).toBe('Recovered Build Box');

            commits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps ProjectSetupDraftHeader and ProjectSetupDraftFootnote at 0 commits on machine heartbeats while preserving rename, home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        publishAppliedActiveServerSnapshot(
            { serverId: homeId, serverUrl: 'https://project-setup-scope.example.test', generation: 1 },
            true,
        );
        await act(async () => {
            storage.setState({ profileScope: { serverId: homeId, accountId: 'account-1' } });
            applyProjectAccountRowsFixture(storage, {
                workspaceRefs: [WorkspaceRefV1WriteSchema.parse({
                    id: 'ws-1',
                    serverId: homeId,
                    machineId: 'm1',
                    rootPath: '/repo',
                    createdAtMs: 1,
                })],
            });
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
        });

        const origin1: PluginUiNewSessionSeedOriginV1 = {
            kind: 'project',
            accountId: 'account-1',
            page: 'scripts',
            workspace: {
                serverId: homeId,
                workspaceId: 'ws-1',
                machineId: 'm1',
                rootPath: '/repo',
            },
        };
        const origin2: PluginUiNewSessionSeedOriginV1 = {
            kind: 'project',
            accountId: 'account-1',
            page: 'scripts',
            workspace: {
                serverId: homeId2,
                workspaceId: 'ws-2',
                machineId: 'm2',
                rootPath: '/other-repo',
            },
        };

        let headerCommits = 0;
        let footnoteCommits = 0;
        const onHeaderRender = () => {
            headerCommits += 1;
        };
        const onFootnoteRender = () => {
            footnoteCommits += 1;
        };
        const screen = await renderScreen(
            <>
                <React.Profiler id="project-setup-draft-header" onRender={onHeaderRender}>
                    <ProjectSetupDraftHeader origin={origin1} />
                </React.Profiler>
                <React.Profiler id="project-setup-draft-footnote" onRender={onFootnoteRender}>
                    <ProjectSetupDraftFootnote origin={origin1} />
                </React.Profiler>
            </>,
        );
        try {
            expect(screen.findHostByTestId('project-setup-draft-origin')).not.toBeNull();
            expect(screen.findHostByTestId('project-setup-draft-footnote')).not.toBeNull();
            expect(screen.getTextContent()).toContain('repo');

            // 1. Unrelated store mutations (machine heartbeats) -> 0 commits on both components.
            headerCommits = 0;
            footnoteCommits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12);
            expect(headerCommits).toBe(0);
            expect(footnoteCommits).toBe(0);

            // 2. Changed-row positive control -> updating workspaceRef label updates rendered draft header immediately.
            await act(async () => {
                applyProjectAccountRowsFixture(storage, {
                    workspaceRefs: [WorkspaceRefV1WriteSchema.parse({
                        id: 'ws-1',
                        serverId: homeId,
                        machineId: 'm1',
                        rootPath: '/repo',
                        label: 'Renamed Repo',
                        createdAtMs: 1,
                    })],
                });
            });
            expect(headerCommits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Repo');

            // 3. Scope / Home switch control -> switch active Home & origin to homeId2/ws-2 with zero stale text and 0 commits on churn.
            publishAppliedActiveServerSnapshot(
                { serverId: homeId2, serverUrl: 'https://project-setup-scope-2.example.test', generation: 2 },
                true,
            );
            await act(async () => {
                storage.setState({ profileScope: { serverId: homeId2, accountId: 'account-1' } });
                applyProjectAccountRowsFixture(storage, {
                    workspaceRefs: [WorkspaceRefV1WriteSchema.parse({
                        id: 'ws-2',
                        serverId: homeId2,
                        machineId: 'm2',
                        rootPath: '/other-repo',
                        label: 'Home Two Project',
                        createdAtMs: 2,
                    })],
                });
            });
            await screen.update(
                <>
                    <React.Profiler id="project-setup-draft-header" onRender={onHeaderRender}>
                        <ProjectSetupDraftHeader origin={origin2} />
                    </React.Profiler>
                    <React.Profiler id="project-setup-draft-footnote" onRender={onFootnoteRender}>
                        <ProjectSetupDraftFootnote origin={origin2} />
                    </React.Profiler>
                </>,
            );
            expect(screen.getTextContent()).toContain('Home Two Project');
            expect(screen.getTextContent()).not.toContain('Renamed Repo');

            headerCommits = 0;
            footnoteCommits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, machine1, 6, 40);
            expect(headerCommits).toBe(0);
            expect(footnoteCommits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing ws-2 hides draft chrome cleanly; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().clearProjectAccountRowsScope();
                applyProjectAccountRowsFixture(storage, { workspaceRefs: [] });
            });
            expect(screen.findHostByTestId('project-setup-draft-origin')).toBeNull();
            expect(screen.findHostByTestId('project-setup-draft-footnote')).toBeNull();

            await act(async () => {
                applyProjectAccountRowsFixture(storage, {
                    workspaceRefs: [WorkspaceRefV1WriteSchema.parse({
                        id: 'ws-2',
                        serverId: homeId2,
                        machineId: 'm2',
                        rootPath: '/other-repo',
                        label: 'Recovered Home Two Project',
                        createdAtMs: 2,
                    })],
                });
            });
            expect(screen.findHostByTestId('project-setup-draft-origin')).not.toBeNull();
            expect(screen.findHostByTestId('project-setup-draft-footnote')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Recovered Home Two Project');

            headerCommits = 0;
            footnoteCommits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 80);
            expect(headerCommits).toBe(0);
            expect(footnoteCommits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps ProjectManifestEditor at 0 commits on machine heartbeats while preserving rename, home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
        });

        const workspace1: WorkspaceAddressV1 = {
            serverId: homeId,
            machineId: 'm1',
            workspaceId: 'ws-1',
            rootPath: '/repo',
        };
        const workspace2: WorkspaceAddressV1 = {
            serverId: homeId2,
            machineId: 'm2',
            workspaceId: 'ws-2',
            rootPath: '/other-repo',
        };
        const definition = ProjectManifestFileSnapshotSchema.parse({
            basis: { kind: 'present', hash: 'a'.repeat(64) },
            document: readProjectManifestDocument('{"version":1,"scripts":{}}'),
        });
        const client1 = createProjectManifestActionClient({
            workspace: workspace1,
            expectedAccountId: 'account-1',
        });
        const client2 = createProjectManifestActionClient({
            workspace: workspace2,
            expectedAccountId: 'account-1',
        });

        let commits = 0;
        const onRender = () => {
            commits += 1;
        };
        const renderEditor = (workspace: WorkspaceAddressV1, client: ReturnType<typeof createProjectManifestActionClient>) => (
            <React.Profiler id="project-manifest-editor" onRender={onRender}>
                <ProjectManifestEditor
                    workspace={workspace}
                    accountId="account-1"
                    client={client}
                    definition={definition}
                    detection={{
                        entries: [],
                        toolchains: [],
                        devcontainers: [],
                        coverage: 'complete',
                        diagnostics: [],
                    }}
                    importCandidates={[]}
                    tools={[{
                        tool: 'node',
                        file: 'package.json',
                        availability: 'available',
                        version: '20.0.0',
                    }]}
                    seedFromDetection
                    initialMode="form"
                    onBack={() => undefined}
                    onSaved={() => undefined}
                />
            </React.Profiler>
        );

        const screen = await renderScreen(renderEditor(workspace1, client1));
        try {
            expect(screen.getTextContent()).toContain('Studio Mac');

            // 1. Unrelated store mutations (machine heartbeats) -> 0 commits.
            commits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> renaming m1 updates rendered tool availability text immediately.
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machine1,
                    seq: 30,
                    activeAt: 30_000,
                    metadataVersion: 2,
                    metadata: {
                        ...machine1.metadata!,
                        displayName: 'Renamed Mac',
                    },
                }], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Mac');

            // 3. Scope / Home switch control -> switch workspace to homeId2/m2 with zero stale text and 0 commits on churn.
            await screen.update(renderEditor(workspace2, client2));
            expect(screen.getTextContent()).toContain('Build Box');
            expect(screen.getTextContent()).not.toContain('Renamed Mac');

            commits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, machine1, 6, 40);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 falls back cleanly; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).not.toContain('Build Box');
            expect(screen.getTextContent()).toContain('m2');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: {
                    ...machine2.metadata!,
                    displayName: 'Recovered Build Box',
                },
            };
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).toContain('Recovered Build Box');

            commits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps ProjectScriptsContent at 0 commits on machine heartbeats while preserving rename, home switch, and removal/re-seed recovery controls', async () => {
        const machine1 = createNamedMachine('m1', 'Studio Mac');
        const machine2 = createNamedMachine('m2', 'Build Box');
        await act(async () => {
            storage.getState().applyMachines([machine1], true, { sourceServerId: homeId });
            storage.getState().applyMachines([machine2], true, { sourceServerId: homeId2 });
        });

        const workspace1: WorkspaceAddressV1 = {
            serverId: homeId,
            machineId: 'm1',
            workspaceId: 'ws-1',
            rootPath: '/repo',
        };
        const workspace2: WorkspaceAddressV1 = {
            serverId: homeId2,
            machineId: 'm2',
            workspaceId: 'ws-2',
            rootPath: '/other-repo',
        };
        const inspection: ProjectDefinitionInspection = ProjectDefinitionInspectOutputSchema.parse({
            definition: {
                basis: { kind: 'present', hash: 'a'.repeat(64) },
                document: readProjectManifestDocument('{"version":1,"scripts":{}}'),
            },
            detection: {
                entries: [],
                toolchains: [],
                devcontainers: [],
                coverage: 'complete',
                diagnostics: [],
            },
            importCandidates: [],
        });

        let commits = 0;
        const onRender = () => {
            commits += 1;
        };
        const screen = await renderScreen(
            <ScriptsContentHost
                workspace={workspace1}
                inspection={inspection}
                onRender={onRender}
            />,
        );
        try {
            // DeclaredScripts mounts useEffectiveServerSelection (via useProjectSetupShareEntry ->
            // useTeamsDirectory) and useServerCredentialAccountScopeBinding; settle their one-time
            // async bootstrap before counting heartbeat commits.
            await act(async () => {
                for (let attempt = 0; attempt < 64 && readUsableHomeServerIds() === null; attempt += 1) {
                    await Promise.resolve();
                }
                for (let tick = 0; tick < 5 && readUsableHomeServerIds() === null; tick += 1) {
                    await new Promise<void>((resolve) => setTimeout(resolve, 0));
                }
            });
            await flushHookEffects({ cycles: 8, turns: 4 });
            expect(readUsableHomeServerIds()).not.toBeNull();
            expect(screen.getTextContent()).toContain('Studio Mac');

            // 1. Unrelated store mutations (machine heartbeats) -> 0 commits.
            commits = 0;
            await publishMachineHeartbeats(homeId, machine1, 12);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> renaming m1 updates rendered header sentence immediately.
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machine1,
                    seq: 30,
                    activeAt: 30_000,
                    metadataVersion: 2,
                    metadata: {
                        ...machine1.metadata!,
                        displayName: 'Renamed Mac',
                    },
                }], false, { sourceServerId: homeId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Mac');

            // 3. Scope / Home switch control -> switch workspace to homeId2/m2 with zero stale text and 0 commits on churn.
            await screen.update(
                <ScriptsContentHost
                    workspace={workspace2}
                    inspection={inspection}
                    onRender={onRender}
                />,
            );
            await flushHookEffects({ cycles: 8, turns: 4 });
            expect(screen.getTextContent()).toContain('Build Box');
            expect(screen.getTextContent()).not.toContain('Renamed Mac');

            commits = 0;
            await publishMachineHeartbeats(homeId2, machine2, 6, 40);
            await publishMachineHeartbeats(homeId, machine1, 6, 40);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing m2 falls back cleanly; re-seeding restores updated label and stays quiet on churn.
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).not.toContain('Build Box');
            expect(screen.getTextContent()).toContain('m2');

            const recoveredMachine2 = {
                ...machine2,
                seq: 80,
                activeAt: 80_000,
                metadataVersion: 4,
                metadata: {
                    ...machine2.metadata!,
                    displayName: 'Recovered Build Box',
                },
            };
            await act(async () => {
                storage.getState().applyMachines([recoveredMachine2], true, { sourceServerId: homeId2 });
            });
            expect(screen.getTextContent()).toContain('Recovered Build Box');

            commits = 0;
            await publishMachineHeartbeats(homeId2, recoveredMachine2, 6, 80);
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});

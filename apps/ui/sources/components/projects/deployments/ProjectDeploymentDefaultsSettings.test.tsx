import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const original = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(original, true); router.resetParams(); vi.unstubAllGlobals(); });

describe('Project deployment defaults', () => {
    it.each(['ownServer', 'vercel', 'neon'] as const)('shows Machine rollout settings only for ownServer and keeps Account defaults reachable (%s)', async targetKind => {
        const account = await createSecretSettingsTestHarness();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
        const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
        const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
        const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
        const { DeploymentEnvironmentSettingsPanel } = await import('./DeploymentEnvironmentSettingsPanel');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const controller = createDeploymentReadControllerV1({ scope: { ...account.scope, projectSourceId: 'source-app' }, transport: createDeploymentReadTransport(context.accountLifetime) });
        try {
            const detail = { ...createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: account.scope.serverId }) }),
                runtimeTargetLink: createDeploymentTargetLinkHeaderV1(targetKind === 'ownServer' ? {} : { targetKind,
                    role: targetKind === 'neon' ? 'data' : 'runtime', machines: [], members: [],
                    source: { kind: 'plugin', contribution: { pluginId: `happier.deploy.${targetKind}`, localId: targetKind } } }),
                memberVersions: {}, secretRevisions: [], builtInUrls: [] };
            const screen = await renderScreen(<DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
                definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
                demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null} />);
            await screen.pressByTestIdAsync('project-deployments.environment.settings.account-defaults');
            expect(router.spies.push).toHaveBeenLastCalledWith({ pathname: '/settings/deployments', params: { serverId: account.scope.serverId } });
            expect(screen.findByTestId('deployment-defaults.retention')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment.settings.rollout') !== null).toBe(targetKind === 'ownServer');
            expect(screen.findByTestId('project-deployments.environment.settings.registry') !== null).toBe(targetKind === 'ownServer');
            if (targetKind !== 'ownServer') expect(screen.findByTestId('project-deployments.environment.settings.migration')).toBeNull();
        } finally { standardCleanup(); controller.retire(); context.dispose(); await account.dispose(); }
    });

    it.each(['plain', 'e2ee'] as const)('opens before an Environment exists and saves/resets through the real Artifact and Project Actions (%s)', async mode => {
        const { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectDeploymentDefaultsV1');
        let metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: 'source-app', sourceRevision: 1, revision: 0, content: null });
        const serverIdentityId = `srv_${'a'.repeat(32)}`;
        const baseline = settingsParse({ deploymentDefaultsV1: { buildMachineId: 'account-builder', controllerMachineId: 'account-controller', retainPreviousDeployments: 7,
            backupRetention: { kind: 'keep', daily: 7, weekly: 4 } },
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'artifact.create': ['ui'], 'projects.deploymentDefaults.set': ['ui'] } } });
        const account = await createSecretSettingsTestHarness({ mode, serverIdentityId, settings: baseline, handleRequest: async (path, init) => {
            if (path.startsWith('/v1/deployments/environments')) return Response.json({ ok: true, items: [], nextCursor: null, artifacts: [] });
            if (path.startsWith('/v1/projects/sources/source-app')) {
                if (new URL(path, 'https://test.invalid').searchParams.get('serverId') !== serverIdentityId)
                    return Response.json({ ok: false, error: 'source_unavailable' }, { status: 404 });
                return Response.json({ ok: true, canManage: true,
                source: { id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'account-a' },
                    audience: [], createdByAccountId: 'account-a', defaultRef: 'main' } });
            }
            if (path.startsWith('/v1/projects/source-app/deployment-defaults')) {
                if (init?.method === 'PUT') {
                    const input = ProjectDeploymentDefaultsSetInputV1Schema.parse(JSON.parse(String(init.body)));
                    if (input.serverId !== serverIdentityId) return Response.json({ ok: false, error: 'project_defaults_unavailable' }, { status: 404 });
                    if (!metadata.ok || input.expectedRevision !== metadata.revision || input.expectedSourceRevision !== metadata.sourceRevision)
                        return Response.json({ ok: false, error: 'project_defaults_conflict' }, { status: 409 });
                    metadata = { ...metadata, revision: metadata.revision + 1, content: input.content };
                }
                return Response.json(metadata);
            }
            return null;
        } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
        const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
        const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const controller = createDeploymentReadControllerV1({ scope: { ...account.scope, projectSourceId: 'source-app' }, transport: createDeploymentReadTransport(context.accountLifetime) });
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentsView controller={controller} lifetime={context.accountLifetime}
                sourceId="source-app" serverId={account.scope.serverId} accountId={account.scope.accountId}
                demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.empty')).not.toBeNull());
            expect(screen.findByTestId('project-deployments.empty.settings')).not.toBeNull();
            await screen.pressByTestIdAsync('project-deployments.empty.settings');
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.placeholder).toBe('7'));
            const readPreferences = async () => {
                if (!metadata.ok || !metadata.content) return {};
                const artifact = await context.readArtifactContent(metadata.content.contentArtifactId);
                return JSON.parse(String(artifact?.body)).deploymentDefaults;
            };
            await screen.pressByTestIdAsync(`deployment-defaults.retention.input.${mode === 'plain' ? 'increment' : 'decrement'}`);
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ retainPreviousDeployments: mode === 'plain' ? 8 : 6 }));
            await vi.waitFor(() => expect(retention().props.disabled).toBe(false));
            await act(async () => retention().props.onCommit('0'));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ retainPreviousDeployments: 0 }));
            const controllerChoice = () => screen.findAllByType(SessionMachineField).find(row => row.props.testID === 'deployment-defaults.controller')!;
            await vi.waitFor(() => expect(controllerChoice().props.disabled).toBe(false));
            await act(async () => controllerChoice().props.onSelectMachine(createMachineFixture({ id: 'project-controller' })));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ retainPreviousDeployments: 0, controllerMachineId: 'project-controller' }));
            const beforeRefusal = metadata;
            await act(async () => account.replaceSettings(settingsParse({ ...baseline, actionsSettingsV1: { ...baseline.actionsSettingsV1,
                actions: { 'projects.deploymentDefaults.set': { disabledSurfaces: ['ui'] } } } })));
            await act(async () => retention().props.onCommit('3'));
            await vi.waitFor(() => expect(retention().props.disabled).toBe(false));
            expect(metadata).toEqual(beforeRefusal);
            expect(await readPreferences()).toEqual({ retainPreviousDeployments: 0, controllerMachineId: 'project-controller' });
            await act(async () => account.replaceSettings(baseline));
            await act(async () => retention().props.onCommit(''));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ controllerMachineId: 'project-controller' }));
            await vi.waitFor(() => expect(controllerChoice().props.disabled).toBe(false));
            await act(async () => controllerChoice().props.defaultChoice!.onChoose());
            await vi.waitFor(() => expect(metadata.ok && metadata.content).toBeNull());
            const dailyId = 'deployment-defaults.backupRetention.daily';
            const weeklyId = 'deployment-defaults.backupRetention.weekly';
            const field = (id: string) => screen.findAllByType(FieldValueItem).find(row => row.props.testID === id)!;
            await vi.waitFor(() => expect(field(dailyId).props.placeholder).toBe('7'));
            await screen.pressByTestIdAsync(`${dailyId}.input.${mode === 'plain' ? 'increment' : 'decrement'}`);
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({
                backupRetention: { kind: 'keep', daily: mode === 'plain' ? 8 : 6, weekly: 4 },
            }));
            await vi.waitFor(() => expect(field(dailyId).props.disabled).toBe(false));
            await act(async () => field(dailyId).props.onCommit('0'));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ backupRetention: { kind: 'keep', weekly: 4 } }));
            await vi.waitFor(() => expect(field(weeklyId).props.disabled).toBe(false));
            await act(async () => field(weeklyId).props.onCommit(''));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ backupRetention: { kind: 'keepEverything' } }));
            expect(account.persistedSettings.deploymentDefaultsV1).toEqual(baseline.deploymentDefaultsV1);
        } finally { standardCleanup(); controller.retire(); context.dispose(); await account.dispose(); }
    });

    it('keeps the first change when the next one is pressed just as it finishes saving', async () => {
        const { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectDeploymentDefaultsV1');
        let metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: 'source-app', sourceRevision: 1, revision: 0, content: null });
        const revisions: number[] = [];
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            approvalWaivedSurfaces: { 'artifact.create': ['ui'], 'projects.deploymentDefaults.set': ['ui'] } } }),
            handleRequest: async (path, init) => {
                if (path.startsWith('/v1/projects/sources/source-app')) return Response.json({ ok: true, canManage: true,
                    source: { id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'account-a' }, audience: [], createdByAccountId: 'account-a' } });
                if (path.startsWith('/v1/projects/source-app/deployment-defaults')) {
                    if (init?.method === 'PUT') {
                        const input = ProjectDeploymentDefaultsSetInputV1Schema.parse(JSON.parse(String(init.body)));
                        revisions.push(input.expectedRevision);
                        if (!metadata.ok || input.expectedRevision !== metadata.revision) return Response.json({ ok: false, error: 'project_defaults_conflict' }, { status: 409 });
                        metadata = { ...metadata, revision: metadata.revision + 1, content: input.content };
                    }
                    return Response.json(metadata);
                }
                return null;
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="source-app" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.disabled).toBe(false));
            // The page redraws after the save, so a quick second press still uses the row it was drawn with.
            const press = screen.findAllByType(SessionMachineField).find(row => row.props.testID === 'deployment-defaults.controller')!.props.onSelectMachine;
            await act(async () => { retention().props.onCommit('4'); });
            await vi.waitFor(() => expect(metadata.ok && metadata.content).toBeTruthy());
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
            await act(async () => press(createMachineFixture({ id: 'project-controller' })));
            await vi.waitFor(() => expect(revisions).toHaveLength(2));
            expect(revisions).toEqual([0, 1]);
            if (!metadata.ok || !metadata.content) throw new Error('Expected published defaults');
            expect(JSON.parse(String((await context.readArtifactContent(metadata.content.contentArtifactId))?.body)).deploymentDefaults)
                .toEqual({ retainPreviousDeployments: 4, controllerMachineId: 'project-controller' });
        } finally { standardCleanup(); context.dispose(); await account.dispose(); }
    });

    it('keeps the Account owner in the defaults Artifact audience when a Team administrator saves', async () => {
        const { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectDeploymentDefaultsV1');
        let metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: 'shared-source', sourceRevision: 1, revision: 0, content: null });
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            approvalWaivedSurfaces: { 'artifact.create': ['ui'], 'artifact.access.grants.set': ['ui'], 'projects.deploymentDefaults.set': ['ui'] } } }),
            handleRequest: async (path, init) => {
                // Source's HTTP owner admits administrators of an audience Team as managers.
                if (path.startsWith('/v1/projects/sources/shared-source')) return Response.json({ ok: true, canManage: true,
                    source: { id: 'shared-source', revision: 1, name: 'Shared app', owner: { kind: 'account', accountId: 'source-owner' },
                        audience: [{ principal: { kind: 'team', teamId: 'team-a' }, level: 'view' }], createdByAccountId: 'source-owner' } });
                if (path.startsWith('/v1/projects/shared-source/deployment-defaults')) {
                    if (init?.method === 'PUT') {
                        const input = ProjectDeploymentDefaultsSetInputV1Schema.parse(JSON.parse(String(init.body)));
                        if (metadata.ok) metadata = { ...metadata, revision: metadata.revision + 1, content: input.content };
                    }
                    return Response.json(metadata);
                }
                return null;
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="shared-source" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.disabled).toBe(false));
            await act(async () => retention().props.onCommit('4'));
            await vi.waitFor(() => expect(metadata.ok && metadata.content).toBeTruthy());
            if (!metadata.ok || !metadata.content) throw new Error('Expected published defaults');
            // Only the owner's own record knows the Project's audience, so an administrator's defaults name the owner and everybody else.
            expect(account.artifacts.readGrants(metadata.content.contentArtifactId)).toEqual([
                expect.objectContaining({ principal: { kind: 'account', accountId: 'source-owner' }, accessLevel: 'edit' }),
                expect.objectContaining({ principal: { kind: 'team', teamId: 'team-a' }, accessLevel: 'view' }),
            ]);
            expect((await context.readArtifactContent(metadata.content.contentArtifactId))?.header.projectSource)
                .toEqual({ id: 'shared-source', owner: { kind: 'account', accountId: 'source-owner' } });
        } finally { standardCleanup(); context.dispose(); await account.dispose(); }
    });

    it('shares the defaults of the person\'s own Project with nobody when the Home calls it a Team\'s', async () => {
        const { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectDeploymentDefaultsV1');
        const { projectSourceOwnerShareIdV1 } = await import('@happier-dev/protocol/artifacts/artifactProjectSourceV1');
        const { recordItemShare } = await import('@/sync/ops/teams/shareRecordTransport');
        const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
        const kv = createAccountKvHttpFixture();
        let metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: 'own-source', sourceRevision: 1, revision: 0, content: null });
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({ actionsSettingsV1: { v: 1,
            approvalWaivedSurfaces: { 'artifact.create': ['ui'], 'artifact.access.grants.set': ['ui'], 'projects.deploymentDefaults.set': ['ui'] } } }),
            handleRequest: async (path, init) => {
                if (path.startsWith('/v1/kv')) return await kv.handleFetch(`https://home.test${path}`, init) ?? null;
                if (path.startsWith('/v1/projects/sources/own-source')) return Response.json({ ok: true, canManage: true,
                    source: { id: 'own-source', revision: 1, name: 'Own app', owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'account-a' } });
                if (path.startsWith('/v1/projects/own-source/deployment-defaults')) {
                    if (init?.method === 'PUT') {
                        const input = ProjectDeploymentDefaultsSetInputV1Schema.parse(JSON.parse(String(init.body)));
                        if (metadata.ok) metadata = { ...metadata, revision: metadata.revision + 1, content: input.content };
                    }
                    return Response.json(metadata);
                }
                return null;
            } });
        await recordItemShare(account.scope, 'artifact', { id: projectSourceOwnerShareIdV1('own-source'),
            audience: { accountIds: [account.scope.accountId], teamIds: [], groupIds: [] } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="own-source" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.disabled).toBe(false));
            await act(async () => retention().props.onCommit('4'));
            await vi.waitFor(() => expect(metadata.ok && metadata.content).toBeTruthy());
            if (!metadata.ok || !metadata.content) throw new Error('Expected published defaults');
            expect(account.artifacts.readGrants(metadata.content.contentArtifactId)).toEqual([]);
            expect((await context.readArtifactContent(metadata.content.contentArtifactId))?.header.projectSource)
                .toEqual({ id: 'own-source' });
        } finally { standardCleanup(); context.dispose(); await account.dispose(); }
    });

    it('keeps the newer Team manager decision when the older Source answer finishes last', async () => {
        const { createDeferred } = await import('@/dev/testkit');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const older = createDeferred<Response>();
        const source = { id: 'source-team', revision: 1, name: 'Team app', owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'owner' };
        const answer = (canManage: boolean) => Response.json({ ok: true, source, canManage });
        let sourceReads = 0;
        let oldSignal: AbortSignal | null | undefined;
        const account = await createSecretSettingsTestHarness({ handleRequest: async (path, init) => {
            if (path.startsWith('/v1/projects/sources/source-team')) {
                if (++sourceReads === 2) { oldSignal = init?.signal; return older.promise; }
                return answer(sourceReads === 1);
            }
            if (path.startsWith('/v1/projects/source-team/deployment-defaults')) return Response.json({ ok: true,
                projectSourceId: source.id, sourceRevision: source.revision, revision: 0, content: null });
            return null;
        } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId={source.id} demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention');
            const wake = () => publishHomeAccountChange(account.scope.serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] });
            await vi.waitFor(() => expect(retention()?.props.disabled).toBe(false));
            await act(async () => wake());
            await vi.waitFor(() => expect(sourceReads).toBe(2));
            await act(async () => wake());
            await vi.waitFor(() => expect(retention()?.props.disabled).toBe(true));
            await act(async () => { older.resolve(answer(true)); });
            expect(oldSignal?.aborted).toBe(true);
            expect(retention()?.props.disabled).toBe(true);
        } finally { older.resolve(answer(true)); standardCleanup(); context.dispose(); await account.dispose(); }
    });

    it('shows Team builtins without borrowing the viewer’s Account preferences and prevents viewer writes', async () => {
        const reads: string[] = [];
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ deploymentDefaultsV1: { retainPreviousDeployments: 99 } }),
            handleRequest: async path => {
                if (path.startsWith('/v1/projects/sources/source-team') || path.startsWith('/v1/projects/source-team/deployment-defaults')) reads.push(path);
                if (path.startsWith('/v1/projects/sources/source-team')) return Response.json({ ok: true, canManage: false,
                    source: { id: 'source-team', revision: 1, name: 'Team app', owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'owner' } });
                if (path.startsWith('/v1/projects/source-team/deployment-defaults')) return Response.json({ ok: true,
                    projectSourceId: 'source-team', sourceRevision: 1, revision: 0, content: null });
                return null;
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        let show = () => {};
        function Page() {
            const [focused, setFocused] = React.useState(false);
            show = () => setFocused(true);
            return <InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="source-team" demand={{ mounted: true, visible: focused, focused }} /></InjectedAuthProvider>;
        }
        try {
            const screen = await renderScreen(<Page />);
            expect(reads).toEqual([]);
            await act(async () => show());
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.placeholder).toBe('1'));
            expect(retention().props.disabled).toBe(true);
            expect(screen.findByTestId('project-deployment-defaults.account')).toBeNull();
            await act(async () => retention().props.onCommit('8'));
            expect(account.artifacts.list()).toHaveLength(0);
        } finally { standardCleanup(); context.dispose(); await account.dispose(); }
    });

    it('leads to each Environment’s own Triggers instead of a Project trigger list', async () => {
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const opened: string[] = [];
        const screen = await renderScreen(<ProjectDeploymentDefaultsSettings lifetime={null} sourceId="source-app"
            demand={{ mounted: true, visible: true, focused: true }}
            environments={[{ id: 'env-staging', title: 'Staging' }, { id: 'env-production', title: 'Production' }]}
            onOpenEnvironment={id => opened.push(id)} />);
        await screen.pressByTestIdAsync('project-deployment-defaults.triggers.env-production');
        expect(opened).toEqual(['env-production']);
        expect(screen.getTextContent()).toContain('Staging');
    });

    it('links only admitted preview templates to their Environment editor', async () => {
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const opened = vi.fn();
        const screen = await renderScreen(<ProjectDeploymentDefaultsSettings lifetime={null} sourceId="source-app"
            demand={{ mounted: true, visible: true, focused: true }} onOpenPreviews={opened}
            environments={[{ id: 'template', title: 'Staging', previewTemplateConfigured: true },
                { id: 'ordinary', title: 'Production', previewTemplateConfigured: false }, { id: 'unknown', title: 'Unknown' }]} />);
        expect(screen.findByTestId('project-deployment-defaults.previews.ordinary')).toBeNull();
        expect(screen.findByTestId('project-deployment-defaults.previews.unknown')).toBeNull();
        await screen.pressByTestIdAsync('project-deployment-defaults.previews.template');
        expect(opened).toHaveBeenCalledExactlyOnceWith('template');
    });

    it('overlaps account defaults subscription with project defaults read in Wave 1 and ignores account defaults errors for team projects', async () => {
        const scopedAccountSettings = await import('@/sync/ops/account/scopedAccountSettings');
        const subscribeSpy = vi.spyOn(scopedAccountSettings, 'subscribeScopedAccountSettings');
        let releaseSource!: () => void;
        const sourceGate = new Promise<void>(resolve => { releaseSource = resolve; });
        let sourceRequested = false;
        const account = await createSecretSettingsTestHarness({
            settings: settingsParse({ deploymentDefaultsV1: { retainPreviousDeployments: 7 } }),
            handleRequest: async path => {
                if (path.startsWith('/v1/projects/sources/source-wave1')) {
                    sourceRequested = true;
                    await sourceGate;
                    return Response.json({
                        ok: true, canManage: true,
                        source: { id: 'source-wave1', revision: 1, name: 'App',
                            owner: { kind: 'account', accountId: 'account-a' }, audience: [], createdByAccountId: 'account-a' },
                    });
                }
                if (path.startsWith('/v1/projects/source-wave1/deployment-defaults')) {
                    return Response.json({ ok: true, projectSourceId: 'source-wave1', sourceRevision: 1, revision: 0, content: null });
                }
                if (path.startsWith('/v1/projects/sources/source-team-err')) {
                    return Response.json({
                        ok: true, canManage: false,
                        source: { id: 'source-team-err', revision: 1, name: 'Team App',
                            owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'owner' },
                    });
                }
                if (path.startsWith('/v1/projects/source-team-err/deployment-defaults')) {
                    return Response.json({ ok: true, projectSourceId: 'source-team-err', sourceRevision: 1, revision: 0, content: null });
                }
                return null;
            },
        });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="source-wave1" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            await vi.waitFor(() => expect(sourceRequested).toBe(true));
            // Wave 1 overlap: subscribeScopedAccountSettings must start before readProjectDeploymentDefaults finishes.
            expect(subscribeSpy).toHaveBeenCalledWith(context.accountLifetime, ['deploymentDefaultsV1'], expect.any(Function));
            releaseSource();
            const retention = () => screen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention')!;
            await vi.waitFor(() => expect(retention()?.props.placeholder).toBe('7'));
            await screen.unmount();

            // Team-owned project ignores account-defaults errors (account.error gated on ownAccount).
            subscribeSpy.mockImplementationOnce((_lifetime, _keys, listener) => {
                listener(null);
                return () => {};
            });
            const teamScreen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="source-team-err" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const teamRetention = () => teamScreen.findAllByType(FieldValueItem).find(row => row.props.testID === 'deployment-defaults.retention');
            await vi.waitFor(() => expect(teamRetention()?.props.placeholder).toBe('1'));
            expect(teamScreen.findAllByType(SurfaceStateCard).some(card => card.props.kind === 'error')).toBe(false);
            expect(teamScreen.findAllByType(SessionMachineField).some(row => row.props.testID === 'deployment-defaults.telemetryCollector')).toBe(false);
        } finally {
            subscribeSpy.mockRestore();
            standardCleanup();
            context.dispose();
            await account.dispose();
        }
    });

    it('renders, selects, and clears the Project default telemetry collector through projects.deploymentDefaults.set', async () => {
        const { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema } = await import('@happier-dev/protocol/projects/projectDeploymentDefaultsV1');
        const baseline = settingsParse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'artifact.create': ['ui'], 'projects.deploymentDefaults.set': ['ui'] } },
        });
        let metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: 'source-telemetry', sourceRevision: 1, revision: 0, content: null });
        const account = await createSecretSettingsTestHarness({ mode: 'plain', settings: baseline, handleRequest: async (path, init) => {
            if (path.startsWith('/v1/projects/sources/source-telemetry')) {
                return Response.json({ ok: true, canManage: true,
                    source: { id: 'source-telemetry', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'account-a' },
                        audience: [], createdByAccountId: 'account-a', defaultRef: 'main' } });
            }
            if (path.startsWith('/v1/projects/source-telemetry/deployment-defaults')) {
                if (init?.method === 'PUT') {
                    const input = ProjectDeploymentDefaultsSetInputV1Schema.parse(JSON.parse(String(init.body)));
                    if (!metadata.ok || input.expectedRevision !== metadata.revision || input.expectedSourceRevision !== metadata.sourceRevision)
                        return Response.json({ ok: false, error: 'project_defaults_conflict' }, { status: 409 });
                    metadata = { ...metadata, revision: metadata.revision + 1, content: input.content };
                }
                return Response.json(metadata);
            }
            return null;
        } });
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id: 'project-defaults-telemetry', title: 'App', isDecrypted: true,
            header: { kind: 'project-deployment-defaults.v1', title: 'App' },
            body: JSON.stringify({ projectSourceId: 'source-telemetry', deploymentDefaults: { telemetryMachineId: 'collector-initial' } }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, account.scope.accountId));
        metadata = ProjectDeploymentDefaultsOutputV1Schema.parse({
            ok: true, projectSourceId: 'source-telemetry', sourceRevision: 1, revision: 1,
            content: { contentArtifactId: 'project-defaults-telemetry', contentHeaderVersion: 1, contentBodyVersion: 1 },
        });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { ProjectDeploymentDefaultsSettings } = await import('./ProjectDeploymentDefaultsSettings');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const readPreferences = async () => {
            if (!metadata.ok || !metadata.content) return {};
            const artifact = await context.readArtifactContent(metadata.content.contentArtifactId);
            return JSON.parse(String(artifact?.body)).deploymentDefaults;
        };
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><ProjectDeploymentDefaultsSettings
                lifetime={context.accountLifetime} sourceId="source-telemetry" demand={{ mounted: true, visible: true, focused: true }} /></InjectedAuthProvider>);
            const collectorRow = () => screen.findAllByType(SessionMachineField).find(row => row.props.testID === 'deployment-defaults.telemetryCollector');
            await vi.waitFor(() => expect(collectorRow()?.props.machineId).toBe('collector-initial'));
            expect(collectorRow()?.props.disabled).toBe(false);
            await act(async () => collectorRow()!.props.onSelectMachine!(createMachineFixture({ id: 'collector-next' })));
            await vi.waitFor(async () => expect(await readPreferences()).toEqual({ telemetryMachineId: 'collector-next' }));
            await vi.waitFor(() => expect(collectorRow()?.props.machineId).toBe('collector-next'));
            await act(async () => collectorRow()!.props.defaultChoice!.onChoose());
            await vi.waitFor(() => expect(metadata.ok && metadata.content).toBeNull());
            await vi.waitFor(() => expect(collectorRow()?.props.machineId).toBeNull());
        } finally { standardCleanup(); context.dispose(); await account.dispose(); }
    });
});

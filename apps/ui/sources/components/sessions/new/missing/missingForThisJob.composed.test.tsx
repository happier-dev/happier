import * as React from 'react';
import 'fake-indexeddb/auto';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_DEFINITION_INSPECT_ACTION_ID, ProjectDefinitionInspectInputSchema, ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountOrganizationV1Schema, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';

import { createDeferred, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import type { ProjectAccountRowsSnapshot } from '@/sync/store/domains/projectAccountRows';

import { installNewSessionScreenModelCommonModuleMocks } from '../hooks/newSessionScreenModelTestHelpers';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'MaskedView' }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'BlurView' }));
installNewSessionScreenModelCommonModuleMocks({ routerConfig: { pathname: '/', params: {}, router: navigation } });

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const disposeActionExecutor = await installRealActionExecutorModuleLoader();
const { storage } = await import('@/sync/domains/state/storage');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
const { NewSessionScreen } = await import('../NewSessionScreen');
const { ComposerBannerCollapseProvider } = await import('@/components/sessions/composerBanners/ComposerBannerCollapseProvider');
const { Modal } = await import('@/modal');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { HeaderHeightContext } = await import('expo-router/build/react-navigation/elements/index');

beforeEach(async () => {
    network.resetRequests();
    storage.setState(storage.getInitialState(), true);
    await prepareSessionDraftPersistenceStorage();
    vi.mocked(Modal.show).mockClear();
    navigation.push.mockClear();
});
afterEach(async () => { standardCleanup(); await disconnectActiveServerConnection(); });
afterAll(async () => { disposeActionExecutor(); await network.dispose(); });

type Requirement = Readonly<{ name: string; kind: 'secret' | 'config' }>;
const secret = (name: string): Requirement => ({ name, kind: 'secret' });
const config = (name: string): Requirement => ({ name, kind: 'config' });

/** One Home whose Computer keeps two Project folders; it answers what each folder still misses. */
async function arrangeFolders(home: Readonly<{ name: string; needs: readonly Requirement[]; online?: boolean }>) {
    const serverIdentityId = `srv_missing_${home.name}`;
    const accountId = 'owner';
    const server = await network.addHome(`https://missing-${home.name}.test`, accountId, { serverIdentityId });
    const folder = (id: string) => ({ id, serverId: serverIdentityId, machineId: 'studio', rootPath: `/home/owner/${id}`, label: id, createdAtMs: 1 });
    const workspaceRefs = [folder('tax-shop'), folder('other-shop')];
    let organizations: ProjectAccountRowsSnapshot['organizations'] = [];
    const reads: string[] = [];
    const state = { needs: home.needs, hold: null as Promise<unknown> | null, refuse: false };
    const inspection = await createExternalActionAccountHttpBoundary({
        serverUrl: server.serverUrl, serverIdentityId, accountId, machineId: 'studio',
        tokenEpoch: 0, actionId: PROJECT_DEFINITION_INSPECT_ACTION_ID, requesterInvocation: 'none',
        execute: async input => {
            const { workspace } = ProjectDefinitionInspectInputSchema.parse(input);
            reads.push(workspace.rootPath);
            if (workspace.rootPath.endsWith('/tax-shop')) await state.hold;
            if (state.refuse) throw new Error('The folder could not be read');
            const bound = organizations[0]?.value.environmentBindings?.bindings ?? {};
            const missing = workspace.rootPath.endsWith('/tax-shop') ? state.needs.filter(need => !bound[need.name]).map(need => need.name) : [];
            return ProjectDefinitionInspectOutputSchema.parse({
                definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument(JSON.stringify({
                    version: 1, environmentVariables: state.needs.map(need => ({ ...need, required: true })),
                })) },
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                importCandidates: [],
                setupReadiness: missing.length > 0
                    ? { kind: 'needsReview', code: 'project_environment_binding_unavailable', requirementNames: missing }
                    : { kind: 'notRequired', reviewedEffectDigest: 'reviewed' },
            });
        },
    });
    const online = home.online ?? true;
    const machineRow = online ? inspection.machine : { ...inspection.machine, active: false, activeAt: 1 };
    network.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
            return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs, organizations }));
        }
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
            const asked = buildProjectAccountRowPhysicalKeyV1(ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body))).key);
            const row = createPlainProjectAccountRowListFixture({ workspaceRefs, organizations }).rows
                .find(entry => buildProjectAccountRowPhysicalKeyV1(entry.key) === asked);
            return Response.json(row ? { status: 'present', row } : { status: 'absent' });
        }
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`) {
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body))).mutations[0]!;
            if (mutation.key.kind !== 'project-organization' || mutation.content?.t !== 'plain' || !('value' in mutation.content.v)) {
                throw new Error('Expected the Project organization row');
            }
            organizations = [{ key: mutation.key, value: ProjectAccountOrganizationV1Schema.parse(mutation.content.v.value), revision: 0 }];
            return Response.json({ status: 'updated', rows: [{ key: mutation.key, content: mutation.content, revision: 0 }], cursor: 1 });
        }
        if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (url.pathname === '/v1/machines') return Response.json([machineRow]);
        if (url.pathname === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(init?.body, id => id === 'studio' ? machineRow : null);
        }
        if (url.pathname === '/v1/machines/studio') return Response.json({ machine: machineRow });
        return await inspection.handle(url, init);
    });
    await upsertAndActivateServer({ serverUrl: server.serverUrl });
    await restoreConnectionToActiveServer({ token: server.token });
    const scope = { serverId: serverIdentityId, accountId };
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
    storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false });
    const machine = createMachineFixture({ id: 'studio', active: online, activeAt: online ? Date.now() : 1, storageMode: 'plain' });
    storage.getState().applyMachines([machine], false, { sourceServerId: scope.serverId, sourceAccountId: accountId,
        activityUpdates: [{ id: machine.id, active: online, activeAt: machine.activeAt }] });
    await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toHaveLength(2));

    const element = (folderId: string, demanded: boolean) => (
        <NavigationContext.Provider value={createNavigationPropMock()}>
            <HeaderHeightContext.Provider value={56}>
                <NewSessionEmbeddedHostProvider host={{
                    params: { draftId: `draft-${home.name}`, machineId: 'studio', path: `/home/owner/${folderId}`, profileId: 'builtin:work' },
                    targetServerId: scope.serverId, setParams: () => {}, openDraft: () => {}, onHandedOff: () => {}, demanded,
                }}>
                    <ComposerBannerCollapseProvider><NewSessionScreen presentation="embedded" /></ComposerBannerCollapseProvider>
                </NewSessionEmbeddedHostProvider>
            </HeaderHeightContext.Provider>
        </NavigationContext.Provider>
    );
    const screen = async (demanded = true, folderId = 'tax-shop') => {
        const rendered = await renderScreen(element(folderId, demanded));
        await vi.waitFor(() => expect(rendered.findByTestId('new-session-composer-input') !== null).toBe(true), { timeout: 10_000 });
        return { ...rendered, chooseFolder: (id: string) => rendered.update(element(id, demanded)) };
    };
    return { state, reads, scope, screen, bound: () => organizations[0]?.value.environmentBindings?.bindings ?? {} };
}

type Screen = Awaited<ReturnType<Awaited<ReturnType<typeof arrangeFolders>>['screen']>>;
const line = 'new-session-missing.line';
const toggle = 'new-session-missing.toggle';
const need = (name: string) => `new-session-missing.${name}`;
const strips = (screen: Screen) => [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('new-session-missing')).map(node => String(node.props.testID)))];
const shows = (screen: Screen, testID: string) => screen.findByTestId(testID) !== null;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
const seen = (screen: Screen, testID: string) => vi.waitFor(async () => {
    await act(async () => {});
    expect(shows(screen, testID)).toBe(true);
}, { timeout: 10_000 });

describe('Missing for this job, on New Session', () => {
    it.each([2, 20])('names all %i missing values after one read, and leaves Send to the person', async count => {
        const needs = Array.from({ length: count }, (_, index) => index % 2 ? config(`VALUE_${index}`) : secret(`KEY_${index}`));
        const home = await arrangeFolders({ name: `count-${count}`, needs });
        const screen = await home.screen();
        await seen(screen, line);
        await screen.pressByTestIdAsync(toggle);
        for (const { name } of needs) expect(shows(screen, need(name)), name).toBe(true);
        expect(home.reads).toEqual(['/home/owner/tax-shop']);
        await act(async () => screen.root.findAllByProps({ testID: 'new-session-composer-input' })
            .find(node => typeof node.props.onChangeText === 'function')!.props.onChangeText('Ship it'));
        await settle();
        expect(shows(screen, toggle)).toBe(true);
        expect(home.reads).toHaveLength(1);
    });

    it('reads once more after a key was added, and never after the picker was only closed', async () => {
        const home = await arrangeFolders({ name: 'add', needs: [secret('STRIPE_KEY'), secret('MAIL_KEY'), config('TAX_REGION')] });
        const screen = await home.screen();
        await seen(screen, toggle);
        await screen.pressByTestIdAsync(toggle);

        await screen.pressByTestIdAsync(`${need('STRIPE_KEY')}.fix`);
        const closed = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        await act(async () => { closed?.onRequestClose?.(); });
        await settle();
        expect(home.reads).toHaveLength(1);
        expect(home.bound()).toEqual({});

        await screen.pressByTestIdAsync(`${need('STRIPE_KEY')}.fix`);
        const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const { referenceSelection } = picker?.props as Readonly<{ referenceSelection: { onSelect: (value: unknown) => void } }>;
        await act(async () => referenceSelection.onSelect({ ref: 'happier:shared-secret:v1:stripe', resourceRevision: 2 }));
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(shows(screen, need('STRIPE_KEY'))).toBe(false);
        });
        expect(home.bound()).toEqual({ STRIPE_KEY: { ref: 'happier:shared-secret:v1:stripe', revision: 2 } });
        expect(shows(screen, need('MAIL_KEY'))).toBe(true);
        expect(shows(screen, need('TAX_REGION'))).toBe(true);
        expect(home.reads).toHaveLength(2);

        await screen.pressByTestIdAsync(`${need('TAX_REGION')}.fix`);
        expect(navigation.push).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(navigation.push.mock.calls[0]?.[0])).toContain('scripts');
        expect(home.reads).toHaveLength(2);
    });

    it('never shows the folder that was left while it was still being read', async () => {
        const answer = createDeferred<void>();
        const home = await arrangeFolders({ name: 'changed', needs: [secret('STRIPE_KEY')] });
        home.state.hold = answer.promise;
        const screen = await home.screen();
        await vi.waitFor(() => expect(home.reads).toEqual(['/home/owner/tax-shop']));
        await screen.chooseFolder('other-shop');
        await vi.waitFor(() => expect(home.reads).toEqual(['/home/owner/tax-shop', '/home/owner/other-shop']));
        answer.resolve();
        await settle();
        expect(strips(screen)).toEqual([]);
    });

    it('stands on top of the room a draft has, never inside it', async () => {
        const home = await arrangeFolders({ name: 'room', needs: [secret('STRIPE_KEY')] });
        const screen = await home.screen();
        await seen(screen, line);
        const room = () => StyleSheet.flatten(screen.findByTestId('agent-input-material-surface')?.props.style).maxHeight;
        const before = room();
        expect(before).toBeTypeOf('number');
        const notice = screen.root.findAllByProps({ testID: 'agent-input-card-notice' }).find(node => typeof node.props.onLayout === 'function');
        await act(async () => notice!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height: 120 } } }));
        expect(room()).toBe(Number(before) + 120);
    });

    it.each([
        { name: 'hidden', demanded: false, online: true, folder: 'tax-shop' },
        { name: 'offline', demanded: true, online: false, folder: 'tax-shop' },
        { name: 'outside-a-project', demanded: true, online: true, folder: 'downloads' },
    ])('reads nothing and says nothing: $name', async ({ name, demanded, online, folder }) => {
        const home = await arrangeFolders({ name, needs: [secret('STRIPE_KEY')], online });
        const screen = await home.screen(demanded, folder);
        await settle();
        expect(home.reads).toEqual([]);
        expect(strips(screen)).toEqual([]);
    });

    it('says that the folder could not be read, and reads it again when asked', async () => {
        const home = await arrangeFolders({ name: 'failed', needs: [secret('STRIPE_KEY')] });
        home.state.refuse = true;
        const screen = await home.screen();
        await seen(screen, 'new-session-missing.failed');
        home.state.refuse = false;
        const before = home.reads.length;
        await screen.pressByTestIdAsync('new-session-missing.check');
        await seen(screen, line);
        expect(home.reads).toHaveLength(before + 1);
    });
});

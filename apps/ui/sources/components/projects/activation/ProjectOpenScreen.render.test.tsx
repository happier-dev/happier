import { HappyError } from '@/utils/errors/errors';
import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { installFileFindAccountBoundaryMocks } from '@/components/appShell/panes/fileFindSeedTestHelpers';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';
import type { SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { SessionDraftRepositoryTransport } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

installFileFindAccountBoundaryMocks('home', 'account');
// Real copy: the shared default drops a sentence's values, so it can't show which action a sentence names.
installUiListsCommonModuleMocks({ text: () => vi.importActual('@/text') });

const projectOpenAccountActionBoundary = vi.hoisted(() => ({
    capture: false,
    calls: [] as unknown[],
    opened: null as null | import('@happier-dev/protocol/projects/openProjectV1').OpenProjectResultV1,
}));
let projectOpenDraftServerRow: SessionDraftRecordV2 | null = null;

// The Machine's own RPC rides the Home socket; a Machine that has not answered is a socket call that stays pending.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// Home Action HTTP is the finite-placement process boundary. Keep the real draft, controller and default Action executor.
vi.mock('@/sync/api/externalActionAccountTransport', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/sync/api/externalActionAccountTransport')>();
    return { ...real, executeOriginalAccountMachineAction: async (params: unknown) => {
        if (!projectOpenAccountActionBoundary.capture) return real.executeOriginalAccountMachineAction(params as never);
        projectOpenAccountActionBoundary.calls.push(params);
        return { ok: true, result: projectOpenAccountActionBoundary.opened ?? { kind: 'refused', code: 'FEATURE_UNSUPPORTED' } };
    } };
});

// Device persistence is a system boundary; retain the real draft repository.
const devicePersistence = vi.hoisted(() => new Map<string, string>());
vi.mock('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage', () => ({
    getSessionDraftPersistenceStorage: () => ({
        getString: (key: string) => devicePersistence.get(key),
        getAllKeys: () => [...devicePersistence.keys()],
        set: (key: string, value: string) => { devicePersistence.set(key, value); },
        delete: (key: string) => { devicePersistence.delete(key); },
    }),
}));

const routerSpies = vi.hoisted(() => ({ navigation: [] as unknown[], back: undefined as undefined | { mockClear(): void; mock: { calls: unknown[][] } } }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({ params: { draftId: '00000000-0000-4000-8000-000000000081', serverId: 'home' },
        router: { push: value => { routerSpies.navigation.push(value); } } });
    routerSpies.back = mock.spies.back;
    return mock.module;
});

// Collect the real screen outside the test timer; cold module loading is not an Open operation.
const { t } = await import('@/text');
const { ProjectOpenScreen } = await import('./ProjectOpenScreen');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

beforeEach(() => {
    installFileFindAccountBoundaryMocks('home', 'account');
    // A fresh device and a fresh Home per case: a retained replica of an earlier case would otherwise
    // meet a Home that never saw its write and surface as a draft conflict.
    devicePersistence.clear();
    projectOpenDraftServerRow = null;
    projectOpenAccountActionBoundary.capture = false;
    projectOpenAccountActionBoundary.calls = [];
    projectOpenAccountActionBoundary.opened = null;
    routerSpies.navigation = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
});
afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

/** A signed-in Home with one online Machine and a retained Open draft for one Source. */
async function seedOpenDraft(draftId: string, scope = { serverId: 'home', accountId: 'account' },
    transport: Partial<SessionDraftRepositoryTransport> = {}, machinePlatform?: string) {
    const { storage } = await import('@/sync/domains/state/storage');
    const { configureSessionDraftRepository, resetSessionDraftRepositoryForTests, writeProjectOpenDraft, getSessionDraftSnapshot } =
        await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    resetSessionDraftRepositoryForTests();
    const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
    configureSessionDraftRepository({ scope, syncEnabled: true,
        cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
            getSessionContext: () => { throw new Error('Open has no Session'); }, randomBytes: size => new Uint8Array(size) }),
        transport: {
            read: async () => projectOpenDraftServerRow
                ? { status: projectOpenDraftServerRow.content ? 'present' : 'deleted', record: projectOpenDraftServerRow }
                : { status: 'absent' },
            list: async () => ({ items: projectOpenDraftServerRow ? [projectOpenDraftServerRow] : [] }),
            mutate: async request => {
                if (request.expectedRevision !== (projectOpenDraftServerRow?.revision ?? 'absent')) {
                    return { status: 'conflict', current: projectOpenDraftServerRow ?? { status: 'absent' } };
                }
                projectOpenDraftServerRow = { address: request.address, revision: (projectOpenDraftServerRow?.revision ?? -1) + 1,
                    content: request.content, createdAt: 1, updatedAt: 2 };
                return { status: 'updated', record: projectOpenDraftServerRow };
            },
            ...transport,
        } });
    const fixture = createMachineFixture({ id: 'machine', activeAt: Date.now() });
    const machine = machinePlatform ? { ...fixture, metadata: { ...fixture.metadata!, platform: machinePlatform } } : fixture;
    // A listed Machine is an answered one: a retained active bit alone reads as unknown presence.
    publishMachineActivityForTest([machine]);
    storage.setState({ profileScope: scope, machines: { [machine.id]: machine }, machineListByServerId: { [scope.serverId]: [machine] },
        machineListStatusByServerId: { [scope.serverId]: 'idle' } });
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
        workspaceRefs: [], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId: scope.serverId, source: { kind: 'source', id: 'source', revision: 1,
        defaultRef: 'main',
        selector: { provider: { id: 'forge', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'octocat/Hello-World', cloneUrl: 'https://github.com/octocat/Hello-World' }, protocol: 'https' } } } } });
    return { machine, read: () => {
        const document = getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId })?.document;
        if (!document || !('selection' in document)) throw new Error('Expected the Project Open draft');
        return document;
    } };
}

/** An address is read through the Home's Action transport, so the Home is a real profile, not a bare id. */
async function addProjectOpenHome() {
    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const projectOpenHome = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(projectOpenHome);
    onTestFinished(() => projectOpenHome.reset());
    const serverId = await projectOpenHome.addHome({ name: 'Project Open', serverUrl: 'https://home.test',
        serverIdentityId: 'srv_project_open', accountId: 'account', currentAccount: true });
    installFileFindAccountBoundaryMocks(serverId, 'account');
    return { projectOpenHome, serverId };
}

describe('Project Open rendered choices', () => {
    it('explains trust when choosing a shared computer for the Project', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { machine } = await seedOpenDraft(draftId);
        const { storage } = await import('@/sync/domains/state/storage');
        const shared = createMachineFixture({
            id: 'shared', activeAt: Date.now(), isShared: true, metadata: { ...machine.metadata!, host: 'sharedbox' },
        });
        publishMachineActivityForTest([machine, shared]);
        storage.setState({ machines: { [machine.id]: machine, [shared.id]: shared }, machineListByServerId: { home: [machine, shared] } });
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('projects.open.where.row')).not.toBeNull());
            const choice = () => screen.findAll(node => node.type === DropdownMenu && node.props.testID === 'projects.open.where')[0]!;
            const notice = t('machines.sharing.recipientTrustLead', { machine: 'sharedbox' });
            await act(async () => choice().props.onSelect(machine.id));
            expect(screen.getTextContent()).not.toContain(notice);
            await act(async () => choice().props.onSelect(shared.id));
            expect(screen.getTextContent().split(notice)).toHaveLength(2);
        } finally { await screen.unmount(); }
    });

    it('keeps unrelated Home reachability out of the mounted Open screen', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId: 'home', accountId: 'account' };
        const { machine } = await seedOpenDraft(draftId, scope);
        const { recordMachineRequestFailed, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="open" onRender={() => { commits += 1; }}>
            <ProjectOpenScreen routeParams={{ draftId, serverId: scope.serverId }} />
        </React.Profiler>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('projects.open.where.row')).not.toBeNull());
            const baseline = commits;
            await act(async () => recordMachineRequestFailed({ serverId: 'unrelated-home', accountId: scope.accountId, machineId: machine.id }));
            expect(commits - baseline).toBe(0);
            await act(async () => recordMachineRequestFailed({ ...scope, machineId: machine.id }));
            expect(commits - baseline).toBe(1);
        } finally { await screen.unmount(); clearMachineRequestReachabilityForTest(); }
    });
    it('keeps the selected and menu Machine glyph aligned with local identity and platform', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { machine } = await seedOpenDraft(draftId, undefined, undefined, 'linux');
        const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
        const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
        const { Icon } = await import('@/components/ui/icons/Icon');
        const runner = getSystemTasksRunner();
        publishLocalDaemonStatus(runner, { machineId: null });
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.where.row')).not.toBeNull());
        await act(async () => screen.findAll(node => node.type === DropdownMenu && node.props.testID === 'projects.open.where')[0]!.props.onSelect(machine.id));
        const glyphs = () => {
            const row = screen.findByTestId('projects.open.where.row')!;
            const menu = screen.findAll(node => node.type === DropdownMenu && node.props.testID === 'projects.open.where')[0]!;
            return [row.findAll(node => node.type === Icon)[0]?.props.name,
                menu.props.items.find((item: { id: string }) => item.id === machine.id).icon.props.name];
        };
        expect(glyphs()).toEqual(['hard-drives', 'hard-drives']);
        await act(async () => publishLocalDaemonStatus(runner, { machineId: machine.id }));
        expect(glyphs()).toEqual(['laptop', 'laptop']);
        await act(async () => publishLocalDaemonStatus(runner, { machineId: null }));
    });

    it('names a workspace folder by the workspace, not its controller, and offers no other Machine', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId: 'home', accountId: 'account' };
        await seedOpenDraft(draftId, scope, undefined, 'linux');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId: 'home', machineId: 'machine',
            source: { kind: 'folder', path: '/home/coder/repo' },
            materialization: { kind: 'attach', targetManaged: { managedId: 'guest', controller: { machineId: 'machine', installationId: 'install' } } } } } });
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.where.row')).not.toBeNull());
        expect(screen.findByTestId('projects.open.where.change')).toBeNull();
        expect(screen.findAll(node => node.type === DropdownMenu && node.props.testID === 'projects.open.where')).toHaveLength(0);
    });

    it('renders the managed folder form only for a changed controller presence fact', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId: 'home', accountId: 'account' };
        const { machine } = await seedOpenDraft(draftId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const controller = { ...machine, presenceProtocolVersion: 1 as const };
        storage.setState({ machines: { [controller.id]: controller }, machineListByServerId: { home: [controller] } });
        const source = { sourceServerId: scope.serverId };
        storage.getState().applyMachineActivityUpdates([{ id: controller.id, active: true, activeAt: controller.activeAt + 1 }], source);
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId: scope.serverId, machineId: controller.id,
            source: { kind: 'folder', path: '/remote/workspace' }, materialization: { kind: 'attach',
                targetManaged: { managedId: 'guest', controller: { machineId: controller.id, installationId: 'install' } } } } } });
        const commits = vi.fn();
        const screen = await renderScreen(<React.Profiler id="managed-open-form" onRender={commits}>
            <ProjectOpenScreen routeParams={{ draftId, serverId: scope.serverId }} />
        </React.Profiler>);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.where.row')).toBeTruthy());
        await act(async () => {});
        expect(commits).toHaveBeenCalled();
        commits.mockClear();
        const publish = (active: boolean, activeAt: number) => act(async () => {
            storage.getState().applyMachineActivityUpdates([{ id: controller.id, active, activeAt }], source);
        });
        await publish(true, controller.activeAt + 2);
        expect(commits).not.toHaveBeenCalled();
        await publish(false, controller.activeAt + 3);
        expect(commits).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });

    it('opens a managed checkout elsewhere by copying it to the selected controller Machine', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const { machine } = await seedOpenDraft('00000000-0000-4000-8000-000000000081', scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { workspaceAddressFromRefV2 } = await import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1');
        const { buildProjectCheckoutOpenRoute } = await import('./projectOpenRoute.mjs');
        const checkout = { v: 2, kind: 'managed', id: 'guest-checkout', serverId: scope.serverId, managedId: 'guest',
            controller: { machineId: machine.id, installationId: 'install' },
            rootPath: '/home/coder/qa-rws-repo', createdAtMs: 1 } as const;
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [checkout], relationships: [], organizations: [], revisionsByPhysicalKey: {} });

        const address = workspaceAddressFromRefV2(checkout);
        const route = buildProjectCheckoutOpenRoute(address, 'master');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={route.params} />);
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        await act(async () => { where()!.props.onSelect(machine.id); });

        expect(screen.findByTestId('projects.open.use.copy')).toBeTruthy();
        expect(screen.findByTestId('projects.open.use.existing')).toBeNull();
        expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(false);
    });

    it.each(['source', 'another-source'])('carries an attached dashboard only after accepting its Source (%s)', async acceptedSourceId => {
        const draftId = acceptedSourceId === 'source' ? '00000000-0000-4000-8000-000000000083' : '00000000-0000-4000-8000-000000000084';
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        onTestFinished(() => home.reset());
        const serverId = await home.addHome({ name: 'Project Open', serverUrl: 'https://home.test',
            serverIdentityId: 'srv_project_open_dashboard', accountId: 'account', currentAccount: true });
        installFileFindAccountBoundaryMocks(serverId, 'account');
        const scope = { serverId, accountId: 'account' };
        const seeded = await seedOpenDraft(draftId, scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source') throw new Error('Expected Source');
        const checkout = { id: 'existing', serverId, machineId: 'machine', rootPath: '/Users/tester/Hello-World',
            createdAtMs: 1, projectKey: 'private-project', repositoryIdentity: { kind: 'github' as const,
                deployment: source.selector.provider.baseUrl, repository: source.selector.repository.nameWithOwner } };
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [checkout], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId, machineId: 'machine', source: { ...source, id: acceptedSourceId } } } });
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({
            workspaceRefs: [{ ...checkout, source: { sourceId: acceptedSourceId, revision: 1 } }],
        }) });
        projectOpenAccountActionBoundary.capture = true;
        projectOpenAccountActionBoundary.opened = { kind: 'opened', setup: 'notRequired', directory: checkout.rootPath,
            workspace: { serverId, machineId: 'machine', workspaceId: checkout.id, rootPath: checkout.rootPath },
            facts: { projectKey: checkout.projectKey, source: { sourceId: acceptedSourceId, revision: 1 } } };
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId,
            dashboardSourceId: 'source', dashboardArtifactId: 'shared-dashboard', dashboardServerId: 'foreign-home' }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(false));
        expect(projectOpenAccountActionBoundary.calls).toEqual([]);
        expect(routerSpies.navigation).toEqual([]);
        expect(seeded.read().selection.value).toMatchObject({ source: { id: acceptedSourceId } });
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(routerSpies.navigation).toHaveLength(1));
        expect(projectOpenAccountActionBoundary.calls).toHaveLength(1);
        expect(projectOpenAccountActionBoundary.calls[0]).toMatchObject({ actionId: 'projects.open', input: {
            source: { kind: 'source', id: acceptedSourceId, checkout: { workspaceId: 'existing', rootPath: checkout.rootPath } },
            materialization: { kind: 'attach' },
        } });
        const url = new URL(String(routerSpies.navigation[0]), 'https://happier.test');
        expect(url.pathname).toBe('/projects/existing/overview');
        if (acceptedSourceId === 'source') expect(Object.fromEntries(url.searchParams)).toMatchObject({
            dashboardSourceId: 'source', dashboardArtifactId: 'shared-dashboard', dashboardServerId: 'foreign-home',
        });
        else expect(url.searchParams.has('dashboardArtifactId')).toBe(false);
    });

    it.each([
        { completion: 'focus', cleanupRefused: false, worktree: false },
        { completion: 'select', cleanupRefused: false, worktree: false },
        { completion: 'focus', cleanupRefused: true, worktree: false },
        { completion: 'focus', cleanupRefused: false, worktree: true },
        { completion: 'select', cleanupRefused: false, worktree: true },
    ] as const)('shows a completed Open ($completion, cleanup refused $cleanupRefused, worktree $worktree)', async ({ completion, cleanupRefused, worktree }) => {
        const draftId = completion === 'focus' ? '00000000-0000-4000-8000-000000000085' : '00000000-0000-4000-8000-000000000086';
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        onTestFinished(() => home.reset());
        const serverId = await home.addHome({ name: 'Project Open', serverUrl: 'https://home.test',
            serverIdentityId: 'srv_project_open_add', accountId: 'account', currentAccount: true });
        installFileFindAccountBoundaryMocks(serverId, 'account');
        const scope = { serverId, accountId: 'account' };
        await seedOpenDraft(draftId, scope);
        const { getSessionDraftSnapshot, writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId, machineId: 'machine',
            source: { kind: 'folder', path: '/Users/tester/fixture' }, materialization: worktree ? {
                kind: 'worktree', checkout: { kind: 'git_worktree', displayName: 'feature', baseRef: 'main' },
            } : { kind: 'attach' } } } });
        const checkout = { id: 'fixture-ref', serverId, machineId: 'machine', rootPath: '/Users/tester/fixture', createdAtMs: 1, projectKey: 'fixture-ref' };
        // The accepted Open lists its Workspace through the pushed row owner; this fixture has no push, so the census already holds it.
        const { storage: rowsStorage } = await import('@/sync/domains/state/storage');
        rowsStorage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [checkout], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }) });
        const written: unknown[] = [];
        home.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: async (_input, request) => {
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(request.init?.body)));
            written.push(...mutation.mutations.map(change => ({ key: change.key, expectedRevision: change.expectedRevision,
                value: change.content && 'v' in change.content ? (change.content.v as { value: unknown }).value : change.content })));
            return { status: 200, body: { status: 'updated', cursor: 1,
                rows: mutation.mutations.map(change => ({ key: change.key, revision: 0, content: change.content })) } };
        } });
        projectOpenAccountActionBoundary.capture = true;
        projectOpenAccountActionBoundary.opened = { kind: 'opened', setup: 'notRequired', directory: checkout.rootPath,
            workspace: { serverId, machineId: 'machine', workspaceId: checkout.id, rootPath: checkout.rootPath },
            facts: { projectKey: checkout.projectKey },
            ...(worktree ? { worktreeInclude: {
                copiedPaths: ['.env.local'], skippedPaths: [], refusedPaths: [{ path: '../outside.cfg', reason: 'path_traversal' as const }],
            } } : {}),
            ...(cleanupRefused ? { copyCleanupFailure: { phase: 'workspace_sync.target.release', errorClass: 'Error',
                errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } } : {}) };
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const noticeKey = 'project-opened:fixture-ref';
        onTestFinished(() => { retirePresentationNotice(noticeKey); });
        const selected = vi.fn();
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }}
            onSelected={completion === 'select' ? selected : undefined} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(projectOpenAccountActionBoundary.calls).toHaveLength(1));
        if (worktree) {
            expect(projectOpenAccountActionBoundary.calls[0]).toMatchObject({ input: { includeWorktreeSummary: true } });
            await vi.waitFor(() => {
                const notices = readPresentationNotices().filter(value => value.key === noticeKey);
                expect(notices).toHaveLength(1);
                expect(notices[0]).toMatchObject({ severity: 'warning' });
                expect(notices[0]?.message).toContain('.env.local');
                expect(notices[0]?.message).toContain('../outside.cfg');
            });
            const { ProjectOpenDraftDocumentV2Schema } = await import('@happier-dev/protocol/projects/openProjectDraftV1');
            const saved = ProjectOpenDraftDocumentV2Schema.parse(getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId })?.document);
            expect(saved.result.value).toMatchObject({ kind: 'opened' });
            expect(saved.result.value).not.toHaveProperty('worktreeInclude');
        }
        if (completion === 'select') {
            await vi.waitFor(() => expect(selected).toHaveBeenCalledWith(projectOpenAccountActionBoundary.opened));
            expect(routerSpies.navigation).toEqual([]);
            expect(written).toEqual([]);
            return;
        }
        await vi.waitFor(() => expect(routerSpies.navigation).not.toEqual([]));
        if (cleanupRefused) {
            const notice = readPresentationNotices().find(value => value.key === noticeKey);
            expect(notice).toMatchObject({ severity: 'warning',
                message: expect.stringContaining('The files were copied, but the receiving computer couldn’t finish cleaning up.') });
        }
        // The accepting host Open records the listing for every caller; this client adds no second writer.
        expect(written).toEqual([]);
    });

    it('settles the own-Source chooser from its exact draft while Account draft hydration is held', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId: 'home', accountId: 'account' };
        let release!: (value: { items: SessionDraftRecordV2[] }) => void;
        const heldList = new Promise<{ items: SessionDraftRecordV2[] }>(resolve => { release = resolve; });
        let listReads = 0;
        const exactReads: unknown[] = [];
        const seeded = await seedOpenDraft(draftId, scope, {
            list: () => { listReads += 1; return heldList; },
            read: async address => { exactReads.push(address); return { status: 'absent' }; },
        });
        const { ensureSessionDraftRepositoryHydrated } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const backgroundHydration = ensureSessionDraftRepositoryHydrated(scope);
        onTestFinished(async () => { release({ items: [] }); await backgroundHydration; });
        const before = seeded.read().selection.value;
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        expect(screen.findByTestId('projects.open.resolving')).toBeFalsy();
        expect(seeded.read().selection.value).toEqual(before);
        expect(exactReads).toEqual([{ kind: 'projectOpen', draftId }]);
        expect(listReads).toBe(1);
    });

    it('opens the exact clone chooser for an enrolled Home while another Home is active', async () => {
        const { removeServerProfile, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { openProjectCloneDraft } = await import('./projectOpenPresentation');
        const selected = await upsertServerProfile({ name: 'Selected Home', serverUrl: 'https://clone-home.test' });
        const scope = { serverId: selected.id, accountId: 'clone-account' };
        const token = `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`;
        try {
            expect(await TokenStorage.setCredentialsForServerUrl(selected.serverUrl, { serverId: selected.id }, { token })).toBe(true);
            const { storage } = await import('@/sync/domains/state/storage');
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { machine } = await seedOpenDraft('00000000-0000-4000-8000-000000000091', scope);
            storage.setState({ profileScope: { serverId: 'home', accountId: 'account' }, machines: {} });
            expect(getActiveServerAccountScope()).toEqual({ serverId: 'home', accountId: 'account' });
            const resolution = await resolveServerCredentialAccountScope(selected.id);
            expect(resolution.kind).toBe('bound');
            if (resolution.kind !== 'bound') throw new Error('Expected selected Home credentials');
            const lifetime = captureServerCredentialAccountScopeLifetime(resolution);
            const navigate = vi.fn<(route: import('./projectOpenPresentation').ProjectOpenRoute) => void>();
            const repositoryAddress = 'https://github.com/octocat/Hello-World';
            // Pass the selected Home's credential captured by the New Session chooser.
            openProjectCloneDraft(navigate, selected.id, repositoryAddress, lifetime);
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({
                pathname: '/projects/open', params: { draftId: expect.any(String), serverId: selected.id, repositoryAddress },
            }));
            const route = navigate.mock.calls[0]![0];
            const screen = await renderScreen(<ProjectOpenScreen routeParams={route.params} />);
            await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
            const { getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const address = { kind: 'projectOpen' as const, draftId: route.params.draftId! };
            expect(getSessionDraftSnapshot({ serverId: 'home', accountId: 'account' }, address)).toBeNull();
            expect(getSessionDraftSnapshot(scope, address)?.document).toMatchObject({
                selection: { value: { serverId: selected.id, materialization: { kind: 'clone' } } },
            });
            expect(screen.findAllByProps({ value: repositoryAddress }).length).toBeGreaterThan(0);
            const where = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
            expect(where?.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: machine.id })]));
            await screen.unmount();
        } finally {
            await TokenStorage.removeCredentialsForServerUrl(selected.serverUrl, { serverId: selected.id });
            await removeServerProfile(selected.id);
        }
    });

    it('uses the addressed Home census and focuses its accepted clone', async () => {
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { storage } = await import('@/sync/domains/state/storage');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        onTestFinished(() => home.reset());
        const activeServerId = resolveServerProfileScopeIdForIdentifier(await home.addHome({ name: 'Current Home', serverUrl: 'https://current-project.test',
            serverIdentityId: 'srv_current_project', accountId: 'account', currentAccount: true }));
        const serverId = resolveServerProfileScopeIdForIdentifier(await home.addHome({ name: 'Clone Home', serverUrl: 'https://foreign-project.test',
            serverIdentityId: 'srv_foreign_project', accountId: 'account' }));
        installFileFindAccountBoundaryMocks(activeServerId, 'account');
        const scope = { serverId, accountId: 'account' };
        const draftId = '00000000-0000-4000-8000-000000000092';
        const seeded = await seedOpenDraft(draftId, scope);
        storage.setState({ profileScope: { serverId: activeServerId, accountId: 'account' }, machines: {} });
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source') throw new Error('Expected Source');
        const checkout = { id: 'foreign-clone', serverId, machineId: seeded.machine.id, rootPath: '/Users/tester/src/Hello-World', createdAtMs: 1 };
        const existing = { ...checkout, id: 'foreign-existing', rootPath: '/Users/tester/existing',
            source: { sourceId: source.id, revision: source.revision } };
        const row = createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }).rows[0]!;
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [existing] }) });
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { body: { status: 'present', row } });
        writeProjectOpenDraft({ scope, draftId, patch: { selection: {
            serverId, machineId: checkout.machineId, source,
            materialization: { kind: 'clone', destinationParentPath: '/Users/tester/src', destinationDirectoryName: 'Hello-World' },
        } } });
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')?.props.disabled,
            JSON.stringify(seeded.read().selection.value)).toBe(false));
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.use.existing')).toBeTruthy());
        // The Machine already accepted this clone. Resuming the draft focuses the saved result.
        await act(async () => writeProjectOpenDraft({ scope, draftId, patch: { result: {
            kind: 'opened', directory: checkout.rootPath, setup: 'notRequired',
            workspace: { serverId, machineId: checkout.machineId, workspaceId: checkout.id, rootPath: checkout.rootPath },
        } } }));
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(routerSpies.navigation, screen.getTextContent()).toHaveLength(1));
        const href = new URL(String(routerSpies.navigation[0]), 'https://happier.test');
        expect(href.pathname).toBe('/projects/foreign-clone/overview');
        expect(href.searchParams.get('serverId')).toBe(serverId);
        expect(storage.getState().profileScope?.serverId).toBe(activeServerId);
        await screen.unmount();
    });

    it('skips redundant remote draft re-hydration when the draft was just seeded in memory via seedAndOpenProjectDraft (F5)', async () => {
        const draftId = '00000000-0000-4000-8000-000000000089';
        const scope = { serverId: 'home', accountId: 'account' };
        const exactReads: unknown[] = [];
        await seedOpenDraft('00000000-0000-4000-8000-000000000081', scope, {
            read: async address => { exactReads.push(address); return { status: 'absent' }; },
        });
        const { seedAndOpenProjectDraft } = await import('./projectOpenDraftSeed');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const seededOk = await seedAndOpenProjectDraft({
            selection: { serverId: 'home', machineId: 'machine', source: { kind: 'folder', path: '/home/coder/repo' }, materialization: { kind: 'attach' } },
            lifetime,
            randomUUID: () => draftId,
            navigate: () => {},
        });
        expect(seededOk).toBe(true);
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        expect(exactReads).toEqual([]);
    });

    it('keeps the chooser resolving until a newly selected draft read settles', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const nextDraftId = '00000000-0000-4000-8000-000000000082';
        const scope = { serverId: 'home', accountId: 'account' };
        let release!: () => void;
        const heldRead = new Promise<void>(resolve => { release = resolve; });
        const exactReads: unknown[] = [];
        await seedOpenDraft(draftId, scope, {
            read: async address => {
                exactReads.push(address);
                if (address.kind === 'projectOpen' && address.draftId === nextDraftId) {
                    await heldRead;
                    return { status: 'absent' };
                }
                return projectOpenDraftServerRow
                    ? { status: projectOpenDraftServerRow.content ? 'present' : 'deleted', record: projectOpenDraftServerRow }
                    : { status: 'absent' };
            },
        });
        onTestFinished(() => { release(); });
        const { flushProjectOpenDraftForAdmission, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        await flushProjectOpenDraftForAdmission({ scope, draftId });
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        await act(async () => { screen.update(<ProjectOpenScreen routeParams={{ draftId: nextDraftId, serverId: 'home' }} />); });
        await vi.waitFor(() => expect(exactReads).toEqual([{ kind: 'projectOpen', draftId }, { kind: 'projectOpen', draftId: nextDraftId }]));
        expect(screen.findByTestId('projects.open.resolving')).toBeTruthy();
        expect(screen.findByTestId('projects.open.choices')).toBeFalsy();
        await act(async () => { release(); });
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        expect(screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.failed')?.props.details)
            .toContain(`${t('workflows.run.technical.failureCode')}: project_open_draft_unavailable`);
        expect(getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId: nextDraftId })).toBeNull();
    });

    it.each(['provenance', 'retained', 'repository'] as const)('enables Open for the sole existing Source checkout without writing on mount (%s)', async kind => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId: 'home', accountId: 'account' };
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source') throw new Error('Expected Source');
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [{ id: 'existing', serverId: scope.serverId, machineId: seeded.machine.id,
                rootPath: '/Users/tester/Hello-World', createdAtMs: 1,
                ...(kind === 'repository' ? { repositoryIdentity: { kind: 'github' as const,
                    deployment: source.selector.provider.baseUrl, repository: source.selector.repository.nameWithOwner } }
                    : { source: { sourceId: source.id, revision: source.revision } }) }],
            relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId: scope.serverId, machineId: seeded.machine.id,
            source, ...(kind === 'retained' ? { materialization: { kind: 'attach' } } : {}) } } });
        const before = seeded.read().selection.value;
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')).toBeTruthy());
        expect(screen.findByTestId('projects.open.submit')!.props.disabled).toBe(false);
        expect(screen.findByTestId('projects.open.use.existing')).toBeTruthy();
        expect(seeded.read().selection.value).toEqual(before);
    });

    it('keeps same-name Machines distinguishable and retains the selected id when reopened after presence changes', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { Item } = await import('@/components/ui/lists/Item');
        const first = { ...seeded.machine, id: 'd4ac-machine' };
        const second = { ...seeded.machine, id: 'f874-machine', activeAt: first.activeAt - 1 };
        storage.setState({ machines: { [first.id]: first, [second.id]: second }, machineListByServerId: { home: [first, second] } });
        const screen = await renderScreen(<ProjectOpenScreen />);
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        expect(where()!.props.items.map((item: { id: string; title: string }) => ({ id: item.id, title: item.title })))
            .toEqual([{ id: first.id, title: 'tester.local · d4ac' }, { id: second.id, title: 'tester.local · f874' }]);
        await act(async () => { where()!.props.onSelect(first.id); });
        expect(seeded.read().selection.value?.machineId).toBe(first.id);
        await act(async () => { screen.unmount(); });
        const changedSecond = { ...second, activeAt: first.activeAt + 1, updatedAt: first.updatedAt + 1 };
        storage.setState({ machines: { [first.id]: first, [second.id]: changedSecond }, machineListByServerId: { home: [changedSecond, first] } });
        const reopened = await renderScreen(<ProjectOpenScreen />);
        const reopenedWhere = () => reopened.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(reopenedWhere()).toBeDefined());
        expect(reopenedWhere()!.props.selectedId).toBe(first.id);
        expect(reopenedWhere()!.props.items.filter((item: { checked: boolean }) => item.checked).map((item: { id: string }) => item.id))
            .toEqual([first.id]);
        expect(reopened.findAllByType(Item).find(node => node.props.testID === 'projects.open.where.row')!.props.title)
            .toBe('tester.local · d4ac');
        expect(seeded.read().selection.value?.machineId).toBe(first.id);
    });

    /** Copy once into a folder that already has files, in the real sheet, confirmed and refused once. */
    async function renderRefusedCopy(options: Readonly<{ role?: 'manage' | 'use'; managedSource?: boolean; linkedSource?: boolean }> = {}) {
        const { serverId } = await addProjectOpenHome();
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId, accountId: 'account' };
        const seeded = await seedOpenDraft(draftId, scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { computeWorkspaceSyncPolicyDigest } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source') throw new Error('Expected Source');
        const destination = { ...seeded.machine, access: { custodian: { accountId: options.role === 'use' ? 'colleague' : scope.accountId, displayName: 'Owner' },
            role: options.role ?? 'manage', resourceMode: 'plain' as const, accessState: 'ready' as const } };
        storage.setState({ machines: { [destination.id]: destination }, machineListByServerId: { [serverId]: [destination] } });
        const { workspaceAddressFromRefV2 } = await import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1');
        const sourceRef = { id: 'source-checkout', serverId, rootPath: '/source', createdAtMs: 1,
            source: { sourceId: source.id, revision: source.revision },
            ...(options.managedSource
                ? { v: 2 as const, kind: 'managed' as const, managedId: 'guest', controller: { machineId: 'source-machine', installationId: 'install' } }
                : { machineId: 'source-machine' }) };
        if (options.linkedSource) {
            const sourceMachines = [
                { id: 'source-machine', displayName: 'Selected computer' },
                { id: 'hub-machine', displayName: 'Sync hub' },
            ].map(({ id, displayName }) => ({
                ...destination, id, metadata: { ...destination.metadata!, displayName },
            }));
            storage.getState().applyMachines(sourceMachines, false, { sourceServerId: serverId, sourceAccountId: scope.accountId });
        }
        const checkout = workspaceAddressFromRefV2(sourceRef);
        const policy = { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] } as const;
        const hub = { id: 'existing-hub', serverId, machineId: 'hub-machine', rootPath: '/hub-checkout', createdAtMs: 1 };
        const link = { v: 1 as const, relationshipId: 'existing-link', controllerMachineId: hub.machineId,
            alphaWorkspaceRefId: hub.id, betaWorkspaceRefId: sourceRef.id, mode: 'keep_both_in_sync' as const,
            contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
            enabled: true, createdAtMs: 1, updatedAtMs: 1 };
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: options.linkedSource ? [sourceRef, hub] : [sourceRef],
            relationships: options.linkedSource ? [link] : [], organizations: [], revisionsByPhysicalKey: {} });
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId, machineId: seeded.machine.id,
            source: { ...source, checkout }, materialization: { kind: 'sync', targetPath: '/occupied',
                workspaceAction: { kind: 'copy_once', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } } } } });

        const selected = vi.fn();
        function Sheet() {
            const [footer, setFooter] = React.useState<React.ReactNode>(null);
            const setChrome = React.useCallback<NonNullable<React.ComponentProps<typeof ProjectOpenScreen>['setChrome']>>(
                chrome => setFooter(chrome?.kind === 'card' ? chrome.footer : null), []);
            return <><ProjectOpenScreen routeParams={{ draftId, serverId }} setChrome={setChrome} onSelected={selected} onClose={() => {}} />{footer}</>;
        }
        projectOpenAccountActionBoundary.capture = true;
        projectOpenAccountActionBoundary.opened = { kind: 'refused', code: 'approval_stale', effectAttempted: false,
            failureCause: { phase: 'workspace_sync.target_bootstrap.approval', errorClass: 'Error',
                errorCode: 'approval_stale', httpStatus: null, nativeErrorReason: 'approval_absent' } };
        const revealed: string[] = [];
        // The scroll boundary: the folder's field reports itself when the sheet scrolls it into view.
        const screen = await renderScreen(<Sheet />, { createNodeMock: element => {
            const { testID } = element.props as { testID?: unknown };
            return testID === 'projects.open.destination.field' ? { scrollIntoView: () => { revealed.push(testID); } } : null;
        } });
        const submit = () => screen.findByTestId('projects.open.submit');
        await vi.waitFor(() => expect(submit()?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('projects.open.submit');
        expect(projectOpenAccountActionBoundary.calls).toHaveLength(1);
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const folder = () => screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'projects.open.destination');
        await vi.waitFor(() => expect(folder()?.props.error).toBeTruthy());
        return { screen, submit, folder, serverId, destination, selected, revealed };
    }

    it('keeps the Copy once sheet editable after the selected folder is refused', async () => {
        const { screen, submit, folder, revealed } = await renderRefusedCopy();
        expect(folder()?.props.error).toBe(t('projects.open.copyDestinationOccupied'));
        // On a phone the folder is below the fold, under the button that was just pressed.
        expect(revealed).toEqual(['projects.open.destination.field']);
        expect(screen.findByTestId('projects.open.unknown')).toBeNull();
        expect(screen.findByTestId('projects.open.refused')).toBeNull();
        // Whoever empties that folder can press again without touching the path.
        expect(submit()?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('projects.open.submit');
        expect(projectOpenAccountActionBoundary.calls).toHaveLength(2);
        await vi.waitFor(() => expect(folder()?.props.error).toBeTruthy());

        await act(async () => { folder()!.props.onDraftChange('/another-folder'); });
        expect(folder()?.props.value).toBe('/another-folder');
        expect(folder()?.props.error).toBeFalsy();
        expect(screen.findByTestId('projects.open.destination.addMachine')).toBeNull();
        expect(submit()?.props.disabled).toBe(false);
    });

    it('starts Copy once from a linked checkout without creating a persistent link', async () => {
        const { screen, folder, serverId, destination, selected } = await renderRefusedCopy({ linkedSource: true });
        expect(screen.findByTestId('projects.open.destination.addMachine')).toBeNull();

        await act(async () => { folder()!.props.onDraftChange('/empty-folder'); });
        projectOpenAccountActionBoundary.opened = { kind: 'opened', directory: '/empty-folder', setup: 'notRequired',
            workspace: { serverId, machineId: destination.id, workspaceId: 'target-checkout', rootPath: '/empty-folder' } };
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(selected).toHaveBeenCalledExactlyOnceWith(projectOpenAccountActionBoundary.opened));
        expect(projectOpenAccountActionBoundary.calls).toHaveLength(2);
        expect(projectOpenAccountActionBoundary.calls[1]).toMatchObject({ actionId: 'projects.open', input: {
            machineId: destination.id, source: { checkout: { workspaceId: 'source-checkout', machineId: 'source-machine', rootPath: '/source' } },
            materialization: { kind: 'sync', targetPath: '/empty-folder', workspaceAction: { kind: 'copy_once' } },
        } });
    });

    it.each([
        ['a colleague’s computer that can only be used', { role: 'use' as const }],
        ['a source folder on a server', { managedSource: true }],
    ])('keeps Copy once editable after an occupied-folder refusal: %s', async (_case, options) => {
        const { screen, folder } = await renderRefusedCopy(options);
        expect(folder()?.props.error).toBe(t('projects.open.copyDestinationOccupied'));
        expect(screen.findByTestId('projects.open.destination.addMachine')).toBeNull();
    });

    it('edits Source subdirectory and Sync policy without replacing a retained link or saved Source defaults', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { buildWorkspaceContentPolicy } = await import('@/sync/domains/sessionHandoff/sessionHandoffDefaults');
        const scope = { serverId: 'home', accountId: 'account' };
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source') throw new Error('Expected Source');
        const checkout = { serverId: 'home', machineId: 'source-machine', workspaceId: 'source-checkout', rootPath: '/source' };
        storage.getState().activateProjectAccountRowsScope(scope);
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [{ id: checkout.workspaceId, serverId: checkout.serverId, machineId: checkout.machineId,
                rootPath: checkout.rootPath, createdAtMs: 1, source: { sourceId: source.id, revision: source.revision } }],
            relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        const { computeWorkspaceSyncPolicyDigest } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
        const gitPolicy = buildWorkspaceContentPolicy({ contentSelection: 'git_worktree', includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: ['.env.local'] });
        const savedPolicy = { ...gitPolicy, selection: 'all_files' as const };
        const workspaceAction = { kind: 'create_relationship' as const, mode: 'keep_synced' as const, flushBeforeCommit: true as const,
            contentPolicy: { ...savedPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(savedPolicy) } };
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId: 'home', machineId: seeded.machine.id,
            source: { ...source, subdir: 'saved/default', checkout }, materialization: { kind: 'sync', targetPath: '/target', workspaceAction } } } });
        const screen = await renderScreen(<ProjectOpenScreen />);
        const branch = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.subject.ref');
        await vi.waitFor(() => expect(branch()).toBeDefined());
        await act(async () => { branch()!.props.onSelect('ref:@default'); });
        expect(seeded.read().selection.value?.materialization).toMatchObject({ workspaceAction });
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const subdir = screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'projects.open.subject.folder');
        expect(subdir).toBeDefined();
        await act(async () => { subdir!.props.onCommit('packages/app'); });
        expect(seeded.read().selection.value).toMatchObject({ subdir: 'packages/app', source: { subdir: 'saved/default' },
            materialization: { workspaceAction } });
        const mode = () => screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'projects.open.sync-mode');
        expect(mode()).toBeDefined();
        await act(async () => { mode()!.props.onSelect('copy_once'); });
        expect(seeded.read().selection.value?.materialization).toMatchObject({ workspaceAction: { kind: 'copy_once', contentPolicy: workspaceAction.contentPolicy } });
        // The content choices stay folded under the copy's Files row until the person opens it.
        expect(screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'projects.open-content-selection-trigger')).toBeUndefined();
        const { Item } = await import('@/components/ui/lists/Item');
        const files = screen.findAllByType(Item).find(node => node.props.testID === 'projects.open.files');
        expect(files).toBeDefined();
        await act(async () => { files!.props.onPress(); });
        const content = screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'projects.open-content-selection-trigger');
        const ignored = () => screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'projects.open-ignored-mode-trigger');
        expect(content).toBeDefined();
        expect(ignored()).toBeUndefined();
        await act(async () => { content!.props.onSelect('git_worktree'); });
        expect(ignored()?.props.selectedId).toBe('include_selected');
        expect(seeded.read().selection.value?.materialization).toMatchObject({ workspaceAction: { contentPolicy: { selection: 'git_worktree', extraIncludePatterns: ['.env.local'] } } });
    });
    it('waits for secure access and resumes Open when the chosen Machine becomes readable', async () => {
        const { projectOpenHome, serverId } = await addProjectOpenHome();
        const scope = { serverId, accountId: 'account' };
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { machine } = await seedOpenDraft(draftId, scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const access = { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee',
            accessState: 'key_pending', reason: 'recipient_key_pending' } as const;
        const locked = { ...machine, storageMode: 'e2ee' as const, metadata: null, daemonState: null, access,
            availability: { kind: 'locked', reason: 'recipient_key_pending' } as const };
        const machineRow = { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'owner' }),
            storageMode: 'e2ee', metadata: null, daemonState: null, dataEncryptionKey: null, access };
        storage.getState().applyMachines([locked], true, { sourceServerId: serverId, sourceAccountId: scope.accountId });
        let accessWithdrawn = false;
        projectOpenHome.answer(serverId, `GET /v1/machines/${machine.id}`, {
            select: () => accessWithdrawn ? { status: 404 } : { body: { machine: machineRow } },
        });
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId, machineId: machine.id,
            source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } } } });

        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        const banner = (testId: string) => screen.findAllByType(AttentionBanner).find(node => node.props.testID === testId);
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => {
            const outcome = banner('projects.open.waitingForMachineKey') ?? banner('projects.open.failed');
            expect(outcome?.props.title).toBe(t('machines.destinations.pendingKey'));
        });
        expect(banner('projects.open.failed')).toBeUndefined();

        // The pushed Machine update can race a withdrawal. The normal Open path must respect Home's current refusal.
        accessWithdrawn = true;
        await act(async () => storage.getState().applyMachines([
            { ...machine, availability: { kind: 'available' } },
        ], false, { sourceServerId: serverId, sourceAccountId: scope.accountId }));
        await vi.waitFor(() => expect(banner('projects.open.failed')?.props.details.join(' ')).toContain('access_denied'));
        expect(banner('projects.open.waitingForMachineKey')).toBeUndefined();
        expect(banner('projects.open.failed')?.props.description).toBe(t('errors.permissionDenied'));
    });

    /** Presses Open on a folder of a computer whose Home refuses to authorize it. */
    async function openRefusedByHome(refusal: Readonly<Record<string, unknown>>) {
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        onTestFinished(() => home.reset());
        const serverId = await home.addHome({ name: 'Project Open', serverUrl: 'https://offline-open.test',
            serverIdentityId: 'srv_offline_open', accountId: 'account', currentAccount: true });
        installFileFindAccountBoundaryMocks(serverId, 'account');
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://offline-open.test',
            serverIdentityId: 'srv_offline_open', accountId: 'account', machineId: 'machine', actionId: 'projects.open', tokenEpoch: 0,
            execute: async () => { throw new Error('Offline admission must not execute'); } });
        for (const path of ['/v1/machines', '/v1/machines/read-batch', '/v1/machines/machine']) home.answer(serverId, path, {
            select: async (_input, request) => {
                const response = await boundary.handle(new URL(request.url), request.init);
                return { status: response!.status, body: await response!.json() };
            } });
        const { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionHttpErrorSchema } =
            await import('@happier-dev/protocol/actions/externalActionApi');
        let refusalRequestId: string | undefined;
        home.answer(serverId, '/v1/actions/projects.open/execution-authorization', { select: input => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
            refusalRequestId = request.envelope.requestId;
            return { status: 409, body: ExternalActionHttpErrorSchema.parse({
                error: 'invalid_request', requestId: request.envelope.requestId, ...refusal,
            }) };
        } });
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId, accountId: 'account' };
        await seedOpenDraft(draftId, scope);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId, machineId: 'machine',
            source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } } } });
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        await screen.pressByTestIdAsync('projects.open.submit');
        const banner = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.failed');
        await vi.waitFor(() => expect(banner()).toBeDefined());
        expect(refusalRequestId).toBeTypeOf('string');
        return { banner: () => banner()!, refusalRequestId };
    }
    it('presents an offline admission failure with its phase and request id', async () => {
        const { banner, refusalRequestId } = await openRefusedByHome({ code: 'target_unavailable',
            diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'HttpStatusError', errorCode: 'target_unavailable', httpStatus: 409 } });
        expect(banner()!.props.details.join(' ')).toContain('target_unavailable');
        expect(banner()!.props.description).toBe(t('errors.machineNotAnswering'));
        expect(banner()!.props.details.join(' ')).toContain('rpc.admission.machine');
        expect(banner()!.props.details.join(' ')).toContain(refusalRequestId);
    });
    it('names the way through the person’s own computer when a folder’s computer lacks their sign-in', async () => {
        const { errorCode: code, failureCause } = refuseActionOnSessionWithoutRequesterSignInV1();
        const { banner } = await openRefusedByHome({ code, failureCause });
        expect(banner().props.description).toContain(`“${t('projects.checkouts.openElsewhere')}”`);
        expect(banner().props.description).toContain(`“${t('workspaceSync.mode.copyOnce')}”`);
        expect(banner().props.description).toContain('Restricted');
        expect(banner().props.description).not.toBe(t('errors.sessionOnOthersMachineUnavailable'));
    });
    it('says the choices could not be saved when that is why the project was not opened, and lets it be tried again', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId, undefined, { mutate: async () => {
            // What a failed request can carry besides its status: none of it belongs on screen.
            throw Object.assign(new HappyError('refused /repo/private-folder "Private title"', false, { status: 400, kind: 'server' }),
                { code: '/repo/private-folder', response: { status: 400, data: { error: 'Private title', code: 'Private title' } } });
        } });
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId, patch: { selection: { serverId: 'home', machineId: 'machine',
            source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } } } });
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        // Scrolling a host is the platform's; what is under test is that each press brings the notice there.
        const scrollIntoView = vi.fn();
        const screen = await renderScreen(<ProjectOpenScreen />, { createNodeMock: (element: { props: { testID?: string } }) =>
            element.props.testID === 'projects.open.outcome' ? { scrollIntoView } : null });
        expect(scrollIntoView).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('projects.open.submit');
        const banner = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.failed');
        await vi.waitFor(() => expect(banner()).toBeDefined());
        expect(banner()!.props.title).toBe(t('projects.open.choicesNotSaved'));
        expect(banner()!.props.description).toBe(t('projects.open.failedHint'));
        // Details say what the Home answered, as code, phase, class and status only: never a path, a title or a message.
        const label = (key: 'causePhase' | 'errorClass' | 'httpStatus') => t(`approvals.failureTechnicalLabels.${key}`);
        expect(banner()!.props.details).toEqual([`${t('workflows.run.technical.failureCode')}: project_open_draft_unavailable`, `${label('causePhase')}: session_draft.save`,
            `${label('errorClass')}: Error`, `${label('httpStatus')}: 400`]);
        expect(screen.findAll(node => node.props.role === 'alert' && node.props.testID === 'projects.open.failed')).not.toHaveLength(0);
        await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
        expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBeFalsy();
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
        expect(banner()).toBeDefined();
    });
    it.each([
        { operationId: undefined, hasCarrierFailure: false },
        { operationId: 'operation', hasCarrierFailure: false },
        { operationId: 'operation', hasCarrierFailure: true },
    ])('says the way on from an unknown Open ($operationId, carrier failure $hasCarrierFailure)', async ({ operationId, hasCarrierFailure }) => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId, patch: {
            uncertainInputs: [{ serverId: 'home', machineId: 'machine', source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } }],
            result: { kind: 'outcomeUnknown', ...(operationId ? { operationId } : {}), ...(hasCarrierFailure ? {
                failureCause: { phase: 'projects.open', errorClass: 'Error', errorCode: 'machine_carrier_unavailable', httpStatus: null },
            } : {}) } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.unknown');
        expect(banner).toBeDefined();
        expect({ description: banner!.props.description, check: Boolean(banner!.props.action) }).toEqual({
            description: hasCarrierFailure ? t('workspaceSync.error.machineCarrierUnavailable')
                : operationId ? undefined : expect.stringContaining(t('projects.actions.addProject')),
            check: Boolean(operationId),
        });
    });
    it('says an unclassified Open failure honestly, with what failed behind Details instead of the Action id', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId,
            patch: { result: { kind: 'refused', code: 'project_open_unavailable',
                failureCause: { phase: 'projects.open', errorClass: 'Error', errorCode: null, httpStatus: null } } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.title).toBe(t('projects.open.failed'));
        expect(banner?.props.description).toBe(t('projects.open.failedHint'));
        expect(banner?.props.details).toEqual(['project_open_unavailable', 'Error']);
    });
    it('offers the GitHub connection as the refusal button when the Machine says only a connected account can read the repository', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const { GITHUB_CONNECTED_SERVICE_ROUTE } = await import('@/sync/domains/connectedServices/githubConnectedServiceRoute');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId,
            patch: { result: { kind: 'refused', code: 'REMOTE_AUTH_REQUIRED',
                remediation: { kind: 'auth_required', action: 'connect_github', label: 'Connect a GitHub account with repository access.' } } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.description).toBe('Connect a GitHub account with repository access.');
        expect(banner?.props.action?.label).toBe(t('files.sourceControlOperations.update.publishRepository.remediation.connectGitHub'));
        routerSpies.navigation.length = 0;
        await act(async () => { banner!.props.action.onPress(); });
        expect(routerSpies.navigation).toEqual([GITHUB_CONNECTED_SERVICE_ROUTE]);
    });
    it('offers no connection button for a refusal that does not ask for one', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId,
            patch: { result: { kind: 'refused', code: 'REMOTE_AUTH_REQUIRED', remediation: { kind: 'auth_required', action: 'authenticate_gh' } } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.action).toBeUndefined();
    });
    it('explains an unverified Home or Machine target and retains the Open draft', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const selection = seeded.read()?.selection.value;
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId,
            patch: { result: { kind: 'refused', code: 'target_mismatch' } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.title).toBe(t('projects.open.targetMismatch'));
        expect(banner?.props.description).toBe(t('projects.open.targetMismatchHint'));
        expect(banner?.props.details).toContain('target_mismatch');
        expect(seeded.read()?.selection.value).toEqual(selection);
    });
    it('leaves the pushed phone page through the standard back header, not a Cancel of its own', async () => {
        // A pushed page's exit is navigation's Back ("‹ Projects", lab p-open OPENp); Cancel belongs to a modal sheet.
        // Leaving keeps the draft: the page never discards it on unmount.
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        await act(async () => { screen.findByTestId('projects.open')!.props.onLayout({ nativeEvent: { layout: { width: 390 } } }); });
        const before = seeded.read()?.selection.value;
        expect(screen.findByTestId('projects.open.cancel')).toBeFalsy();
        // The hosted web page has no native header, so its page header draws the Back that leaves the page.
        routerSpies.back!.mockClear();
        await screen.pressByTestIdAsync('projects.open.back');
        expect(routerSpies.back!.mock.calls).toHaveLength(1);
        screen.unmount();
        expect(seeded.read()?.selection.value).toEqual(before);
    });

    it('draws no page Back where both panes fit beside each other', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        await act(async () => { screen.findByTestId('projects.open')!.props.onLayout({ nativeEvent: { layout: { width: 1000 } } }); });
        expect(screen.findByTestId('projects.open.back')).toBeFalsy();
    });

    it('shows the chosen Source as the selected row of the source list while the catalog does not list it', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const screen = await renderScreen(<ProjectOpenScreen />);
        // The retained draft settles after the form mounts: the selected row follows it.
        const selectedTitles = () => (screen.findByTestId('projects.open.sources')
            ?.findAll(node => typeof node.props?.testID === 'string' && node.props.selected === true && typeof node.props.title === 'string')
            .map(node => node.props.title) ?? []).filter((title, index, all) => all.indexOf(title) === index);
        await vi.waitFor(() => expect(selectedTitles()).toEqual(['Hello-World']));
        // A list holding the chosen Source is not empty: no "nothing to choose" line beside it.
        expect(screen.findByTestId('projects.open.noSources')).toBeFalsy();
    });

    it.each([{ timed: true, connect: true }, { timed: false, connect: true }, { timed: true, connect: false }])
      ('renders a rate-limit recovery banner (%j)', async ({ timed, connect }) => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        await act(async () => { writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId,
            patch: { result: { kind: 'refused', code: 'REMOTE_RATE_LIMITED',
                ...(timed ? { retryNotBeforeMs: 1900000000000 } : {}),
                remediation: { kind: 'retry', ...(connect ? { action: 'connect_github' } : {}) } } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.title).toBe(timed
            ? t('projects.open.githubRateLimitedUntil', { time: formatResetAtTime(1900000000000) })
            : t('projects.open.githubRateLimited'));
        expect(banner?.props.description).toBe(connect ? t('projects.open.githubConnectHint') : undefined);
        expect(banner?.props.details).toContain('REMOTE_RATE_LIMITED');
        expect(banner?.props.action?.label).toBe(connect ? t('files.sourceControlOperations.update.publishRepository.remediation.connectGitHub') : undefined);
    });
    it('names the hosting service and says to try again when it gives no time for a rate limit', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const write = (patch: Parameters<typeof writeProjectOpenDraft>[0]['patch']) =>
            writeProjectOpenDraft({ scope: { serverId: 'home', accountId: 'account' }, draftId, patch });
        write({ selection: { serverId: 'home', source: { kind: 'source', id: 'source', revision: 1, defaultRef: 'main',
            selector: { provider: { id: 'forge', kind: 'gitlab', displayName: 'Company GitLab', baseUrl: 'https://gitlab.test' },
                repository: { nameWithOwner: 'group/repo', cloneUrl: 'https://gitlab.test/group/repo' }, protocol: 'https' } } } });
        const screen = await renderScreen(<ProjectOpenScreen />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        await act(async () => { write({ result: { kind: 'refused', code: 'REMOTE_RATE_LIMITED', remediation: { kind: 'retry' } } }); });
        const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        expect(banner?.props.title).toContain('Company GitLab');
        expect(banner?.props.description).toBe(t('session.providerEndpointFailure.rateLimited'));
    });
    it('selects a Machine and renders the named Use group without materializing a checkout', async () => {
        // The platform, router and applied Home are boundaries; the store, draft,
        // controller, chooser and shared radio-group presentation stay real.
        const { writeProjectOpenDraft,
            getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId: 'home', accountId: 'account' };
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { machine } = await seedOpenDraft(draftId);
        const screen = await renderScreen(<ProjectOpenScreen />);
        const picker = () => screen.findAllByType(DropdownMenu).find(node =>
            node.props.items.some((item: { id: string }) => item.id === machine.id));
        await vi.waitFor(() => expect(picker()).toBeDefined());
        const machinePicker = picker();
        expect(machinePicker).toBeDefined();
        await act(async () => { machinePicker!.props.onSelect(machine.id); });
        // One reachable way to open is a statement, not a one-option radio group (T1-F15).
        expect(screen.findAllByType('View' as never).find(node => node.props.role === 'radiogroup')).toBeUndefined();
        expect(screen.findByTestId('projects.open.use.clone')).toBeTruthy();
        expect(getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId })?.document)
            .toMatchObject({ selection: { value: { machineId: 'machine' } } });
        await act(async () => { writeProjectOpenDraft({ scope, draftId, patch: { result: { kind: 'outcomeUnknown' } } }); });
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const unknown = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.unknown');
        expect(unknown).toBeDefined();
        // Without an original handle, neither navigation nor a fresh clone is a Check.
        expect(unknown?.props.action).toBeUndefined();
        expect(unknown?.props.secondaryAction).toBeUndefined();
        await act(async () => { writeProjectOpenDraft({ scope, draftId, patch: {
            uncertainInputs: [{ serverId: 'home', machineId: machine.id, source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } }],
            result: { kind: 'outcomeUnknown', operationId: 'original-attempt' },
        } }); });
        const checkable = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.unknown');
        expect(checkable?.props.action).toMatchObject({ onPress: expect.any(Function) });
        expect(checkable?.props.secondaryAction).toBeUndefined();
    });
    it('names the Machine once with its status and a quiet Change, and starts the only clone at a home-relative suggestion', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const { ProjectOpenScreen } = await import('./ProjectOpenScreen');
        const { Item } = await import('@/components/ui/lists/Item');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const screen = await renderScreen(<ProjectOpenScreen />);
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        await act(async () => { where()!.props.onSelect(seeded.machine.id); });
        const name = screen.findAllByType(Item).find(node => node.props.testID === 'projects.open.where.row')!.props.title;
        // The name is the row's title and nowhere else beside it: no value field repeats it (T1-F9).
        expect(screen.findAllByType(Item).filter(node => node.props.title === name)).toHaveLength(1);
        expect(screen.findByTestId('projects.open.where.change')).toBeTruthy();
        // Selecting the Machine left one way to open: the clone, into the suggested folder (T1-F5/F15).
        expect(seeded.read()).toMatchObject({ selection: { value: { machineId: 'machine', materialization: {
            kind: 'clone', destinationParentPath: '/Users/tester/src', destinationDirectoryName: 'Hello-World' } } } });
        const clone = screen.findAllByType(Item).find(node => node.props.testID === 'projects.open.use.clone')!;
        expect(clone.props.subtitle).toBe(t('projects.open.cloneDetail', { path: '~/src/Hello-World' }));
        expect(clone.props.accessibilityRole).toBeUndefined();
        // The destination is said once, in the option; the standalone Folder field is gone until Change.
        expect(screen.findByTestId('projects.open.destination')).toBeFalsy();
        await act(async () => { screen.pressByTestId('projects.open.destination.change'); });
        expect(screen.findByTestId('projects.open.destination')).toBeTruthy();
    });

    it('names the clone destination and the repository subfolder by what they mean, destination first (TL-A 11-08)', async () => {
        const draftId = '00000000-0000-4000-8000-000000000086';
        const seeded = await seedOpenDraft(draftId);
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} />);
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        await act(async () => { where()!.props.onSelect(seeded.machine.id); });
        await act(async () => { screen.pressByTestId('projects.open.destination.change'); });
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const fields = screen.findAllByType(FieldValueItem).filter(node => ['projects.open.destination', 'projects.open.subject.folder'].includes(node.props.testID));
        expect(fields.map(node => [node.props.testID, node.props.title])).toEqual([
            ['projects.open.destination', t('projects.open.cloneInto')],
            ['projects.open.subject.folder', t('projects.open.subfolderInRepository')],
        ]);
    });

    it.each([
        { code: 'FEATURE_UNSUPPORTED', expectedTitle: () => t('projects.open.cloneUnsupported') },
        { code: 'invalid_materialization', expectedTitle: () => 'Review the source and checkout options, then try opening the project again.' },
        { code: 'COMMAND_FAILED', sshUrl: 'git@github.com:octocat/Hello-World.git',
            expectedTitle: () => t('errors.scmSshHostUnknownNamed', { host: 'github.com' }) },
    ])('presents $code after submitting the shown clone destination through projects.open', async ({ code, expectedTitle, sshUrl }) => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } =
            await import('@/dev/testkit/harness/homeGovernanceHarness');
        const projectOpenHome = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(projectOpenHome);
        onTestFinished(() => projectOpenHome.reset());
        const serverId = await projectOpenHome.addHome({ name: 'Project Open', serverUrl: 'https://home.test',
            serverIdentityId: 'srv_project_open', accountId: 'account', currentAccount: true });
        installFileFindAccountBoundaryMocks(serverId, 'account');
        const scope = { serverId, accountId: 'account' };
        const seeded = await seedOpenDraft(draftId, scope);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const source = seeded.read().selection.value!.source!;
        if (source.kind !== 'source' || !source.selector) throw new Error('Expected a repository Source');
        const selector = sshUrl ? { ...source.selector, protocol: 'ssh' as const,
            repository: { ...source.selector.repository, sshUrl } } : source.selector;
        writeProjectOpenDraft({ scope, draftId, patch: { selection: {
            serverId, source: { kind: 'repository', selector },
        } } });
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        await act(async () => { where()!.props.onSelect(seeded.machine.id); });
        expect(screen.findAllByType(Item).find(node => node.props.testID === 'projects.open.use.clone')!.props.subtitle)
            .toBe(t('projects.open.cloneDetail', { path: '~/src/Hello-World' }));
        expect(screen.findByTestId('projects.open.submit')!.props.disabled).toBe(false);

        projectOpenAccountActionBoundary.opened = { kind: 'refused', code, ...(sshUrl ? { failureCause: {
            phase: 'scm.repository_auth.git', errorClass: 'Error', errorCode: null, httpStatus: null,
            nativeErrorReason: 'ssh_host_key_unverified',
        } } : {}) };
        projectOpenAccountActionBoundary.capture = true;
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(projectOpenAccountActionBoundary.calls).toHaveLength(1));
        expect(projectOpenAccountActionBoundary.calls[0]).toMatchObject({
            actionId: 'projects.open',
            machineId: 'machine',
            input: {
                machineId: 'machine',
                materialization: { kind: 'clone', destinationParentPath: '/Users/tester/src', destinationDirectoryName: 'Hello-World' },
            },
        });
        const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
        const refusal = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'projects.open.refused');
        await vi.waitFor(() => expect(refusal()?.props.details).toEqual(sshUrl ? [code, 'Error', 'ssh_host_key_unverified'] : [code]));
        if (sshUrl) expect(refusal()?.props.description).toContain('ssh -T git@github.com');
        expect(refusal()?.props.title).toBe(expectedTitle());
    });

    it('starts a clone with no repository chosen at a repository address field that asks the Machine to read it', async () => {
        // "Clone a repository…" opens Open with only the clone intent: the address is the first thing to give.
        const draftId = '00000000-0000-4000-8000-000000000081';
        const { serverId } = await addProjectOpenHome();
        const scope = { serverId, accountId: 'account' };
        const { machine } = await seedOpenDraft(draftId, scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const setMachine = (online: boolean) => {
            const next = { ...machine, active: online, activeAt: online ? Date.now() : Date.now() - 3_600_000 };
            publishMachineActivityForTest([next], { active: online, activeAt: next.activeAt });
            storage.setState({ machines: { [machine.id]: next }, machineListByServerId: { [serverId]: [next] } });
        };
        setMachine(false);
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId,
            materialization: { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' } } } });
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        const address = () => screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'projects.open.subject.address');
        await vi.waitFor(() => expect(address()).toBeDefined());
        storage.setState({ machineListStatusByServerId: { [serverId]: 'loading' } });
        // GitHub addresses are read without a Machine; any other host needs one. The typed address waits for Machine inventory rather than reporting false absence.
        await act(async () => { address()!.props.onCommit('git.example.test/octocat/Hello-World'); });
        await vi.waitFor(() => expect(address()!.props.value).toBe('git.example.test/octocat/Hello-World'));
        expect(screen.findByTestId('projects.open.subject.address.refusal')).toBeNull();
        await act(async () => { storage.setState({ machineListStatusByServerId: { [serverId]: 'idle' } }); });
        // Settled offline inventory now supplies the real answer without retyping the address.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sources.addressNoMachine')));
        // Choosing where to clone asks that Machine to read the address again; its failed check is now the answer, naming that Machine.
        await act(async () => { setMachine(true); });
        const where = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await act(async () => { where!.props.onSelect(machine.id); });
        // The refusal reads in its own row, which asks the same address again (RS-1), not under the field.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sources.addressCheckFailed', { machine: machine.metadata!.host })));
        expect(screen.findByTestId('projects.open.subject.address.refusal:action')).not.toBeNull();
        expect(address()!.props.error).toBeUndefined();
        // Correcting the address withdraws the refusal for the old one while the person is still typing (QA D3).
        await act(async () => { address()!.props.onDraftChange('github.com/github/gitignore'); });
        expect(screen.findByTestId('projects.open.subject.address.refusal')).toBeNull();
    });

    it.each([
        ['REMOTE_NOT_FOUND', /repository wasn’t found.*check the address.*git account.*access/iu],
        ['REMOTE_NETWORK_FAILED', t('errors.networkError')],
        ['NOT_REPOSITORY', t('files.sourceControlOperations.preflightReasons.notRepository')],
    ] as const)('explains %s after opening a typed SSH repository address', async (code, expected) => {
        const { serverId } = await addProjectOpenHome();
        const draftId = '00000000-0000-4000-8000-000000000081';
        const scope = { serverId, accountId: 'account' };
        const { machine } = await seedOpenDraft(draftId, scope);
        const { storage } = await import('@/sync/domains/state/storage');
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId,
            materialization: { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' } } } });
        const setMachines = (machines: typeof machine[]) => {
            storage.setState({ machines: Object.fromEntries(machines.map(row => [row.id, row])),
                machineListByServerId: { [serverId]: machines }, machineListStatusByServerId: { [serverId]: 'idle' } });
        };
        // GitHub's built-in address resolver can identify the SSH selector before a Machine is available.
        setMachines([]);
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        const address = () => screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'projects.open.subject.address');
        await vi.waitFor(() => expect(address()).toBeDefined());
        const sshUrl = 'git@github.com:example-owner/missing-repository.git';
        await act(async () => { address()!.props.onCommit(sshUrl); });
        await vi.waitFor(() => expect(address()).toBeUndefined());
        await act(async () => { setMachines([machine]); });
        const where = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.where');
        await vi.waitFor(() => expect(where()).toBeDefined());
        await act(async () => { where()!.props.onSelect(machine.id); });
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(false));

        projectOpenAccountActionBoundary.opened = { kind: 'refused', code };
        projectOpenAccountActionBoundary.capture = true;
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.refused.details')).not.toBeNull());
        await screen.pressByTestIdAsync('projects.open.refused.details');
        expect(screen.findByTestId('projects.open.refused.detailsContent')).not.toBeNull();
        expect(screen.getTextContent()).toContain(code);
        expect(projectOpenAccountActionBoundary.calls).toEqual([expect.objectContaining({
            machineId: machine.id,
            input: expect.objectContaining({ source: { kind: 'repository', selector: expect.objectContaining({
                protocol: 'ssh', repository: expect.objectContaining({ sshUrl }),
            }) } }),
        })]);
        expect(screen.getTextContent()).toMatch(expected);
    });

    it('says which Machine is reading the repository address while that Machine has not answered', async () => {
        // The Machine is listed but silent: the person must see the check is under way (Source detail and New app do), not a bare field.
        const draftId = '00000000-0000-4000-8000-000000000082';
        const { projectOpenHome, serverId } = await addProjectOpenHome();
        const scope = { serverId, accountId: 'account' };
        const { machine } = await seedOpenDraft(draftId, scope);
        const { writeProjectOpenDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeProjectOpenDraft({ scope, draftId, patch: { selection: { serverId,
            materialization: { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' } } } });
        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'account' });
        projectOpenHome.answer(serverId, '/v1/machines', { body: [machineRow] });
        projectOpenHome.answer(serverId, `GET /v1/machines/${machine.id}`, { body: { machine: machineRow } });
        const { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } =
            await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event: string) => event === SOCKET_RPC_EVENTS.CALL
                ? new Promise<never>(() => {}) : { v: 1, ok: true, admittedSessionIds: [] });
        });
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId }} />);
        const address = () => screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'projects.open.subject.address');
        await vi.waitFor(() => expect(address()).toBeDefined());
        await act(async () => { address()!.props.onCommit('github.com/octocat/Hello-World'); });
        await vi.waitFor(() => expect(address()!.props.subtitle).toBe(t('projects.sources.addressResolving', { machine: machine.metadata!.host })));
        // Still asking: no refusal row, and the address stays where the person typed it.
        expect(screen.findByTestId('projects.open.subject.address.refusal')).toBeNull();
        expect(address()!.props.value).toBe('github.com/octocat/Hello-World');
    });

    it('carries the exact linked clone address into Open without cloning', async () => {
        await seedOpenDraft('00000000-0000-4000-8000-000000000081');
        const { openProjectCloneDraft } = await import('./projectOpenPresentation');
        const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
        const navigate = vi.fn();
        const address = 'https://github.com/acme/Another-Project.git';
        projectOpenAccountActionBoundary.capture = true;
        await act(async () => { openProjectCloneDraft(navigate, 'home', address); });
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
        const route = navigate.mock.calls[0]![0];
        expect(route.params.repositoryAddress).toBe(address);
        const screen = await renderScreen(<ProjectOpenScreen routeParams={route.params} />);
        await vi.waitFor(() => expect(screen.findAllByType(FieldValueItem)
            .find(node => node.props.testID === 'projects.open.subject.address')?.props.value).toBe(address));
        expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(true);
        expect(projectOpenAccountActionBoundary.calls).toEqual([]);
    });

    it('chooses the branch from a field select whose Other entry asks for any ref', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        const seeded = await seedOpenDraft(draftId);
        const { ProjectOpenScreen } = await import('./ProjectOpenScreen');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { Modal } = await import('@/modal');
        const screen = await renderScreen(<ProjectOpenScreen />);
        const branch = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'projects.open.subject.ref');
        await vi.waitFor(() => expect(branch()).toBeDefined());
        expect(branch()!.props.items.map((item: { id: string }) => item.id)).toEqual(['ref:@default', 'ref:@other']);
        expect(branch()!.props.selectedId).toBe('ref:@default');
        vi.mocked(Modal.prompt).mockResolvedValueOnce(' release/0.4 ');
        await act(async () => { branch()!.props.onSelect('ref:@other'); });
        await vi.waitFor(() => expect(seeded.read()).toMatchObject({ selection: { value: { ref: 'release/0.4' } } }));
        expect(branch()!.props.selectedId).toBe('ref:release/0.4');
    });

    it('hosted as the desktop dialog, puts its footer in the card slot and keeps the draft address its own', async () => {
        const draftId = '00000000-0000-4000-8000-000000000081';
        await seedOpenDraft(draftId);
        const { ProjectOpenScreen } = await import('./ProjectOpenScreen');
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        const setChrome = vi.fn();
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: 'home' }} setChrome={setChrome} onClose={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.choices')).toBeTruthy());
        // The card header carries the title; the body has no page header and no footer of its own.
        expect(screen.findAllByType(PageHeader)).toHaveLength(0);
        expect(screen.findByTestId('projects.open.submit')).toBeFalsy();
        expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'card', footer: expect.anything() }));
    });
});

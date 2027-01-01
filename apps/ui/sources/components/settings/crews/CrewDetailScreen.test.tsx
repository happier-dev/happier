import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { resolveRoleDefinitionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ArtifactOwnerV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createArtifactStoreBoundary, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { invalidateAllServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

import { createCrewEditorActions, type CrewDetail } from './crewEditorActions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CREW_CREATE_ACTION_ID_V1, CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions';
import { useCrewEditor } from './useCrewEditor';
import { CrewEditor } from './CrewEditor';
import { CrewDetailScreen } from './CrewDetailScreen';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module);

beforeEach(() => stubBrowserEventWindowForTests('https://app.happier.test'));
afterEach(async () => { navigation.push.mockReset(); await standardCleanup(); });

it('shows inherited Automations on an expanded Session row and leaves one-job rows without them', async () => {
    const automation = SessionInitialTriggerV1Schema.parse({
        target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
        trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } },
        onComplete: { kind: 'originating_session' },
    });
    const roleId = 'assistant';
    const resolved = resolveRoleDefinitionV1({ roleId, settingsOverrides: {
        [roleId]: { roleId, automations: [automation] },
    } });
    if (!resolved.ok) throw new Error(resolved.refusal.code);
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: 'Release', members: [{ rowId: 'review', label: 'Review', roleId, as: 'subagent', job: '' }],
            lead: { rowId: 'lead', roleId, as: 'session', job: '' } },
        saved: null,
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[{
        roleId, source: 'built_in', role: resolved.selection, originalRole: BUILT_IN_ROLES_V1[roleId], viewOnly: false, migratedFromV0_2: false,
    }]} rolesStatus="ready" depthLimit={4} />);

    expect(view.findByTestId('crew.row.lead.automations')).toBeNull();
    await view.pressByTestIdAsync('crew.row.lead');
    expect(view.findHostByTestId('crew.row.lead.automations')?.children).toEqual(['1']);
    await view.pressByTestIdAsync('crew.row.review');
    expect(view.findByTestId('crew.row.review.automations')).toBeNull();
});

it('creates once and retains an unacknowledged edit on the row when the stored revision changes', async () => {
    const rev = { headerVersion: 1, bodyVersion: 1 };
    const refusal = { ok: false as const, error: 'version_mismatch', errorCode: 'version_mismatch' };
    const api = {
        create: vi.fn(async () => ({ ok: true as const, value: { crewId: 'release', revision: rev } })),
        update: vi.fn(async () => refusal),
        remove: vi.fn(async () => ({ ok: true as const, value: { deleted: true as const } })),
        get: vi.fn(),
    };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: '', members: [], lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: '' } },
        saved: null,
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[]} rolesStatus="ready" depthLimit={4} />);
    const type = async (id: string, value: string) => {
        await act(async () => view.findByTestId(id)?.props.onChangeText(value));
    };
    const leave = async (id: string) => {
        await act(async () => view.findByTestId(id)?.props.onBlur?.());
    };

    await type('crew.name', 'Release');
    await leave('crew.name');
    expect(api.create).not.toHaveBeenCalled();
    await view.pressByTestIdAsync('crew.create');
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ name: 'Release', members: [],
        lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: '' } });
    expect(api.update).not.toHaveBeenCalled();

    await view.pressByTestIdAsync('crew.row.lead');
    await type('crew.row.lead.job', 'Cut the release');
    expect(api.update).not.toHaveBeenCalled();
    await leave('crew.row.lead.job');
    expect(api.update).toHaveBeenCalledExactlyOnceWith('release', rev, {
        name: 'Release', members: [],
        lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: 'Cut the release' },
    });
    expect(view.findByTestId('crew.row.lead.job')?.props.value).toBe('Cut the release');
    expect(view.findByTestId('crew.row.lead.failure')).toBeTruthy();
});

it('opens a newly created Team Crew with the name and access Home reports', async () => {
    const crew = { name: 'Release', members: [] };
    const owner = { kind: 'team' as const, teamId: 'release-team' };
    const saved = { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 } };
    const api = {
        create: vi.fn(async () => ({ ok: true as const, value: saved })),
        get: vi.fn(async () => ({ ok: true as const, value: { ...saved, crew, owner, ownerDisplayName: 'Release Team', access: 'view' as const } })),
        update: vi.fn(),
        remove: vi.fn(),
    };
    const created = vi.fn();
    const editor = await renderHook(() => useCrewEditor({ crew, saved: null }, api, created, vi.fn()));

    await act(async () => { await editor.getCurrent().create(owner); });
    expect(editor.getCurrent().current.saved).toMatchObject({ ...saved, owner, ownerDisplayName: 'Release Team', access: 'view' });
    expect(created).toHaveBeenCalledExactlyOnceWith(saved.crewId);
});

it.each(['team', 'private', 'refused'] as const)('extracts a saved branch with its parent audience (%s)', async (mode) => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const owner = { kind: 'team' as const, teamId: 'release-team' };
    const branch = { rowId: 'builder', as: 'session' as const, label: 'Builder', job: '' };
    const child = { rowId: 'check', parentRowId: branch.rowId, as: 'subagent' as const, label: 'Check', job: '' };
    const crew = { name: 'Release', members: [branch, child] };
    const saved: Omit<CrewDetail, 'crew'> = {
        crewId: 'release', revision, access: 'owner', ...(mode === 'private' ? {} : { owner }),
    };
    const execute = vi.fn(async (_id: string, _input: unknown): Promise<ActionExecuteResult> => ({
        ok: true as const, result: { crewId: 'builder-crew', revision },
    })).mockImplementationOnce(async () => mode === 'refused'
        ? { ok: false as const, error: 'forbidden', errorCode: 'forbidden' }
        : { ok: true as const, result: { crewId: 'builder-crew', revision } });
    const editor = await renderHook(() => useCrewEditor({ crew, saved }, createCrewEditorActions(execute), vi.fn(), vi.fn()));

    await act(async () => { await editor.getCurrent().saveBranch(branch.rowId); });

    expect(execute.mock.calls[0]).toEqual([
        CREW_CREATE_ACTION_ID_V1,
        { crew: expect.objectContaining({ name: 'Builder' }), ...(mode === 'private' ? {} : { owner }) },
    ]);
    if (mode === 'refused') {
        expect(editor.getCurrent().refusals.get(branch.rowId)?.result.errorCode).toBe('forbidden');
        expect(editor.getCurrent().current.crew.members).toEqual([branch, child]);
        expect(execute).toHaveBeenCalledTimes(1);
    } else {
        expect(execute.mock.calls[1]).toEqual([CREW_UPDATE_ACTION_ID_V1, expect.objectContaining({
            crewId: 'release',
            crew: expect.objectContaining({ members: [{ ...branch, setup: { kind: 'crew', crewId: 'builder-crew', crewName: 'Builder' } }] }),
        })]);
    }
});

it('opens an extracted Team branch and starts it from a teammate’s Account', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const owner = { kind: 'team' as const, teamId: 'release-team' };
    const parentId = 'release';
    const branch = { rowId: 'builder', as: 'session' as const, label: 'Builder', job: '' };
    const child = { rowId: 'check', parentRowId: branch.rowId, as: 'subagent' as const, label: 'Check', job: '' };
    const parent = { name: 'Release', members: [branch, child] };
    let caller: string | null = 'editor';
    const store = createArtifactStoreBoundary({ ownerAccountId: () => caller, encryptionMode: 'plain' });
    store.replaceStoredRow({
        id: parentId, owner, ownerDisplayName: 'Release Team', access: 'admin', publicAudience: 'none',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(parent)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(parent) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    store.seedAccountGrant(parentId, 'editor', 'admin');
    store.seedAccountGrant(parentId, 'teammate', 'view');
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://crew-branch.test', accountId: 'editor', currentAccount: true,
            settings: { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { [CREW_CREATE_ACTION_ID_V1]: ['ui'] },
            }) } }],
        route: async request => {
            caller = request.accountId;
            const response = await store.handle(request.path + request.url.search, {
                method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            });
            if (!response?.ok || request.method !== 'POST' || request.path !== '/v1/artifacts') return response ?? undefined;
            const requestedOwner = request.body && typeof request.body === 'object' && 'owner' in request.body
                ? ArtifactOwnerV1Schema.safeParse(request.body.owner) : undefined;
            if (!requestedOwner?.success || requestedOwner.data.kind !== 'team' || requestedOwner.data.teamId !== owner.teamId) return response;
            const { id } = await response.json() as { id: string };
            const { ownerAccountId: _ownerAccountId, ...stored } = store.read(id)!;
            const row = { ...stored, owner: requestedOwner.data, ownerDisplayName: 'Release Team', access: 'admin' as const };
            store.replaceStoredRow(row);
            store.seedAccountGrant(id, 'editor', 'admin');
            store.seedAccountGrant(id, 'teammate', 'view');
            return Response.json({ ...projectArtifactBoundaryReadRow(row), created: true });
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const screen = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={parentId} />);
    await vi.waitFor(() => expect(screen.findByTestId('crew.row.builder.menu')).not.toBeNull());
    await screen.pressByTestIdAsync('crew.row.builder.menu');
    const branchMenu = await vi.waitFor(() => {
        const menu = screen.findAllByType(DropdownMenu)
            .find(node => node.props.open && node.props.items.some((item: DropdownMenuItem) => item.id === 'branch'));
        if (!menu) throw new Error('The row menu is not open yet');
        return menu;
    });
    await act(async () => branchMenu.props.onSelect('branch'));
    const extracted = () => store.list().find(row => row.id !== parentId);
    await vi.waitFor(() => expect(store.read(parentId)?.bodyVersion).toBe(2));
    const crewId = extracted()!.id;

    await screen.update(<></>);
    await act(async () => served.switchAccount('home', 'teammate'));
    await screen.update(<CrewDetailScreen serverId={serverId} crewId={crewId} />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Builder'));
    await prepareSessionDraftPersistenceStorage();
    await screen.pressByTestIdAsync('crew.start');
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
    const { draftId } = navigation.push.mock.calls.at(-1)![0].params;
    expect(readNewSessionDraftFromRepository({ scope: { serverId, accountId: 'teammate' }, draftId }))
        .toMatchObject({ authoredAgentChoice: { kind: 'crew', crewId } });

    await screen.update(<></>);
    await act(async () => served.switchAccount('home', 'stranger'));
    await screen.update(<CrewDetailScreen serverId={serverId} crewId={crewId} />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('You don’t have access to this'));
    expect(screen.getTextContent()).toContain('Ask the person who sent you the link');
});

it('commits a keyboard move once and blocks a branch that would exceed the work-depth limit', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const nextRevision = { headerVersion: 2, bodyVersion: 2 };
    const api = {
        create: vi.fn(),
        update: vi.fn(async () => ({ ok: true as const, value: { crewId: 'release', revision: nextRevision } })),
        remove: vi.fn(),
        get: vi.fn(),
    };
    const session = { rowId: 'builder', as: 'session' as const, label: 'Builder', job: '' };
    const child = { rowId: 'check', as: 'subagent' as const, label: 'Check', job: '' };
    const other = { rowId: 'review', as: 'session' as const, label: 'Review', job: '' };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: 'Release', members: [session, child, other] },
        saved: { crewId: 'release', revision, access: 'owner' },
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[]} rolesStatus="ready" depthLimit={2} />);
    async function key(rowId: string, value: string) {
        await act(async () => {
            const grip = view.root.findAll(node => node.props.testID === `crew.row.${rowId}.grip` && typeof node.props.onKeyDown === 'function')[0];
            if (!grip) throw new Error(`Missing keyboard grip for ${rowId}`);
            grip.props.onKeyDown({ key: value, preventDefault() {}, stopPropagation() {} });
        });
    }

    await key('check', ' ');
    await key('check', 'ArrowRight');
    expect(api.update).not.toHaveBeenCalled();
    await key('check', ' ');
    expect(api.update).toHaveBeenCalledExactlyOnceWith('release', revision, {
        name: 'Release', members: [session, { ...child, parentRowId: session.rowId }, other],
    });

    await key('builder', ' ');
    await key('builder', 'ArrowDown');
    await key('builder', 'ArrowRight');
    await key('builder', ' ');
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(view.findByTestId('crew.move.failure')).toBeTruthy();
});

it.each([
    ['description', 'crew.description', false],
    ['name', 'crew.name', false],
    ['member name', 'crew.row.writer.label', true],
    ['member job', 'crew.row.writer.job', true],
] as const)('warns on immediate reload and reopens the saved Crew %s after reconnect', async (_label, field, member) => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    let offline = false;
    let attempts = 0;
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'editor', encryptionMode: 'plain' });
    for (const [id, name] of [['release', 'Release'], ['docs', 'Docs']] as const) {
        const crew = { name, description: `${name} notes`, members: [{ rowId: 'writer', as: 'session' as const, label: `${name} writer`, job: `${name} job` }] };
        store.replaceStoredRow({
            id, owner: { kind: 'account', accountId: 'editor' }, ownerAccountId: 'editor', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
    }
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://crew-draft.test', accountId: 'editor', currentAccount: true }],
        route: async request => {
            return await store.handle(request.path + request.url.search, {
                method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            }) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const home = served.homes.home!;
    onTestFinished(pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === home.serverUrl) {
            if (url.pathname === '/v1/artifacts/release' && (init?.method ?? 'GET') !== 'GET') attempts++;
            if (offline) throw new TypeError('Network request failed');
        }
        return next(input, init);
    }));
    const setHomeOffline = (next: boolean) => act(async () => {
        offline = next;
        await invalidateAllServerReachabilitySupervisors();
    });
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    onTestFinished(() => {
        vi.unstubAllGlobals();
    });
    const warned = () => {
        const event = new Event('beforeunload', { cancelable: true });
        Object.defineProperty(event, 'returnValue', { writable: true });
        return !browser.dispatchEvent(event);
    };
    const screen = await renderScreen(<CrewDetailScreen serverId={served.homes.home!.id} crewId="release" />);
    const open = async () => {
        await vi.waitFor(() => expect(screen.findByTestId('crew.name'), screen.getTextContent()).not.toBeNull());
        if (member) await screen.pressByTestIdAsync('crew.row.writer');
    };
    await open();
    expect(warned()).toBe(false);
    const text = 'Keep these release words through the interruption.';
    await act(async () => {
        screen.findByTestId(field)!.props.onChangeText(text);
        // Browser close may come before React renders the keystroke.
        expect.soft(warned()).toBe(true);
    });
    await setHomeOffline(true);
    await vi.waitFor(() => expect(screen.findByTestId('crew.offline')).not.toBeNull());
    const input = screen.findByTestId(field);
    expect.soft(input?.props.value === text || screen.getTextContent().includes(text)).toBe(true);
    expect.soft(input == null || input.props.editable === false).toBe(true);
    expect.soft(attempts).toBe(0);
    expect.soft(warned()).toBe(true);
    if (member) {
        await screen.pressByTestIdAsync('crew.row.writer.close');
        expect(screen.findByTestId(field)?.props.value).toBe(text);
        expect(attempts).toBe(0);
    }

    await setHomeOffline(false);
    await vi.waitFor(() => expect(screen.findByTestId('crew.offline')).toBeNull());
    await vi.waitFor(() => expect(store.read('release')?.bodyVersion).toBe(2));
    await vi.waitFor(() => expect(warned()).toBe(false));
    expect(attempts).toBe(1);
    expect(store.read('docs')?.bodyVersion).toBe(1);
    await screen.update(<></>);
    await screen.update(<CrewDetailScreen serverId={served.homes.home!.id} crewId="release" />);
    await open();
    expect(screen.findByTestId(field)?.props.value).toBe(text);
    expect(attempts).toBe(1);
    await screen.unmount();
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { CREW_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactOwnerV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION, type LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema, type CrewArtifactV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { MACHINES_ADD_ROUTE } from '@/components/settings/machines/collection/machineCollectionModel';
import { RegistryShelf } from '@/components/capabilities/add/RegistryShelf';
import { measureMountedCollections, renderScreen, standardCleanup, teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyActionAutomationIndexHttpResponse } from '@/dev/testkit/fixtures/actionAutomationIndex';
import { Modal } from '@/modal';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createArtifactStoreBoundary, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createLockedArtifactHttpHandler } from '@/dev/testkit/harness/lockedArtifactBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { getPreferredLanguage, preloadTranslationsForSettings, t, type SupportedLanguage } from '@/text';

import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { buildRoleArtifactHeaderV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { RoleCollectionRail } from '@/components/settings/roles/RoleCollectionRail';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { CrewMark } from '@/agents/presentation/CrewMark';
import { CrewCollectionRail, CrewSettingsHome } from './CrewSettingsHome';
import { CrewDetailScreen } from './CrewDetailScreen';
import { CrewRosterRow } from './CrewRosterRow';
import { CrewCollectionContext, useCrewCatalog, useScopedCrewActions } from './useCrewCollection';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('react-native', async () => {
    const { createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        SectionList: createCapturingSectionListMock().module.SectionList,
    });
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module);

beforeEach(() => stubBrowserEventWindowForTests('https://app.happier.test'));
afterEach(async () => { navigation.push.mockReset(); await standardCleanup(); });

const team = teamSummaryFixture({ id: 'release-team', name: 'Release Team',
    capabilities: teamCapabilitiesFixture({ manageSettings: true }) });
const lead = { rowId: 'lead', as: 'session' as const, label: 'Lead', job: 'Run it' };

/** The route's catalog owner, as CrewSettingsLayout mounts it around the home and the rail. */
function Crews({ serverId, children }: React.PropsWithChildren<{ serverId: string }>) {
    const catalog = useCrewCatalog(useScopedCrewActions(serverId), serverId);
    return <CrewCollectionContext.Provider value={catalog}>{children}</CrewCollectionContext.Provider>;
}

async function openCrews(rows: readonly Readonly<{ id: string; access: 'owner' | 'view'; crew: CrewArtifactV1 }>[], onNew = () => {}, teams = false,
    presets: readonly LaunchProfileV2[] = [], lockedItem?: Readonly<{ id: string; kindHint: string }>, preferredLanguage?: SupportedLanguage, homeDown = false) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'account', encryptionMode: 'plain' });
    rows.forEach(({ id, access, crew }, index) => store.replaceStoredRow({
        id, ownerAccountId: access === 'owner' ? 'account' : 'colleague', access, publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }), headerVersion: 1, bodyVersion: 1,
        seq: index + 1, createdAt: index + 1, updatedAt: index + 1,
    }));
    const promptLibrary = createPromptLibraryCatalogBoundary();
    const locked = lockedItem && createLockedArtifactHttpHandler(lockedItem);
    let waitingForKey = Boolean(locked);
    let refuseCrewCreate = false;
    // While `held`, the Home does not answer a list of documents: the App only knows what it read or wrote before.
    let release = () => {};
    const lists: { held: Promise<void> | null } = { held: null };
    const holdLists = () => { lists.held = new Promise(resolve => { release = resolve; }); };
    onTestFinished(() => release());
    for (const { id, access } of rows) if (access !== 'owner') store.seedAccountGrant(id, 'account', access);
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://crews-home.test', accountId: 'account', currentAccount: true,
            settings: { preferredLanguage, ...(teams ? { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { [CREW_CREATE_ACTION_ID_V1]: ['ui'] },
            }) } : {}) } }],
        route: async request => {
            // What a browser's fetch throws while the Home restarts.
            if (homeDown && request.path === '/v1/artifacts') throw new TypeError('Failed to fetch');
            if (lists.held && request.method === 'GET' && request.path === '/v1/artifacts') await lists.held;
            // Role overrides, without which no Role is known.
            if (request.path.startsWith('/v1/account/entity-rows/prompt-library')) return await promptLibrary.handle(request.path) ?? undefined;
            if (presets.length > 0 && request.path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (presets.length > 0 && request.path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (presets.length > 0 && request.path === '/v1/account/entity-rows/profiles' && request.method === 'GET') {
                return Response.json({ status: 'listed', rows: presets.map(profile => ({ id: profile.id, revision: 1, content: { t: 'plain',
                    v: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile }, enabled: true, promptStack: [], secretBindings: {} }) } })),
                nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } });
            }
            if (teams && request.path === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            }
            if (teams && request.path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            const init = { method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
            if (waitingForKey && locked && lockedItem) {
                if (request.method === 'GET' && request.path === '/v1/artifacts'
                    && request.url.searchParams.get('kinds') === JSON.stringify([lockedItem.kindHint])) {
                    return Response.json({ items: [locked.row], nextCursor: null, hasUnclassified: false,
                        coverage: { status: 'complete', unclassifiedCount: 0 } });
                }
                const answer = locked.handle(request.path, init);
                if (answer) return answer;
            }
            if (refuseCrewCreate && request.method === 'POST' && request.path === '/v1/artifacts'
                && request.body && typeof request.body === 'object' && 'header' in request.body && typeof request.body.header === 'string') {
                const header = decodePlainArtifactStoredContent(request.body.header);
                if (header && typeof header === 'object' && 'kind' in header && header.kind === CREW_ARTIFACT_KIND_V1) {
                    return Response.json({ error: 'artifact_owner_forbidden' }, { status: 403 });
                }
            }
            const response = await (createEmptyActionAutomationIndexHttpResponse(request.path) ?? store.handle(request.path + request.url.search, init));
            if (!teams || !response?.ok || request.method !== 'POST' || request.path !== '/v1/artifacts') return response ?? undefined;
            const requestedOwner = request.body && typeof request.body === 'object' && 'owner' in request.body
                ? ArtifactOwnerV1Schema.safeParse(request.body.owner) : undefined;
            if (!requestedOwner?.success || requestedOwner.data.kind !== 'team') return response;
            const { id } = await response.json() as { id: string };
            const { ownerAccountId: _ownerAccountId, ...stored } = store.read(id)!;
            const row = { ...stored, owner: requestedOwner.data, ownerDisplayName: team.name, access: 'admin' as const,
                sharedTeamIds: [team.id], sharedWithTeamScope: 'team' as const, canManageGrants: true, canDelete: true };
            store.replaceStoredRow(row);
            store.seedAccountGrant(id, 'account', 'admin');
            return Response.json({ ...projectArtifactBoundaryReadRow(row), created: true });
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const screen = await renderScreen(<Crews serverId={serverId}><CrewSettingsHome /><CrewCollectionRail selectedId={null} onOpen={() => {}} onNew={onNew} /></Crews>);
    return { screen, serverId, store, requests: served.requests, holdLists,
        receiveKey: () => { waitingForKey = false; }, setRefuseCrewCreate: (refuse: boolean) => { refuseCrewCreate = refuse; } };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const shelf = (screen: Screen, group: string) => screen.findAllByType(RegistryShelf).find(node => node.props.testID === `settings.crews.group.${group}`);

it.each([
    { kindHint: ROLE_ARTIFACT_KIND_V1, prefix: 'settings.roles.row', title: 'Release reviewer' },
    { kindHint: CREW_ARTIFACT_KIND_V1, prefix: 'settings.crews.rail', title: 'Release crew' },
])('shows a locked $kindHint in Settings until the Home opens it', async ({ kindHint, prefix, title }) => {
    const id = 'shared-item-awaiting-access';
    const { screen, serverId, store, receiveKey, requests } = await openCrews([], undefined, true, [], { id, kindHint });
    const roles = kindHint === ROLE_ARTIFACT_KIND_V1;
    const list = roles ? await renderScreen(<RoleCollectionRail />) : screen;
    const row = `${prefix}.${id}`;
    await vi.waitFor(() => {
        expect(requests.some(request => request.path === '/v1/artifacts'
            && request.url.searchParams.get('kinds') === JSON.stringify([kindHint]))).toBe(true);
        expect(list.findHostByTestId(row)).not.toBeNull();
        expect(list.getTextContent()).toContain(t('artifacts.browser.locked.plainTitle'));
    });
    const crew = { name: title, lead, members: [] };
    const role = { ...BUILT_IN_ROLES_V1.reviewer, name: title };
    store.replaceStoredRow({
        id, owner: { kind: 'team', teamId: team.id }, ownerDisplayName: team.name, access: 'view', publicAudience: 'none',
        encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(roles ? buildRoleArtifactHeaderV1(role) : buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(roles ? role : crew) }),
        kind: 'other', kindHint, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    store.seedAccountGrant(id, 'account', 'view');
    receiveKey();
    await act(async () => publishHomeAccountChange(serverId, [id], { changeKinds: ['artifact'], artifactKinds: [kindHint] }));
    await vi.waitFor(() => {
        expect(list.findHostByTestId(row)).not.toBeNull();
        expect(list.getTextContent()).toContain(title);
        if (!roles) {
            const subtitles = list.findAll(node => node.props.testID === row && typeof node.props.subtitle === 'string');
            expect(subtitles.length).toBeGreaterThan(0);
            expect(subtitles.every(node => !node.props.subtitle.includes(team.name))).toBe(true);
        }
        expect(list.getTextContent()).not.toContain(t('artifacts.browser.locked.plainTitle'));
    });
    await list.unmount();
    if (roles) await screen.unmount();
});

it('creates and copies a Crew for a Team, then filters the already loaded owner groups', async () => {
    const { screen, serverId, store, requests } = await openCrews([
        { id: 'personal', access: 'owner', crew: { name: 'Private crew', lead, members: [] } },
    ], undefined, true);
    const draft = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} />);
    await act(async () => { draft.tree.changeTextByTestId('crew.name', 'Release crew'); });
    await draft.pressByTestIdAsync('crew.owner.trigger');
    const teamOption = `crew.owner:${team.id}`;
    await vi.waitFor(() => expect(draft.findHostByTestId(teamOption)).not.toBeNull());
    await draft.pressByTestIdAsync(teamOption);
    // The menu hands its choice over as it closes.
    await vi.waitFor(() => expect(draft.findByTestId('crew.owner.trigger')?.props.accessibilityLabel).toContain(team.name));
    await draft.pressByTestIdAsync('crew.create');
    const createdId = await vi.waitFor(() => {
        const created = store.list().find(row => row.owner?.kind === 'team');
        expect(created, draft.getTextContent() + JSON.stringify(requests.filter(request => request.method === 'POST').map(request => request.path))).toBeTruthy();
        return created!.id;
    });
    await screen.unmount();
    const rail = await renderScreen(<Crews serverId={serverId}><CrewCollectionRail selectedId={null} onOpen={() => {}} onNew={() => {}} /></Crews>);
    const menuId = `settings.crews.rail.${createdId}.menu`;
    await vi.waitFor(() => expect(rail.findByTestId(menuId)).toBeTruthy());
    vi.mocked(Modal.show).mockClear();
    await rail.pressByTestIdAsync(menuId);
    await rail.pressByTestIdAsync(`${menuId}.copyTo`);
    const sheet = vi.mocked(Modal.show).mock.lastCall?.[0];
    expect(sheet?.chrome?.testID).toBe('artifact-copy-destination');
    if (!sheet?.component) throw new Error('Copy to must open the destination sheet');
    const copy = await renderScreen(React.createElement(sheet.component, { ...sheet.props, onClose: () => {} }));
    const destinationOption = `artifact-copy-destination:${team.id}`;
    await vi.waitFor(() => expect(copy.findByTestId(destinationOption)).toBeTruthy());
    await copy.pressByTestIdAsync(destinationOption);
    await copy.pressByTestIdAsync('artifact-copy-destination.copy');
    await vi.waitFor(() => expect(store.list().filter(row => row.owner?.kind === 'team')).toHaveLength(2));
    expect(store.read(createdId)?.bodyVersion).toBe(1);
    expect(JSON.parse(store.readPlainBody(createdId)!)).toMatchObject({ name: 'Release crew' });
    expect(requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toHaveLength(2);
    await vi.waitFor(() => expect(rail.getTextContent()).toContain(t('crews.fromTeam', { name: team.name })));
    expect(rail.getTextContent()).toContain('Private crew');
    const reads = requests.filter(request => request.method === 'GET' && request.path === '/v1/artifacts').length;
    await rail.pressByTestIdAsync('settings.crews.ownerFilter');
    await rail.pressByTestIdAsync(`settings.crews.ownerFilter:team:${team.id}`);
    expect(rail.getTextContent()).not.toContain('Private crew');
    expect(rail.getTextContent()).toContain('Release crew');
    expect(requests.filter(request => request.method === 'GET' && request.path === '/v1/artifacts')).toHaveLength(reads);
});

it('groups crews by whose they are and starts one as an ordinary New Session draft with the Crew chosen', async () => {
    const { screen, serverId } = await openCrews([
        { id: 'release', access: 'owner', crew: { name: 'Release crew', lead, members: [] } },
        { id: 'docs', access: 'view', crew: { name: 'Docs crew', lead, members: [] } },
        { id: 'leadless', access: 'owner', crew: { name: 'Unfinished crew', members: [] } },
    ]);
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.group.yours')).not.toBeNull(), { timeout: 10_000 });
    expect(shelf(screen, 'yours')?.props.items.map((item: { crewId: string }) => item.crewId).sort()).toEqual(['leadless', 'release']);
    expect(shelf(screen, 'shared')?.props.items.map((item: { crewId: string }) => item.crewId)).toEqual(['docs']);
    // A Crew without a lead cannot start, so it offers no Start.
    expect(screen.findByTestId('settings.crews.leadless.start')).toBeNull();

    await measureMountedCollections(screen);
    // The app opens draft storage while it signs in.
    await prepareSessionDraftPersistenceStorage();
    await screen.pressByTestIdAsync('settings.crews.release.start');
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })), { timeout: 10_000 });
    const { draftId } = navigation.push.mock.calls.at(-1)![0].params;
    expect(readNewSessionDraftFromRepository({ scope: { serverId, accountId: 'account' }, draftId }))
        .toMatchObject({ authoredAgentChoice: { kind: 'crew', crewId: 'release' } });
});

it('shows the four bundled crew cards in the app language and carries the displayed identity into drafts from Settings and Browse', async () => {
    await preloadTranslationsForSettings('de');
    const { screen, serverId } = await openCrews([], undefined, false, [], undefined, 'de');
    expect(getPreferredLanguage()).toBe('de');
    await measureMountedCollections(screen);
    await vi.waitFor(() => {
        const content = screen.getTextContent();
        expect(content).toContain('Entwicklungsteam');
        expect(content).toContain('Setze eine Änderung um und lass sie unabhängig prüfen.');
        expect(content).toContain('Release-Prüfung');
        expect(content).toContain('Prüfe die Release-Hinweise und weise auf mögliche Hindernisse für die Veröffentlichung hin.');
        expect(content).toContain('Fehlerteam');
        expect(content).toContain('Reproduziere einen Fehler, behebe ihn und prüfe die Korrektur mit einem Test.');
        expect(content).toContain('Recherche');
        expect(content).toContain('Vergleiche Optionen und schreibe einen kurzen Bericht mit Quellen.');
    });
    const title = 'Release-Prüfung';
    const description = 'Prüfe die Release-Hinweise und weise auf mögliche Hindernisse für die Veröffentlichung hin.';
    const makeOwn = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('settings.crews.starter.') && node.props.testID.endsWith('/release-review.own'))[0]!;
    const expectDraft = async (entry: string) => {
        const { params } = navigation.push.mock.calls.at(-1)![0];
        const draft = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} crewDraftId={params.crewDraftId} />);
        const name = await vi.waitFor(() => {
            const field = draft.findByTestId('crew.name');
            expect(field).not.toBeNull();
            return field!.props.value;
        });
        expect.soft(name, entry).toBe(title);
        expect.soft(draft.findByTestId('crew.description')?.props.value, entry).toBe(description);
        await draft.unmount();
    };

    await screen.pressByTestIdAsync(makeOwn.props.testID);
    await expectDraft('Settings');

    const starters = screen.findAllByType(RegistryShelf).find(node => node.props.testID === 'settings.crews.starters');
    vi.mocked(Modal.show).mockClear();
    await act(async () => starters!.props.browseAll.onPress());
    const sheet = vi.mocked(Modal.show).mock.lastCall?.[0];
    if (!sheet?.component) throw new Error('Expected the Crew Browse dialog');
    const browse = await renderScreen(React.createElement(sheet.component, { ...sheet.props, onClose: () => {} }));
    const { actions, keys } = browse.find(node => node.props.testID === 'crews.browse:collection'
        && typeof node.props.model?.actions?.open === 'function').props.model;
    const key = (keys as readonly string[]).find(id => id.startsWith('starter:') && id.endsWith('/release-review'));
    expect(key).toBeDefined();
    await act(async () => actions.open(key));
    expect(browse.getTextContent()).toContain(title);
    expect(browse.getTextContent()).toContain(description);
    navigation.push.mockClear();
    await browse.pressByTestIdAsync('crews.browse:primary');
    await expectDraft('Browse');
});

it('says who is in each crew under its name, and in a starter before it is yours', async () => {
    const member = (label: string) => ({ rowId: label.toLowerCase(), as: 'session' as const, label, job: '' });
    const { screen } = await openCrews([
        { id: 'release', access: 'owner', crew: { name: 'Release crew', lead, members: ['Builder', 'Writer', 'Scout', 'Reviewer'].map(member) } },
    ]);
    await vi.waitFor(() => expect(shelf(screen, 'yours')).toBeTruthy());
    await measureMountedCollections(screen);
    expect(screen.getTextContent()).toContain('Builder, Writer, Scout +1');
    expect(screen.getTextContent()).toContain('Builder, Reviewer');
    // The rail beside a crew names them too.
    expect(screen.tree.root.findAll(node => node.props.testID === 'settings.crews.rail.release')
        .some(node => node.props.subtitle === 'Builder, Writer, Scout +1')).toBe(true);
});

it('draws the Agent a listed crew starts on from its presets, on its home card’s mark and foot and in the rail', async () => {
    const preset = (id: string, preferredAgentTargetKey?: string) => LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id, name: id,
        createdAt: 1, updatedAt: 1, ...(preferredAgentTargetKey ? { preferredAgentTargetKey } : {}) });
    const setup = (presetId: string) => ({ kind: 'preset' as const, presetId, presetName: presetId });
    const { screen } = await openCrews([{ id: 'release', access: 'owner', crew: { name: 'Release crew', lead: { ...lead, setup: setup('codex') },
        members: [{ rowId: 'member', as: 'session', label: 'Member', job: '', setup: setup('plain') }] } }],
    undefined, false, [preset('codex', 'agent:happier.agent.codex/codex'), preset('plain')]);
    await vi.waitFor(() => expect(shelf(screen, 'yours')).toBeTruthy());
    await measureMountedCollections(screen);
    await vi.waitFor(() => {
        const marks = screen.findAllByType(CrewMark).filter(mark => mark.props.agentIds.length === 2 && mark.props.agentIds.includes('codex'));
        expect(marks.map(mark => mark.props.agentIds)).toEqual([['codex', 'codex'], ['codex', 'codex'], ['codex', 'codex']]);
    });
});

it('says that the Home can’t be reached when the list gets no answer', async () => {
    const { screen } = await openCrews([], undefined, false, [], undefined, undefined, true);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('settingsPlugins.targetSelection.unreachableThisHome')));
    expect(screen.getTextContent()).not.toContain('Failed to fetch');
});

it('names the page when there are no crews, and Describe goes to Machine setup when nothing can run it', async () => {
    const { screen } = await openCrews([]);
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.empty')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('crews.emptyTitle'));
    await screen.pressByTestIdAsync('settings.crews.empty.describe');
    expect(navigation.push).toHaveBeenCalledWith(MACHINES_ADD_ROUTE);
});

it('opens Describe and its editable draft in the Home of the Crew collection', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'crew-account', encryptionMode: 'plain' });
    const served = await serveActionHomes({
        homes: [
            { key: 'crews', serverUrl: 'https://describe-crews.test', serverIdentityId: 'srv_describe_crews',
                accountId: 'crew-account', currentAccount: true },
            { key: 'active', serverUrl: 'https://describe-active.test', serverIdentityId: 'srv_describe_active',
                accountId: 'active-account', currentAccount: true },
        ],
        route: request => {
            if (request.path === '/v1/machines') return Response.json([
                createPlainMachineRowFixture({ id: request.home + '-machine', accountId: request.accountId! }),
            ]);
            return createEmptyActionAutomationIndexHttpResponse(request.path) ?? store.handle(request.path + request.url.search) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.crews!.id;
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    for (const [home, accountId] of [['crews', 'crew-account'], ['active', 'active-account']] as const) {
        const scope = { serverId: served.homes[home]!.id, accountId };
        await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({ id: home + '-machine', accountId })]);
    }
    const screen = await renderScreen(<Crews serverId={serverId}><CrewSettingsHome /></Crews>);
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.empty')).not.toBeNull());
    await prepareSessionDraftPersistenceStorage();
    await screen.pressByTestIdAsync('settings.crews.empty.describe');
    await vi.waitFor(() => expect(navigation.push.mock.lastCall?.[0]).toMatchObject({ pathname: '/new' }));
    const { params } = navigation.push.mock.calls.at(-1)![0];
    expect(params).toMatchObject({ spawnServerId: serverId, draftServerId: serverId, draftAccountId: 'crew-account' });
    expect(readNewSessionDraftFromRepository({ scope: { serverId, accountId: 'crew-account' }, draftId: params.draftId }))
        .toMatchObject({ input: t('crews.describePrompt') });
    expect(readNewSessionDraftFromRepository({ scope: { serverId: served.homes.active!.id, accountId: 'active-account' },
        draftId: params.draftId })).toBeNull();
});

it('shows six of your crews, and the rest when you ask for them', async () => {
    const { screen } = await openCrews(Array.from({ length: 8 }, (_, index) => ({
        id: `crew-${index}`, access: 'owner' as const, crew: { name: `Crew ${index}`, lead, members: [] },
    })));
    const shown = () => shelf(screen, 'yours')?.props.items.length;
    await vi.waitFor(() => expect(shown()).toBe(6));
    await act(async () => { shelf(screen, 'yours')!.props.browseAll.onPress(); });
    expect(shown()).toBe(8);
    expect(shelf(screen, 'yours')?.props.browseAll).toBeUndefined();
});

it('makes a starter a Team’s own when the Team is chosen, with the Roles it brings', async () => {
    const { screen, serverId, store } = await openCrews([], undefined, true);
    const makeOwn = () => screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('settings.crews.starter.') && node.props.testID.endsWith('/dev-crew.own'))[0];
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.starters')).not.toBeNull());
    await measureMountedCollections(screen);
    await vi.waitFor(() => expect(makeOwn()).toBeTruthy());
    await screen.pressByTestIdAsync(makeOwn()!.props.testID);
    const { params } = navigation.push.mock.calls.at(-1)![0];
    const draft = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} crewDraftId={params.crewDraftId} />);
    await vi.waitFor(() => expect(draft.findByTestId('crew.name')?.props.value).toBe('Dev crew'));
    await draft.pressByTestIdAsync('crew.owner.trigger');
    const teamOption = `crew.owner:${team.id}`;
    await vi.waitFor(() => expect(draft.findHostByTestId(teamOption)).not.toBeNull());
    await draft.pressByTestIdAsync(teamOption);
    await vi.waitFor(() => expect(draft.findByTestId('crew.owner.trigger')?.props.accessibilityLabel).toContain(team.name));
    act(() => { void draft.findByTestId('crew.create')!.props.onPress(); });
    // The three Roles and the crew: a crew its Team can open must not point at Roles only one person has.
    await vi.waitFor(() => expect(store.list()).toHaveLength(4), { timeout: 20_000 });
    expect(store.list().map(row => row.owner)).toEqual(Array.from({ length: 4 }, () => ({ kind: 'team', teamId: team.id })));
});
it('keeps the starter’s destination and edits when retrying after its Roles were saved', async () => {
    const { screen, serverId, store, requests, setRefuseCrewCreate } = await openCrews([], undefined, true);
    await measureMountedCollections(screen);
    const makeOwn = await vi.waitFor(() => {
        const button = screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('settings.crews.starter.') && node.props.testID.endsWith('/dev-crew.own'))[0];
        expect(button).toBeTruthy();
        return button!;
    });
    await screen.pressByTestIdAsync(makeOwn.props.testID);
    const { params } = navigation.push.mock.calls.at(-1)![0];
    const draft = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} crewDraftId={params.crewDraftId} />);
    await vi.waitFor(() => expect(draft.findByTestId('crew.name')?.props.value).toBe('Dev crew'));
    await vi.waitFor(() => expect(draft.findAllByType(CrewRosterRow)[0]!.props.rolesStatus).toBe('ready'));
    await draft.pressByTestIdAsync('crew.owner.trigger');
    const teamOption = `crew.owner:${team.id}`;
    await vi.waitFor(() => expect(draft.findHostByTestId(teamOption)).not.toBeNull());
    await draft.pressByTestIdAsync(teamOption);
    await vi.waitFor(() => expect(draft.findByTestId('crew.owner.trigger')?.props.accessibilityLabel).toContain(team.name));
    setRefuseCrewCreate(true);
    const create = () => act(() => { void draft.findByTestId('crew.create')!.props.onPress(); });
    create();
    await vi.waitFor(() => {
        expect(store.list()).toHaveLength(3);
        expect(draft.findHostByTestId('crew.identity.failure')).toBeTruthy();
    }, { timeout: 20_000 });
    const roleIds = new Set(store.list().map(row => row.id));

    expect(draft.findByTestId('crew.owner.trigger')?.props.disabled).toBe(true);
    await act(async () => draft.changeTextByTestId('crew.name', 'Edited Dev crew'));
    setRefuseCrewCreate(false);
    create();
    await vi.waitFor(() => expect(store.list()).toHaveLength(4), { timeout: 20_000 });
    const copied = store.list().find(row => !roleIds.has(row.id))!;
    expect(store.list().map(row => row.owner)).toEqual(Array.from({ length: 4 }, () => ({ kind: 'team', teamId: team.id })));
    const saved = CrewArtifactV1Schema.parse(JSON.parse(store.readPlainBody(copied.id)!));
    expect(saved.name).toBe('Edited Dev crew');
    expect(new Set([saved.lead?.roleId, ...saved.members.map(row => row.roleId)])).toEqual(roleIds);
    const writes = requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts');
    expect(writes).toHaveLength(5);
});

it('opens a starter as an unsaved crew of your own, and writes its Roles and the crew only on Create', async () => {
    const { screen, serverId, store, requests, holdLists } = await openCrews([]);
    const starter = 'settings.crews.starter.';
    const makeOwn = () => screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith(starter) && node.props.testID.endsWith('/dev-crew.own'))[0];
    await vi.waitFor(() => expect(screen.findByTestId('settings.crews.starters')).not.toBeNull());
    await measureMountedCollections(screen);
    await vi.waitFor(() => expect(makeOwn()).toBeTruthy());
    const writes = () => requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts').length;
    const before = writes();
    await screen.pressByTestIdAsync(makeOwn()!.props.testID);
    const { pathname, params } = navigation.push.mock.calls.at(-1)![0];
    expect(pathname).toBe('/settings/crews/new');
    expect(params.serverId).toBe(serverId);
    await screen.unmount();

    const draft = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={null} crewDraftId={params.crewDraftId} />);
    await vi.waitFor(() => expect(draft.findByTestId('crew.name')?.props.value).toBe('Dev crew'));
    expect(writes()).toBe(before);
    // Its Roles exist only in the draft, and the rows still carry their names instead of a missing-Role line.
    const rows = draft.findAllByType(CrewRosterRow);
    expect(rows.map(row => row.props.role?.role.name)).toEqual(['Orchestrator', 'Builder', 'Reviewer']);
    expect(rows.map(row => row.props.roleProblem)).toEqual([null, null, null]);
    await vi.waitFor(() => expect(draft.findAllByType(CrewRosterRow)[0]!.props.rolesStatus).toBe('ready'));
    const leadRow = 'crew.row.' + rows[0]!.props.row.rowId;
    const roleLink = leadRow + '.roleInstructions.role';
    await draft.pressByTestIdAsync(leadRow);
    expect(draft.findByTestId(leadRow + '.roleInstructions')).not.toBeNull();
    expect(draft.findByTestId(roleLink)).toBeNull();
    holdLists();
    act(() => { void draft.findByTestId('crew.create')!.props.onPress(); });
    // Three Roles and the crew itself, all the person's own.
    await vi.waitFor(() => expect(writes()).toBe(before + 4), { timeout: 20_000 });
    expect(draft.findHostByTestId('crew.identity.failure')).toBeNull();
    const crewId = await vi.waitFor(() => {
        const target = navigation.replace.mock.calls.at(-1)?.[0];
        const id = /settings\/crews\/([^/?]+)/.exec(typeof target === 'string' ? target : target?.pathname ?? '')?.[1];
        expect(id).toBeTruthy();
        return decodeURIComponent(id!);
    });
    const saved = CrewArtifactV1Schema.parse(JSON.parse(store.readPlainBody(crewId)!));
    expect(saved).toMatchObject({ name: 'Dev crew', members: [{ as: 'session' }, { as: 'session' }] });
    // The saved crew's page knows the Roles that were created with it, before the next Role list has answered.
    await draft.unmount();
    const page = await renderScreen(<CrewDetailScreen serverId={serverId} crewId={crewId} />);
    await vi.waitFor(() => expect(page.findAllByType(CrewRosterRow)).toHaveLength(3));
    expect(page.findAllByType(CrewRosterRow).map(row => row.props.roleProblem)).toEqual([null, null, null]);
    expect(page.findAllByType(CrewRosterRow).map(row => row.props.role?.role.name)).toEqual(['Orchestrator', 'Builder', 'Reviewer']);
    await page.pressByTestIdAsync(leadRow);
    await page.pressByTestIdAsync(roleLink);
    expect(navigation.push).toHaveBeenLastCalledWith('/settings/roles/' + saved.lead!.roleId);
});

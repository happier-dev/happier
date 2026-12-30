import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { acknowledgeSessionCrewUpdateV1, applySessionCrewRowEditV1, readSessionRolesV1, snapshotSessionRolesAtSpawnV1,
    type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions';
import { buildCrewArtifactHeaderV1, CrewRowV1Schema, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ActionApprovalFieldsCard, type ApprovalFieldsRequest } from '@/components/approvals/ActionApprovalFieldsCard';
import { describeApprovalActionFields } from '@/components/approvals/approvalFieldValues';
import { SessionAgentsLaunchMenu } from '@/components/sessions/agents/launch/SessionAgentsLaunchMenu';
import { useStartCrewMember } from '@/components/sessions/agents/launch/useStartCrewMember';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createSessionCreationActionHttpBoundary } from '@/dev/testkit/harness/sessionCreationActionHttpBoundary';
import { CrewDetailScreen } from '@/components/settings/crews/CrewDetailScreen';
import { CrewEditor } from '@/components/settings/crews/CrewEditor';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { NewCrewRoute } from '@/app/(app)/settings/crews/new';
import { createCrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { readCrewDraft } from '@/components/settings/crews/useOpenCrewDraft';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { listSpawnConnectedServicesForActions } from '@/sync/ops/actions/agentInventoryActionDeps';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { clearTempData } from '@/utils/sessions/tempDataStore';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { buildCommittedLaunchMetadata } from '../../../../../cli/src/agent/runtime/createSessionMetadata';
import { createPrepareSessionSpawnInput } from '../../../../../cli/src/session/creation/prepareSessionSpawnInput';

import { SessionCrewLine } from './SessionCrewLine';
import { SessionCrewUpdateSheet } from './SessionCrewUpdateSheet';
import { useSessionWorkMenuActions } from './sessionWorkMenuActions';
import { useSessionCrewOffer } from './useSessionCrewOffer';
import { useSessionUseAgain } from './useSessionUseAgain';

const navigation = vi.hoisted(() => ({ push: vi.fn(), params: {} as Record<string, string> }));
const modal = vi.hoisted(() => ({ show: vi.fn(), alert: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: navigation.push }, params: () => navigation.params }).module);
// The modal host is the presentation boundary: the sheet it would draw is rendered by the test.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { show: modal.show, alert: modal.alert } }).module);

// The Machine's RPC transport is the boundary: the lead's folder exists there.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createExistingSessionDirectoryPreflightResult } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method, payload }) => {
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return createExistingSessionDirectoryPreflightResult(payload);
        throw Object.assign(new Error('Unexpected Machine RPC ' + method), { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    });
});

afterEach(async () => { navigation.push.mockReset(); modal.show.mockReset(); modal.alert.mockReset(); await standardCleanup(); });

const builder: CrewRowV1 = { rowId: 'builder', as: 'session', label: 'Builder', job: 'Fix blockers' };
const scout: CrewRowV1 = { rowId: 'scout', as: 'subagent', label: 'Scout', job: 'Read CI failures' };
const crew: CrewArtifactV1 = { name: 'Release crew', lead: { rowId: 'lead', as: 'session', label: 'Lead', job: 'Run the release' }, members: [builder] };
const revision = { headerVersion: 1, bodyVersion: 1 };

/** The roles block a Crew start leaves on its lead, then each edit through the owner that writes it. */
function startedRoles(...edits: readonly CrewRowV1[]): SessionRolesV1 {
    return editRoles(snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
        source: { kind: 'crew', crewId: 'release', crewName: crew.name, revision }, rows: crew.members,
    } }), ...edits);
}

function editRoles(roles: SessionRolesV1, ...edits: readonly CrewRowV1[]): SessionRolesV1 {
    let metadata: Record<string, unknown> = { work: { sessionRolesV1: roles } };
    for (const row of edits) {
        const next = applySessionCrewRowEditV1(metadata, 'lead-session', { kind: 'upsert', row });
        if (!next) throw new Error('The row edit was refused');
        metadata = next;
    }
    const read = readSessionRolesV1(metadata);
    if (!read) throw new Error('The edited roles block is unreadable');
    return read;
}

function crewStore(access: 'owner' | 'view' | 'gone') {
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'account', encryptionMode: 'plain' });
    if (access !== 'gone') store.replaceStoredRow({
        id: 'release', ownerAccountId: access === 'owner' ? 'account' : 'colleague', access, publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    if (access === 'view') store.seedAccountGrant('release', 'account', 'view');
    return store;
}

async function serveCrew(access: 'owner' | 'view' | 'gone' = 'owner', readSession?: () => Session | null | Promise<Session | null>) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const store = crewStore(access);
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://session-crew-offer.test', accountId: 'account', currentAccount: true }],
        route: createSessionReadBatchHttpBoundary(async request => {
            if (request.path === '/v2/sessions/lead-session' && readSession) {
                const session = await readSession();
                return session ? Response.json(createPlainSessionByIdResponseFixture(session))
                    : Response.json({ error: 'Session not found' }, { status: 404 });
            }
            return store.handle(request.path, {
                method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            }) ?? undefined;
        }).handle,
    });
    onTestFinished(served.dispose);
    return { store, served, serverId: served.homes.home!.id };
}

/** A lead that runs Claude on another Provider's model. */
const claude = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
const glm = { agentTargetKey: claude, providerConnectionId: 'pc_01J00000000000000000000000', modelId: 'glm-4.7' };
const leadSession = createSessionFixture({ id: 'lead-session', metadata: { path: '/tmp/project', host: 'home', flavor: 'claude',
    modelSelectionIntentV1: SessionModelSelectionIntentV1Schema.parse({ v: 1, updatedAt: 20, selection: glm }) } });

function Panel(props: Readonly<{ serverId: string; roles: SessionRolesV1 | null; onActions: (actions: readonly ItemAction[]) => void }>) {
    const offer = useSessionCrewOffer({ sessionId: 'lead-session', serverId: props.serverId, title: 'Ship 3.0', name: 'Ship 3.0', own: true, session: leadSession, roles: props.roles, presented: true });
    props.onActions(useSessionWorkMenuActions({ sessionId: 'lead-session', serverId: props.serverId, hasReports: false, crewOffer: offer }));
    return offer ? <SessionCrewLine offer={offer} /> : null;
}

async function renderPanel(serverId: string, roles: SessionRolesV1 | null) {
    let actions: readonly ItemAction[] = [];
    const panel = (next: SessionRolesV1 | null) => <Panel serverId={serverId} roles={next} onActions={value => { actions = value; }} />;
    const screen = await renderScreen(panel(roles));
    return { screen, actions: () => actions, setRoles: (next: SessionRolesV1) => screen.update(panel(next)) };
}

/** The draft the Crew page would open from the route the offer pushed. */
function openedDraftSeed() {
    const params = navigation.push.mock.calls.at(-1)?.[0]?.params as { crewDraftId: string; serverId: string } | undefined;
    return params ? readCrewDraft(params.crewDraftId, { serverId: params.serverId, accountId: 'account' }) ?? null : null;
}

function openedDraft(): CrewArtifactV1 | null {
    return openedDraftSeed()?.crew ?? null;
}

describe('Use again in the Session menu', () => {
    const openWork = vi.fn();
    async function openUseAgain(session: Session, serverId: string) {
        openWork.mockReset();
        let latest: ReturnType<typeof useSessionUseAgain> | undefined;
        function Host() {
            latest = useSessionUseAgain({ sessionId: session.id, serverId, session, iconColor: 'black', openWork, accountLifetime: null,
                accountScope: { serverId, accountId: 'account' } });
            return null;
        }
        await renderScreen(<Host />);
        return { choices: () => latest?.item?.submenu?.readChoices?.() ?? [], select: (id: string) => act(async () => { latest!.select(id); }) };
    }
    const finished = (roles: SessionRolesV1 | null, start = true) => {
        const correspondence = buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'fixture', creationKey: 'finished' },
            recipe: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                execution: { machineId: 'old-machine', directory: { kind: 'path', path: '/work/app' } },
                organization: { folderId: null, tagIds: [] } },
        });
        return createSessionFixture({ id: 'lead-session', active: false, metadata: { ...leadSession.metadata!, path: '/tmp/project', host: 'home',
            ...(start ? buildCommittedLaunchMetadata({ options: { sessionCreationCorrespondence: correspondence }, directory: '/work/app' }) : {}),
            ...(roles ? { work: { sessionRolesV1: roles } } : {}) } });
    };

    it('opens the unsaved Preset and the unsaved Crew, which says what stays with the Session', async () => {
        const { serverId } = await serveCrew();
        const menu = await openUseAgain(finished(editRoles(snapshotSessionRolesAtSpawnV1({ roles: {} }), builder)), serverId);
        await vi.waitFor(() => expect(menu.choices().map(row => [row.title, row.disabled]).slice(0, 2)).toEqual([
            [t('crews.useAgainPreset'), false], [t('crews.useAgainCrew'), false],
        ]));
        await menu.select('header.useAgain.preset');
        expect(navigation.push.mock.calls.at(-1)?.[0]).toContain('fromSession=lead-session');

        await menu.select('header.useAgain.crew');
        await vi.waitFor(() => expect(openedDraft()?.members).toMatchObject([{ label: 'Builder', job: 'Fix blockers' }]));
        const { crewDraftId } = navigation.push.mock.calls.at(-1)![0].params;
        const page = await renderScreen(<CrewDetailScreen crewId={null} crewDraftId={crewDraftId} serverId={serverId} />);
        await vi.waitFor(() => expect(page.findByTestId('crew.staysBehind')).not.toBeNull());
        const said = page.getTextContent();
        expect(said).toContain(t('crews.staysBehindConversation'));
        expect(said).toContain(t('newSession.wizardSection.model'));
    });

    /** What a reload leaves: the address, and no unsaved draft in memory. */
    async function reloadCrewPage(params: Record<string, string>) {
        clearTempData();
        navigation.params = params;
        onTestFinished(() => { navigation.params = {}; });
        return await renderScreen(<NewCrewRoute />);
    }

    it('makes the unsaved Crew from its Session again after a reload', async () => {
        const session = finished(editRoles(snapshotSessionRolesAtSpawnV1({ roles: {} }), builder));
        let answer = (_session: Session) => {};
        const { serverId } = await serveCrew('owner', () => new Promise(resolve => { answer = resolve; }));
        const menu = await openUseAgain(session, serverId);
        await menu.select('header.useAgain.crew');
        await vi.waitFor(() => expect(openedDraft()).not.toBeNull());
        const { params } = navigation.push.mock.calls.at(-1)![0];
        expect(params).toMatchObject({ serverId, fromSession: 'lead-session' });

        const page = await reloadCrewPage(params);
        expect(page.getTextContent()).toContain(t('common.loading'));
        expect(page.getTextContent()).not.toContain(t('crews.draftUnavailable'));
        await act(async () => { answer(session); });
        await vi.waitFor(() => expect(page.findByTestId('crew.staysBehind')).not.toBeNull());
        expect(page.findByType(CrewEditor).props.initial.crew.members).toMatchObject([{ label: 'Builder', job: 'Fix blockers' }]);
        expect(page.getTextContent()).toContain(t('newSession.wizardSection.model'));
    });

    it('puts the edits of the Session on the newest saved Crew again after a reload', async () => {
        const session = finished(startedRoles(scout));
        const { serverId } = await serveCrew('view', () => session);
        const page = await reloadCrewPage({ crewDraftId: 'gone', serverId, fromSession: 'lead-session' });
        await vi.waitFor(() => expect(page.findByTestId('crew.editor')).not.toBeNull());
        expect(page.findByType(CrewEditor).props.initial).toMatchObject({ saved: null,
            crew: { name: crew.name, lead: crew.lead, members: [builder, scout] } });
    });

    it('says the Session is gone after a reload and can try again', async () => {
        let session: Session | null = null;
        const { serverId } = await serveCrew('owner', () => session);
        const page = await reloadCrewPage({ crewDraftId: 'gone', serverId, fromSession: 'lead-session' });
        await vi.waitFor(() => expect(page.getTextContent()).toContain(t('errors.sessionNotFound')));
        session = finished(editRoles(snapshotSessionRolesAtSpawnV1({ roles: {} }), builder));
        const { action } = page.findByType(SurfaceStateCard).props;
        expect(action?.label).toBe(t('common.retry'));
        await act(async () => { action!.onPress(); });
        await vi.waitFor(() => expect(page.findByTestId('crew.editor')).not.toBeNull());
    });

    it('says why a Session without a recorded start has no setup, and offers no team when it had none', async () => {
        const { serverId } = await serveCrew();
        const menu = await openUseAgain(finished(null, false), serverId);
        await vi.waitFor(() => expect(menu.choices()).not.toEqual([]));
        expect(menu.choices().find(row => row.id === 'header.useAgain.preset')).toMatchObject({
            disabled: true, subtitle: t('crews.useAgainPresetUnavailable'),
        });
        expect(menu.choices().some(row => row.id === 'header.useAgain.crew')).toBe(false);
    });

    it('claims nothing about a cached Session that is still loading, and an open menu then shows what it loaded', async () => {
        const { serverId } = await serveCrew();
        // The open menu reads its rows while rendering, as the shared menu does.
        const OpenMenu = ({ item }: Readonly<{ item: ReturnType<typeof useSessionUseAgain>['item'] }>) => {
            const rows = React.useMemo(() => item?.submenu?.readChoices?.() ?? [], [item]);
            return <>{rows.map(row => `[${String(row.title)}: ${String(row.subtitle)}]`).join('')}</>;
        };
        function Host({ session, loading }: Readonly<{ session: Session; loading: boolean }>) {
            return <OpenMenu item={useSessionUseAgain({ sessionId: session.id, serverId, session, iconColor: 'black', openWork, accountLifetime: null, loading,
                accountScope: { serverId, accountId: 'account' } }).item} />;
        }
        const text = (screen: Awaited<ReturnType<typeof renderScreen>>) => JSON.stringify(screen.tree.toJSON());
        const screen = await renderScreen(<Host session={finished(null, false)} loading />);
        expect(text(screen)).toContain(`[${t('crews.useAgainPreset')}: ${t('common.loading')}]`);
        await screen.update(<Host session={finished(startedRoles())} loading={false} />);
        await vi.waitFor(() => expect(text(screen)).toContain(`[${t('crews.useAgainPreset')}: ${t('crews.useAgainPresetHint')}]`));
        // It started from this Crew and nothing changed: the row brings the team back by opening it.
        expect(text(screen)).toContain(`[${t('crews.useAgainCrew')}: ${t('crews.openNamed', { name: 'Release crew' })}]`);
    });

    it('opens the Crew the Session started from, or its Work when the Session changed it', async () => {
        const { serverId } = await serveCrew();
        const same = await openUseAgain(finished(startedRoles()), serverId);
        await same.select('header.useAgain.crew');
        expect(navigation.push.mock.calls.at(-1)?.[0]).toMatchObject({ pathname: '/settings/crews/release', params: { serverId } });
        expect(openWork).not.toHaveBeenCalled();

        navigation.push.mockReset();
        const changed = await openUseAgain(finished(startedRoles(scout)), serverId);
        await changed.select('header.useAgain.crew');
        expect(openWork).toHaveBeenCalledTimes(1);
        expect(navigation.push).not.toHaveBeenCalled();
    });
});

describe('what a session list can become (lab saveCrew, updateCrew)', () => {
    it('opens a Session that lists nobody as a one-agent draft, and the page says which Session it came from', async () => {
        const { serverId } = await serveCrew();
        const panel = await renderPanel(serverId, null);
        await vi.waitFor(() => expect(panel.actions().map(action => action.id)).toEqual(['crew.saveAsNew']));
        expect(panel.actions()[0]!.title).toBe(t('crews.saveSession'));
        await act(async () => { panel.actions()[0]!.onPress?.(); });
        await vi.waitFor(() => expect(openedDraft()).toMatchObject({ name: 'Ship 3.0', members: [], lead: {
            label: 'Ship 3.0', setup: { kind: 'custom', setup: { preferredAgentTargetKey: claude } },
        } }));
        expect(openedDraftSeed()?.portability?.removed).toContain('model');
        const { crewDraftId } = navigation.push.mock.calls.at(-1)![0].params;
        const page = await renderScreen(<CrewDetailScreen crewId={null} crewDraftId={crewDraftId} serverId={serverId} />);
        await vi.waitFor(() => expect(page.getTextContent()).toContain(t('crews.fromNamedSession', { name: 'Ship 3.0' })));
        const link = page.find(node => node.props.testID === 'crew.fromSession' && node.findAll(child => typeof child.props.onPress === 'function').length > 0)
            .findAll(child => typeof child.props.onPress === 'function')[0]!;
        await act(async () => { link.props.onPress(); });
        expect(JSON.stringify(navigation.push.mock.calls.at(-1))).toContain('lead-session');
    });

    it('stages an ordinary Session Role until the Crew draft is saved', async () => {
        const { store, serverId } = await serveCrew();
        const scope = { serverId, accountId: 'account' };
        const role = { ...BUILT_IN_ROLES_V1.builder, name: 'Release coordinator' };
        const result = await scopedHomeActionExecutor(scope).confirmed('roles.create', { role },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
        if (!result.ok) throw new Error(result.errorCode);
        const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(result.result);
        const roles = editRoles(snapshotSessionRolesAtSpawnV1({ roles: {} }), { ...builder, roleId });
        const before = store.list().map(row => row.id);
        const panel = await renderPanel(serverId, roles);
        await panel.screen.pressByTestIdAsync('session-crew-save-open');
        await vi.waitFor(() => expect(openedDraftSeed()).not.toBeNull());

        const seed = openedDraftSeed();
        const copiedRoleId = seed?.crew.members[0]?.roleId;
        expect(copiedRoleId).not.toBe(roleId);
        expect(seed?.roles).toEqual([{ roleId: copiedRoleId, role }]);
        expect(store.list().map(row => row.id)).toEqual(before);
        expect(seed?.save && await seed.save(seed.crew)).toMatchObject({ ok: true });
        expect(store.list().filter(row => !before.includes(row.id))).toHaveLength(2);
    });

    it('names the Session on the Crew page opened right after its update', async () => {
        const { serverId } = await serveCrew();
        const panel = await renderPanel(serverId, startedRoles(scout));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')?.props.disabled).toBeFalsy());
        await panel.screen.pressByTestIdAsync('session-crew-update-open');
        await act(async () => modal.show.mock.calls[0]![0].props.onUpdated(crew.name, true));
        await panel.screen.pressByTestIdAsync('session-crew-updated-open');
        const { pathname, params } = navigation.push.mock.calls.at(-1)![0];
        expect(pathname).toBe('/settings/crews/release');
        const page = await renderScreen(<CrewDetailScreen crewId="release" serverId={params.serverId} crewUpdateId={params.crewUpdateId} />);
        await vi.waitFor(() => expect(page.getTextContent()).toContain(t('crews.updatedFromNamedSession', { name: 'Ship 3.0' })));
        const reopened = await renderScreen(<CrewDetailScreen crewId="release" serverId={params.serverId} crewUpdateId={params.crewUpdateId} />);
        await vi.waitFor(() => expect(reopened.findByTestId('crew.editor')).not.toBeNull());
        expect(reopened.findByTestId('crew.fromSession')).toBeNull();
    });

    it('offers nothing while the list is the Crew as it started, and no read is made for it', async () => {
        const { serverId, served } = await serveCrew();
        const panel = await renderPanel(serverId, startedRoles());
        expect(panel.actions()).toEqual([]);
        expect(panel.screen.findAll(node => String(node.props.testID).startsWith('session-crew-'))).toEqual([]);
        expect(served.requests.filter(request => request.path.includes('release'))).toEqual([]);
    });

    it('opens a list that came from no Crew as a draft with the same agents', async () => {
        const { serverId } = await serveCrew();
        const roles = editRoles(snapshotSessionRolesAtSpawnV1({ roles: {} }), builder, scout);
        const panel = await renderPanel(serverId, roles);
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-save-open')).not.toBeNull());
        expect(panel.actions().map(action => [action.id, action.title])).toEqual([['crew.saveAsNew', t('crews.saveFromSession')]]);
        await panel.screen.pressByTestIdAsync('session-crew-save-open');
        await vi.waitFor(() => expect(openedDraft()).toMatchObject({ name: 'Ship 3.0', lead: {
            label: 'Ship 3.0', setup: { kind: 'custom', setup: { preferredAgentTargetKey: claude } },
        }, members: [
            { as: builder.as, label: builder.label, job: builder.job },
            { as: scout.as, label: scout.label, job: scout.job },
        ] }));
    });

    it('counts the edits, reviews them from the line and the menu, and keeps the result until the next edit', async () => {
        const { serverId, served } = await serveCrew();
        const roles = startedRoles({ ...builder, job: 'Fix blockers and flakes' }, scout);
        const panel = await renderPanel(serverId, roles);
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')?.props.disabled).toBeFalsy());
        expect(panel.screen.getTextContent()).toContain(t('crews.changesSinceStart', { count: 2 }));
        expect(panel.actions().map(action => [action.id, action.title, action.subtitle])).toEqual([
            ['crew.update', t('crews.updateNamed', { name: crew.name }), t('crews.changesSinceStart', { count: 2 })],
            ['crew.saveAsNew', t('crews.saveAsNew'), undefined],
        ]);
        const crewReads = () => served.requests.filter(request => request.path.includes('release')).length;
        const readsBeforeReview = crewReads();
        await act(async () => { panel.actions()[0]!.onPress?.(); });
        const { component, props } = modal.show.mock.calls[0]![0];
        expect(component).toBe(SessionCrewUpdateSheet);
        const summary = await renderScreen(<SessionCrewUpdateSheet {...props} onClose={() => {}} />);
        await vi.waitFor(() => expect(summary.findByTestId('session-crew-update-row:scout')).not.toBeNull());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(crewReads()).toBe(readsBeforeReview);

        const acknowledged = readSessionRolesV1(acknowledgeSessionCrewUpdateV1({ work: { sessionRolesV1: roles } }, {
            sessionId: 'lead-session', crewId: 'release', revision: { headerVersion: 1, bodyVersion: 2 },
            saved: [{ rowId: 'builder', row: { ...builder, job: 'Fix blockers and flakes' } }, { rowId: 'scout', row: scout }],
        }))!;
        expect(acknowledged.crew?.editedRowIds).toEqual([]);
        await act(async () => props.onUpdated(crew.name, true));
        await panel.setRoles(acknowledged);
        expect(panel.screen.getTextContent()).toContain(t('crews.updated', { name: crew.name }));
        expect(panel.screen.getTextContent()).toContain(t('crews.updatedHint'));

        await panel.setRoles(editRoles(acknowledged, { ...scout, job: 'Read nightly failures' }));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')).not.toBeNull());
        expect(panel.screen.findByTestId('session-crew-updated-open')).toBeNull();
    });

    it.each(['update summary', 'approval detail'] as const)('shows both parents in the %s when a Session edit replaces newer placement', async surface => {
        const { store, serverId } = await serveCrew();
        const partner: CrewRowV1 = { ...builder, rowId: 'partner', label: 'Release partner' };
        const authoredScout = { ...scout, parentRowId: builder.rowId };
        const roles = editRoles(snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
            source: { kind: 'crew', crewId: 'release', crewName: crew.name, revision },
            rows: [builder, partner, authoredScout],
        } }), { ...authoredScout, job: 'Read overnight CI failures' });
        const latest = { ...crew, members: [builder, partner, { ...scout, parentRowId: partner.rowId }] };
        store.replaceStoredRow({
            ...store.list()[0]!,
            header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(latest)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(latest) }),
            headerVersion: 2, bodyVersion: 2, seq: 2, updatedAt: 2,
        });

        const source = roles.crew?.source;
        if (source?.kind !== 'session_edit' || !source.crew) throw new Error('Expected Session edits to a Crew');
        const request = { actionId: CREW_UPDATE_ACTION_ID_V1, status: 'open', actionArgs: { crewId: 'release', expectedRevision: { headerVersion: 2, bodyVersion: 2 },
            crew: { ...crew, members: [builder, partner, { ...authoredScout, job: 'Read overnight CI failures' }] } }, preview: undefined } satisfies ApprovalFieldsRequest;
        const read = await createCrewEditorActions((id, input) => scopedHomeActionExecutor({ serverId, accountId: 'account' })(id, input)).get('release');
        if (!read.ok) throw new Error(read.error);
        const reviewed = surface === 'update summary'
            ? await renderScreen(<SessionCrewUpdateSheet sessionId="lead-session" scope={{ serverId, accountId: 'account' }}
                roster={roles.crew!} source={source.crew} opened={read.value} onUpdated={() => {}} onCopy={() => {}} onClose={() => {}} />)
            : await renderScreen(<ActionApprovalFieldsCard serverId={serverId} request={request}
                presentation={describeApprovalActionFields(request)} testID="crew-approval" />);
        await vi.waitFor(() => expect(reviewed.getTextContent()).toContain('Read overnight CI failures'));
        expect(reviewed.getTextContent()).toContain(t('crews.changeWas', {
            now: t('crews.underRow', { name: 'Builder' }),
            was: t('crews.underRow', { name: 'Release partner' }),
        }));
    });

    it('says the edits still show when the Crew was saved but the session could not clear them', async () => {
        const { serverId } = await serveCrew();
        const panel = await renderPanel(serverId, startedRoles(scout));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')?.props.disabled).toBeFalsy());
        await panel.screen.pressByTestIdAsync('session-crew-update-open');
        await act(async () => modal.show.mock.calls[0]![0].props.onUpdated(crew.name, false));
        expect(panel.screen.getTextContent()).toContain(t('crews.updatedStillListed'));
    });

    it('offers a copy with the edits in it when you can only view the Crew', async () => {
        const { serverId } = await serveCrew('view');
        const panel = await renderPanel(serverId, startedRoles(scout));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-copy-open')).not.toBeNull());
        expect(panel.actions().map(action => action.title)).toEqual([t('crews.saveCopy')]);
        await panel.screen.pressByTestIdAsync('session-crew-copy-open');
        expect(openedDraft()?.members).toEqual([builder, scout]);
    });

    it.each(['the sheet', 'the menu'] as const)('opens a copy from %s with the latest Crew and the Session edits', async entry => {
        const { store, served, serverId } = await serveCrew();
        const panel = await renderPanel(serverId, startedRoles(scout));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')?.props.disabled).toBeFalsy());
        const partner: CrewRowV1 = { ...builder, rowId: 'partner', label: 'Release partner' };
        const updatedCrew = { ...crew, members: [builder, partner] };
        store.replaceStoredRow({
            ...store.list()[0]!,
            header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(updatedCrew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(updatedCrew) }),
            headerVersion: 2, bodyVersion: 2, seq: 2, updatedAt: 2,
        });
        // Another device saved that Crew: the Home tells every reader of it.
        const reads = served.requests.length;
        await act(async () => { publishHomeAccountChange(serverId, ['release'], { changeKinds: ['artifact'] }); });
        await vi.waitFor(() => expect(served.requests.length).toBeGreaterThan(reads));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        if (entry === 'the menu') {
            await act(async () => { panel.actions().find(action => action.id === 'crew.saveAsNew')!.onPress?.(); });
        } else {
            await panel.screen.pressByTestIdAsync('session-crew-update-open');
            const { component: Sheet, props } = modal.show.mock.calls[0]![0];
            const sheet = await renderScreen(<Sheet {...props} onClose={() => {}} />);
            await vi.waitFor(() => expect(sheet.findByTestId('session-crew-update-changed')).not.toBeNull());
            await sheet.pressByTestIdAsync('session-crew-update-copy');
        }
        expect(openedDraft()?.members).toEqual([builder, partner, scout]);
    });

    it('offers the same copy from the session rows when the Crew is gone', async () => {
        const { serverId } = await serveCrew('gone');
        const panel = await renderPanel(serverId, startedRoles(scout));
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-copy-open')).not.toBeNull());
        expect(panel.screen.getTextContent()).toContain(t('crews.copyWhenGone', { name: crew.name }));
        await panel.screen.pressByTestIdAsync('session-crew-copy-open');
        expect(openedDraft()?.members).toEqual([builder, scout]);
    });

    it.each(['update', 'save as new'] as const)('lets the editor resolve a Crew placement cycle reached from %s before writing', async entry => {
        const { store, serverId } = await serveCrew();
        const scope = { serverId, accountId: 'account' };
        const partner: CrewRowV1 = { ...builder, rowId: 'partner', label: 'Release partner' };
        const original = snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
            source: { kind: 'crew', crewId: 'release', crewName: crew.name, revision },
            rows: [builder, partner],
        } });
        const roles = editRoles(original, { ...partner, parentRowId: builder.rowId });
        const latest = { ...crew, members: [partner, { ...builder, parentRowId: partner.rowId }] };
        store.replaceStoredRow({
            ...store.list()[0]!,
            header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(latest)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(latest) }),
            headerVersion: 2, bodyVersion: 2, seq: 2, updatedAt: 2,
        });

        const panel = await renderPanel(serverId, roles);
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')?.props.disabled).toBe(false));
        if (entry === 'update') {
            await panel.screen.pressByTestIdAsync('session-crew-update-open');
            const { component: Sheet, props } = modal.show.mock.calls[0]![0];
            const sheet = await renderScreen(<Sheet {...props} onClose={() => {}} />);
            await vi.waitFor(() => expect(sheet.findByTestId('session-crew-update-row:partner')).not.toBeNull());
            expect(sheet.findByTestId('session-crew-update-roster-conflict')).not.toBeNull();
            expect(sheet.findAll(node => node.props.testID === 'session-crew-update-confirm' && node.props.disabled === true).length).toBeGreaterThan(0);
            await sheet.pressByTestIdAsync('session-crew-update-copy');
        } else {
            const save = panel.actions().find(action => action.title === t('crews.saveAsNew'));
            expect(save).toBeDefined();
            await act(async () => { save!.onPress?.(); });
        }

        const draft = openedDraft();
        expect(draft?.members).toEqual(expect.arrayContaining([
            { ...builder, parentRowId: partner.rowId },
            { ...partner, parentRowId: builder.rowId },
        ]));
        expect(store.list()).toHaveLength(1);
        expect(JSON.parse(store.readPlainBody('release')!).members).toEqual(latest.members);

        const onCreated = vi.fn();
        const execute = scopedHomeActionExecutor(scope);
        const api = createCrewEditorActions((id, input, operation) =>
            operation?.confirmed ? execute.confirmed(id, input) : execute(id, input));
        const editor = await renderScreen(<CrewEditor initial={{ crew: draft!, saved: null }}
            api={api} scope={scope}
            depthLimit={4} roleEntries={[]} rolesStatus="ready" onClose={() => {}} onCreated={onCreated} />);
        const fix = editor.findByTestId('crew.roster.parent-conflict:builder');
        expect(fix).not.toBeNull();
        expect(editor.findAll(node => node.props.testID === 'crew.create' && node.props.disabled === true).length).toBeGreaterThan(0);
        await editor.pressByTestIdAsync('crew.roster.move-to-root:builder');
        expect(editor.findByTestId('crew.roster.parent-conflict:builder')).toBeNull();
        await editor.pressByTestIdAsync('crew.create');
        await vi.waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
        const [createdId] = onCreated.mock.calls[0]!;
        expect(JSON.parse(store.readPlainBody(createdId)!).members).toEqual([builder, { ...partner, parentRowId: builder.rowId }]);
        expect(JSON.parse(store.readPlainBody('release')!).members).toEqual(latest.members);
    });

    it('acknowledges a pending job edit after the operator puts the original job back', async () => {
        const roles = startedRoles({ ...builder, job: 'Read overnight CI failures' }, builder);
        const { serverId, readLead } = await serveLead({ shown: roles, stored: roles, crewStore: crewStore('owner'), active: false });
        const panel = await renderPanel(serverId, roles);
        await vi.waitFor(() => expect(panel.screen.findByTestId('session-crew-update-open')).not.toBeNull());
        await panel.screen.pressByTestIdAsync('session-crew-update-open');
        const { props } = modal.show.mock.calls[0]![0];
        const sheet = await renderScreen(<SessionCrewUpdateSheet {...props} onClose={() => {}} />);
        const confirm = sheet.findByTestId('session-crew-update-confirm');
        expect(confirm?.props.disabled).toBe(false);
        await sheet.pressByTestIdAsync('session-crew-update-confirm');
        await vi.waitFor(() => {
            const saved = readLead();
            const owner = saved.ownerMetadata;
            expect(owner?.t).toBe('plain');
            if (owner?.t !== 'plain') return;
            const savedRoles = readSessionRolesV1(projectSessionOwnerCompatibilityViewV1({
                sharedMetadata: JSON.parse(saved.metadata ?? 'null'), ownerMetadata: owner.v,
            }));
            expect(savedRoles?.crew?.editedRowIds).toEqual([]);
        });
    });

    it('clears a saved edit rebased under the lead while retaining a later move', async () => {
        const branch = { ...builder, rowId: 'branch', label: 'Branch' };
        const original = snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
            source: { kind: 'crew', crewId: 'release', crewName: crew.name, revision },
            rows: [builder, branch, { ...scout, parentRowId: builder.rowId }],
        } });
        const editedScout = { ...scout, parentRowId: builder.rowId, job: 'Read overnight CI failures' };
        const reviewer: CrewRowV1 = { ...scout, rowId: 'reviewer', label: 'Reviewer', parentRowId: builder.rowId };
        const roles = editRoles(original, editedScout, reviewer);
        const latestRoles = editRoles(roles, { ...reviewer, parentRowId: branch.rowId });
        const store = crewStore('owner');
        const { serverId, readLead, creations } = await serveLead({ shown: roles, stored: latestRoles, crewStore: store, active: false });
        const scope = { serverId, accountId: 'account' };
        const execute = scopedHomeActionExecutor(scope);
        const externalEdit = await execute('crews.update', { crewId: 'release', expectedRevision: revision, crew: { ...crew, members: [] } });
        expect(externalEdit.ok).toBe(true);
        const onUpdated = vi.fn();
        const source = roles.crew!.source;
        if (source.kind !== 'session_edit' || !source.crew) throw new Error('Expected an edited Crew list');
        const read = await createCrewEditorActions((id, input) => execute(id, input)).get('release');
        if (!read.ok) throw new Error(read.error);
        const sheet = await renderScreen(<SessionCrewUpdateSheet sessionId="lead-session" scope={{ serverId, accountId: 'account' }}
            roster={roles.crew!} source={source.crew} opened={read.value} onUpdated={onUpdated} onCopy={() => {}} onClose={() => {}} />);
        await vi.waitFor(() => expect(sheet.findByTestId('session-crew-update-row:scout')).not.toBeNull());
        await sheet.pressByTestIdAsync('session-crew-update-confirm');
        await vi.waitFor(() => expect([sheet.findByTestId('session-crew-update-failed') !== null, onUpdated.mock.calls.length > 0]).not.toEqual([false, false]));
        expect(sheet.findByTestId('session-crew-update-failed'), sheet.getTextContent()).toBeNull();
        expect(onUpdated).toHaveBeenCalledExactlyOnceWith(crew.name, true);
        const opened = await execute('crews.get', { crewId: 'release' });
        const { parentRowId: _scoutParent, ...scoutUnderLead } = editedScout;
        const { parentRowId: _reviewerParent, ...reviewerUnderLead } = reviewer;
        expect(opened).toMatchObject({ ok: true, result: { revision: { bodyVersion: 3 } } });
        expect(JSON.parse(store.readPlainBody('release')!).members).toEqual([scoutUnderLead, reviewerUnderLead]);
        const saved = readLead();
        expect(saved.active).toBe(false);
        const owner = saved.ownerMetadata;
        if (!owner || owner.t !== 'plain') throw new Error('Expected the saved Session owner metadata');
        const savedRoles = readSessionRolesV1(projectSessionOwnerCompatibilityViewV1({
            sharedMetadata: JSON.parse(saved.metadata ?? 'null'), ownerMetadata: owner.v,
        }));
        expect(savedRoles?.crew).toMatchObject({
            editedRowIds: ['reviewer'], source: { kind: 'session_edit', crew: { crewId: 'release', revision: { bodyVersion: 3 } } },
        });
        expect(savedRoles?.crew?.rows.find(row => row.rowId === reviewer.rowId)?.parentRowId).toBe(branch.rowId);
        expect(creations()).toEqual([]);
    });

});

const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

/** The lead's Session as this device shows it, and as its Home holds it now. */
type LeadReceiver = Readonly<{ machineProjection: Parameters<typeof createHydratedPlainMachineFixture>[0]['machine'];
    handle(url: URL, init?: RequestInit): Promise<Response | null> }>;
async function serveLead(input: Readonly<{ shown: SessionRolesV1; stored: SessionRolesV1; crewStore?: ReturnType<typeof createArtifactStoreBoundary>;
    /** What the lead's Machine answers; a Session start unless given. */
    active?: boolean;
    startMachineId?: string;
    startMachineOffline?: boolean;
    receive?: (account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>) => Promise<LeadReceiver> }>) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const lead = (roles: SessionRolesV1) => createSessionFixture({ id: 'lead-session', active: input.active ?? true,
        access: normalizeSessionAccessProjection({ share: null }, { allowLegacy: true }), metadata: {
        path: '/work/app', host: 'build.local', homeDir: '/work', machineId: 'machine-1', work: { sessionRolesV1: roles },
    } });
    let stored = createPlainSessionByIdResponseFixture(lead(input.stored)).session!;
    let receiver: LeadReceiver | null = null;
    const startMachineId = input.startMachineId ?? 'machine-1';
    const otherLead = startMachineId === 'machine-1' ? null : createHydratedPlainMachineFixture({
        id: 'machine-1', accountId: 'account', machine: { activeAt: Date.now() },
    });
    const otherLeadRow = otherLead && createPlainMachineRowFixture({ id: otherLead.id, accountId: 'account', machine: otherLead });
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://session-crew-start.test', accountId: 'account', serverIdentityId: 'srv_crew_start', currentAccount: true }],
        route: async request => {
            if (request.path === '/v2/sessions/lead-session') {
                if (request.method !== 'PATCH') return Response.json({ session: stored });
                const patch = SessionMetadataTuplePatchV1Schema.parse(request.body);
                if (patch.mode !== 'owner' || patch.sharedMetadata.expectedVersion !== stored.metadataVersion) {
                    return new Response(null, { status: 409 });
                }
                stored = { ...stored, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
                    agentState: patch.agentState.ciphertext, metadataVersion: stored.metadataVersion + 1 };
                return Response.json(SessionMetadataTuplePatchSuccessV1Schema.parse({
                    success: true, metadataLayoutVersion: 1, sharedMetadata: { version: stored.metadataVersion },
                    agentState: { version: stored.agentStateVersion ?? 0 },
                }));
            }
            const init = { method: request.method, headers: request.headers, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) };
            if (input.startMachineOffline && request.path === bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new')) {
                expect(request.body).toMatchObject({ machineId: startMachineId });
                return Response.json({ error: 'invalid_request', code: 'target_unavailable',
                    diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }, { status: 409 });
            }
            if (receiver && otherLeadRow) {
                if (request.path === '/v1/machines') {
                    const selected = await receiver.handle(request.url, init);
                    return Response.json([otherLeadRow, ...await selected!.json()]);
                }
                if (request.path === '/v1/machines/machine-1') return Response.json({ machine: otherLeadRow });
                if (request.path === '/v1/machines/read-batch') {
                    const selected = await receiver.handle(new URL(`/v1/machines/${startMachineId}`, request.url), { headers: request.headers });
                    const row = (await selected!.json()).machine;
                    return createMachineReadBatchResponseFixture(request.body, id => id === otherLeadRow.id ? otherLeadRow : id === startMachineId ? row : null);
                }
            }
            return await receiver?.handle(request.url, init) ?? await input.crewStore?.handle(request.path, init) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    const { accountMode } = await account.resolveAccountEncryption();
    const births: unknown[] = [];
    receiver = input.receive ? await input.receive(account) : await createSessionCreationActionHttpBoundary({
        account, machineId: startMachineId, tokenEpoch: 0,
        ...(input.startMachineOffline ? { machine: { active: false } } : {}),
        readPersonSessionCrewStart: async () => ({ roles: input.stored,
            parent: { agentTarget: codex, executionTarget: { serverId: 'srv_crew_start', machineId: 'machine-1' } } }),
        prepareSessionSpawnNewInput: createPrepareSessionSpawnInput(
            { token: account.credentials.token, sessionId: '', ...(accountMode === 'plain' ? { mode: 'plain', ctx: null } : { mode: 'e2ee', ctx: null }) },
            { serverId: 'srv_crew_start', serverHttpBaseUrl: account.endpointUrl },
            { spawnConnectedServicesList: (list, context) => listSpawnConnectedServicesForActions({ ...list, signal: context?.signal }) }),
        // The Machine's own birth is the effect; everything before it is the real admission.
        sessionSpawnNew: async birth => {
            births.push(birth);
            return { type: 'success', disposition: 'created', sessionId: 'builder-session', executionTarget: { serverId: 'srv_crew_start', machineId: startMachineId },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        },
    });
    const machine = createHydratedPlainMachineFixture({ id: startMachineId, accountId: 'account', machine: receiver.machineProjection });
    act(() => {
        storage.getState().applyMachines(otherLead ? [otherLead, machine] : [machine], true, { sourceServerId: serverId });
        storage.getState().applySessions([{ ...lead(input.shown), serverId }]);
    });
    return { serverId, births, readLead: () => stored, creations: () => served.requests.filter(request => request.path === '/v1/actions/session.spawn_new') };
}

/** The panel's "+" with one agent nobody started, on a Session whose background runs are off. */
function StartMenu({ serverId }: Readonly<{ serverId: string }>) {
    const onStart = useStartCrewMember('lead-session', serverId);
    return <SessionAgentsLaunchMenu onAddTrigger={null} onKeepGoing={null} unavailableText="off"
        crew={onStart ? { title: crew.name, serverId, sessionAgentId: null, rows: [builder], onStart } : null}
        launcher={{ unavailableReason: 'notEnabled', intents: [], agentIds: [], openConversation: vi.fn(), openRun: vi.fn(), openDetails: vi.fn(),
            openStartDraft: vi.fn(), providerLaunch: null, startBuiltinWorkflow: vi.fn(), startPluginWorkflow: vi.fn(), startWorkflow: vi.fn() }} />;
}

async function pressBuilder(serverId: string) {
    const screen = await renderScreen(<StartMenu serverId={serverId} />);
    const menu = () => screen.root.findByType(DropdownMenu).props;
    await vi.waitFor(() => expect(menu().items[0]).toMatchObject({ id: 'crew-row:builder', title: 'Builder', subtitle: 'Fix blockers', category: crew.name }));
    act(() => { menu().onSelect('crew-row:builder'); });
}

describe('starting an agent of this list that nobody started', () => {
    it('starts the row under this session with its own Setup, then opens it', async () => {
        const row: CrewRowV1 = { ...builder, setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: buildBackendTargetKeyV2(codex) }) } };
        const roles = startedRoles(row);
        const { serverId, births } = await serveLead({ shown: roles, stored: roles });
        await pressBuilder(serverId);
        await vi.waitFor(() => expect([navigation.push.mock.calls.length, modal.alert.mock.calls]).toEqual([1, []]), { timeout: 20_000 });
        expect(births).toEqual([expect.objectContaining({
            admittedInput: expect.objectContaining({ manager: { sessionId: 'lead-session' }, agentTarget: codex, directory: { kind: 'path', path: '/work/app' } }),
            initialSessionRolesV1: expect.objectContaining({
                inheritedFrom: 'lead-session',
                startedCrewRow: { rowId: 'builder', title: 'Builder', job: 'Fix blockers' },
                crew: expect.objectContaining({
                    branchRowId: 'builder',
                    rows: expect.arrayContaining([expect.objectContaining(CrewRowV1Schema.parse(row))]),
                }),
            }),
        })]);
        expect(JSON.stringify(navigation.push.mock.calls[0]![0])).toContain('builder-session');
    });

    it.each(['machine-1', 'review-machine'])('starts in the row Setup folder on %s', async machineId => {
        const row: CrewRowV1 = { ...builder, setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
            preferredAgentTargetKey: buildBackendTargetKeyV2(codex),
            placement: { fixed: { serverId: 'srv_crew_start', machineId }, directory: '/work/review' },
        }) } };
        const roles = startedRoles(row);
        const { serverId, births } = await serveLead({ shown: roles, stored: roles, startMachineId: machineId });
        await pressBuilder(serverId);
        await vi.waitFor(() => expect([navigation.push.mock.calls.length, modal.alert.mock.calls]).toEqual([1, []]), { timeout: 20_000 });
        expect(births).toEqual([expect.objectContaining({ admittedInput: expect.objectContaining({
            executionTarget: { serverId: 'srv_crew_start', machineId },
            directory: { kind: 'path', path: '/work/review' },
        }) })]);
    });

    it.each(['removed', 'offline'] as const)('reports a %s Setup computer without starting on the lead computer', async state => {
        const machineId = state === 'removed' ? 'removed-machine' : 'review-machine';
        const row: CrewRowV1 = { ...builder, setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
            preferredAgentTargetKey: buildBackendTargetKeyV2(codex),
            placement: { fixed: { serverId: 'srv_crew_start', machineId }, directory: '/work/review' },
        }) } };
        const roles = startedRoles(row);
        const { serverId, births, creations } = await serveLead({ shown: roles, stored: roles,
            ...(state === 'offline' ? { startMachineId: machineId, startMachineOffline: true } : {}),
        });
        await pressBuilder(serverId);
        await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledTimes(1), { timeout: 20_000 });
        const buttons = modal.alert.mock.calls[0]![2] as readonly { text: string; onPress?: () => void }[];
        await act(async () => buttons.find(button => button.text === t('approvals.technicalDetails'))!.onPress!());
        expect(modal.alert.mock.calls[1]![1]).toContain(state === 'offline' ? 'target_unavailable' : 'machine_unavailable');
        expect([births, creations(), navigation.push.mock.calls]).toEqual([[], [], []]);
    });

    it('says the agent left the list when it was removed elsewhere, and creates nothing', async () => {
        const { serverId, births, creations } = await serveLead({
            shown: startedRoles(), stored: snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
                source: { kind: 'crew', crewId: 'release', crewName: crew.name, revision }, rows: [scout],
            } }),
        });
        await pressBuilder(serverId);
        await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledTimes(1), { timeout: 20_000 });
        expect(modal.alert.mock.calls[0]![1]).toContain(t('crews.memberGone'));
        expect([births, creations(), navigation.push.mock.calls]).toEqual([[], [], []]);
    });
});

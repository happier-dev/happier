import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions';
import { ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import {
    PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import { ProjectSourcesUpdateInputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

import { ProjectSessionDefaultsBody, ProjectSessionDefaultsView } from './ProjectSessionDefaultsBody';

afterEach(standardCleanup);

// The Action transport is the boundary the Crew list read crosses; the section, Crew Actions and collection stay real.
const execute = vi.fn(async (id: string, _input?: unknown): Promise<ActionExecuteResult> => id === 'crews.list'
    ? { ok: true as const, result: { items: [{ crewId: 'web', name: 'Web subagents', description: 'Orchestrator',
        startable: true, marks: [], access: 'view', owner: { kind: 'team', teamId: 'team-slipway' }, ownerDisplayName: 'Slipway crew' }] } }
    : { ok: false as const, error: 'unexpected action', errorCode: 'unexpected_action' });
vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({ execute, ready: true, isCurrent: () => true, approval: {},
        resolution: { kind: 'bound' }, getSignal: () => new AbortController().signal }),
}));

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

/**
 * A signed-in Home whose HTTP artifact store is the boundary: the real Account context and reference
 * loader read the exact Crew headers from it. It holds 'crew-web'; 'crew-private' is not shared with this Account.
 */
async function signedInHomeWithWebCrew(sharedTeamIds: readonly string[] = []) {
    const account = await createSecretSettingsTestHarness();
    onTestFinished(() => account.dispose());
    const crew = { name: 'Web crew', members: [] };
    account.artifacts.replaceStoredRow({ sharedTeamIds, ...createPlainArtifactHttpFixture({ id: 'crew-web', title: crew.name,
        sourceServerId: account.scope.serverId, ownerAccountId: account.scope.accountId, access: 'owner', isDecrypted: true,
        rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
        createdAt: 0, updatedAt: 0 }, account.scope.accountId) });
    return account.scope;
}

const data = ProjectSessionDefaultsGetOutputV1Schema.parse({
    context: { projectDefaults: {} },
    personalDefaultsRow: null,
    sourceDefaultsRow: null,
    source: { id: 'source-web', revision: 3, name: 'Web', owner: { kind: 'account', accountId: 'account' } },
    canManageSource: false,
    repairRequired: false,
});

const view = {
    testID: 'project-session-defaults',
    projectName: 'Web',
    serverId: 'home',
    hasSource: true,
    onScopeChange: () => {},
    status: 'ready' as const,
    data,
    onRetry: async () => {},
    busy: false,
};

describe('Project session defaults', () => {
    it('offers no Retry for a Project on a Home this App does not know', async () => {
        const account = await createSecretSettingsTestHarness();
        onTestFinished(() => account.dispose());
        const screen = await renderScreen(<ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
            serverId: 'srv_unadopted_project_home', machineId: 'computer', rootPath: '/work/web', createdAtMs: 1 }} />);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sessionDefaults.loadFailed')));
        expect(screen.findByTestId('project-session-defaults.failed-retry')).toBeNull();
    });

    it('shows readable shared defaults while a failed Personal read can be retried', async () => {
        let personalAvailable = false;
        const accountId = 'account-defaults-partial';
        const account = await createSecretSettingsTestHarness({ accountId, handleRequest: async (path, init) => {
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
                const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (key.kind !== 'project-session-defaults' || key.projectKey !== 'web') return Response.json({ status: 'absent' });
                return personalAvailable
                    ? Response.json({ status: 'present', row: { key, revision: 2,
                        content: { t: 'plain', v: { key, value: { startAsPresetId: 'builtin:code' } } } } })
                    : Response.json({}, { status: 503 });
            }
            if (path.startsWith('/v1/projects/sources/source-web?')) {
                return Response.json({ ok: true, source: { id: 'source-web', revision: 3, name: 'Web',
                    owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId },
                    canManage: true, canManageSessionDefaults: true,
                    sessionDefaults: { revision: 3, defaults: { startAsPresetId: 'builtin:work' } } });
            }
            if (path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            return null;
        } });
        onTestFinished(() => account.dispose());
        const screen = await renderScreen(<ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
            serverId: account.scope.serverId, machineId: 'computer', rootPath: '/work/web', createdAtMs: 1,
            source: { sourceId: 'source-web', revision: 3 } }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Work'));
        expect(screen.findByTestId('project-session-defaults.partial-retry')).not.toBeNull();

        personalAvailable = true;
        await screen.pressByTestIdAsync('project-session-defaults.partial-retry');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Code'));
        expect(screen.findByTestId('project-session-defaults.partial-retry')).toBeNull();
    });

    it('saves distinct quiet-report choices through each Project tab and rereads them on reopen', async () => {
        const id = 'coordinationHelperQuietReport';
        const defaults = (afterMinutes: number | null): ProjectSessionDefaultsV1 => ({ settings: { [id]: { afterMinutes } } });
        const accountId = 'account-project-quiet';
        const source = { id: 'source-web', revision: 3, name: 'Storefront',
            owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } as const;
        let sourceRevision = source.revision as number;
        let personalRevision = 2;
        let personal = defaults(15);
        let shared = defaults(20);
        const personalWrites = vi.fn();
        const sharedWrites = vi.fn();
        const personalReads = vi.fn();
        const sharedReads = vi.fn();
        const sourceResponse = () => Response.json({
            ok: true, source: { ...source, revision: sourceRevision }, canManage: true, canManageSessionDefaults: true,
            sessionDefaults: { revision: sourceRevision, defaults: shared },
        });
        const account = await createSecretSettingsTestHarness({ accountId, rawSettings: {}, handleRequest: async (path, init) => {
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
                const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (key.kind !== 'project-session-defaults' || key.projectKey !== 'web') return Response.json({ status: 'absent' });
                personalReads();
                return Response.json({ status: 'present', row: { key, revision: personalRevision,
                    content: { t: 'plain', v: { key, value: personal } } } });
            }
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`) {
                const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body))).mutations;
                if (!mutation || mutation.key.kind !== 'project-session-defaults' || mutation.key.projectKey !== 'web'
                    || mutation.content?.t !== 'plain') throw new Error('Expected the personal Project defaults mutation');
                expect(mutation.expectedRevision).toBe(personalRevision);
                personal = ProjectSessionDefaultsV1Schema.parse(mutation.content.v.value);
                personalWrites(personal);
                personalRevision += 1;
                return Response.json({ status: 'updated', rows: [{ key: mutation.key, revision: personalRevision, content: mutation.content }],
                    cursor: personalRevision });
            }
            if (path === '/v1/projects/sources/source-web' && init?.method === 'PATCH') {
                const input = ProjectSourcesUpdateInputV1Schema.parse(JSON.parse(String(init.body)));
                expect(input.expectedRevision).toBe(sourceRevision);
                expect(input.patch.sessionDefaults?.expectedRevision).toBe(sourceRevision);
                shared = ProjectSessionDefaultsV1Schema.parse(input.patch.sessionDefaults?.defaults);
                sharedWrites(shared);
                sourceRevision += 1;
                return sourceResponse();
            }
            if (path.startsWith('/v1/projects/sources/source-web?')) {
                sharedReads();
                return sourceResponse();
            }
            if (path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            return null;
        } });
        onTestFinished(() => account.dispose());

        const page = <ProjectSessionDefaultsBody workspaceRef={{ id: 'checkout', projectKey: 'web',
            serverId: account.scope.serverId, machineId: 'computer', rootPath: '/work/web', createdAtMs: 1,
            source: { sourceId: source.id, revision: source.revision } }} />;
        const row = 'project-session-defaults.editor-helperQuiet';
        const afterMinutes = (count: number) => t('leveledSettings.quiet.after', { count });
        const showShared = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            screen.pressByTestIdAsync('project-session-defaults.scope:project');
        const choose = async (screen: Awaited<ReturnType<typeof renderScreen>>, option: string) => {
            await screen.pressByTestIdAsync(row);
            await vi.waitFor(() => expect(screen.findByTestId(`${row}:${option}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${row}:${option}`);
        };

        const screen = await renderScreen(page);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(afterMinutes(15)));
        // Every work setting stands here, for you and for everybody.
        const collectRow = 'project-session-defaults.editor-collectMessages';
        expect(screen.findByTestId(collectRow)).not.toBeNull();
        const howWorkStarts = () => screen.getTextContent(screen.findByTestId('project-session-defaults.editor-workStart')!);
        for (const words of ['howWorkStarts', 'bigWork.title', 'bigWork.startRightAway', 'saveAsTasks.whenItHelps'] as const) {
            expect(howWorkStarts()).toContain(t(`leveledSettings.${words}`));
        }
        const rowOf = (name: string) => screen.getTextContent(screen.findByTestId(`project-session-defaults.editor-${name}`)!);
        // The same order as on your own page, with the check-in at the end.
        const said = screen.getTextContent();
        const places = ['quiet.title', 'collect.title', 'limit.title', 'atOnce.title', 'rounds.title'] as const;
        const found = [...places.map(words => said.indexOf(t(`leveledSettings.${words}`))), said.indexOf(t('settingsCoordination.checkInTitle'))];
        expect(found[0]).toBeGreaterThan(-1);
        expect(found).toEqual([...found].sort((left, right) => left - right));
        expect(rowOf('checkIn')).toContain('Pause after 5 turns');
        expect(rowOf('fixRounds')).toContain('Up to three rounds');
        expect(rowOf('coordinationCoordinatorKeep')).toContain('Top of your list');
        expect(rowOf('coordinationCoordinatorSuggestHomeRule')).toContain(t('common.on'));
        await choose(screen, '5');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(afterMinutes(5)));
        expect(personalWrites).toHaveBeenCalledExactlyOnceWith(defaults(5));
        expect(sharedWrites).not.toHaveBeenCalled();
        // The row calls the Project what the page's title does, not what its shared source is called.
        expect(screen.getTextContent()).toContain(t('leveledSettings.source.yoursOnlyIn', { project: 'web' }));
        await screen.pressByTestIdAsync(`${row}.source`);
        // The sheets lie down once their width is known.
        const sheets = screen.findByTestId(`${row}.sheets`);
        await act(async () => { sheets?.props.onLayout?.({ nativeEvent: { layout: { width: 664, height: 150, x: 0, y: 0 } } }); });
        expect(screen.getTextContent()).toContain(t('leveledSettings.place.youIn', { project: 'web' }));
        expect(screen.getTextContent()).toContain(t('leveledSettings.why.mineOnlyInProject', { project: 'web' }));

        await showShared(screen);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(afterMinutes(20)));
        expect(screen.findByTestId(collectRow)).not.toBeNull();
        // Everybody's part shows only what stands there.
        expect(howWorkStarts()).toContain(t('leveledSettings.notSet'));
        expect(howWorkStarts()).not.toContain(t('leveledSettings.bigWork.startRightAway'));
        expect(rowOf('coordinationCoordinatorKeep')).toContain(t('leveledSettings.notSet'));
        await choose(screen, 'never');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('leveledSettings.quiet.never')));
        expect(sharedWrites).toHaveBeenCalledExactlyOnceWith(defaults(null));
        expect(personalWrites).toHaveBeenCalledTimes(1);
        await screen.unmount();

        personalReads.mockClear();
        sharedReads.mockClear();
        const reopened = await renderScreen(page);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(afterMinutes(5)));
        expect(personalReads).toHaveBeenCalled();
        expect(sharedReads).toHaveBeenCalled();
        await showShared(reopened);
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(t('leveledSettings.quiet.never')));
        await reopened.pressByTestIdAsync('project-session-defaults.scope:me');
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(afterMinutes(5)));
        await choose(reopened, 'back');
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(t('leveledSettings.quiet.never')));
        expect(personalWrites.mock.calls).toEqual([[defaults(5)], [{ settings: {} }]]);
        expect(sharedWrites).toHaveBeenCalledTimes(1);
    });

    it('keeps Start as and Subagents visible for a shared Project reader without offering a write', async () => {
        const save = vi.fn(async () => {});
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="project" defaults={{}}
            editable={false} save={save} saveCrewAttachment={async () => {}} />);

        expect(screen.findByTestId('project-session-defaults.editor-agent')).not.toBeNull();
        expect(screen.findByTestId('project-session-defaults.startAs.readOnly')).not.toBeNull();
        expect(screen.findByTestId('project-session-defaults.subagents.readOnly')).not.toBeNull();
        expect(screen.findByTestId('project-session-defaults.crews.attach')).toBeNull();
        expect(save).not.toHaveBeenCalled();
    });

    it('calls the Project by its page title in every line, not by its shared source', async () => {
        const named = { ...view, projectName: 'web', editable: true, save: async () => {}, data: ProjectSessionDefaultsGetOutputV1Schema.parse({ ...data,
            source: { ...data.source, name: 'Storefront' },
            context: { projectDefaults: { startAsPresetId: 'builtin:work', placement: { kind: 'machine', target: { serverId: 'home', machineId: 'computer' } } } },
            crewAttachments: [{ purpose: 'crew', ref: { kind: 'crew', artifactId: 'crew-web' } }] }) };
        const mine = await renderScreen(<ProjectSessionDefaultsView {...named} scope="me" defaults={{}} />);
        expect(mine.getTextContent()).toContain(t('projects.sessionDefaults.inheritedFrom', { source: 'web' }));
        expect(mine.getTextContent()).not.toContain('Storefront');
        await mine.unmount();
        const shared = await renderScreen(<ProjectSessionDefaultsView {...named} scope="project" defaults={{ startAsPresetId: 'builtin:work', subagentsCrewId: 'web' }} />);
        expect(shared.getTextContent()).toContain(t('projects.sessionDefaults.startAsSet', { project: 'web' }));
        expect(shared.getTextContent()).toContain(t('projects.sessionDefaults.subagentsSet', { project: 'web' }));
        expect(shared.getTextContent()).not.toContain('Storefront');
    });

    it('can clear a personal Start as override while preserving the personal Subagents choice', async () => {
        const save = vi.fn(async () => {});
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="me" editable
            data={{ ...data, context: { projectDefaults: { startAsPresetId: 'builtin:work' } } }}
            defaults={{ startAsPresetId: 'builtin:code', subagentsCrewId: 'personal-crew' }} save={save} />);

        await screen.pressByTestIdAsync('project-session-defaults.startAs');
        await vi.waitFor(() => expect(screen.findByTestId('project-session-defaults.startAs:inherit')).not.toBeNull());
        await screen.pressByTestIdAsync('project-session-defaults.startAs:inherit');

        expect(save).toHaveBeenCalledWith({ subagentsCrewId: 'personal-crew' });
    });

    it('reads the Crew list only when Use subagents from opens, and saves the chosen Crew', async () => {
        execute.mockClear();
        const save = vi.fn(async () => {});
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="me" editable
            accountScope={{ serverId: 'home', accountId: 'me' }} defaults={{}} save={save} />);
        const listReads = () => execute.mock.calls.filter(([id]) => id === 'crews.list').length;

        expect(listReads()).toBe(0);
        await screen.pressByTestIdAsync('project-session-defaults.subagents');
        await vi.waitFor(() => expect(screen.findByTestId('project-session-defaults.subagents:choice:web')).not.toBeNull());
        expect(listReads()).toBe(1);
        expect(screen.getTextContent()).toContain(t('crews.fromTeam', { name: 'Slipway crew' }));
        await screen.pressByTestIdAsync('project-session-defaults.subagents:choice:web');

        expect(save).toHaveBeenCalledWith({ subagentsCrewId: 'web' });
    });

    const crewRef = (artifactId: string) => ({ kind: 'crew' as const, artifactId });
    const withCrews = ProjectSessionDefaultsGetOutputV1Schema.parse({ ...data,
        crewAttachments: ['crew-web', 'crew-private'].map(id => ({ purpose: 'crew', ref: crewRef(id) })) });

    it('detaches a Crew only from its row menu, never by pressing the row', async () => {
        const saveCrewAttachment = vi.fn(async () => {});
        const accountScope = await signedInHomeWithWebCrew();
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} data={withCrews} scope="project" editable
            accountScope={accountScope} defaults={{}} save={async () => {}} saveCrewAttachment={saveCrewAttachment} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Web crew'));

        expect(screen.findByTestId('project-session-defaults.crews:crew-web')?.props.onPress).toBeUndefined();
        expect(saveCrewAttachment).not.toHaveBeenCalled();
        // The overflow menu is the row's only verb; its popover renders outside the test tree, so press its entry.
        const menu = screen.findAllByType(ItemRowActions)
            .find(node => node.props.overflowTriggerTestID === 'project-session-defaults.crews:crew-web.actions');
        const detach = menu?.props.actions.find((action: { id: string }) => action.id === 'project-session-defaults.crews:crew-web.detach');
        expect(detach).toBeDefined();
        await act(async () => { await detach.onPress(); });

        expect(saveCrewAttachment).toHaveBeenCalledWith({ kind: 'detach', purpose: 'crew', ref: crewRef('crew-web') });
    });

    it('lists everyone’s Crews in For me without a way to change them, and names the ones not shared', async () => {
        const accountScope = await signedInHomeWithWebCrew();
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} data={withCrews} scope="me" editable
            accountScope={accountScope} defaults={{}} save={async () => {}} saveCrewAttachment={async () => {}} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Web crew'));

        expect(screen.findByTestId('project-session-defaults.crews:crew-private')).not.toBeNull();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sessionDefaults.notShared')));
        expect(screen.findByTestId('project-session-defaults.crews:crew-web.actions')).toBeNull();
        expect(screen.findByTestId('project-session-defaults.crews.attach')).toBeNull();
    });

    it('says what a default that is not shared with this person stops', async () => {
        const accountScope = await signedInHomeWithWebCrew();
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="project" editable={false}
            accountScope={accountScope} defaults={{ subagentsCrewId: 'crew-private' }} save={async () => {}} />);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sessionDefaults.notSharedRefuses')));
    });

    const team = { kind: 'team' as const, teamId: 'team-slipway' };
    const teamData = ProjectSessionDefaultsGetOutputV1Schema.parse({ ...data, source: { ...data.source, owner: team },
        canManageSource: true, teamName: 'Slipway crew' });
    const notice = t('projects.sessionDefaults.notFromTeam', { team: 'Slipway crew' });
    const sharedPersonalData = ProjectSessionDefaultsGetOutputV1Schema.parse({ ...data, canManageSource: true,
        sourceAudience: [{ principal: team, level: 'view' }] });

    it('says when a Team’s default preset is not the Team’s, and uses the copy the person makes for it', async () => {
        const account = await createSecretSettingsTestHarness();
        onTestFinished(() => account.dispose());
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'preset-private', name: 'My reader', updatedAt: 1, createdAt: 1 });
        onTestFinished(pushRuntimeFetchOverlay(next => async (input, init) => {
            const { pathname } = new URL(input instanceof Request ? input.url : String(input));
            if (pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (pathname === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (pathname === '/v1/account/entity-rows/profiles') return Response.json({ status: 'listed', rows: [{ id: profile.id, revision: 1,
                content: { t: 'plain', v: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'inline', profile },
                    enabled: true, promptStack: [], secretBindings: {} }) } }],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } });
            return next(input, init);
        }));
        onTestFinished(() => { execute.mockReset(); });
        execute.mockClear();
        execute.mockImplementation(async (id, input) => id === 'launch_profiles.create'
            ? { ok: true, result: { status: 'updated', id: (input as { profile: { id: string } }).profile.id, revision: 1 } }
            : { ok: false, error: 'unexpected action', errorCode: 'unexpected_action' });
        const save = vi.fn(async () => {});
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} data={teamData} scope="project" editable
            accountScope={account.scope} defaults={{ startAsPresetId: profile.id }} save={save} />);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(notice));
        await screen.pressByTestIdAsync('project-session-defaults.startAs.notFromTeam-action');
        await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
        const created = execute.mock.calls.find(([id]) => id === 'launch_profiles.create')?.[1] as { owner: unknown; profile: { id: string } };
        expect(created.owner).toEqual(team);
        expect(created.profile.id).not.toBe(profile.id);
        expect(save).toHaveBeenCalledWith({ startAsPresetId: created.profile.id });
        await screen.unmount();
        save.mockClear();
        execute.mockClear();

        const personal = await renderScreen(<ProjectSessionDefaultsView {...view} data={sharedPersonalData} scope="project" editable
            accountScope={account.scope} defaults={{ startAsPresetId: profile.id }} save={save} />);
        await vi.waitFor(() => expect(personal.findByTestId('project-session-defaults.startAs.sharedAudience')).not.toBeNull());
        expect(personal.findByTestId('project-session-defaults.startAs.notFromTeam-action')).toBeNull();
        expect(execute.mock.calls.filter(([id]) => id === 'launch_profiles.create')).toEqual([]);
        expect(save).not.toHaveBeenCalled();
    });

    it('says the same of a Crew that is not the Team’s, and nothing of the Team’s own', async () => {
        const accountScope = await signedInHomeWithWebCrew();
        onTestFinished(() => { execute.mockReset(); });
        execute.mockClear();
        execute.mockImplementation(async id => id === 'crews.get'
            ? { ok: true, result: { crewId: 'crew-web', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, crew: { name: 'Web crew', members: [] } } }
            : id === 'crews.create' ? { ok: true, result: { crewId: 'crew-copy', revision: { headerVersion: 1, bodyVersion: 1 } } }
            : { ok: false, error: 'unexpected action', errorCode: 'unexpected_action' });
        const save = vi.fn(async () => {});
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} data={teamData} scope="project" editable
            accountScope={accountScope} defaults={{ startAsPresetId: 'builtin:code', subagentsCrewId: 'crew-web' }} save={save} />);

        await vi.waitFor(() => expect(screen.findByTestId('project-session-defaults.subagents.notFromTeam')).not.toBeNull());
        expect(screen.findByTestId('project-session-defaults.startAs.notFromTeam')).toBeNull();
        await screen.pressByTestIdAsync('project-session-defaults.subagents.notFromTeam-action');
        await vi.waitFor(() => expect(save).toHaveBeenCalledWith({ startAsPresetId: 'builtin:code', subagentsCrewId: 'crew-copy' }));
        expect(execute.mock.calls.find(([id]) => id === 'crews.create')?.[1]).toMatchObject({ owner: team });
        await screen.unmount();

        const personal = await renderScreen(<ProjectSessionDefaultsView {...view} scope="project" editable
            accountScope={accountScope} defaults={{ subagentsCrewId: 'crew-web' }} save={save} />);
        await vi.waitFor(() => expect(personal.getTextContent()).toContain('Web crew'));
        expect(personal.findByTestId('project-session-defaults.subagents.notFromTeam')).toBeNull();
        expect(personal.findByTestId('project-session-defaults.subagents.sharedAudience')).toBeNull();
        await personal.unmount();
        save.mockClear();
        execute.mockClear();

        const sharedPersonal = await renderScreen(<ProjectSessionDefaultsView {...view} data={sharedPersonalData} scope="project" editable
            accountScope={accountScope} defaults={{ subagentsCrewId: 'crew-web' }} save={save} />);
        await vi.waitFor(() => expect(sharedPersonal.findByTestId('project-session-defaults.subagents.sharedAudience')).not.toBeNull());
        expect(sharedPersonal.findByTestId('project-session-defaults.subagents.notFromTeam-action')).toBeNull();
        expect(execute.mock.calls.filter(([id]) => id === 'crews.create')).toEqual([]);
        expect(save).not.toHaveBeenCalled();
    });

    it.each([teamData, sharedPersonalData])('says nothing of a Crew shared with the project’s Team audience (%o)', async projectData => {
        const accountScope = await signedInHomeWithWebCrew([team.teamId]);
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} data={projectData} scope="project" editable
            accountScope={accountScope} defaults={{ subagentsCrewId: 'crew-web' }} save={async () => {}} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Web crew'));
        expect(screen.findByTestId('project-session-defaults.subagents.notFromTeam')).toBeNull();
        expect(screen.findByTestId('project-session-defaults.subagents.sharedAudience')).toBeNull();
    });

    it('offers an editor the way in when no Crew is attached', async () => {
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="project" editable
            accountScope={{ serverId: 'home', accountId: 'me' }} defaults={{}} save={async () => {}} saveCrewAttachment={async () => {}} />);

        expect(screen.findByTestId('project-session-defaults.crews.empty')).not.toBeNull();
        expect(screen.findByTestId('project-session-defaults.crews.attach')).not.toBeNull();
    });
});

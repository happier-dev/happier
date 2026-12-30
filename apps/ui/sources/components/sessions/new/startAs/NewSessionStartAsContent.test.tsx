import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { listWaysOfWorking } from '@/components/sessions/new/starters/composerStarters';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { applyProjectAccountRowsFixture, renderHook, renderScreen } from '@/dev/testkit';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { NewSessionStartAsContent } from './NewSessionStartAsContent';
import { StartAsPicker } from './StartAsPicker';
import { useNewSessionCrewStatusBadge } from './useNewSessionCrewStatusBadge';

afterEach(standardCleanup);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Popover positioning is a window/DOM boundary; its content renders inline.
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
installDisconnectedServerSocketBoundary();

const lead = { rowId: 'lead', as: 'session', label: 'Orchestrator', job: 'Lead the work' } as const;
const crewOf = (name: string): CrewArtifactV1 => ({ name, lead, members: [
    { rowId: 'plan', as: 'session', label: 'Planner', job: 'Plan' },
    { rowId: 'build', as: 'session', label: 'Builder', job: 'Build' },
    { rowId: 'under', as: 'session', label: 'Helper', job: 'Help', parentRowId: 'build' },
    { rowId: 'look', as: 'subagent', label: 'Scout', job: 'Look' },
    { rowId: 'read', as: 'subagent', label: 'Reader', job: 'Read' },
] });

async function home(crews: Readonly<Record<string, string>>) {
    const account = await createSecretSettingsTestHarness();
    onTestFinished(() => account.dispose());
    for (const [id, name] of Object.entries(crews)) {
        const crew = crewOf(name);
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: name,
            sourceServerId: account.scope.serverId, ownerAccountId: account.scope.accountId, access: 'owner', isDecrypted: true,
            rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 0, updatedAt: 0 }, account.scope.accountId));
    }
    return account.scope.serverId;
}

const profilesListProps = { customProfiles: [], favoriteProfileIds: [], onFavoriteProfileIdsChange: () => {},
    selectedProfileId: null, machineId: null };
const crewSelection = { value: null, onChange: () => {}, keepRunningAsBot: false, onKeepRunningAsBotChange: () => {},
    selectedCrew: null, selectedCrewMark: null, selectedCrewFailed: false, retrySelectedCrew: () => {}, project: null };

function crewSession(crewId: string, createdAt: number, extra: Readonly<{ roles?: object; accessLevel?: 'view' }> = {}) {
    return { createdAt, metadataLayoutVersion: 0, ...(extra.accessLevel ? { accessLevel: extra.accessLevel } : {}),
        metadata: { work: { sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: '',
            crew: { source: { kind: 'crew', crewId, crewName: crewId, revision: { headerVersion: 1, bodyVersion: 1 } }, rows: [] }, ...extra.roles } } } };
}

describe('Start as in a new Session', () => {
    it('brings back the Crew your newest Session started as, under Recent', async () => {
        const serverId = await home({ web: 'Web crew', docs: 'Docs crew', ops: 'Ops crew' });
        const initial = storage.getState().sessions;
        onTestFinished(() => { storage.setState({ sessions: initial }); });
        storage.setState({ sessions: {
            old: crewSession('docs', 1),
            newest: crewSession('web', 5),
            // An agent the lead started, and a Session somebody shared with you, are not Crews you started.
            started: crewSession('ops', 9, { roles: { startedCrewRow: { rowId: 'plan', title: 'Planner', job: 'Plan' } } }),
            theirs: crewSession('ops', 8, { accessLevel: 'view' }),
        } as unknown as ReturnType<typeof storage.getState>['sessions'] });
        const screen = await renderScreen(<NewSessionStartAsContent maxHeight={640} requestClose={() => {}} serverId={serverId}
            profilesListProps={profilesListProps} crewSelection={crewSelection} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Docs crew'));
        expect(screen.findByType(StartAsPicker).props.recent).toContainEqual({ kind: 'crew', id: 'web' });
        const text = screen.getTextContent();
        expect(text.indexOf('Web crew')).toBeLessThan(text.indexOf(t('newSession.startAs.presetsTitle')));
        expect(text.indexOf('Docs crew')).toBeGreaterThan(text.indexOf(t('newSession.startAs.crewsTitle')));
        await screen.unmount();
    });

    it('says who is in a Crew without a description, and whom you talk to', async () => {
        const serverId = await home({ web: 'Web crew' });
        const screen = await renderScreen(<NewSessionStartAsContent maxHeight={640} presentation="sheet" requestClose={() => {}} serverId={serverId}
            profilesListProps={profilesListProps} crewSelection={crewSelection} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('newSession.crewStart.leadWith',
            { lead: 'Orchestrator', names: joinList(['Planner', 'Builder', 'Helper', 'Scout', 'Reader']) })));
        await screen.pressByTestIdAsync('start-as-row:crew:web:details');
        expect(screen.getTextContent(screen.findByTestId('start-as-details:crew:web')!))
            .toContain(t('newSession.crewStart.talkToLead', { lead: 'Orchestrator' }));
        await screen.unmount();
    });

    it('shows a way of working\u2019s request, result and needs, and puts only the request into the message', async () => {
        const serverId = await home({});
        const [build, , healthy] = listWaysOfWorking();
        const onUseRequest = vi.fn();
        const onChange = vi.fn();
        const requestClose = vi.fn();
        const props = { maxHeight: 640, presentation: 'sheet' as const, requestClose, serverId, profilesListProps, crewSelection: { ...crewSelection, onChange } };
        const screen = await renderScreen(<NewSessionStartAsContent {...props} onUseRequest={onUseRequest} />);
        await screen.pressByTestIdAsync('start-as-row:way:keepHealthy:details');
        expect(screen.getTextContent()).toContain(healthy!.request);
        expect(screen.getTextContent()).toContain(healthy!.result);
        expect(screen.getTextContent()).toContain('GitHub');
        await screen.pressByTestIdAsync('start-as-details.use');
        expect(onUseRequest).toHaveBeenCalledExactlyOnceWith(healthy!.request);
        expect(requestClose).toHaveBeenCalled();
        expect(onChange).not.toHaveBeenCalled();
        await screen.unmount();

        const again = await renderScreen(<NewSessionStartAsContent {...props} onUseRequest={onUseRequest} />);
        await again.pressByTestIdAsync('start-as-row:way:buildFeature');
        expect(onUseRequest).toHaveBeenLastCalledWith(build!.request);
        await again.unmount();

        // Where there is no message to fill, no way is offered.
        const elsewhere = await renderScreen(<NewSessionStartAsContent {...props} />);
        expect(elsewhere.findByTestId('start-as-row:way:buildFeature')).toBeNull();
        await elsewhere.unmount();
    });

    it('says which folder, by its Project\u2019s name, and which permission a choice that sets none starts with', async () => {
        const serverId = await home({});
        const folder = { path: '/home/dev/code/work', homeDir: '/home/dev', machineId: 'laptop-1' };
        const screen = await renderScreen(<NewSessionStartAsContent maxHeight={640} presentation="sheet" requestClose={() => {}} serverId={serverId}
            profilesListProps={profilesListProps} machineName="laptop"
            folder={folder} permissionLabel="Full access" />);
        await screen.pressByTestIdAsync('start-as-row:preset:builtin:code:details');
        const facts = screen.findByTestId('start-as-details.composer');
        expect(facts ? screen.getTextContent(facts) : '').toMatch(/laptop[\s\S]*Folder\s*work[\s\S]*Full access/);
        // The path is the name's help text, for a pointer, a keyboard, a long press and a screen reader.
        expect(screen.findAllByProps({ accessibilityLabel: 'work, ~/code/work' })).not.toHaveLength(0);
        const project = WorkspaceRefV1Schema.parse({ id: 'web', serverId, machineId: 'laptop-1', rootPath: '/home/dev/code/work', label: 'Web shop', createdAtMs: 1, lastOpenedAtMs: 1 });
        await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [project] }));
        expect(screen.getTextContent(screen.findByTestId('start-as-details.composer')!)).toMatch(/Folder\s*Web shop/);
        await screen.unmount();
    });

    it('opens the page of one of Happier\u2019s own Presets from its details, where its variables are read', async () => {
        const serverId = await home({});
        const onEditProfile = vi.fn();
        const screen = await renderScreen(<NewSessionStartAsContent maxHeight={640} presentation="sheet" requestClose={() => {}} serverId={serverId}
            profilesListProps={{ ...profilesListProps, favoriteProfileIds: ['azure-openai'], onEditProfile }} />);
        await screen.pressByTestIdAsync('start-as-row:preset:azure-openai:details');
        await screen.pressByTestIdAsync('start-as-details.edit');
        expect(onEditProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'azure-openai' }));
        await screen.unmount();
    });
});

describe('the Crew on the composer status line', () => {
    it('says who the lead starts, and opens its agents and the Crew itself', async () => {
        const serverId = await home({});
        const hook = await renderHook(() => useNewSessionCrewStatusBadge({ crew: crewOf('Web crew'), crewId: 'web', serverId,
            accountLifetime: undefined, keepRunningAsBot: true }));
        const badge = hook.getCurrent()!;
        // Helper is started by Builder, not by the lead.
        expect(badge.label).toBe(['Web crew', t('newSession.crewStart.leadStarts', { lead: 'Orchestrator', names: 'Planner, Builder' }),
            t('crews.subagentCount', { count: 2 }), t('newSession.crewStart.keepRunningAsBot')].join(' \u00b7 '));
        const close = vi.fn();
        const popover = await renderScreen(<>{badge.renderPopover!({ open: true, anchorRef: React.createRef(), onRequestClose: close })}</>);
        for (const name of ['Orchestrator', 'Planner', 'Helper', 'Scout']) expect(popover.getTextContent()).toContain(name);
        await popover.pressByTestIdAsync('new-session-crew-open');
        expect(close).toHaveBeenCalledOnce();
        await popover.unmount();
        await hook.unmount();
    });
});

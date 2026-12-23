import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { buildCrewArtifactHeaderV1 } from '@happier-dev/protocol/sessions';
import { ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';

import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';

import { ProjectSessionDefaultsView } from './ProjectSessionDefaultsBody';

afterEach(standardCleanup);

// The Action transport is the boundary the Crew list read crosses; the section, Crew Actions and collection stay real.
const execute = vi.fn(async (id: string, _input?: unknown) => id === 'crews.list'
    ? { ok: true as const, result: { items: [{ crewId: 'web', name: 'Web subagents', description: 'Orchestrator',
        startable: true, marks: [], access: 'owner' }] } }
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
async function signedInHomeWithWebCrew() {
    const account = await createSecretSettingsTestHarness();
    onTestFinished(() => account.dispose());
    const crew = { name: 'Web crew', members: [] };
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'crew-web', title: crew.name,
        sourceServerId: account.scope.serverId, ownerAccountId: account.scope.accountId, access: 'owner', isDecrypted: true,
        rawHeader: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1,
        createdAt: 0, updatedAt: 0 }, account.scope.accountId));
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

    it('offers an editor the way in when no Crew is attached', async () => {
        const screen = await renderScreen(<ProjectSessionDefaultsView {...view} scope="project" editable
            accountScope={{ serverId: 'home', accountId: 'me' }} defaults={{}} save={async () => {}} saveCrewAttachment={async () => {}} />);

        expect(screen.findByTestId('project-session-defaults.crews.empty')).not.toBeNull();
        expect(screen.findByTestId('project-session-defaults.crews.attach')).not.toBeNull();
    });
});

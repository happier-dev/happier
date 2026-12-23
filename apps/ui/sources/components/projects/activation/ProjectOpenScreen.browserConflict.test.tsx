import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { canonicalSessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { installFileFindAccountBoundaryMocks } from '@/components/appShell/panes/fileFindSeedTestHelpers';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

installFileFindAccountBoundaryMocks('home', 'account');
installUiListsCommonModuleMocks({ text: () => vi.importActual('@/text') });
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({}).module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The Home's Action HTTP is the process boundary: the Machine opens the Project when the test lets it.
const machineOpen = vi.hoisted(() => ({ run: async (): Promise<unknown> => { throw new Error('No Open expected'); } }));
vi.mock('@/sync/api/externalActionAccountTransport', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/externalActionAccountTransport')>(),
    executeOriginalAccountMachineAction: async () => ({ ok: true, result: await machineOpen.run() }),
}));

const records = await import('@/sync/domains/state/browserRecordStorage');
const { openOtherDraftTab, plainSessionDraftCipher } = await import('@/sync/ops/sessionDrafts/sessionDraftOtherTab.testkit');
const { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { storage } = await import('@/sync/domains/state/storage');
const { seedAndOpenProjectDraft, consumeFreshlySeededProjectOpenDraft } = await import('./projectOpenDraftSeed');
const { ProjectOpenScreen } = await import('./ProjectOpenScreen');

const draftId = '00000000-0000-4000-8000-000000000091';
const rootPath = '/Users/tester/fixture';

async function signIn() {
    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    onTestFinished(() => home.reset());
    const serverId = await home.addHome({ name: 'Project Open', serverUrl: 'https://home.test',
        serverIdentityId: 'srv_project_open_conflict', accountId: 'account', currentAccount: true });
    installFileFindAccountBoundaryMocks(serverId, 'account');
    const scope = { serverId, accountId: 'account' };
    const rows = new Map<string, SessionDraftRecordV2>();
    drafts.configureSessionDraftRepository({ scope, syncEnabled: true, cipher: plainSessionDraftCipher, transport: {
        read: async address => {
            const record = rows.get(canonicalSessionDraftAddressV2(address));
            return record ? { status: 'present', record } : { status: 'absent' };
        },
        list: async () => ({ items: [...rows.values()] }),
        mutate: async request => {
            const key = canonicalSessionDraftAddressV2(request.address);
            const record = { address: request.address, revision: (rows.get(key)?.revision ?? -1) + 1, content: request.content, createdAt: 1, updatedAt: 2 };
            rows.set(key, record);
            return { status: 'updated', record };
        },
    } });
    const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
    publishMachineActivityForTest([machine]);
    storage.setState({ profileScope: scope, machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
        workspaceRefs: [], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    await prepareSessionDraftPersistenceStorage();
    drafts.writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'Session before' } });
    await drafts.flushSessionDraftLocally({ scope });
    /** Another tab stored a newer draft of an unrelated Session; this tab then edited its older copy. */
    const conflictOnSession = async () => {
        const otherTab = await openOtherDraftTab();
        otherTab.writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'Newer text of the other tab' } });
        await otherTab.flushSessionDraftLocally({ scope });
        drafts.writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'My unsaved text' } });
    };
    const sessionText = () => drafts.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })?.composer.text.value;
    return { scope, conflictOnSession, sessionText };
}

const selection = (serverId: string) => ({ serverId, machineId: 'machine', source: { kind: 'folder' as const, path: rootPath },
    materialization: { kind: 'attach' as const } });

afterEach(async () => {
    standardCleanup();
    await discardSessionDraftPersistenceWrites();
    drafts.resetSessionDraftRepositoryForTests();
    await records.clearBrowserRecords();
});

describe('Opening a Project while another tab changed a Session draft', () => {
    it('goes to the chooser with the choices made', async () => {
        const { scope, conflictOnSession, sessionText } = await signIn();
        await conflictOnSession();
        const navigate = vi.fn();
        await expect(seedAndOpenProjectDraft({ selection: selection(scope.serverId), lifetime: captureActiveServerAccountScopeLifetime()!,
            randomUUID: () => draftId, navigate })).resolves.toBe(true);
        expect(navigate).toHaveBeenCalledOnce();
        consumeFreshlySeededProjectOpenDraft(scope, draftId);
        expect((await openOtherDraftTab()).getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId })?.document)
            .toMatchObject({ selection: { value: { source: { path: rootPath } } } });
        expect(sessionText()).toBe('My unsaved text');
    });

    it('shows the chooser again when it is reopened', async () => {
        const { scope, conflictOnSession } = await signIn();
        drafts.writeProjectOpenDraft({ scope, draftId, patch: { selection: selection(scope.serverId) } });
        await drafts.flushSessionDraftLocally({ scope });
        await conflictOnSession();
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: scope.serverId }} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit') ?? screen.findByTestId('projects.open.draftUnavailable')).toBeTruthy());
        expect(Boolean(screen.findByTestId('projects.open.draftUnavailable'))).toBe(false);
    });

    it('reports the opened Project instead of an unknown outcome when the conflict appears while the Machine opens it', async () => {
        const { scope, conflictOnSession, sessionText } = await signIn();
        drafts.writeProjectOpenDraft({ scope, draftId, patch: { selection: selection(scope.serverId) } });
        await drafts.flushSessionDraftLocally({ scope });
        const opened = { kind: 'opened', setup: 'notRequired', directory: rootPath,
            workspace: { serverId: scope.serverId, machineId: 'machine', workspaceId: 'fixture-ref', rootPath },
            facts: { projectKey: 'fixture-ref' } };
        machineOpen.run = async () => { await conflictOnSession(); return opened; };
        const selected = vi.fn();
        const screen = await renderScreen(<ProjectOpenScreen routeParams={{ draftId, serverId: scope.serverId }} onSelected={selected} />);
        await vi.waitFor(() => expect(screen.findByTestId('projects.open.submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('projects.open.submit');
        await vi.waitFor(() => expect(selected.mock.calls.length > 0 || screen.findByTestId('projects.open.unknown')).toBeTruthy());
        expect(Boolean(screen.findByTestId('projects.open.unknown'))).toBe(false);
        expect(selected).toHaveBeenCalledWith(opened);
        expect(sessionText()).toBe('My unsaved text');
    });
});

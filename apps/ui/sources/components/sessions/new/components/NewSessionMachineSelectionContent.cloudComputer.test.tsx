import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { ManagedMachinePresetContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetCreateInputV1Schema, type ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});
const routerPush = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({ router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module,
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module });
// The testkit loads the App's texts, so it comes after the choice above.
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('./machineSelection/ManagedMachineSelectionOffers');
const { NewSessionMachineSelectionContent } = await import('./NewSessionMachineSelectionContent');
beforeEach(async () => { routerPush.mockClear(); await harness.reset(); resetScopedHomeActionExecutorsForTests(); });
afterEach(async () => { standardCleanup(); await harness.reset(); });

it('shows the Project’s payer first, lets the user choose another, and reuses the exact payer’s preset', async () => {
    const serverId = await harness.addHome({ name: 'Studio', serverUrl: 'https://studio.example', serverIdentityId: 'srv_studio', accountId: 'owner', currentAccount: true });
    const saved: ManagedMachinePresetV1[] = [];
    const created: { id: string; funding: unknown }[] = [];
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { body: { sizes: ['small', 'standard'], sources: [
        { includedMillicredits: 30_000, availableMillicredits: 30_000 },
        { team: { id: 'team-b', name: 'Foundry' }, includedMillicredits: 30_000, availableMillicredits: 8_000 },
        { team: { id: 'team-a', name: 'Atelier' }, includedMillicredits: 60_000, availableMillicredits: 12_000 },
    ] } });
    harness.answer(serverId, '/v1/machines/presets/list', { select: () => ({ body: { kind: 'listed', presets: saved } }) });
    harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
    harness.answer(serverId, '/v1/machines/presets/create', { select: input => {
        const request = ManagedMachinePresetCreateInputV1Schema.parse(input);
        if (request.content?.t !== 'plain') throw new Error('A plain Account sends its preset in the open');
        const { name, funding } = ManagedMachinePresetContentV1Schema.parse(request.content.v);
        created.push({ id: request.id, funding });
        const preset = createPlainManagedMachinePresetFixture({ id: request.id, homeId: 'srv_studio', revision: 1, name,
            owner: { kind: 'account', accountId: 'owner' }, funding });
        saved.push(preset);
        return { body: { kind: 'saved', preset } };
    } });
    harness.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: false, source: { id: 'source-app', revision: 1,
        name: 'App', owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'owner' } } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([], true, { sourceServerId: serverId, sourceAccountId: 'owner' });
    storage.getState().markMachineListSettled(serverId);
    const { ModalProvider } = await import('@/modal');
    const { invalidateMachinePresets } = await import('@/sync/engine/machines/machinePresetsResource');

    const pick = async (row: string, projectRow: string) => {
        const before = created.length;
        const use = vi.fn();
        const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
            selectedServerId={serverId} project={{ selection: { sourceRef: { serverId, sourceId: 'source-app' } } }} recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()}
            onSelectScopedMachine={vi.fn()} onSelectManagedMachine={use} testIdPrefix="pick" showSearch={false} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`pick-managed-machine:srv_studio:${row}`)).not.toBeNull());
        const project = screen.findByTestId(`pick-managed-machine:srv_studio:${projectRow}`);
        const personal = screen.findByTestId('pick-managed-machine:srv_studio:cloud:own');
        const other = screen.findByTestId('pick-managed-machine:srv_studio:cloud:team-b');
        expect(project && screen.getTextContent(project)).toContain('Atelier');
        expect(personal && screen.getTextContent(personal)).toContain('30\u00a0h');
        expect(other && screen.getTextContent(other)).toContain('Foundry');
        const text = screen.getTextContent();
        expect(text.indexOf('Atelier'), text).toBeLessThan(text.indexOf('30\u00a0h'));
        expect(text.indexOf('30\u00a0h'), text).toBeLessThan(text.indexOf('Foundry'));
        expect(use).not.toHaveBeenCalled();
        expect(created).toHaveLength(before);
        await act(async () => screen.pressByTestId(`pick-managed-machine:srv_studio:${row}`));
        await waitForHomeGovernance(() => expect(use).toHaveBeenCalledTimes(1));
        await screen.unmount();
        return use.mock.calls[0]?.[0];
    };

    const first = await pick('cloud:team-a', 'cloud:team-a');
    expect(created).toHaveLength(1);
    expect(created[0]?.funding).toEqual({ kind: 'home', size: 'small', teamId: 'team-a' });
    expect(first).toMatchObject({ deferredAuthorPreset: true, selection: { kind: 'preset', homeId: 'srv_studio', id: created[0]?.id, revision: 1 } });
    // Nothing was reviewed or started: the Session's own creation does that.
    expect(first).not.toHaveProperty('receipt');

    invalidateMachinePresets(serverId);
    const projectPreset = `preset:${created[0]?.id}:1`;
    const second = await pick(projectPreset, projectPreset);
    expect(created).toHaveLength(1);
    expect(second.selection.id).toBe(first.selection.id);

    const other = await pick('cloud:team-b', projectPreset);
    expect(created).toHaveLength(2);
    expect(created[1]?.funding).toEqual({ kind: 'home', size: 'small', teamId: 'team-b' });
    expect(other.selection.id).toBe(created[1]?.id);
});

it('says why the first cloud computer was refused, and takes the next choice', async () => {
    const serverId = await harness.addHome({ name: 'Foyer', serverUrl: 'https://foyer.example', serverIdentityId: 'srv_foyer', accountId: 'guest', currentAccount: true });
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { body: { sizes: ['small'], sources: [
        { includedMillicredits: 30_000, availableMillicredits: 30_000 },
        { team: { id: 'team-a', name: 'Atelier' }, includedMillicredits: 60_000, availableMillicredits: 12_000 },
    ] } });
    harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
    const asked: unknown[] = [];
    harness.answer(serverId, '/v1/machines/presets/create', { select: input => {
        const request = ManagedMachinePresetCreateInputV1Schema.parse(input);
        if (request.content?.t !== 'plain') throw new Error('A plain Account sends its preset in the open');
        const { name, funding } = ManagedMachinePresetContentV1Schema.parse(request.content.v);
        asked.push(funding);
        return { body: funding?.kind === 'home' && funding.teamId === undefined ? { kind: 'refused', code: 'home_compute_policy_excluded' }
            : { kind: 'saved', preset: createPlainManagedMachinePresetFixture({ id: request.id, homeId: 'srv_foyer', revision: 1, name,
                owner: { kind: 'account', accountId: 'guest' }, funding }) } };
    } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([], true, { sourceServerId: serverId, sourceAccountId: 'guest' });
    storage.getState().markMachineListSettled(serverId);
    const { Modal, ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const said = () => JSON.stringify([...vi.mocked(Modal.alert).mock.calls, ...vi.mocked(Modal.alertAsync).mock.calls]);
    vi.mocked(Modal.alert).mockClear();
    vi.mocked(Modal.alertAsync).mockClear();
    const use = vi.fn();
    const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
        selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()}
        onSelectScopedMachine={vi.fn()} onSelectManagedMachine={use} testIdPrefix="pick" showSearch={false} /></ModalProvider>);
    const row = (source: string) => `pick-managed-machine:srv_foyer:cloud:${source}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(row('own'))).not.toBeNull());

    await act(async () => screen.pressByTestId(row('own')));
    await waitForHomeGovernance(() => expect(said()).toContain(t('session.startFailure.cause.home_compute_policy_excluded')));
    expect(said()).not.toContain(t('cloudComputers.makeFailed'));
    expect(use).not.toHaveBeenCalled();
    // Asked once: nothing is tried again behind the person's back.
    expect(asked).toHaveLength(1);

    await act(async () => screen.pressByTestId(row('team-a')));
    await waitForHomeGovernance(() => expect(use).toHaveBeenCalledTimes(1));
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ kind: 'home', teamId: 'team-a' });
    await screen.unmount();
});

it('holds the place of the first read, offers Retry when it fails, and shows the last answer at once the next time', async () => {
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const serverId = await harness.addHome({ name: 'Library', serverUrl: 'https://library.example', serverIdentityId: 'srv_library', accountId: 'reader', currentAccount: true });
    harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([], true, { sourceServerId: serverId, sourceAccountId: 'reader' });
    storage.getState().markMachineListSettled(serverId);
    const { ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const open = () => renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
        selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()}
        onSelectScopedMachine={vi.fn()} onSelectManagedMachine={vi.fn()} testIdPrefix="pick" showSearch={false} /></ModalProvider>);
    const row = (screen: Awaited<ReturnType<typeof open>>, id: string) => screen.findByTestId(`pick-managed-machine:srv_library:cloud${id}`);
    const offer = { sizes: ['small'], sources: [{ includedMillicredits: 30_000, availableMillicredits: 30_000 }] };

    const first = createDeferred<void>();
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { status: 500, body: {}, respondAfter: first.promise });
    const screen = await open();
    await waitForHomeGovernance(() => expect(row(screen, ':pending')).not.toBeNull());
    first.resolve();
    await waitForHomeGovernance(() => expect(row(screen, ':failed')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('cloudComputers.loadFailed'));
    expect(row(screen, ':pending')).toBeNull();
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { body: offer });
    await act(async () => screen.pressByTestId('pick-managed-machine:srv_library:cloud:failed'));
    await waitForHomeGovernance(() => expect(row(screen, ':own')).not.toBeNull());
    await screen.unmount();

    const second = createDeferred<void>();
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { body: { ...offer, sources: [{ includedMillicredits: 30_000, availableMillicredits: 12_000 }] },
        respondAfter: second.promise });
    const again = await open();
    await waitForHomeGovernance(() => expect(row(again, ':own')).not.toBeNull());
    expect(again.getTextContent()).toContain(t('cloudComputers.hoursLeft', { hours: '30' }));
    second.resolve();
    await waitForHomeGovernance(() => expect(again.getTextContent()).toContain(t('cloudComputers.hoursLeft', { hours: '12' })));
    await again.unmount();
});

it('shows which Sessions run on each computer before one is stopped, and opens the chosen one', async () => {
    const serverId = await harness.addHome({ name: 'Works', serverUrl: 'https://works.example', serverIdentityId: 'srv_works', accountId: 'maker', currentAccount: true });
    const { answerHomeProvidedComputer } = await import('@/dev/testkit/fixtures/homeProvidedComputerFixture');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const computer = (id: string, enrolledMachineId?: string) => answerHomeProvidedComputer({ id, homeId: 'srv_works', custodianAccountId: 'maker', enrollmentAccountId: 'maker', enrolledMachineId });
    harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    harness.answer(serverId, `GET ${CLOUD_COMPUTER_OFFER_PATH_V1}`, { body: { sizes: ['small'], sources: [{ includedMillicredits: 5_000, availableMillicredits: 0 }] } });
    harness.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [computer('busy', 'guest-busy'), computer('idle', 'guest-idle'), computer('joining')] } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([['guest-busy', 'billing-api'], ['guest-idle', 'docs-site']].map(([id, name]) => createMachineFixture({ id,
        metadata: createMachineMetadataFixture({ host: id, displayName: name }) })), true, { sourceServerId: serverId });
    storage.getState().markMachineListSettled(serverId);
    storage.getState().applyServerScopedSessionListRows(serverId, ['Invoice export', 'Refund webhook', 'Tax rates', 'Dunning emails', 'Ledger cleanup'].map((name, index) =>
        buildSessionListRenderableFromSession(createSessionFixture({ id: `session-${name}`, serverId, active: true, updatedAt: 100 - index,
            metadata: { ...createSessionFixture().metadata!, machineId: 'guest-busy', name, summary: { text: name, updatedAt: 1 } } }))), { source: 'ordinary', mode: 'append' });
    const { ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const screen = await renderScreen(<ModalProvider><NewSessionMachineSelectionContent groups={[]} selectedMachine={null}
        selectedServerId={serverId} recentMachines={[]} favoriteMachines={[]} onSelectMachine={vi.fn()}
        onSelectScopedMachine={vi.fn()} onSelectManagedMachine={vi.fn()} testIdPrefix="pick" showSearch={false} /></ModalProvider>);
    const stop = 'pick-managed-machine:srv_works:cloud:own:stop';
    await waitForHomeGovernance(() => expect(screen.findByTestId(stop)).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('cloudComputers.stopRunning'));
    await act(async () => screen.pressByTestId(stop));
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${stop}:busy`)).not.toBeNull());
    const row = (id: string) => screen.findByTestId(`${stop}:${id}`)!;

    const busy = screen.getTextContent(row('busy'));
    for (const text of ['billing-api', 'Invoice export', 'Refund webhook', 'Tax rates', t('tools.common.more', { count: 2 })]) expect(busy).toContain(text);
    expect(busy).not.toContain('Dunning emails');
    // A screen reader hears the same before it chooses.
    expect(row('busy').props.accessibilityLabel).toContain('billing-api');
    expect(row('busy').props.accessibilityLabel).toContain('Refund webhook');
    expect(screen.getTextContent(row('idle'))).toContain('docs-site');
    expect(screen.getTextContent(row('idle'))).toContain(t('cloudComputers.noRunningSessions'));
    expect(screen.getTextContent(row('joining'))).toContain(t('cloudComputers.runningSessionsUnknown'));
    expect(row('joining').props.accessibilityLabel).toContain(t('cloudComputers.runningSessionsUnknown'));

    await act(async () => screen.pressByTestId(`${stop}:busy`));
    expect(routerPush).toHaveBeenCalledExactlyOnceWith(`/settings/machines/managed/busy?serverId=${encodeURIComponent(serverId)}`);
    await screen.unmount();
});

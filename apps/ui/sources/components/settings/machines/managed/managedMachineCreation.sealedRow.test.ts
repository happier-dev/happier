import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectManagedMachinePresetForRecipientV1, replaceManagedMachinePresetLaunchNameV1, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { createManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { storage } from '@/sync/domains/state/storage';
import type { ManagedMachineCreationProgress } from './managedMachineCreation';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks();
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { runManagedMachineCreation, settleEarlierManagedCreation } = await import('./managedMachineCreation');

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Guest', choices: {} };
const controller = { machineId: 'controller', installationId: 'installation' };

it.each([
    { recipient: 'this Account', expected: 'installation' },
    // What it holds stays unknown, so it is a computer that goes on, never none.
    { recipient: 'nobody here', expected: 'continues' },
] as const)('reads what the earlier computer is from a row sealed to $recipient: $expected', async ({ recipient, expected }) => {
    const homeId = `srv_sealed_row_${expected}`;
    const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(59), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Sealed rows', serverUrl: `https://sealed-row-${expected}.test`,
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true, credentials });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const dataKey = new Uint8Array(32).fill(8);
    const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: 'owner', encryption, preset: {
        presetId: 'preset', content: { v: 1, name: 'Private name', launch },
        recipientCensus: [createManagedPresetRecipientCensusFixture({ accountId: 'owner', contentPublicKey: encryption.contentDataKey, currentness })],
        randomBytes: length => new Uint8Array(length).fill(7), copyDataKey: dataKey } });
    const content = replaceManagedMachinePresetLaunchNameV1({ presetId: 'preset', mode: 'e2ee', content: sealed.content, dataKey, launchName: launch.name,
        nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { nativeId: 'made' } } },
        randomBytes: length => new Uint8Array(length).fill(11) });
    homes.answer(serverId, '/v1/machines/managed/actions/get', { body: {
        machine: { id: 'half-installed', homeId, custodianAccountId: 'owner', preset: { id: 'preset', revision: 1, contentEncryptionMode: 'e2ee' }, controller,
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        presetContent: { ...projectManagedMachinePresetForRecipientV1({ content, recipients: sealed.recipients, recipientAccountId: 'owner' }),
            ...(recipient === 'this Account' ? {} : { recipientEnvelope: null }) },
    } });

    await expect(settleEarlierManagedCreation(createFrontDoorActionExecute(),
        { requestId: 'earlier-send', selection: { homeId } },
        { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'owner' }))
        .resolves.toEqual({ kind: expected, managedId: 'half-installed' });
});

const funding = { kind: 'home', size: 'small' } as const;
const setup = { scripts: [{ body: 'echo elected-setup' }] };
type ForegroundContent = Omit<ManagedMachinePresetContentV1, 'v' | 'name' | 'funding'>;

/** A Start on the Home's computer from this Account's saved Preset. `row` is what the Home answers after the rental. */
async function startForeground(name: string, row: Readonly<{ content?: ForegroundContent; presetId?: string; byAccount?: false; sameContent?: false; made?: true }> = {},
    machineChange: Readonly<Record<string, unknown>> = {}, setupRecovery?: 'retry', active = true) {
    const homeId = `srv_sealed_foreground_${name}`;
    const accountId = 'foreground-owner';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(62), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Encrypted computer',
        serverUrl: `https://sealed-foreground-${name}.test`, serverIdentityId: homeId, accountId, currentAccount: true, credentials, active });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const selection = { kind: 'preset', homeId, id: 'foreground-preset', revision: 3 } as const;
    const seal = async (presetId: string, content: ForegroundContent, provesAccount: boolean) => await sealManagedPresetForFixtureAccount({
        homeId, accountId, encryption, ...(provesAccount ? { provesAccount } : {}), preset: {
            presetId, content: { v: 1, name: 'Private setup', funding, ...content },
            recipientCensus: [createManagedPresetRecipientCensusFixture({ accountId, contentPublicKey: encryption.contentDataKey, currentness })],
            randomBytes: length => crypto.getRandomValues(new Uint8Array(length)), copyDataKey: new Uint8Array(32).fill(8),
        } });
    const presetId = row.presetId ?? selection.id;
    const returned = await seal(presetId, row.content ?? { setup }, row.byAccount !== false);
    const picked = row.sameContent === false ? await seal(selection.id, { setup }, true) : returned;
    const rowContent = row.made ? replaceManagedMachinePresetLaunchNameV1({ presetId, mode: 'e2ee', content: returned.content,
        dataKey: new Uint8Array(32).fill(8), launchName: launch.name, randomBytes: length => new Uint8Array(length).fill(11),
        nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { nativeId: 'made' } } } }) : returned.content;
    const presetContent = projectManagedMachinePresetForRecipientV1({ content: rowContent, recipients: returned.recipients,
        recipientAccountId: accountId });
    let machine: Record<string, unknown> & { id: string; enrolledMachineId: string } = { id: 'foreground-managed', homeId, custodianAccountId: accountId,
        preset: { id: presetId, revision: 3, setupRevision: 0, contentEncryptionMode: 'e2ee' }, allocation: 'bound', creationState: 'active',
        desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        homeCreation: { pending: true }, homeStop: true, enrolledMachineId: `guest-${name}`, ...machineChange };
    homes.answer(serverId, '/v1/machines/managed/actions/get', { select: () => ({ body: { machine, presetContent } }) });
    homes.answer(serverId, '/v1/machines/managed/actions/birth.get', { body: { source: null } });
    homes.answer(serverId, '/v1/machines/managed/actions/references.get', { body: {
        homeId, machineId: machine.enrolledMachineId, coverage: 'complete', references: [], unavailable: [] } });
    homes.answer(serverId, '/v1/machines/managed/controller/admit-control', { select: () => {
        machine = { ...machine, creationState: 'canceled', desired: 'delete', homeCreation: {}, allocation: 'confirmed-absent' };
        return { body: { machine, presetContent: { content: returned.content, recipients: [] }, replayed: false } };
    } });
    const cancel = new AbortController();
    const progress: ManagedMachineCreationProgress[] = [];
    const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true, selection,
        presetContentOverride: { content: picked.content },
        presetOrigin: { homeId, id: selection.id, revision: 3, homeCreates: true, homeFunding: funding } });
    const result = runManagedMachineCreation({ draft, acquisition: { requestId: 'foreground-start', selection, managedId: machine.id },
        ...(setupRecovery ? { setupRecovery } : {}), scope: { serverId, accountId }, signal: cancel.signal, isCurrent: () => true,
        reviewDelete: async () => { throw new Error('Unexpected delete question'); }, onAcquisitionChange: () => {},
        onProgress: value => progress.push(value), onApprovalPending: () => { throw new Error('Unexpected approval'); } });
    const goesOnline = (id: string) => storage.getState().applyMachines(
        [createMachineFixture({ id, activeAt: Date.now(), daemonStateVersion: 3 })], true, { sourceServerId: serverId });
    return { result, cancel, progress, machine, homeId, selection, goesOnline, encryption, scope: { serverId, accountId } };
}

it('hands the retained encrypted Start back with its admitted Setup when this guest daemon comes online', async () => {
    const { result, cancel, progress, machine, homeId, selection, goesOnline } = await startForeground('start');
    const complete = vi.fn();
    void result.then(complete, complete);
    try {
        await vi.waitFor(() => expect(progress.at(-1), JSON.stringify({ progress, requests: homes.requests.map(request => request.path) }))
            .toMatchObject({ kind: 'enrollment_pending', joined: true }));
        goesOnline('wrong-machine');
        expect(complete).not.toHaveBeenCalled();
        goesOnline(machine.enrolledMachineId);
        await vi.waitFor(() => expect(complete).toHaveBeenCalled());
        await expect(result).resolves.toMatchObject({ kind: 'enrolled', machine: { id: machine.id, enrolledMachineId: machine.enrolledMachineId },
            foregroundCreationSetup: { homeId, managedId: machine.id, creationSetup: { preset: { id: selection.id, revision: 3, setupRevision: 0 }, setup } } });
        expect(homes.requestsFor('/v1/machines/managed/controller/admit')).toHaveLength(0);
        expect(homes.requestsFor('/v1/machines/managed/controller/admit-control')).toHaveLength(0);
    } finally { cancel.abort(); await result.catch(() => {}); }
});

it.each([
    { state: 'nobody named it', name: 'unnamed', displayName: undefined, sent: ['Private setup'], shown: 'Private setup' },
    { state: 'its person renamed it already', name: 'renamed', displayName: 'My box', sent: [], shown: 'My box' },
])('gives the computer its own name in its sealed details when $state', async ({ name, displayName, sent, shown }) => {
    await loadSyncSingletonForTests();
    const { result, cancel, machine, encryption, scope } = await startForeground(name);
    const machineId = machine.enrolledMachineId;
    const sync = getSyncSingleton();
    const before = { encryption: sync.encryption, state: storage.getState() };
    onTestFinished(() => { sync.encryption = before.encryption; storage.setState(before.state, true); });
    sync.encryption = encryption;
    storage.setState({ profileScope: scope });
    const dataKey = new Uint8Array(32).fill(23);
    const dataEncryptionKey = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
    encryption.captureMachineEncryptionContext(machineId, { dataEncryptionKey, expectedDataEncryptionKey: dataEncryptionKey });
    await encryption.initializeMachines(new Map([[machineId, dataKey]]));
    const cipher = encryption.getMachineEncryption(machineId)!;
    // The socket is the boundary: only sealed details leave this device.
    const names: unknown[] = [];
    vi.spyOn(apiSocket, 'emitWithAck').mockImplementation(async (event, request) => {
        expect(event).toBe('machine-update-metadata');
        const { metadata, expectedVersion } = request as { metadata: string; expectedVersion: number };
        expect(metadata).not.toContain('Private setup');
        names.push((await cipher.decryptRaw(metadata) as { displayName?: string }).displayName);
        return { result: 'success', version: expectedVersion + 1, metadata };
    });
    onTestFinished(() => { vi.restoreAllMocks(); });
    try {
        const fixture = createMachineFixture({ id: machineId, activeAt: Date.now(), daemonStateVersion: 3, storageMode: 'e2ee', dataEncryptionKey });
        storage.getState().applyMachines([{ ...fixture, metadata: { ...fixture.metadata!, host: 'box-node-58e8', displayName } }],
            true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
        await expect(result).resolves.toMatchObject({ kind: 'enrolled' });
        await vi.waitFor(() => expect(getMachineDisplayName(storage.getState().machines[machineId])).toBe(shown));
        expect(names).toEqual(sent);
    } finally { cancel.abort(); await result.catch(() => {}); }
});

it.each([false, true])('leaves the encrypted guest on its chosen Home alone when a different Home is active (same id: %s)', async (sameId) => {
    await loadSyncSingletonForTests();
    const accountId = 'active-owner';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(37), 'base64url') };
    await addSealingAccountHomeForTests(homes, { name: 'Active Home', serverUrl: 'https://active-home.test',
        serverIdentityId: 'srv_active_foreground_home', accountId, credentials });
    const { serverId } = getActiveServerSnapshot();
    const { result, cancel, machine, encryption: guestEncryption, scope } =
        await startForeground(`other-home-${sameId}`, {}, {}, undefined, false);
    const machineId = machine.enrolledMachineId;
    const activeId = sameId ? machineId : 'active-only';
    const sync = getSyncSingleton();
    const before = { encryption: sync.encryption, state: storage.getState() };
    const emit = vi.spyOn(apiSocket, 'emitWithAck').mockResolvedValue({ result: 'success', version: 5 });
    onTestFinished(() => { emit.mockRestore(); sync.encryption = before.encryption; storage.setState(before.state, true); });
    try {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const seedMachine = async (target: typeof scope, id: string, host: string, cipher: typeof encryption, fill: number) => {
            const dataKey = new Uint8Array(32).fill(fill);
            const dataEncryptionKey = encodeBase64(await cipher.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
            cipher.captureMachineEncryptionContext(id, { dataEncryptionKey, expectedDataEncryptionKey: dataEncryptionKey });
            await cipher.initializeMachines(new Map([[id, dataKey]]));
            const fixture = createMachineFixture({ id, activeAt: Date.now(), daemonStateVersion: 3, storageMode: 'e2ee', dataEncryptionKey });
            storage.getState().applyMachines([{ ...fixture, metadata: { ...fixture.metadata!, host } }],
                true, { sourceServerId: target.serverId, sourceAccountId: target.accountId });
        };
        sync.encryption = encryption;
        storage.setState({ profileScope: { serverId, accountId } });
        await seedMachine({ serverId, accountId }, activeId, 'active-host', encryption, 24);
        const seal = vi.spyOn(encryption.getMachineEncryption(activeId)!, 'encryptRaw');
        onTestFinished(() => { seal.mockRestore(); });
        await seedMachine(scope, machineId, 'guest-host', guestEncryption, 25);
        await expect(result).resolves.toMatchObject({ kind: 'enrolled', machine: { enrolledMachineId: machineId } });
        expect(getActiveServerSnapshot().serverId).toBe(serverId);
        await new Promise<void>(resolve => setImmediate(resolve));
        await Promise.all(seal.mock.results.map(({ value }) => value));
        expect(emit).not.toHaveBeenCalled();
        expect(getMachineDisplayName(storage.getState().machines[activeId])).toBe('active-host');
        expect(getMachineDisplayName(resolveServerScopedMachine(storage.getState(), scope.serverId, machineId)!)).toBe('guest-host');
    } finally { cancel.abort(); await result.catch(() => {}); }
});

const secretSetup = { scripts: [{ body: 'test -n "$LOGIN"' }],
    secretRefs: { v: 1 as const, bindings: { LOGIN: { ref: 'happier:shared-secret:v1:unpicked', revision: 1 } } } };
const changed = { kind: 'failed', code: 'resource_mismatch' } as const;

it.each([
    { name: 'forged-setup', what: 'content made only from the public key', row: { content: { setup: secretSetup }, byAccount: false, sameContent: false }, refusal: changed },
    { name: 'forged-key', what: 'the picked content under a key that proves nobody', row: { byAccount: false }, refusal: { kind: 'failed', code: 'saved_content_authorship_required' } },
    { name: 'other-preset', what: 'another saved Preset of this Account', row: { presetId: 'other-preset', content: { setup: secretSetup }, sameContent: false }, refusal: changed },
    { name: 'project-files', what: 'changed Project files', row: { content: { setup, projectFiles: { kind: 'git_clone',
        gitAccount: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'maya' } } }, sameContent: false }, refusal: changed },
    { name: 'no-setup', what: 'no Setup', row: { content: {}, sameContent: false }, refusal: changed },
    { name: 'finished', what: 'a finished creation with other content', row: { content: { setup: secretSetup }, sameContent: false },
        machine: { homeCreation: {} }, refusal: changed },
    { name: 'named-controller', what: 'changed Project files and a controller nobody chose', row: { content: { setup, projectFiles: { kind: 'git_clone',
        gitAccount: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'maya' } } }, sameContent: false },
        machine: { controller, homeCreation: {} }, refusal: changed,
        // Its Delete goes through the computer the Home named, so nothing here may claim that it is gone.
        removable: false },
] as const)('refuses a computer that comes back with $what and sends nothing', async ({ name, row, refusal, ...rest }) => {
    const { result, cancel, progress, machine, goesOnline } = await startForeground(name, row as Parameters<typeof startForeground>[1],
        'machine' in rest ? rest.machine : {});
    try {
        if (!('machine' in rest)) await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ kind: 'enrollment_pending', joined: true }));
        goesOnline(machine.enrolledMachineId);
        const settled = await result;
        expect(settled).toMatchObject(refusal);
        expect(settled).not.toHaveProperty('foregroundCreationSetup');
        expect(settled).not.toHaveProperty('projectFiles');
        expect(progress.at(-1)).toMatchObject(refusal);
        expect(homes.requestsFor('/v1/machines/managed/controller/admit-control').map(request => request.input))
            .toMatchObject('removable' in rest ? [] : [{ action: 'machines.managed.delete', input: { managedId: machine.id } }]);
        if ('removable' in rest) expect(progress.at(-1)).not.toHaveProperty('removed');
        expect(homes.requests.filter(request => request.path.startsWith('/v1/account/saved-secrets'))).toEqual([]);
    } finally { cancel.abort(); await result.catch(() => {}); }
});

it('never runs a failed Setup again when it is not the one this person picked', async () => {
    const { result, cancel, progress, machine } = await startForeground('retried-setup', { content: { launch, setup: secretSetup }, sameContent: false, made: true },
        { homeCreation: {}, machineSetup: { state: 'failed', errorCode: 'setup_failed' } }, 'retry');
    try {
        await expect(result).resolves.toMatchObject(changed);
        expect(progress.at(-1)).toMatchObject(changed);
        expect(homes.requests.filter(request => request.path.includes('setup') || request.path.startsWith('/v1/account/saved-secrets'))).toEqual([]);
        expect(homes.requestsFor('/v1/machines/managed/controller/admit-control')).toEqual([]);
        expect(machine.enrolledMachineId).toBe('guest-retried-setup');
    } finally { cancel.abort(); await result.catch(() => {}); }
});

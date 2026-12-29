import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { storage } from '@/sync/domains/state/storageStore';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { listMachinesForVoiceTool } from './machinesList';
import { createVoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
let account: Awaited<ReturnType<typeof createVoiceSettingsAccountTestHarness>>;
beforeEach(async () => {
    account = await createVoiceSettingsAccountTestHarness(settingsDefaults);
    onTestFinished(account.dispose);
});

afterEach(clearMachineRequestReachabilityForTest);

it('lists all 51 loaded Machines by default and honors a requested 201-Machine projection', async () => {
    const { serverId } = account.scope;
    const machines = Array.from({ length: 202 }, (_, i) => createMachineFixture({ id: `machine-${i}` }));
    const setMachines = (count: number) => storage.setState({ machineListByServerId: { [serverId]: machines.slice(0, count) },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    account.replaceVoice({ ...account.settings.voice, privacy: { ...account.settings.voice.privacy, shareDeviceInventory: true } });
    setMachines(51);
    expect(await listMachinesForVoiceTool({ serverId })).toHaveProperty('items.length', 51);
    setMachines(202);
    expect(await listMachinesForVoiceTool({ serverId, limit: 201 })).toHaveProperty('items.length', 201);
    expect(await listMachinesForVoiceTool({ serverId, limit: 2 })).toHaveProperty('items.length', 2);
    account.replaceVoice({ ...account.settings.voice, privacy: { ...account.settings.voice.privacy, shareDeviceInventory: false } });
    expect(await listMachinesForVoiceTool({ serverId })).toMatchObject({ errorCode: 'privacy_disabled' });
    expect(await listMachinesForVoiceTool({ serverId, purpose: 'input', limit: 2 })).toHaveProperty('items.length', 202);
});

it('exposes the admitted collector App address only in the refreshed person-facing input projection', async () => {
    const { serverId, accountId } = account.scope;
    const deploymentApp = { environmentId: 'collector-environment', targetLinkId: 'app-target', deploymentId: 'app-deploy',
        controller: { machineId: 'controller', installationId: 'controller-installation' } };
    const row = createPlainMachineRowFixture({ id: 'collector', accountId });
    let association: typeof deploymentApp | null = deploymentApp;
    const request = account.request.getMockImplementation();
    if (!request) throw new Error('Expected Account HTTP boundary');
    account.request.mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/v1/machines') return Response.json([{ ...row, deploymentApp: association }]);
        return request(input, init);
    });
    account.replaceVoice({ ...account.settings.voice, privacy: { ...account.settings.voice.privacy, shareDeviceInventory: true } });

    const input = { purpose: 'input' as const, serverId, refresh: true };
    expect(await listMachinesForVoiceTool(input)).toMatchObject({ items: [{ machineId: 'collector', deploymentApp }] });
    expect(await listMachinesForVoiceTool({ serverId })).not.toHaveProperty('items.0.deploymentApp');
    association = null;
    expect(await listMachinesForVoiceTool(input)).toMatchObject({ items: [{ machineId: 'collector', deploymentApp: null }] });
});

it('retains a shared Use target installation in the Action inventory without stored content', async () => {
    const machine = createMachineFixture({ id: 'shared', installationId: 'other-installation',
        access: { custodian: { accountId: 'other-owner', displayName: 'Owner' }, role: 'use',
            resourceMode: 'e2ee', accessState: 'key_pending' } });
    const { serverId } = account.scope;
    storage.setState({ machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const result = await listMachinesForVoiceTool({ purpose: 'input', serverId });
    expect(result).toMatchObject({ items: [{ machineId: 'shared', installationId: 'other-installation' }] });
    expect(result).not.toHaveProperty('items.0.metadata');
    expect(result).not.toHaveProperty('items.0.dataEncryptionKey');
});

it('uses the selected Team server list rather than the retained Machine inventory', async () => {
    const { serverId, accountId } = account.scope;
    const retained = createMachineFixture({ id: 'unrelated-retained' });
    storage.setState({ machineListByServerId: { [serverId]: [retained] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const request = account.request.getMockImplementation();
    if (!request) throw new Error('Expected Account HTTP boundary');
    account.request.mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/v1/machines' && url.searchParams.get('sharedWithTeamId') === 'selected-team') {
            expect(url.searchParams.get('daemonStateScope')).toBe('active');
            return Response.json([{ ...createPlainMachineRowFixture({ id: 'team-machine', accountId }), active: false,
                daemonState: null, daemonStateVersion: 7, sharedWithTeamScope: 'group' }]);
        }
        return request(input, init);
    });
    const input = { serverId, purpose: 'input' as const, sharedWithTeamId: 'selected-team' };
    expect(await listMachinesForVoiceTool(input)).toMatchObject({ items: [{ machineId: 'team-machine', sharedWithTeamScope: 'group' }] });
    expect(storage.getState().machineListByServerId[serverId]).toEqual([retained]);
});

it('keeps retained input presence unknown until admitted activity arrives, including a fresh offline row', async () => {
    const machine = createMachineFixture({ id: 'voice-machine', activeAt: Date.now() });
    const { serverId } = account.scope;
    storage.setState({ machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({ items: [{ machineId: machine.id, presence: 'unknown' }] });
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({ items: [{ presence: 'unknown' }] });
    machine.active = false;
    machine.activeAt = Date.now() - 60_001;
    publishMachineActivityForTest([machine]);
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({ items: [{ presence: 'offline' }] });
});

it('tells every reader which computers are connected, and leaves out the ones that are gone', async () => {
    const { serverId } = account.scope;
    const on = createMachineFixture({ id: 'on', active: true, activeAt: Date.now() });
    const off = createMachineFixture({ id: 'off', active: false, activeAt: 1 });
    const machines = [on, off, createMachineFixture({ id: 'removed', revokedAt: 1 }), createMachineFixture({ id: 'replaced', replacedByMachineId: 'on' })];
    storage.setState({ machineListByServerId: { [serverId]: machines }, machineListStatusByServerId: { [serverId]: 'idle' } });
    account.replaceVoice({ ...account.settings.voice, privacy: { ...account.settings.voice.privacy, shareDeviceInventory: true } });
    publishMachineActivityForTest([on, off]);
    expect(await listMachinesForVoiceTool({ serverId })).toMatchObject({ items: [
        { machineId: 'on', presence: 'online' }, { machineId: 'off', presence: 'offline' },
    ] });
});

it('provides decoded platform facts to Action input consumers without guessing an absent architecture', async () => {
    const metadata = createMachineFixture().metadata;
    if (!metadata) throw new Error('Expected canonical Machine metadata fixture');
    const known = createMachineFixture({ id: 'known', metadata: { ...metadata, host: 'known.local', platform: 'linux', arch: 'x64', homeDir: '/home/dev' } });
    const unknown = createMachineFixture({ id: 'unknown', metadata: { ...metadata, host: 'unknown.local', platform: 'win32', arch: undefined } });
    const { serverId } = account.scope;
    storage.setState({ machineListByServerId: { [serverId]: [known, unknown] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({ items: [
        { machineId: known.id, platform: 'linux', arch: 'x64', homeDir: '/home/dev' },
        { machineId: unknown.id, platform: 'win32', arch: null },
    ] });
});

it('presents input machines as unavailable after request failure while retaining the inventory', async () => {
    const machine = createMachineFixture({ id: 'voice-machine', activeAt: Date.now() });
    const { serverId } = account.scope;
    storage.setState({ machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    publishMachineActivityForTest([machine]);
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({ items: [{ machineId: machine.id, presence: 'online' }] });
    recordMachineRequestFailed({ ...account.scope, machineId: machine.id });
    expect(await listMachinesForVoiceTool({ purpose: 'input', serverId })).toMatchObject({
        items: [{ machineId: machine.id, presence: 'offline' }],
    });
});

it('says which input machines carry a real name, so a checkout on any other machine reads as unlisted like the Projects list', async () => {
    const named = createMachineFixture({ id: 'named', metadata: { ...createMachineFixture().metadata!, displayName: 'Build box' } });
    const sameName = createMachineFixture({ id: 'same-name', metadata: { ...createMachineFixture().metadata!, displayName: 'Build box', host: 'other.local' } });
    const runner = createMachineFixture({ id: 'runner', kind: 'ephemeral_session_runner', metadata: { ...createMachineFixture().metadata!, displayName: 'Temp runner' } });
    const removed = createMachineFixture({ id: 'removed', revokedAt: 5, metadata: { ...createMachineFixture().metadata!, displayName: 'Old laptop' } });
    const hydrating = createMachineFixture({ id: 'hydrating', metadata: null, availability: undefined });
    const { serverId } = account.scope;
    storage.setState({ machineListByServerId: { [serverId]: [named, sameName, runner, removed, hydrating] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const result = await listMachinesForVoiceTool({ purpose: 'input', serverId }) as { items: readonly Record<string, unknown>[]; unlistedLabel?: string };
    const byId = new Map(result.items.map(item => [item.machineId, item]));
    // Named and told apart among the machines the Projects list shows; hidden or still-loading rows never pass for a name.
    expect(byId.get('named')).toMatchObject({ named: true, label: 'Build box · tester.local' });
    expect(byId.get('same-name')).toMatchObject({ named: true, label: 'Build box · other.local' });
    for (const id of ['runner', 'removed', 'hydrating']) expect(byId.get(id), id).toMatchObject({ named: false });
    expect(result.unlistedLabel).toBe('Unavailable machine');
});

it('projects New Session eligibility for the requesting Account in the placement inventory', async () => {
    const { serverId } = account.scope;
    const own = createMachineFixture({ id: 'own' });
    const runOnly = createMachineFixture({ id: 'run-only', isShared: true,
        access: { custodian: { accountId: 'other-owner', displayName: 'Owner' }, role: 'use',
            resourceMode: 'plain', accessState: 'ready', sessionStart: 'run_only' } });
    const revoked = createMachineFixture({ id: 'revoked', revokedAt: 1 });
    storage.setState({ machineListByServerId: { [serverId]: [own, runOnly, revoked] }, machineListStatusByServerId: { [serverId]: 'idle' } });

    expect(await listMachinesForVoiceTool({ serverId, purpose: 'placement' })).toMatchObject({ items: [
        { machineId: 'own', sessionStartEligible: true },
        { machineId: 'run-only', sessionStartEligible: false },
        { machineId: 'revoked', sessionStartEligible: false },
    ] });
});

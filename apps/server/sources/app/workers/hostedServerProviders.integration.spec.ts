import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { admitHostedPresetSandbox, issueHostedPresetControllerJobCapabilityInTx } from '@/app/machines/managed/hostedPresetController';
import { readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { admitManagedControl, reportManagedAcquire, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedSshServers } from './hostedServerSsh.testkit';
import { createCloudRunPreset } from './hostedServerProviders.testkit';
import { createHostedServerProviderWeb, hostedServerProviders, type HostedServerProviderName } from './hostedServerProviderWeb.testkit';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from './hostedPresetWorker';

const homeId = `srv_${'c'.repeat(32)}`;
const token = 'server_provider_token';
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-servers-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test' } });
    delete process.env.HAPPIER_HOSTED_PRESET_PROVISIONER_URL;
}, 120_000);
afterEach(async () => { try { await harness?.close(); } finally { restoreEnv(initialEnv); } });

const names = Object.keys(hostedServerProviders) as HostedServerProviderName[];

/** The server and its sign-in already exist: these cases are about its power and its end. */
function signedInServer(name: HostedServerProviderName, web: ReturnType<typeof createHostedServerProviderWeb>, nextServerId: () => number): HostedPresetSandboxProvisioner {
    return async ({ job, managed, presetContent }) => {
        const serverId = nextServerId();
        const content = ManagedMachinePresetStoredContentV1Schema.parse(presetContent?.content);
        if (content.t !== 'plain' || !content.v.launch || !isManagedOpaquePresetMachineV1(managed)) throw new Error('Expected the plain preset');
        web.servers.set(serverId, { id: serverId, managedId: managed.id, power: 'on', userData: '' });
        const nativeResource: JsonObject = name === 'hetzner' ? { serverId, owned: { volumeIds: [], primaryIpIds: [7] } } : { dropletId: serverId, ownedVolumeIds: [] };
        const nativeResult = { kind: 'bound' as const, resource: { contributionRef: hostedServerProviders[name].provider, schemaVersion: 1,
            origin: 'created' as const, value: nativeResource } };
        const correlation = { homeId, requestId: job.requestId, managedId: managed.id, expectedIntentRevision: managed.intentRevision };
        await submitManagedAcquire(correlation);
        const prepared = prepareManagedOpaquePresetReportV1({ machine: managed, content, recipients: presetContent!.recipients,
            opened: { ...content.v, launch: content.v.launch }, accountId: job.requesterAccountId, randomBytes, nativeResult });
        await reportManagedAcquire({ ...correlation, presetContent: prepared!.content, result: projectManagedOpaquePresetAcquireResultV1(nativeResult),
            observation: { observedAt: Date.now(), availability: 'present', power: 'running' } },
            { expectedPresetContentDigest: digestManagedControllerPresetContentV1(content) });
        return { nativeResource, installationPublicKey: tweetnacl.sign.keyPair().publicKey };
    };
}

it.each(names)('stops, starts and deletes a signed-in %s server with every device off', async name => {
    const web = createHostedServerProviderWeb(name, token);
    const { account, presetId, admitRun } = await createCloudRunPreset(homeId, name, { token, retention: { kind: 'until-delete' } });
    const run = await admitRun();
    const serverId = 42;
    const provisionSandbox = signedInServer(name, web, () => serverId);
    const onError = vi.fn();
    const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.fetch, onError, provisionSandbox });
    try {
        await worker.settled();
        const row = () => db.managedMachine.findFirstOrThrow({ where: { presetId } });
        const enrolled = (await row()).enrolledMachineId;
        expect(enrolled).not.toBeNull();
        await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        const setPower = async (intent: 'start' | 'stop') => {
            await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: 'machines.managed.power.set', requestId: randomUUID(),
                input: { homeId, managedId: (await row()).id, intent, when: 'now', expectedRevision: (await row()).intentRevision } } });
            await worker.settled();
            return await row();
        };
        expect(await setPower('stop')).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
        expect(web.servers.get(serverId)?.power).toBe('off');
        expect(await setPower('start')).toMatchObject({ desired: 'start', observation: { power: 'running' } });
        expect(web.servers.get(serverId)?.power).toBe('on');
        expect(onError.mock.calls).toEqual([]);
        // A Run that comes while it is stopped starts the same server.
        await setPower('stop');
        await admitRun();
        worker.wake();
        await worker.settled();
        expect(web.servers.get(serverId)?.power).toBe('on');
        expect(web.creates()).toBe(0);
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(1);

        await db.managedMachine.update({ where: { id: (await row()).id }, data: { desired: 'delete', desiredWhen: 'now', intentRevision: { increment: 1 } } });
        await vi.waitFor(async () => {
            worker.wake();
            await worker.settled();
            expect(await row()).toMatchObject({ allocation: 'confirmed-absent' });
        });
        expect(web.servers.size).toBe(0);
        expect(onError.mock.calls).toEqual([]);
    } finally { await worker.stop(); }
}, 60_000);

it.each(names)('finds and removes a %s server whose Run ended before anybody heard that it was made', async name => {
    const web = createHostedServerProviderWeb(name, token);
    const { account, presetId, admitRun } = await createCloudRunPreset(homeId, name, { token, retention: { kind: 'until-delete' } });
    const run = await admitRun();
    const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
        homeId, requesterAccountId: account.id, requestId: run.id, presetId }));
    const { machine } = await admitHostedPresetSandbox({ job });
    await submitManagedAcquire({ homeId, requestId: run.id, managedId: machine.id, expectedIntentRevision: machine.intentRevision });
    web.servers.set(42, { id: 42, managedId: machine.id, power: 'on', userData: '' });
    await db.automationRun.update({ where: { id: run.id }, data: { state: 'cancelled', finishedAt: new Date() } });
    const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.fetch, onError: vi.fn() });
    try {
        await vi.waitFor(async () => {
            worker.wake();
            await worker.settled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } })).toMatchObject({ allocation: 'confirmed-absent' });
        });
        expect(web.servers.size).toBe(0);
        expect(web.creates()).toBe(0);
    } finally { await worker.stop(); }
}, 60_000);

it('keeps serving everybody else while one server ignores its shutdown', async () => {
    const web = createHostedServerProviderWeb('hetzner', token);
    const people = [await createCloudRunPreset(homeId, 'hetzner', { token, retention: { kind: 'until-delete' } }),
        await createCloudRunPreset(homeId, 'hetzner', { token, retention: { kind: 'until-delete' } })] as const;
    let serverId = 41;
    const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.fetch, onError: vi.fn(),
        provisionSandbox: signedInServer('hetzner', web, () => ++serverId) });
    const row = (person: typeof people[number]) => db.managedMachine.findFirstOrThrow({ where: { presetId: person.presetId } });
    const stop = async (person: typeof people[number]) => {
        const { id, intentRevision } = await row(person);
        await admitManagedControl({ actorAccountId: person.account.id, custodianAccountId: person.account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'stop', when: 'now', expectedRevision: intentRevision } } });
    };
    try {
        for (const person of people) {
            const run = await person.admitRun();
            worker.wake();
            await worker.settled();
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        }
        web.ignoresShutdown.add(42);
        await stop(people[0]);
        await vi.waitFor(() => { expect(web.calls).toContain('POST /servers/42/actions/shutdown'); });
        await stop(people[1]);
        await vi.waitFor(async () => { expect(await row(people[1])).toMatchObject({ observation: { power: 'stopped' } }); }, { timeout: 10_000 });
        // It is asked once, and says it is still on until it really is off.
        expect(web.calls.filter(call => call === 'POST /servers/42/actions/shutdown')).toHaveLength(1);
        expect(await row(people[0])).toMatchObject({ observation: { power: 'running' } });
        web.ignoresShutdown.clear();
        await vi.waitFor(async () => { expect(await row(people[0])).toMatchObject({ observation: { power: 'stopped' } }); }, { timeout: 10_000 });
    } finally { await worker.stop(); }
}, 60_000);

it.each(['start', 'delete', 'run'] as const)('lets a newer %s through while the server is still shutting down', async wish => {
    const web = createHostedServerProviderWeb('hetzner', token);
    const { account, presetId, admitRun } = await createCloudRunPreset(homeId, 'hetzner', { token, retention: { kind: 'until-delete' } });
    const run = await admitRun();
    const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.fetch, onError: vi.fn(),
        provisionSandbox: signedInServer('hetzner', web, () => 42) });
    const row = () => db.managedMachine.findFirstOrThrow({ where: { presetId } });
    const ask = async (intent: 'start' | 'stop' | 'delete') => {
        const { id, intentRevision } = await row();
        const input = { homeId, managedId: id, when: 'now' as const, expectedRevision: intentRevision };
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: intent === 'delete'
            ? { action: 'machines.managed.delete', requestId: randomUUID(), input: { ...input, intent, reviewedDependencies: true } }
            : { action: 'machines.managed.power.set', requestId: randomUUID(), input: { ...input, intent } } });
    };
    const stopping = async () => readManagedAdmissionState((await row()).admittedInput).submittedEffect?.intent === 'stop';
    try {
        await worker.settled();
        await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        web.ignoresShutdown.add(42);
        await ask('stop');
        await vi.waitFor(async () => {
            expect(web.calls).toContain('POST /servers/42/actions/shutdown');
            expect(await stopping()).toBe(true);
        });
        if (wish === 'delete') {
            await ask('delete');
            await vi.waitFor(async () => {
                worker.wake();
                expect(await row()).toMatchObject({ allocation: 'confirmed-absent' });
            }, { timeout: 10_000 });
            expect(web.servers.size).toBe(0);
            return;
        }
        if (wish === 'run') { await admitRun(); worker.wake(); } else await ask('start');
        // It counts as on again, although nobody knows yet whether it will still go off.
        await vi.waitFor(async () => { expect(await row()).toMatchObject({ desired: 'start', observation: { power: 'running' } }); expect(await stopping()).toBe(false); },
            { timeout: 10_000 });
        // It does go off after all, so it is started again.
        web.ignoresShutdown.clear();
        await vi.waitFor(() => { expect(web.calls).toContain('POST /servers/42/actions/poweron'); }, { timeout: 10_000 });
        await worker.settled();
        expect(web.servers.get(42)?.power).toBe('on');
        expect(await row()).toMatchObject({ desired: 'start', observation: { power: 'running' } });
        expect(web.creates()).toBe(0);
    } finally { await worker.stop(); }
}, 60_000);

/** The whole way: the provider's web address and the SSH programs are stand-ins, everything between them is real. */
async function openServerJourney(name: HostedServerProviderName, options: Readonly<{ loseCreateAnswer?: boolean;
    retention?: Parameters<typeof createCloudRunPreset>[2]['retention'] }> = {}) {
    const addresses = new Map<string, number>();
    const web = createHostedServerProviderWeb(name, token, {
        address: server => { const address = `192.0.2.${server.id % 250}`; addresses.set(address, server.id); return address; },
        // The service starts Happier again with the server.
        onPower: async server => {
            const machineId = ssh.guests.get(server.id)?.registration()?.machineId;
            if (!machineId) return;
            const active = server.power === 'on' && ssh.guests.get(server.id)!.service;
            await db.machine.update({ where: { id: machineId }, data: { active, lastActiveAt: new Date() } });
            if (active) emitHostedPresetWake({ kind: 'machine', machineId });
        },
    });
    web.state.loseCreateAnswer = options.loseCreateAnswer === true;
    const ssh = await createHostedSshServers(homeId, address => web.servers.get(addresses.get(address) ?? 0));
    const archivePath = join(ssh.directory, 'cli.tar.gz');
    const archive = Buffer.from('the package of this Home');
    await writeFile(archivePath, archive);
    Object.assign(process.env, { HAPPIER_DEV_GUEST_CLI_EXPORT: '1', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [
        { target: { os: 'linux', arch: 'x64' }, sha256: createHash('sha256').update(archive).digest('hex'), archivePath }] }) });
    const preset = await createCloudRunPreset(homeId, name, { token, retention: options.retention ?? { kind: 'until-delete' } });
    const onError = vi.fn();
    const request: typeof fetch = async (url, init) => String(url).startsWith('https://home.example.test/')
        ? new Response(archive) : await web.fetch(url, init);
    const startWorker = () => startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: request, onError, fallbackPollMs: 50 });
    const runState = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id }, select: { state: true, errorCode: true, assignments: { select: { machineId: true } } } });
    return { web, ssh, preset, onError, startWorker, runState,
        computers: () => db.managedMachine.findMany({ where: { presetId: preset.presetId } }),
        placed: async (id: string) => {
            await vi.waitFor(async () => { expect((await runState(id)).assignments, JSON.stringify([ssh.steps, onError.mock.calls.map(([error]) => `${error?.code} ${error}`)])).toHaveLength(1); }, { timeout: 20_000 });
            return (await runState(id)).assignments[0]!.machineId;
        } };
}

it.each(names)('makes a %s server for a Run, signs it in and uses it again for the next one', async name => {
    const { web, ssh, preset, onError, startWorker, computers, placed } = await openServerJourney(name);
    const worker = startWorker();
    try {
        const first = await preset.admitRun();
        worker.wake();
        const machineId = await placed(first.id);
        const [computer] = await computers();
        expect(computer).toMatchObject({ enrolledMachineId: machineId, allocation: 'bound' });
        // Happier runs as a service of its own user, so a reboot brings it back without anybody.
        expect(ssh.steps.filter(step => step !== 'other').slice(-3)).toEqual(['installation-public-key', 'enroll-remote', 'service']);
        // The server gets the release of this Home, not the stable one: its folder and its commands name the same channel.
        const service = ssh.commands[ssh.steps.lastIndexOf('service')]!;
        expect(service).toContain('HAPPIER_PUBLIC_RELEASE_CHANNEL');
        expect(service).toContain('/cli-dev/');
        const connections = ssh.steps.length;

        const [server] = [...web.servers.values()];
        const { login, hostKey } = ssh.readCloudInit(server!.userData);
        expect(login.ssh_authorized_keys).not.toContain(hostKey.publicKey);
        const secret = hostKey.privateKey.split('\n')[3]!;
        const kept = JSON.stringify([await computers(), await db.managedMachinePreset.findMany(), await db.automationRun.findMany(), onError.mock.calls]);
        for (const never of [secret, 'PRIVATE KEY', token]) expect(kept).not.toContain(never);

        await db.automationRun.update({ where: { id: first.id }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        const { id, intentRevision } = (await computers())[0]!;
        await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'stop', when: 'now', expectedRevision: intentRevision } } });
        await vi.waitFor(() => { expect([...web.servers.values()][0]?.power).toBe('off'); }, { timeout: 10_000 });
        await worker.settled();

        const second = await preset.admitRun();
        worker.wake();
        expect(await placed(second.id)).toBe(machineId);
        expect(web.creates()).toBe(1);
        expect(ssh.steps).toHaveLength(connections);
        expect(await computers()).toHaveLength(1);
        // What the computer reads to keep its credentials from the Agent, also when a later Run is the first to get that far.
        expect((await computers())[0]!.launch).toMatchObject({ content: { v: { enrollmentIdentity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } } });
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it.each(['useradd', 'enroll-remote'])('finishes the same server when the Home restarts at %s', async step => {
    const { web, ssh, preset, startWorker, computers, placed } = await openServerJourney('hetzner');
    let there = false;
    ssh.state.onCommand = async now => { if (now === step) { there = true; await new Promise(() => {}); } };
    const before = startWorker();
    let after: ReturnType<typeof startWorker> | undefined;
    try {
        const run = await preset.admitRun();
        before.wake();
        await vi.waitFor(() => { expect(there, JSON.stringify(ssh.steps)).toBe(true); }, { timeout: 20_000 });
        await before.stop();
        ssh.state.onCommand = undefined;
        after = startWorker();
        const machineId = await placed(run.id);
        expect(web.creates()).toBe(1);
        expect(await computers()).toMatchObject([{ enrolledMachineId: machineId }]);
        expect(await db.machine.count({ where: { accountId: preset.account.id } })).toBe(1);
    } finally { await before.stop(); await after?.stop(); await ssh.close(); }
}, 90_000);

it.each(names)('finds the %s server whose create answer got lost and finishes it', async name => {
    const { web, ssh, preset, startWorker, computers, placed } = await openServerJourney(name, { loseCreateAnswer: true });
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        const machineId = await placed(run.id);
        expect(web.creates()).toBe(1);
        expect(await computers()).toMatchObject([{ enrolledMachineId: machineId }]);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it('waits for a server that is still starting', async () => {
    const { web, ssh, preset, startWorker, runState, placed } = await openServerJourney('hetzner');
    ssh.state.starting = 3;
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(() => { expect(ssh.state.starting).toBeLessThan(2); }, { timeout: 10_000 });
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        await placed(run.id);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it.each([
    { cause: 'another computer answers at its address', state: { impostor: true }, errorCode: 'ssh_host_key_changed', steps: [] },
    { cause: 'its system has no services', state: { unsupported: true }, errorCode: 'dedicated_identity_unsupported', steps: ['useradd'] },
])('ends the Run with the reason and removes the server when $cause', async ({ state, errorCode, steps }) => {
    const { web, ssh, preset, startWorker, runState } = await openServerJourney('hetzner');
    Object.assign(ssh.state, state);
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(async () => { expect(await runState(run.id)).toMatchObject({ state: 'failed', errorCode }); }, { timeout: 20_000 });
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
        expect(ssh.steps).toEqual(steps);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it.each([
    { kind: 'unused', afterMs: 60_000, effect: 'stop' },
    // The promise is about a computer someone uses; nobody ever got this one.
    { kind: 'until-delete' },
] as const)('gives up on a rented server kept $kind that never lets the Home in, says why and removes it', async retention => {
    // The Home makes the server two hours ago, so that the time a silent computer gets is over when the clock is right again.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 2 * 60 * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, onError, startWorker, runState } = await openServerJourney('hetzner', { retention });
    ssh.state.unreachable = true;
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(() => { expect(onError.mock.calls.length).toBeGreaterThan(1); }, { timeout: 20_000 });
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        expect(web.servers.size).toBe(1);
        vi.useRealTimers();
        await vi.waitFor(async () => { expect(await runState(run.id)).toMatchObject({ state: 'failed', errorCode: 'native_ssh_host_key_unavailable' }); }, { timeout: 20_000 });
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

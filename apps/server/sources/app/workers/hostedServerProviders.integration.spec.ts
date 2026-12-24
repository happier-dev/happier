import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createCloudRunPreset, createHostedServerProviderWeb, hostedServerProviders, type HostedServerProviderName } from './hostedServerProviders.testkit';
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

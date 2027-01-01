import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitWorkflowRun, cancelWorkflowRun } from '@/app/workflows/workflowRunService';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowOperationProblemCopyV1, WorkflowOperationErrorCodeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createAutomation, runAutomationNow } from '@/app/automations/automationCrudService';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { readAutomationRunClaimExclusionsInTx } from '@/app/automations/automationRunClaimEligibility';
import { Prisma } from '@prisma/client';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { EventEmitter, once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { parseHomeTargetInput, resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_HOME_CREATION_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { POOL_KEEP_READY_MET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodePlainMachineStoredContent, formatSharedSavedSecretRefV1, type PluginJsonValueV2 } from '@happier-dev/protocol';
import { ACCOUNT_ID, HETZNER_PLUGIN_ID } from '@happier-dev/plugins-machine-hetzner';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { promoteSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { admitHostedPresetSandbox, findAndClaimStoppedHostedPresetMachineInTx, findReusableHostedPresetMachineCandidateInTx, issueHostedPresetControllerJobCapabilityInTx } from '@/app/machines/managed/hostedPresetController';
import { readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { admitManagedControl, reportManagedAcquire, submitHomeManagedStopInTx, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createDeferred } from '@/testkit/createDeferred';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, pauseSqliteRequest, selectsField } from '@/testkit/observeSqliteRequests';
import { startHostedGuest, updateHostedGuest } from './hostedGuestUpdate';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';
import { createHostedSshServers } from './hostedServerSsh.testkit';
import type { HostedGuestRegistrationTransport } from './hostedPlainGuest.testkit';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createCloudRunPreset } from './hostedServerProviders.testkit';
import { createHostedServerProviderWeb, hostedServerProviders, type HostedServerProviderName } from './hostedServerProviderWeb.testkit';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from './hostedPresetWorker';
import { hostedMachineProvisionerTargets } from './hostedMachineProvisionerTargets';
import { auth } from '@/app/auth/auth';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerHomeSettingsRoutes } from '@/app/api/routes/home/homeSettingsRoutes';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '@/app/features/homeConnectionDescriptorContinuity';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

const homeId = `srv_${'c'.repeat(32)}`;
const token = 'server_provider_token';
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-servers-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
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
        const nativeResource: Record<string, PluginJsonValueV2> = name === 'hetzner' ? { serverId, owned: { volumeIds: [], primaryIpIds: [7] } } : { dropletId: serverId, ownedVolumeIds: [] };
        const nativeResult = { kind: 'bound' as const, resource: { contributionRef: hostedServerProviders[name].provider, schemaVersion: 1,
            origin: 'created' as const, value: nativeResource } };
        const correlation = { homeId, requestId: job.requestId, managedId: managed.id, expectedIntentRevision: managed.intentRevision };
        await submitManagedAcquire(correlation);
        const prepared = prepareManagedOpaquePresetReportV1({ machine: managed, content, recipients: presetContent!.recipients,
            opened: { ...content.v, launch: content.v.launch }, accountId: job.requesterAccountId, randomBytes, nativeResult });
        await reportManagedAcquire({ ...correlation, presetContent: prepared!.content, result: projectManagedOpaquePresetAcquireResultV1(nativeResult),
            observation: { observedAt: Date.now(), availability: 'present', power: 'running' } },
            { expectedPresetContentDigest: digestManagedControllerPresetContentV1(content) });
        return { nativeResource, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey };
    };
}

it('retries one waiting Run for a minute without sweeping ten occupied computers', async () => {
    const web = createHostedServerProviderWeb('hetzner', token);
    const { account, presetId, admitRun } = await createCloudRunPreset(homeId, 'hetzner', { token, retention: { kind: 'until-delete' } });
    const onError = vi.fn();
    let serverId = 40;
    const workerOptions = { redisEnabled: false, fetch: web.fetch, onError,
        provisionSandbox: signedInServer('hetzner', web, () => ++serverId) };
    const setup = startHostedPresetWorker(workerOptions);
    try {
        for (let index = 0; index < 10; index++) {
            const run = await admitRun();
            setup.wake();
            await setup.settled();
            const row = await db.managedMachine.findFirstOrThrow({ where: { admittedActionRequestId: run.id } });
            await db.machine.update({ where: { id: row.enrolledMachineId! }, data: {
                active: true, lastActiveAt: new Date(), managedActivityKind: 'busy',
            } });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        }
        expect(web.servers.size).toBe(10);
    } finally { await setup.stop(); }
    await db.managedMachinePreset.update({ where: { id: presetId }, data: { simultaneousMaximum: 10 } });
    const waiting = await admitRun();
    const runState = () => db.automationRun.findUniqueOrThrow({ where: { id: waiting.id } });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const worker = startHostedPresetWorker({ ...workerOptions, serverRole: 'all' });
    try {
        await worker.settled();
        expect(await runState()).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached' });
        let sweeps = 0;
        let admissions = 0;
        onError.mockClear();
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model !== 'ManagedMachine') return;
            if (request.action === 'findMany' && selectsField(request, 'enrolledMachine')) {
                const args = request.args as { take?: number; where?: { enrolledMachineId?: { not?: null } } };
                if (args.take === 32 && args.where?.enrolledMachineId?.not === null) sweeps++;
            }
            if (request.action === 'aggregate' && (request.args as { where?: { presetId?: string } }).where?.presetId === presetId) admissions++;
        } });
        try {
            for (let index = 0; index < 12; index++) {
                await vi.advanceTimersByTimeAsync(5000);
                await worker.settled();
            }
        } finally { stopObserving(); }
        expect(sweeps).toBe(0);
        expect(admissions).toBe(12);
        expect(onError).toHaveBeenCalledTimes(12);
        const { id, intentRevision } = await db.managedMachine.findFirstOrThrow({ where: { presetId }, orderBy: { id: 'asc' } });
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.delete', requestId: randomUUID(),
            input: { homeId, managedId: id, when: 'now', expectedRevision: intentRevision, intent: 'delete', reviewedDependencies: true },
        } });
        await worker.settled();
        const placed = await db.managedMachine.findFirstOrThrow({ where: { admittedActionRequestId: waiting.id, allocation: 'bound' } });
        await db.machine.update({ where: { id: placed.enrolledMachineId! }, data: {
            active: true, lastActiveAt: new Date(), managedActivityKind: 'busy',
        } });
        await db.automationRun.update({ where: { id: waiting.id }, data: {
            state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date(),
        } });
        const missed = await admitRun();
        await worker.settled();
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: missed.id } }))
            .toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached' });
        // Capacity becomes available with no wake reaching this worker.
        await db.managedMachinePreset.update({ where: { id: presetId }, data: { simultaneousMaximum: 11 } });
        await vi.advanceTimersByTimeAsync(5000);
        await worker.settled();
        expect(await db.managedMachine.findFirst({ where: { admittedActionRequestId: missed.id, allocation: 'bound' } })).not.toBeNull();
    } finally {
        await worker.stop();
        vi.useRealTimers();
    }
}, 90_000);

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
    retention?: Parameters<typeof createCloudRunPreset>[2]['retention']; sendGuestRegistration?: HostedGuestRegistrationTransport }> = {}) {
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
    const ssh = await createHostedSshServers(homeId, address => web.servers.get(addresses.get(address) ?? 0), options.sendGuestRegistration);
    const archivePath = join(ssh.directory, 'cli.tar.gz');
    const archive = Buffer.from('the package of this Home');
    await writeFile(archivePath, archive);
    Object.assign(process.env, { HAPPIER_DEV_GUEST_CLI_EXPORT: '1', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [
        { target: { os: 'linux', arch: 'x64' }, sha256: createHash('sha256').update(archive).digest('hex'), archivePath }] }) });
    const preset = await createCloudRunPreset(homeId, name, { token, retention: options.retention ?? { kind: 'until-delete' } });
    const onError = vi.fn();
    const request: typeof fetch = async (url, init) => {
        const requestedUrl = new URL(url instanceof Request ? url.url : url);
        return requestedUrl.hostname === 'home.example.test' ? new Response(archive) : await web.fetch(url, init);
    };
    const startWorker = () => startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: request, onError, fallbackPollMs: 50 });
    const runState = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id }, select: { state: true, errorCode: true, revision: true, assignments: { select: { machineId: true } } } });
    return { web, ssh, preset, onError, request, startWorker, runState,
        computers: () => db.managedMachine.findMany({ where: { presetId: preset.presetId } }),
        placed: async (id: string) => {
            await vi.waitFor(async () => { expect((await runState(id)).assignments, JSON.stringify([ssh.steps, onError.mock.calls.map(([error]) => `${error?.code} ${error}`)])).toHaveLength(1); }, { timeout: 20_000 });
            return (await runState(id)).assignments[0]!.machineId;
        } };
}

it.each(names)('makes a %s server for a Run, signs it in and uses it again for the next one', async name => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    delete process.env.HAPPIER_PUBLIC_SERVER_URL;
    process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://identity.example.test';
    expect(await setHomeSettings({ actorAccountId: owner.id, write: {
        expectedRevision: 0, values: { HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test' },
    } })).toMatchObject({ status: 'applied' });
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

/** A first Run made a server and ended; the server is still on. */
async function openServerAfterItsRun(options: Parameters<typeof openServerJourney>[1] = {}) {
    const journey = await openServerJourney('hetzner', options);
    const worker = journey.startWorker();
    const first = await journey.preset.admitRun();
    worker.wake();
    const machineId = await journey.placed(first.id);
    const finish = async (runId: string) => {
        await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
        await worker.settled();
    };
    await finish(first.id);
    /** What the server's daemon reports about work on it, Sessions a person started included. */
    const report = async (kind: 'idle' | 'busy', since = Date.now()) => {
        await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(),
            managedActivityKind: kind, managedActivityIdleSince: kind === 'idle' ? new Date(since) : null } });
        emitHostedPresetWake({ kind: 'machine', machineId });
    };
    return { ...journey, worker, machineId, report, finish,
        row: () => db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: machineId } }) };
}

it('gives the next Run the server that is on and has nothing to do, and makes one only when it has', async () => {
    const { web, ssh, preset, worker, machineId, report, finish, placed, runState } = await openServerAfterItsRun();
    try {
        await report('idle');
        const second = await preset.admitRun();
        worker.wake();
        expect(await placed(second.id)).toBe(machineId);
        expect(web.creates()).toBe(1);
        await finish(second.id);

        // At most one computer: a Run waits while a Session works there, and gets it afterwards.
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
        await report('busy');
        const third = await preset.admitRun();
        worker.wake();
        await worker.settled();
        // It says what it waits for, once: the tries after that write nothing.
        const waiting = await runState(third.id);
        expect(waiting).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached', assignments: [] });
        worker.wake();
        await worker.settled();
        expect(await runState(third.id)).toEqual(waiting);
        // One that is stopped while it waits was stopped, nothing else.
        const stopped = await preset.admitRun();
        worker.wake();
        await worker.settled();
        const { errorCode, revision } = await runState(stopped.id);
        expect(errorCode).toBe('preset_limit_reached');
        await cancelWorkflowRun({ accountId: preset.account.id, runId: stopped.id, expectedRevision: revision });
        expect(await runState(stopped.id)).toMatchObject({ state: 'cancelled', errorCode: null });

        await report('idle');
        worker.wake();
        expect(await placed(third.id)).toBe(machineId);
        expect(await runState(third.id)).toMatchObject({ state: 'queued', errorCode: null });
        expect(web.creates()).toBe(1);
        await finish(third.id);

        // No such limit: work on the server means another one.
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: null } });
        await report('busy');
        const fourth = await preset.admitRun();
        worker.wake();
        expect(await placed(fourth.id)).not.toBe(machineId);
        expect(web.creates()).toBe(2);

        // The limit is raised: the waiting Run gets a computer of its own, and its reason is gone before that one is ready.
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 2 } });
        const fifth = await preset.admitRun();
        worker.wake();
        await worker.settled();
        expect(await runState(fifth.id)).toMatchObject({ errorCode: 'preset_limit_reached', assignments: [] });
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 3 } });
        // There is room now, but the next try fails for another cause: it no longer says that there is none.
        await db.$executeRawUnsafe(`CREATE TRIGGER refuse_machine BEFORE INSERT ON "ManagedMachine" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
        worker.wake();
        await worker.settled();
        expect(await runState(fifth.id)).toMatchObject({ state: 'queued', errorCode: null, assignments: [] });
        await db.$executeRawUnsafe('DROP TRIGGER refuse_machine');
        worker.wake();
        await vi.waitFor(async () => { expect(await db.managedMachine.count({ where: { admittedActionRequestId: fifth.id } })).toBe(1); }, { timeout: 10_000 });
        await vi.waitFor(async () => { expect(await runState(fifth.id)).toMatchObject({ state: 'queued', errorCode: null }); });
        await placed(fifth.id);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

function expectHostedStartWithoutInstallation(
    commands: readonly string[],
    requests: ReadonlyArray<Readonly<Parameters<typeof fetch>>>,
) {
    expect(requests.map(([url]) => String(url)).filter(url => url.startsWith('https://home.example.test/'))).toEqual([]);
    expect(commands.filter(command => command === 'scp' || command.includes('__install-payload'))).toEqual([]);
}

const guestVersionChanges = [
    { installed: 'stable', home: 'alpha' },
    { installed: 'alpha', home: 'stable' },
] as const;

it.each(guestVersionChanges)('starts the retained $installed CLI from a $home Home', async ({ installed, home }) => {
    vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', installed);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { ssh, request, worker, row } = await openServerAfterItsRun();
    try {
        await worker.stop();
        const retained = await row();
        expect(readManagedAdmissionState(retained.admittedInput).guestCli?.channel).toBe(installed);
        vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', home);
        ssh.commands.length = 0;
        ssh.state.onCommand = () => ssh.commands.at(-1)!.includes('start') ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
        const fetch = vi.fn(request);
        await startHostedGuest(retained, { env: process.env, fetch, signal: new AbortController().signal });
        const command = ssh.commands.at(-1);
        expect(command).toMatch(/service[^a-z]+start/u);
        // The dedicated prefix is shared; both the public release and daemon state come from the retained install.
        expect(command).toContain(installed === 'alpha' ? '/cli-alpha/current/happier' : '/cli/current/happier');
        if (installed === 'alpha') expect(command).toContain('/.happier-alpha');
        else expect(command).not.toContain('/.happier-alpha');
        expectHostedStartWithoutInstallation(ssh.commands, fetch.mock.calls);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it('keeps the hosted installation fallback for an unpinned row', async () => {
    const { ssh, request, worker, row } = await openServerAfterItsRun();
    try {
        await worker.stop();
        const retained = await row();
        const { guestCli: _pin, ...admission } = readManagedAdmissionState(retained.admittedInput);
        const fetch = vi.fn(request);
        ssh.commands.length = 0;
        ssh.state.onCommand = () => ssh.commands.at(-1)!.includes('start') ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
        await startHostedGuest({ ...retained, admittedInput: admission }, { env: process.env, fetch, signal: new AbortController().signal });
        expect(fetch.mock.calls.some(([url]) => String(url).startsWith('https://home.example.test/'))).toBe(true);
        expect(ssh.commands).toContain('scp');
        expect(ssh.commands.at(-1)).toMatch(/service[^a-z]+start/u);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it.each([
    { home: 'preview', root: 'cli-preview' },
    { home: 'publicdev', root: 'cli-dev' },
] as const)('starts the $home CLI published after a hosted Update', async ({ home, root }) => {
    vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', 'stable');
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { ssh, request, worker, row, machineId } = await openServerAfterItsRun();
    try {
        await worker.stop();
        const retained = await row();
        expect(readManagedAdmissionState(retained.admittedInput).guestCli?.channel).toBe('stable');
        vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', home);
        const io = { env: process.env, fetch: request, signal: new AbortController().signal };
        ssh.commands.length = 0;
        ssh.state.onCommand = async () => {
            const command = ssh.commands.at(-1)!;
            if (!/service[^a-z]+restart/u.test(command)) return;
            const installRoot = command.match(/\/opt\/happier\/[^/]+(?=\/current\/happier)/u)?.[0];
            expect(installRoot).toBe(`/opt/happier/${root}`);
            await db.machine.update({ where: { id: machineId }, data: { metadata: encodePlainMachineStoredContent({
                host: 'guest', platform: 'linux', arch: 'x64', happyCliVersion: '0.3.0', homeDir: '/home/happier',
                happyHomeDir: '/home/happier/.happier', happyLibDir: `${installRoot}/versions/home-package`,
            }) } });
            return { status: 0, stdout: '{"ok":true}\n' };
        };
        expect(await updateHostedGuest(retained, { ...io, mayRestart: async () => true })).toBe(true);
        ssh.commands.length = 0;
        ssh.state.onCommand = () => ssh.commands.at(-1)!.includes('start') ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
        const fetch = vi.fn(request);
        await startHostedGuest(await row(), { ...io, fetch });
        expect(ssh.commands.at(-1)).toContain(`/opt/happier/${root}/current/happier`);
        expectHostedStartWithoutInstallation(ssh.commands, fetch.mock.calls);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it.each(guestVersionChanges)('refuses to update an installed $installed guest from a $home Home before SSH', async ({ installed, home }) => {
    vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', installed);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { web, ssh, request, worker, row } = await openServerAfterItsRun();
    try {
        await worker.stop();
        const retained = await row();
        expect(readManagedAdmissionState(retained.admittedInput).guestCli?.channel).toBe(installed);
        vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', home);
        ssh.commands.length = 0;
        const providerCalls = web.calls.length;
        const mayRestart = vi.fn(async () => true);
        ssh.state.onCommand = () => ssh.commands.at(-1)!.includes('restart') ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
        await expect(updateHostedGuest(retained, { env: process.env, fetch: request, signal: new AbortController().signal, mayRestart }))
            .rejects.toMatchObject({ code: 'guest_update_not_supported', message: expect.stringMatching(/Rebuild/) });
        expect(ssh.commands).toEqual([]);
        expect(web.calls).toHaveLength(providerCalls);
        expect(mayRestart).not.toHaveBeenCalled();
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it.each([
    { change: 'the Home\'s active key', before: JSON.stringify({ active: { id: 'a', secret: 'signing-a' } }),
        after: { active: { id: 'b', secret: 'signing-b' }, previous: [{ id: 'a', secret: 'signing-a' }] } },
    { change: 'the Home\'s one secret to a keyring', before: undefined, after: { active: { id: 'b', secret: 'signing-b' } } },
])('still updates a server it made before a change of $change, and no other', async ({ before, after }) => {
    if (before) process.env.HAPPIER_SERVER_AUTH_KEYRING = before; else delete process.env.HAPPIER_SERVER_AUTH_KEYRING;
    process.env.HANDY_MASTER_SECRET = 'one-secret';
    const { web, ssh, preset, request, worker, startWorker, report, placed, row } = await openServerAfterItsRun();
    let next: ReturnType<typeof startWorker> | undefined;
    try {
        await worker.stop();
        const [made] = [...web.servers.values()];
        const update = async (env: NodeJS.ProcessEnv = process.env) => await updateHostedGuest(await row(), {
            env, fetch: request, signal: new AbortController().signal, mayRestart: async () => true });
        ssh.state.onCommand = () => ssh.commands.at(-1)!.includes('restart') ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
        process.env.HAPPIER_SERVER_AUTH_KEYRING = JSON.stringify(after);
        ssh.commands.length = 0;
        expect(await update()).toBe(true);
        expect(ssh.commands.filter(command => command.includes('restart'))).toHaveLength(1);

        // Another computer at its address, and a Home that no longer has the key it was made with.
        ssh.commands.length = 0;
        ssh.state.impostor = true;
        await expect(update()).rejects.toMatchObject({ code: 'ssh_host_key_changed' });
        ssh.state.impostor = false;
        await expect(update({ ...process.env, HANDY_MASTER_SECRET: undefined, HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: after.active }) }))
            .rejects.toMatchObject({ code: 'ssh_host_key_changed' });
        expect(ssh.commands).toEqual([]);

        // A new server gets the active keys alone, and the older one is never offered its login key.
        await report('busy');
        next = startWorker();
        const run = await preset.admitRun();
        next.wake();
        await placed(run.id);
        await next.stop();
        const added = [...web.servers.values()].find(server => server.id !== made!.id)!;
        const { active } = deriveHostedServerSshKeys({ HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: after.active }) }, added.managedId);
        const { login, hostKey } = ssh.readCloudInit(added.userData);
        expect([login.ssh_authorized_keys, hostKey.publicKey]).toEqual([[active.login.publicKey], active.host.publicKey]);
        const older = ssh.readCloudInit(made!.userData);
        const newest = deriveHostedServerSshKeys(process.env, made!.managedId).active.login.publicKey;
        made!.userData = made!.userData.replace(older.login.ssh_authorized_keys[0]!, newest);
        expect(ssh.readCloudInit(made!.userData).login.ssh_authorized_keys).toEqual([newest]);
        ssh.commands.length = 0;
        await expect(update()).rejects.toThrow('exitStatus 255');
        expect(ssh.commands).toEqual([]);
    } finally { await worker.stop(); await next?.stop(); await ssh.close(); }
}, 120_000);

it('never gives one idle server to two Runs that come together', async () => {
    const { web, ssh, preset, worker, machineId, report, placed } = await openServerAfterItsRun();
    try {
        await report('idle');
        const runs = await Promise.all([preset.admitRun(), preset.admitRun()]);
        worker.wake();
        const machines = await Promise.all(runs.map(run => placed(run.id)));
        expect(machines).toContain(machineId);
        expect(new Set(machines).size).toBe(2);
        expect(web.creates()).toBe(2);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it.each(['before', 'after', 'after, with no limit'] as const)('gives a Run a server that stays on when it comes just before or after the idle Stop is asked for: %s', async moment => {
    const { web, ssh, preset, worker, machineId, report, placed, row, onError } = await openServerAfterItsRun({
        retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' } });
    const { id } = await row();
    const [serverId] = [...web.servers.keys()];
    const shutdown = `POST /servers/${serverId}/actions/shutdown`;
    const idleTooLong = async () => {
        await db.managedMachine.update({ where: { id }, data: { createdAt: new Date(Date.now() - 3_600_000),
            observation: { observedAt: Date.now() - 3_600_000, availability: 'present', power: 'running' } } });
        await report('idle', Date.now() - 1_800_000);
    };
    try {
        let runId: string;
        if (moment === 'before') {
            // The Stop is decided from what was read; another worker gives the server to a Run before it is asked for.
            const findLeases = db.hostedSandboxLease.findMany.bind(db.hostedSandboxLease);
            const claimed = createDeferred<string>();
            const between = vi.spyOn(db.hostedSandboxLease, 'findMany').mockImplementationOnce((async (query: Parameters<typeof findLeases>[0]) => {
                const run = await preset.admitRun();
                await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, { homeId,
                    requesterAccountId: preset.account.id, presetId: preset.presetId, runId: run.id }));
                claimed.resolve(run.id);
                return await findLeases(query);
            }) as never);
            onTestFinished(() => between.mockRestore());
            await idleTooLong();
            worker.wake();
            runId = await claimed.promise;
        } else {
            web.ignoresShutdown.add(serverId!);
            await idleTooLong();
            worker.wake();
            await vi.waitFor(() => { expect(web.calls).toContain(shutdown); }, { timeout: 10_000 });
            if (moment === 'after') await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
            runId = (await preset.admitRun()).id;
            worker.wake();
            if (moment !== 'after') {
                // It may never go off, so the Run gets another one.
                expect(await placed(runId)).not.toBe(machineId);
                expect(web.creates()).toBe(2);
                web.ignoresShutdown.clear();
                return;
            }
            // At most one: it waits until the server is off, and starts it again.
            await vi.waitFor(() => { expect(onError.mock.calls.some(([error]) => error?.code === 'preset_limit_reached')).toBe(true); }, { timeout: 10_000 });
            web.ignoresShutdown.clear();
        }
        expect(await placed(runId)).toBe(machineId);
        await worker.settled();
        expect(web.servers.get(serverId!)?.power).toBe('on');
        expect(await row()).toMatchObject({ desired: 'start', observation: { power: 'running' } });
        expect(web.calls.filter(call => call === shutdown)).toHaveLength(moment === 'before' ? 0 : 1);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it('lets only one of a Run and an idle Stop have the server when both read it before either writes', async () => {
    const { ssh, preset, worker, report, row } = await openServerAfterItsRun();
    try {
        await worker.stop();
        await report('idle');
        const before = await row();
        const claim = async () => {
            const run = await preset.admitRun();
            return { homeId, requesterAccountId: preset.account.id, presetId: preset.presetId, runId: run.id };
        };
        // The Stop is asked for between the Run's read and its write.
        const late = await claim();
        const read = await inTx(tx => findReusableHostedPresetMachineCandidateInTx(tx, late));
        expect(read?.managedId).toBe(before.id);
        expect(await inTx(tx => submitHomeManagedStopInTx(tx, before.id, before.intentRevision))).toBe(true);
        expect(await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, { ...late, selection: read!.selection }))).toBeNull();
        expect(readManagedAdmissionState((await row()).admittedInput).submittedEffect?.intent).toBe('stop');

        // The Run takes it between the Stop's read and its write.
        await db.managedMachine.update({ where: { id: before.id }, data: { admittedInput: before.admittedInput! } });
        const first = await claim();
        expect(await inTx(async tx => {
            const machines = new Proxy(tx.managedMachine, { get: (target, key) => key !== 'findUnique' ? Reflect.get(target, key)
                : async (query: Parameters<typeof target.findUnique>[0]) => {
                    const found = await target.findUnique(query);
                    expect(await findAndClaimStoppedHostedPresetMachineInTx(tx, first)).not.toBeNull();
                    return found;
                } });
            return await submitHomeManagedStopInTx(new Proxy(tx, { get: (target, key) => key === 'managedMachine' ? machines : Reflect.get(target, key) }),
                before.id, before.intentRevision);
        })).toBe(false);
        const taken = await row();
        expect(taken.admittedActionRequestId).toBe(first.runId);
        expect(readManagedAdmissionState(taken.admittedInput).submittedEffect).toBeUndefined();
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

/** Work that waits for this computer without being a message: a result its Session never took, or a Run given to it. */
async function openWorkForServer(accountId: string, machineId: string) {
    const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
    expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId, sessionId: session.id, machineId, data: 'fixture-session-key' })))
        .toMatchObject({ ok: true });
    const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
    await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: { homeId, sessionId: session.id, accountId, machineId, installationId: installationId! } } });
    return (kind: 'result' | 'Run') => db.automationRun.create({ data: { accountId, linkedAccountId: accountId, originKind: 'direct', causeKind: null,
        workflowAcceptedSnapshotEnvelope: '{}', scheduledAt: new Date(), dueAt: new Date(), ...(kind === 'result'
            ? { originSessionId: session.id, originDeliveryAckRevision: 0, revision: 5, state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() }
            : { state: 'queued', workflowCustodyState: 'pending', assignments: { create: { machineId } } }) } });
}

it.each([['its owner turned off', 'result'], ['its owner turned off', 'Run'], ['that went to sleep by itself', 'result'], ['that went to sleep by itself', 'Run']] as const)(
    'does not start a server %s for an old %s when the Home comes back, and does for a new one', async (how, kind) => {
    const { web, ssh, preset, worker, machineId, report, row } = await openServerAfterItsRun({ retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' } });
    const [serverId] = [...web.servers.keys()];
    const power = () => web.servers.get(serverId!)?.power;
    try {
        const addWork = await openWorkForServer(preset.account.id, machineId);
        await addWork(kind);
        const { id, intentRevision } = await row();
        if (how === 'its owner turned off') await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'suspend', when: 'now', expectedRevision: intentRevision } } });
        else {
            await db.managedMachine.update({ where: { id }, data: { createdAt: new Date(Date.now() - 3_600_000),
                observation: { observedAt: Date.now() - 3_600_000, availability: 'present', power: 'running' } } });
            await report('idle', Date.now() - 1_800_000);
        }
        await vi.waitFor(async () => { expect(await row()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } }); }, { timeout: 10_000 });
        await worker.settled();
        await worker.stop();

        const connection = Object.assign(new EventEmitter(), { status: 'ready', subscribe: async () => 1, disconnect: () => undefined });
        const redisClient = { publish: async () => 1, duplicate: () => connection } as unknown as NonNullable<NonNullable<Parameters<typeof startHostedPresetWorker>[0]>['redisClient']>;
        const restarted = startHostedPresetWorker({ serverRole: 'all', redisEnabled: true, redisClient, fetch: web.fetch, onError: vi.fn() });
        try {
            await restarted.settled();
            expect(power()).toBe('off');
            connection.status = 'reconnecting';
            connection.emit('close');
            connection.status = 'ready';
            connection.emit('ready');
            await Promise.resolve();
            restarted.wake();
            await restarted.settled();
            expect(power()).toBe('off');
            expect(await row()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
        } finally { await restarted.stop(); }

        // Accepted while the Home was down too.
        await addWork(kind);
        const again = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: web.fetch, onError: vi.fn() });
        try { await again.settled(); } finally { await again.stop(); }
        expect(power()).toBe('on');
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it('starts a server again for a Run that came while it was being stopped and the Home went down', async () => {
    const { web, ssh, preset, worker, machineId, row } = await openServerAfterItsRun();
    try {
        await worker.stop();
        const { id } = await row();
        await db.managedMachine.update({ where: { id }, data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } } });
        await inTx(tx => submitHomeManagedStopInTx(tx, id));
        await (await openWorkForServer(preset.account.id, machineId))('Run');
        const restarted = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: web.fetch, onError: vi.fn() });
        try { await restarted.settled(); } finally { await restarted.stop(); }
        expect(web.calls.filter(call => call.endsWith('/actions/shutdown'))).toHaveLength(1);
        expect([...web.servers.values()].map(server => server.power)).toEqual(['on']);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it('records a server as on when the Home restarted while starting it for a Run', async () => {
    const { ssh, preset, worker, startWorker, machineId, report, placed, row } = await openServerAfterItsRun();
    await worker.stop();
    const { id } = await row();
    await db.managedMachine.update({ where: { id }, data: { desired: 'stop', observation: { observedAt: Date.now(), availability: 'present', power: 'stopped' } } });
    const run = await preset.admitRun();
    await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, { homeId, requesterAccountId: preset.account.id, presetId: preset.presetId, runId: run.id }));
    await report('idle');
    const restarted = startWorker();
    try {
        expect(await placed(run.id)).toBe(machineId);
        await vi.waitFor(async () => { expect(await row()).toMatchObject({ desired: 'start', observation: { power: 'running' } }); }, { timeout: 5_000 });
    } finally { await restarted.stop(); await ssh.close(); }
}, 120_000);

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
        const notices = await db.artifact.findMany({ where: { accountId: preset.account.id, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) } });
        expect(notices).toHaveLength(errorCode === 'ssh_host_key_changed' ? 1 : 0);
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

/** The guest's own words when it can't reach the Home: the answer never came, or it was somebody else's certificate. */
const guestCannotSignIn = (category: string) => ({ status: 1, stdout: `${JSON.stringify({ v: 1, ok: false, kind: 'auth_enroll_remote', error: {
    code: 'AUTH_ENROLL_REMOTE_CARRIER_UNAVAILABLE', category, carrierFailure: { attemptedCarrier: 'https', reason: 'unavailable' } } })}\n` });

it('retries a Run after a guest TLS error until the server’s start time is over, then stops it for the next Run', async () => {
    // The Home makes the server ten minutes ago: longer than a silent computer gets, much shorter than its idle time.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, onError, startWorker, runState, computers, placed } = await openServerJourney('hetzner', { retention: { kind: 'unused', afterMs: 5 * 60 * 60_000, effect: 'stop' } });
    const power = () => [...web.servers.values()].map(server => server.power);
    ssh.state.onCommand = step => step === 'enroll-remote' ? guestCannotSignIn('tls_error') : undefined;
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(() => { expect(onError.mock.calls.length).toBeGreaterThan(1); }, { timeout: 20_000 });
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        const signedIn = await computers();
        expect(signedIn).toMatchObject([{ enrolledMachineId: expect.any(String), desired: 'start' }]);
        expect(power()).toEqual(['on']);
        // It signed in just now, however long the provider needed before: it gets its whole time from here.
        await db.managedMachine.update({ where: { id: signedIn[0]!.id }, data: { createdAt: new Date(Date.now() - 60 * 60_000) } });
        onError.mockClear();
        await vi.waitFor(() => { expect(onError.mock.calls.length).toBeGreaterThan(1); }, { timeout: 20_000 });
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        // The database keeps its own clock for the day a computer signed in.
        await db.machine.update({ where: { id: signedIn[0]!.enrolledMachineId! }, data: { lastActiveAt: new Date() } });
        vi.useRealTimers();
        await vi.waitFor(async () => { expect(await runState(run.id)).toMatchObject({ state: 'failed', errorCode: 'machine_registration_unconfirmed' }); }, { timeout: 20_000 });
        await vi.waitFor(() => { expect(power()).toEqual(['off']); }, { timeout: 20_000 });
        await vi.waitFor(async () => { expect(await computers()).toMatchObject([{ desired: 'stop', observation: { power: 'stopped' } }]); }, { timeout: 20_000 });

        // The next schedule tries the same server again, and gets the whole time for it.
        ssh.state.onCommand = undefined;
        const next = await preset.admitRun();
        worker.wake();
        expect(await placed(next.id)).toBe((await computers())[0]!.enrolledMachineId);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it('goes on with a Run whose server came online although its setup never answered', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, onError, startWorker, runState, computers, placed } = await openServerJourney('hetzner', { retention: { kind: 'unused', afterMs: 5 * 60 * 60_000, effect: 'stop' } });
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ status: number }>();
    ssh.state.onCommand = step => { if (step === 'service') { asked.resolve(); return answer.promise; } };
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await asked.promise;
        const machineId = (await computers())[0]!.enrolledMachineId!;
        await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(), daemonStateVersion: 1 } });
        vi.useRealTimers();
        answer.resolve({ status: 1 });
        await vi.waitFor(() => { expect(onError).toHaveBeenCalled(); }, { timeout: 20_000 });
        await worker.settled();
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        await db.machine.update({ where: { id: machineId }, data: { lastActiveAt: new Date() } });
        emitHostedPresetWake({ kind: 'machine', machineId });
        expect(await placed(run.id)).toBe(machineId);
        expect(web.creates()).toBe(1);
    } finally { answer.resolve({ status: 1 }); await worker.stop(); await ssh.close(); }
}, 90_000);

it.each(['only deletes computers', 'is paid by credits'])('keeps the Run and its silent server when the provider %s', async provider => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, onError, startWorker, runState, computers, placed } = await openServerJourney('hetzner', { retention: { kind: 'unused', afterMs: 5 * 60 * 60_000, effect: 'stop' } });
    ssh.state.onCommand = step => step === 'enroll-remote' ? guestCannotSignIn('tls_error') : undefined;
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(() => { expect(onError).toHaveBeenCalled(); }, { timeout: 20_000 });
        const { id, enrolledMachineId, launch } = (await computers())[0]!;
        if (provider === 'only deletes computers') {
            const target = hostedMachineProvisionerTargets['happier.machine.hetzner/hetzner']!;
            const loaded = await target.load();
            const { manifest } = loaded.PLUGIN;
            const declared = vi.spyOn(target, 'load').mockResolvedValue({ ...loaded, PLUGIN: { ...loaded.PLUGIN, manifest: { ...manifest, contributes: { ...manifest.contributes,
                machineProvisioners: manifest.contributes.machineProvisioners!.map(item => ({ ...item, retention: { supportedIntents: ['delete'] } })) } } } });
            onTestFinished(() => { declared.mockRestore(); });
        } else {
            const paid = JSON.parse(JSON.stringify(launch));
            paid.content.v.funding = { kind: 'home' };
            await db.managedMachine.update({ where: { id }, data: { launch: paid } });
        }
        await db.machine.update({ where: { id: enrolledMachineId! }, data: { lastActiveAt: new Date() } });
        vi.useRealTimers();
        onError.mockClear();
        await vi.waitFor(() => { expect(onError.mock.calls.length).toBeGreaterThan(1); }, { timeout: 20_000 });
        expect(await runState(run.id)).toMatchObject({ state: 'queued', errorCode: null });
        expect(await computers()).toMatchObject([{ desired: 'start' }]);
        expect([...web.servers.values()].map(server => server.power)).toEqual(['on']);
        await db.managedMachine.update({ where: { id }, data: { launch: launch! } });
        ssh.state.onCommand = undefined;
        expect(await placed(run.id)).toBe(enrolledMachineId);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

/** A person presses for a computer in their App. Only the provider and the SSH programs are stand-ins. */
async function openPress(opened?: Awaited<ReturnType<typeof openServerJourney>>) {
    const journey = opened ?? await openServerJourney('hetzner');
    const { account, presetId } = journey.preset;
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId }, select: { revision: true } });
    const signIn = async (accountId: string) => await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const person = await signIn(account.id);
    const post = async (token: string, url: string, payload: object) => {
        let answer: { status: number; body: any } | undefined;
        await withAuthenticatedTestApp(app => { machinesRoutes(app); registerSessionCreateOrLoadRoute(app); }, async app => {
            const response = await app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
            answer = { status: response.statusCode, body: response.json() };
        }, { authentication: 'real' });
        return answer!;
    };
    const agentStart = { directory: { kind: 'path', path: '/root/work' }, initialInput: { text: 'Tidy the README' } };
    const press = async (options: Readonly<{ requestId?: string; start?: boolean; reuse?: true; token?: string; run?: string; poolId?: string; keepReady?: true }> = {}) => {
        const requestId = options.requestId ?? randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision, ...(options.poolId ? { poolId: options.poolId } : {}) },
            ...(options.reuse ? { reuse: options.reuse } : {}),
            ...(options.keepReady ? { keepReady: options.keepReady } : {}) };
        const continuationPresent = options.start !== false;
        const start = options.run ? { workflowRun: { runId: options.run, metadata: { title: 'Nightly tidy' }, source: { kind: 'saved', definitionId: 'nightly-tidy', revision: { headerVersion: 1, bodyVersion: 1 } } } } : agentStart;
        const originalActionEnvelope = { v: 1 as const, requestId, input: { ...input, ...(continuationPresent ? { agentStart: start } : {}) } };
        return { requestId, ...await post(options.token ?? person, '/v1/machines/managed/controller/admit', { input, requestId, continuationPresent,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope }) };
    };
    /** The computer's own daemon, with the sign-in the Home gave it. */
    const joined = async (managedId?: string) => {
        const read = async () => (await journey.computers()).find(row => !managedId || row.id === managedId);
        await vi.waitFor(async () => { expect((await read())?.enrolledMachineId, JSON.stringify([journey.ssh.steps,
            journey.onError.mock.calls.map(([error]) => `${error?.code} ${error}`)])).toBeTruthy(); }, { timeout: 20_000 });
        const computer = await read();
        const guest = () => [...journey.ssh.guests.values()].find(item => item.registration()?.machineId === computer!.enrolledMachineId);
        await vi.waitFor(() => { expect(guest()?.service).toBe(true); }, { timeout: 20_000 });
        const { machineId, token: own } = guest()!.registration()!;
        return { managedId: computer!.id, machineId, own,
            ask: (settled?: Readonly<{ requestId: string; errorCode?: string }>, token = own) => post(token, MANAGED_HOME_CREATION_PATH_V1,
                { homeId, machineId, ...(settled ? { settled } : {}) }) };
    };
    return { ...journey, account, person, signIn, post, press, joined, agentStart,
        shown: async (managedId: string) => (await post(person, managedMachineActionEndpointPathV1('machines.managed.get'), { homeId, managedId })).body };
}

it.each([1, 5])('fills Keep ready to %i on first need and replaces a deleted computer', async target => {
    const { person, preset, post, press, joined, web, ssh, startWorker } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const name = plainPrivateLabel('Build Pool');
    const member = { presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 6 };
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name, members: [member] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    const worker = startWorker();
    try {
        await worker.settled();
        const changed = await post(person, '/v1/machines/pools/update', {
            poolId, name, expectedRevision: pool.body.pool.revision, members: [{ ...member, keepReadyMachines: target }],
        });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
        await worker.settled();
        expect(web.creates()).toBe(0);
        let counts = 0;
        const stopObserving = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model === 'ManagedMachine' && (action === 'aggregate' || action === 'findMany')
                && (args as { where?: { machinePoolId?: string } })?.where?.machinePoolId === poolId) counts += 1;
        } });
        let managedId: string;
        try {
            const first = await press({ poolId, start: false });
            expect(first.status, JSON.stringify(first.body)).toBe(200);
            const guest = await joined(first.body.machine.id);
            managedId = guest.managedId;
            expect((await guest.ask({ requestId: first.requestId })).status).toBe(200);
            await worker.settled();
        } finally { stopObserving(); }
        expect(web.creates()).toBe(target);
        // Initial admission and one pool count per successful creation, including the one that reaches the target.
        expect(counts).toBe(1 + target);
        const current = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
            action: 'machines.managed.delete', requestId: randomUUID(),
            input: { homeId, managedId, intent: 'delete', when: 'now', expectedRevision: current.intentRevision, reviewedDependencies: true } } });
        await worker.settled();
        expect(web.creates()).toBe(target + 1);
        expect(web.servers.size).toBe(target);
    } finally { await worker.stop(); }
}, 90_000);

async function openKeepReadyPool(keepReadyMachines: number, maximumMachines = 6) {
    const journey = await openPress();
    onTestFinished(() => journey.ssh.close());
    const poolId = randomUUID();
    const name = plainPrivateLabel('Build Pool');
    const member = { presetId: journey.preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines, ...(keepReadyMachines ? { keepReadyMachines } : {}) };
    const pool = await journey.post(journey.person, '/v1/machines/pools/create', { poolId, name, members: [member] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    return { ...journey, poolId, name, member, pool };
}

it.each(['setup fails', 'provider refuses'] as const)('does not try a failed fill again while the first computer awaits its first report: %s', async kind => {
    const { poolId, press, ssh, web, request, onError } = await openKeepReadyPool(3);
    let refusedCreates = 0;
    let firstId: number | undefined;
    ssh.state.onCommand = (step, id) => {
        firstId ??= id;
        if (id === firstId && step === 'service') return { status: 0, stdout: JSON.stringify({ ok: true }) };
        if (kind === 'setup fails' && id !== firstId && step === 'useradd') return { status: 1, stdout: 'dedicated_identity_unsupported\n' };
    };
    const worker = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, onError, fallbackPollMs: 50, fetch: async (url, init) => {
        const path = new URL(url instanceof Request ? url.url : url).pathname;
        if (kind === 'provider refuses' && init?.method === 'POST' && path === '/v1/servers' && web.creates() >= 1) {
            refusedCreates++;
            return Response.json({ error: { code: 'resource_limit_exceeded', message: 'server limit reached' } }, { status: 403 });
        }
        return await request(url, init);
    } });
    const tries = () => web.creates() - 1 + refusedCreates;
    try {
        const first = await press({ poolId, start: false });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        await vi.waitFor(() => { expect(tries()).toBeGreaterThan(0); }, { timeout: 20_000 });
        const message = kind === 'setup fails' ? 'dedicated_identity_unsupported' : 'credential_unavailable';
        await vi.waitFor(() => {
            expect(onError.mock.calls.map(([error]) => `${error?.code} ${error}`).join(' ')).toContain(message);
        }, { timeout: 20_000 });
        const readFirst = () => db.managedMachine.findUniqueOrThrow({
            where: { id: first.body.machine.id }, include: { enrolledMachine: true },
        });
        expect((await readFirst()).enrolledMachine?.daemonStateVersion).toBe(0);
        // General looks keep resuming a computer that has yet to report. Revisit it after the refusal settles.
        await new Promise(resolve => setTimeout(resolve, 12_000));
        for (let look = 0; look < 4; look++) {
            worker.wake();
            await new Promise(resolve => setTimeout(resolve, 1_500));
        }
        expect((await readFirst()).enrolledMachine?.daemonStateVersion).toBe(0);
        expect(tries()).toBe(1);
    } finally { await worker.stop(); }
}, 90_000);

it('keeps the raised target when Save asks after the Home has filled its last place', async () => {
    const { poolId, person, post, press, member, name, pool, joined, ssh, web, startWorker } = await openKeepReadyPool(3);
    const held = Promise.withResolvers<void>();
    const serverIds: number[] = [];
    ssh.state.onCommand = async (step, serverId) => {
        if (!serverIds.includes(serverId)) serverIds.push(serverId);
        if (serverIds.indexOf(serverId) === 2 && step === 'installation-public-key') await held.promise;
    };
    const worker = startWorker();
    try {
        const first = await press({ poolId, start: false, keepReady: true });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const guest = await joined(first.body.machine.id);
        expect((await guest.ask({ requestId: first.requestId })).status).toBe(200);
        await vi.waitFor(() => expect(web.creates()).toBe(3), { timeout: 30_000 });

        const saved = await post(person, '/v1/machines/pools/update', {
            poolId, name, expectedRevision: pool.body.pool.revision, members: [{ ...member, keepReadyMachines: 4 }],
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        expect(saved.body.pool.members[0].machines.length).toBeLessThan(3);

        held.resolve();
        await worker.settled();
        expect(web.creates()).toBe(4);

        // Save asked while the projection was short. Its request can arrive after the Home reaches four.
        expect(await press({ poolId, start: false, keepReady: true })).toMatchObject({
            status: 409, body: { code: POOL_KEEP_READY_MET },
        });
        await worker.settled();
        expect(web.creates()).toBe(4);
        expect(web.servers.size).toBe(4);
    } finally { held.resolve(); await worker.stop(); }
}, 90_000);

it.each([1, 2])('fills Keep ready with a restricted computer already allocated (maximum %i)', async maximum => {
    const { poolId, person, post, press, member, name, pool, preset, joined, web, startWorker } = await openKeepReadyPool(0, maximum);
    const worker = startWorker();
    try {
        const first = await press({ poolId, start: false });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const guest = await joined(first.body.machine.id);
        expect((await guest.ask({ requestId: first.requestId })).status).toBe(200);
        await worker.settled();
        await db.machine.update({ where: { id: guest.machineId }, data: { accessClass: 'restricted' } });
        const saved = await post(person, '/v1/machines/pools/update', {
            poolId, name, expectedRevision: pool.body.pool.revision, members: [{ ...member, keepReadyMachines: 1 }],
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const presses = await Promise.all([press({ poolId, start: false, keepReady: true }), press({ poolId, start: false, keepReady: true })]);
        expect(presses.map(({ status, body }) => status === 200 ? 'admitted' : body.code).sort())
            .toEqual(maximum === 1 ? ['preset_limit_reached', 'preset_limit_reached'] : ['admitted', POOL_KEEP_READY_MET].sort());
        await worker.settled();
        expect(web.creates()).toBe(maximum);
    } finally { await worker.stop(); }
}, 90_000);

it('uses the lowered Keep ready target after in-flight provisioning', async () => {
    const { person, preset, post, press, web, ssh, startWorker } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const name = plainPrivateLabel('Build Pool');
    const member = { presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 5 };
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name, members: [{ ...member, keepReadyMachines: 5 }] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    let release!: () => void;
    const provisioning = new Promise<void>(resolve => { release = resolve; });
    ssh.state.onCommand = async step => { if (step === 'installation-public-key') await provisioning; };
    const worker = startWorker();
    try {
        const first = await press({ poolId, start: false });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        await vi.waitFor(() => { expect(web.creates()).toBe(1); }, { timeout: 20_000 });
        const changed = await post(person, '/v1/machines/pools/update', {
            poolId, name, expectedRevision: pool.body.pool.revision, members: [{ ...member, keepReadyMachines: 1 }],
        });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
        release();
        await worker.settled();
        expect(web.creates()).toBe(1);
    } finally { release(); await worker.stop(); }
}, 60_000);

async function queuePoolWorkflow(accountId: string, poolId: string) {
    const automation = await createAutomation({ accountId, input: {
        automationId: randomUUID(), name: 'On the Pool', enabled: true, assignments: [], triggers: [],
        executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
            poolTarget: { homeId, poolId } },
    } });
    const run = await runAutomationNow({ accountId, automationId: automation.id, idempotencyKey: randomUUID(),
        io: { in: () => ({ fetchSockets: async () => [] }) } });
    return run!.id;
}

it.each(['accepted work', 'a queued Workflow', 'accepted work after provider loss'])('fills Keep ready when %s needs a sleeping Pool computer', async need => {
    const { person, preset, post, press, joined, placed, web, ssh, startWorker } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const name = plainPrivateLabel('Build Pool');
    const member = { presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 5, keepReadyMachines: 1 };
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name, members: [member] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    const worker = startWorker();
    try {
        const first = await press({ poolId, start: false });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const guest = await joined(first.body.machine.id);
        expect((await guest.ask({ requestId: first.requestId })).status).toBe(200);
        await worker.settled();
        const accountId = preset.account.id;
        const { id, intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: guest.managedId } });
        const addWork = await openWorkForServer(accountId, guest.machineId);
        await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'suspend', when: 'now', expectedRevision: intentRevision } } });
        const [firstServer] = web.servers.keys();
        const power = () => web.servers.get(firstServer!)?.power;
        await vi.waitFor(() => { expect(power()).toBe('off'); }, { timeout: 10_000 });
        await worker.settled();
        await db.machine.update({ where: { id: guest.machineId }, data: { active: false } });
        const changed = await post(person, '/v1/machines/pools/update', {
            poolId, name, expectedRevision: pool.body.pool.revision, members: [{ ...member, keepReadyMachines: 3 }],
        });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
        await worker.settled();
        expect(web.creates()).toBe(1);

        const gone = need === 'accepted work after provider loss';
        if (gone) web.servers.delete(firstServer!);
        if (need === 'a queued Workflow') {
            expect(await placed(await queuePoolWorkflow(accountId, poolId))).toBe(guest.machineId);
        } else {
            await addWork('result');
            emitHostedPresetWake({ kind: 'machine', machineId: guest.machineId, acceptedWork: true });
        }
        if (gone) {
            await vi.waitFor(async () => {
                expect((await db.managedMachine.findUniqueOrThrow({ where: { id } })).allocation).toBe('confirmed-absent');
            }, { timeout: 10_000 });
        } else {
            await vi.waitFor(() => { expect(power()).toBe('on'); }, { timeout: 10_000 });
        }
        await worker.settled();
        expect(web.creates()).toBe(gone ? 4 : 3);
        expect(web.servers.size).toBe(3);
    } finally { await worker.stop(); }
}, 90_000);

it('fills Keep ready when the first queued Workflow needs a new Pool computer', async () => {
    const { person, preset, post, placed, web, ssh, startWorker } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Build Pool'), members: [{
        presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 5, keepReadyMachines: 3,
    }] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    const worker = startWorker();
    try {
        const accountId = preset.account.id;
        const machineId = await placed(await queuePoolWorkflow(accountId, poolId));
        await worker.settled();
        expect(web.creates()).toBe(3);

        const { id, intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { enrolledMachineId: machineId } });
        await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId, input: {
            action: 'machines.managed.delete', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'delete', when: 'now', expectedRevision: intentRevision, reviewedDependencies: true } } });
        await worker.settled();
        expect(web.creates()).toBe(4);
        expect(web.servers.size).toBe(3);
    } finally { await worker.stop(); }
}, 90_000);

it('stays at Keep ready two after two parallel needs on one Account', async () => {
    const { person, preset, post, press, joined, web, ssh, startWorker } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Build Pool'), members: [{
        presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 5, keepReadyMachines: 2,
    }] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);
    const needs = await Promise.all([press({ poolId, start: false }), press({ poolId, start: false })]);
    for (const need of needs) expect(need.status, JSON.stringify(need.body)).toBe(200);
    const worker = startWorker();
    try {
        for (const need of needs) {
            const guest = await joined(need.body.machine.id);
            expect((await guest.ask({ requestId: need.requestId })).status).toBe(200);
        }
        await worker.settled();
        expect(web.creates()).toBe(2);
        expect(new Set(needs.map(need => need.body.machine.id)).size).toBe(2);
    } finally { await worker.stop(); }
}, 90_000);

it('carries a missing Home sign-in address to the person and the Workflow without creating a server', async () => {
    delete process.env.HAPPIER_CANONICAL_SERVER_URL;
    delete process.env.HAPPIER_PUBLIC_SERVER_URL;
    const { person, web, ssh, preset, startWorker, runState, press, computers, shown } = await openPress();
    const worker = startWorker();
    try {
        expect((await press({ start: false })).status).toBe(200);
        const run = await preset.admitRun();
        worker.wake();
        await vi.waitFor(async () => {
            expect(await runState(run.id)).toMatchObject({ state: 'failed' });
        }, { timeout: 10_000 });
        await vi.waitFor(async () => {
            const [computer] = await computers();
            expect((await shown(computer!.id)).machine.homeCreation).toEqual({ errorCode: 'home_sign_in_address_missing' });
        }, { timeout: 3_000 });
        await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                payload: { operation: 'get', runId: run.id },
                headers: { authorization: `Bearer ${person}`, 'x-happier-account-stored-content-protocol': '4' } });
            expect(response.statusCode).toBe(422);
            expect(response.json()).toMatchObject({ error: 'home_sign_in_address_missing' });
        }, { authentication: 'real' });
        expect(await runState(run.id)).toMatchObject({ errorCode: 'home_sign_in_address_missing' });
        expect(web.creates()).toBe(0);
        expect(ssh.steps).toEqual([]);
    } finally { await worker.stop(); await ssh.close(); }
}, 40_000);

it('publishes the Home address saved in Reach and starts a server for a Run with it', async () => {
    delete process.env.HAPPIER_CANONICAL_SERVER_URL;
    delete process.env.HAPPIER_PUBLIC_SERVER_URL;
    const { web, ssh, preset, signIn, startWorker, placed } = await openPress();
    onTestFinished(() => ssh.close());
    const owner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const authorization = `Bearer ${await signIn(owner.id)}`;
    const homeConnectionDescriptorContinuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
    const address = 'https://home.example.test';
    await withAuthenticatedTestApp(app => {
        registerHomeSettingsRoutes(app, { homeConnectionDescriptorContinuityStore,
            authEmailDelivery: { isReady: async () => false, deliver: async () => { throw new Error('No mail in this journey'); } } });
        featuresRoutes(app, { homeConnectionDescriptorContinuityStore });
    }, async app => {
        const readDescriptor = () => app.inject({ method: 'GET', url: '/v1/features/authenticated', headers: { authorization } });
        expect((await readDescriptor()).json().homeConnectionDescriptor).toBeUndefined();
        const saved = await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('home.settings.set', 'POST'),
            headers: { authorization }, payload: { expectedRevision: 0, values: { HAPPIER_PUBLIC_SERVER_URL: address } } });
        expect(saved.statusCode, saved.body).toBe(200);
        const features = await readDescriptor();
        expect(features.statusCode, features.body).toBe(200);
        expect(features.json().homeConnectionDescriptor).toMatchObject({
            homeServerIdentityId: homeId, canonicalServerUrl: address, endpoints: [{ kind: 'https', url: address }],
        });
    }, { authentication: 'real' });
    const worker = startWorker();
    try {
        const run = await preset.admitRun();
        worker.wake();
        expect(await placed(run.id)).toBeTruthy();
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); }
}, 40_000);

it('enrolls a new hosted computer through moved HTTPS Reach after its fixed sign-in address goes offline', async () => {
    delete process.env.HAPPIER_CANONICAL_SERVER_URL;
    delete process.env.HAPPIER_PUBLIC_SERVER_URL;
    const hostname = 'home.example.test';
    const tls = await createEphemeralTlsServerFixture({ additionalDnsNames: [hostname] });
    onTestFinished(() => tls.cleanup());
    const [ca, cert, key] = await Promise.all([tls.caCertificatePath, tls.leafCertificatePath, tls.privateKeyPath].map(path => readFile(path)));
    const listening = createServer().listen(0, '127.0.0.1');
    await once(listening, 'listening');
    const closeOldEndpoint = () => new Promise<void>((resolve, reject) => listening.close(error => error ? reject(error) : resolve()));
    onTestFinished(async () => { if (listening.listening) await closeOldEndpoint(); });
    const oldEndpoint = listening.address();
    if (!oldEndpoint || typeof oldEndpoint === 'string') throw new Error('Expected the old address to bind a TCP port');
    const signInAddress = `https://${hostname}:${oldEndpoint.port}`;
    const requestHome = (url: URL, init?: { headers: Record<string, string>; payload: Record<string, unknown> }) =>
        new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
            const upload = init ? JSON.stringify(init.payload) : undefined;
            // Stub DNS only. Use a real TLS handshake and validate the certificate for the published hostname.
            const request = httpsRequest(url, { ca, lookup: (_host, options, callback) => lookup('127.0.0.1', options, callback),
                ...(init ? { method: 'POST', headers: { ...init.headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(upload!) } } : {}) },
            response => {
                const chunks: Buffer[] = [];
                response.on('data', chunk => chunks.push(chunk));
                response.on('error', reject);
                response.on('end', () => resolve({ statusCode: response.statusCode!, body: Buffer.concat(chunks).toString('utf8') }));
            });
            request.on('error', reject);
            request.end(upload);
        });
    const enrolledAt: string[] = [];
    const journey = await openServerJourney('hetzner', { sendGuestRegistration: async ({ homeTarget, headers, payload }) => {
        const input = parseHomeTargetInput(homeTarget);
        if (input.kind !== 'descriptor') throw new Error('Expected the Home descriptor from hosted enrollment');
        const { applicationUrl } = resolveHomeTargetFromDescriptor(input);
        const response = await requestHome(new URL('/v1/machines', applicationUrl), { headers, payload });
        if (response.statusCode === 200) enrolledAt.push(applicationUrl);
        return response;
    } });
    onTestFinished(() => journey.ssh.close());
    const owner = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const ownerToken = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const headers = { authorization: `Bearer ${ownerToken}` };
    const homeConnectionDescriptorContinuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
    await withAuthenticatedTestApp(app => {
        registerHomeSettingsRoutes(app, { homeConnectionDescriptorContinuityStore,
            authEmailDelivery: { isReady: async () => false, deliver: async () => { throw new Error('No mail in this journey'); } } });
        featuresRoutes(app, { homeConnectionDescriptorContinuityStore });
        machinesRoutes(app);
    }, async app => {
        const bound = await app.listen({ host: '127.0.0.1', port: 0 });
        const reachAddress = `https://${hostname}:${new URL(bound).port}`;
        const save = (address: string, expectedRevision: number) => app.inject({ method: 'POST',
            url: homeDomainActionPathForMethod('home.settings.set', 'POST'), headers,
            payload: { expectedRevision, values: { HAPPIER_PUBLIC_SERVER_URL: address } } });
        const first = await save(signInAddress, 0);
        expect(first.statusCode, first.body).toBe(200);
        const moved = await save(reachAddress, first.json().revision);
        expect(moved.statusCode, moved.body).toBe(200);
        const features = await app.inject({ method: 'GET', url: '/v1/features/authenticated', headers });
        expect(features.json().homeConnectionDescriptor).toMatchObject({
            canonicalServerUrl: signInAddress, endpoints: [{ kind: 'https', url: reachAddress }],
        });
        await closeOldEndpoint();
        await expect(requestHome(new URL(signInAddress))).rejects.toMatchObject({ code: 'ECONNREFUSED' });
        const worker = journey.startWorker();
        try {
            const run = await journey.preset.admitRun();
            worker.wake();
            expect(await journey.placed(run.id)).toBeTruthy();
            expect(enrolledAt).toEqual([reachAddress]);
            expect(journey.web.creates()).toBe(1);
        } finally { await worker.stop(); }
    }, { authentication: 'real', https: { cert, key } });
}, 40_000);

it.each(['scheduled Run', 'person’s Create'] as const)('ends a %s as soon as the guest cannot reach Home', async entry => {
    // The guest has spent its enrollment budget. The Home's later start deadline stays in the future.
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, onError, startWorker, runState, press, computers, shown, joined, placed } = await openPress();
    ssh.state.onCommand = step => step === 'enroll-remote' ? guestCannotSignIn('deadline_elapsed') : undefined;
    const worker = startWorker();
    try {
        const run = entry === 'scheduled Run' ? await preset.admitRun() : undefined;
        if (run) worker.wake();
        else expect((await press({ start: false })).status).toBe(200);

        await vi.waitFor(() => {
            expect(onError.mock.calls.map(([error]) => error)).toContainEqual(expect.objectContaining({
                code: 'home_not_guest_reachable',
                details: expect.objectContaining({ kind: 'managedGuestHome', homeOrigin: 'https://home.example.test' }),
            }));
        }, { timeout: 20_000 });
        const { id, enrolledMachineId } = (await computers())[0]!;
        await vi.waitFor(async () => {
            const failure = run ? await runState(run.id) : (await shown(id)).machine.homeCreation;
            expect(failure).toEqual(run ? expect.objectContaining({ state: 'failed', errorCode: 'home_not_guest_reachable' })
                : { errorCode: 'home_not_guest_reachable' });
            const copy = readWorkflowOperationProblemCopyV1(WorkflowOperationErrorCodeV1Schema.parse(failure.errorCode));
            expect(copy.key).toBe('managedMachines.creation.homeNotGuestReachable');
        }, { timeout: 20_000 });
        await vi.waitFor(() => { expect([...web.servers.values()].map(server => server.power)).toEqual(['off']); }, { timeout: 20_000 });
        await vi.waitFor(async () => {
            expect((await shown(id)).machine).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
        }, { timeout: 20_000 });

        ssh.state.onCommand = undefined;
        if (run) {
            const retry = await preset.admitRun();
            worker.wake();
            expect(await placed(retry.id)).toBe(enrolledMachineId);
        } else {
            const { intentRevision } = (await computers())[0]!;
            await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
                action: 'machines.managed.power.set', requestId: randomUUID(),
                input: { homeId, managedId: id, intent: 'start', when: 'now', expectedRevision: intentRevision } } });
            const guest = await joined(id);
            expect(guest.machineId).toBe(enrolledMachineId);
            const { creation } = (await guest.ask()).body;
            expect((await guest.ask({ requestId: creation.requestId })).status).toBe(200);
            expect((await shown(id)).machine.homeCreation).toEqual({});
        }
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it.each(['same key', 'different key', 'unknown'] as const)('reconciles a cancelled Pool start after a lost create reply (%s)', async evidence => {
    const { account, person, preset, post, press, ssh } = await openPress();
    onTestFinished(() => ssh.close());
    const poolId = randomUUID();
    const pool = await post(person, '/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Build Pool'), members: [
        { presetId: preset.presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 1, maximumMachines: 1 },
    ] });
    expect(pool.status, JSON.stringify(pool.body)).toBe(200);

    const ref = { service: { ...hostedServerProviders.hetzner.provider, localId: 'hetzner-account' }, accountId: 'fixture-project' };
    const replacement = 'replacement-fixture-token';
    const writeKey = (value: string, expectedCredentialRevision: string | null) => mutateQualifiedConnectedServiceCredential({
        accountId: account.id, ref, authenticationModeId: 'api-key',
        ...(expectedCredentialRevision === null
            ? { expectedCredentialRevision }
            : { expectedCredentialRevision, expectedConfigurationRevision: null }),
        content: { t: 'plain', v: { v: 1, values: { token: value } } }, metadata: { scopes: [] },
    });
    const linked = await writeKey(token, null);
    if (linked.status !== 'written') throw new Error(`Could not connect fixture project: ${linked.status}`);
    const secret = await db.savedSecretResource.findFirstOrThrow({ where: { ownerAccountId: account.id } });
    await db.savedSecretResource.update({ where: { id: secret.id }, data: { storedContent: encodeSensitiveContentForAtRestStorage({
        contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', secret.id, 'v1'],
        contentSchema: SavedSecretResourceStoredContentV1Schema,
        content: { t: 'plain', v: { v: 3, name: 'Hetzner', kind: 'token', source: { kind: 'qualified-connected-account', ref },
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } },
    }) } });

    const started = await press({ start: false, poolId });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const { id: managedId, intentRevision: expectedIntentRevision } = started.body.machine;
    const originalProject = createHostedServerProviderWeb('hetzner', token, { onCreate: server => {
        if (evidence !== 'different key') originalProject.servers.delete(server.id);
    } });
    originalProject.state.loseCreateAnswer = true;
    const replacementProject = createHostedServerProviderWeb('hetzner', replacement);
    const fetchProvider: typeof fetch = async (url, init) => {
        if (evidence === 'unknown' && new URL(String(url)).pathname === '/v1/primary_ips') {
            originalProject.calls.push('GET /primary_ips');
            return Response.json({ primary_ips: [{ id: 7 }], meta: { pagination: { next_page: null } } });
        }
        return await (new Headers(init?.headers).get('authorization') === `Bearer ${replacement}` ? replacementProject : originalProject).fetch(url, init);
    };
    const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    const onError = vi.fn();
    const worker = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: fetchProvider, onError });
    try {
        await worker.settled();
        expect(originalProject.calls, JSON.stringify(onError.mock.calls.map(([error]) => error?.code))).toEqual(['POST /servers']);
        expect(await read()).toMatchObject({ creationState: 'active', allocation: 'may-exist' });
        expect((await press({ start: false, poolId })).status).toBe(409);
        if (evidence === 'different key') {
            expect(await writeKey(replacement, linked.credentialRevision)).toMatchObject({ status: 'written' });
        }
        const cancelled = await post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'), { homeId, managedId, expectedIntentRevision });
        expect(cancelled).toMatchObject({ status: 200, body: { machine: { creationState: 'canceled', allocation: 'may-exist' } } });
        worker.wake();
        await worker.settled();
        const reconciledProject = evidence === 'different key' ? replacementProject : originalProject;
        expect(reconciledProject.calls).toContain('GET /primary_ips');
        if (evidence === 'different key') expect(originalProject.servers.size).toBe(1);
        const allocation = evidence === 'same key' ? 'confirmed-absent' : 'may-exist';
        expect(await read()).toMatchObject({ creationState: 'canceled', allocation });

        const calls = () => [...originalProject.calls, ...replacementProject.calls];
        const before = calls();
        const primaryIpLookups = () => reconciledProject.calls.filter(call => call === 'GET /primary_ips').length;
        const lookups = primaryIpLookups();
        for (let pass = 0; pass < 2; pass++) {
            worker.wake();
            await worker.settled();
        }
        if (evidence === 'same key') expect(calls()).toEqual(before);
        else expect(primaryIpLookups()).toBe(lookups + 2);
        expect(await read()).toMatchObject({ creationState: 'canceled', allocation });
        expect(calls().filter(call => call.startsWith('DELETE '))).toEqual([]);
        expect(originalProject.creates() + replacementProject.creates()).toBe(1);
    } finally { await worker.stop(); }
    expect((await press({ start: false, poolId })).status).toBe(evidence === 'same key' ? 200 : 409);
}, 60_000);

it('deletes the server that finishes creating after Cancel and a lifecycle pass', async () => {
    const { web, ssh, request, person, post, press } = await openPress();
    onTestFinished(() => ssh.close());
    const createSent = createDeferred<void>();
    const finishCreate = createDeferred<void>();
    const fetchProvider: typeof fetch = async (url, init) => {
        if (new URL(String(url)).pathname === '/v1/servers' && init?.method === 'POST') {
            createSent.resolve();
            await finishCreate.promise;
        }
        return await request(url, init);
    };
    const worker = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, fetch: fetchProvider, onError: vi.fn() });
    try {
        await worker.settled();
        const started = await press({ start: false });
        expect(started.status, JSON.stringify(started.body)).toBe(200);
        const { id: managedId, intentRevision: expectedIntentRevision } = started.body.machine;
        const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        await createSent.promise;
        expect(await read()).toMatchObject({ creationState: 'active', allocation: 'may-exist' });

        // The enrolled-machine sweep starts only after the drain's orphan pass has completed.
        const sweep = pauseSqliteRequest(request => request.model === 'ManagedMachine'
            && request.action === 'findMany' && selectsField(request, 'enrolledMachine'));
        let allocationWhileCreating: string;
        let callsWhileCreating: string[];
        try {
            const cancelled = await post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'), { homeId, managedId, expectedIntentRevision });
            expect(cancelled).toMatchObject({ status: 200, body: { machine: { creationState: 'canceled', allocation: 'may-exist' } } });
            await sweep.reached;
            allocationWhileCreating = (await read()).allocation;
            callsWhileCreating = [...web.calls];
        } finally { sweep.restore(); }

        finishCreate.resolve();
        await worker.settled();
        worker.wake();
        await worker.settled();

        expect(web.creates()).toBe(1);
        expect(web.calls.filter(call => call.startsWith('DELETE /servers/'))).toHaveLength(1);
        expect(web.servers.size).toBe(0);
        expect(await read()).toMatchObject({ creationState: 'canceled', allocation: 'confirmed-absent' });
        expect(allocationWhileCreating).toBe('may-exist');
        expect(callsWhileCreating).toEqual([]);
    } finally { finishCreate.resolve(); await worker.stop(); }
}, 60_000);

it('makes the computer a person pressed for and hands it their Start once, with every other device off', async () => {
    const { web, ssh, startWorker, account, preset, runState, person, signIn, post, press, joined, agentStart, computers, shown, onError } = await openPress();
    const worker = startWorker();
    try {
        await db.managedMachinePreset.update({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
        const pressed = await press();
        expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
        expect(pressed.body.machine).toMatchObject({ homeCreation: { pending: true } });
        expect(JSON.stringify(pressed.body.machine)).not.toContain(agentStart.initialInput.text);
        const { managedId, machineId, own, ask } = await joined();

        // Only the computer itself may ask, never another sign-in of the same person or somebody else's.
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const token of [person, await signIn(stranger.id)]) expect((await ask(undefined, token)).status).toBe(403);
        const waiting = { creation: { managedId, requestId: pressed.requestId, agentStart } };
        expect(await ask()).toEqual({ status: 200, body: waiting });
        // The computer lost its connection before it could start: it gets the same request again.
        expect(await ask()).toEqual({ status: 200, body: waiting });
        expect(await press({ requestId: pressed.requestId })).toMatchObject({ status: 200, body: { machine: { id: managedId } } });

        const born = await post(own, '/v1/sessions', { tag: randomUUID(), metadataLayoutVersion: 1, encryptionMode: 'plain',
            sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1 } }, dataEncryptionKey: null,
            managedCreation: { homeId, managedId } });
        expect(born.status, JSON.stringify(born.body)).toBe(200);
        expect(await ask()).toEqual({ status: 200, body: { creation: null } });
        expect(await post(person, managedMachineActionEndpointPathV1('machines.managed.birth.get'), { homeId, managedId }))
            .toEqual({ status: 200, body: { source: { kind: 'session', sessionId: born.body.session.id } } });
        expect(await db.session.findUniqueOrThrow({ where: { id: born.body.session.id } })).toMatchObject({ accountId: account.id });
        // Nothing of the request stays behind.
        expect(JSON.stringify(await computers())).not.toContain(agentStart.initialInput.text);
        expect((await shown(managedId)).machine).toMatchObject({ enrolledMachineId: machineId });
        expect((await shown(managedId)).machine.homeCreation).toEqual({});
        worker.wake();
        await worker.settled();
        expect(onError).not.toHaveBeenCalled();

        const [{ intentRevision }] = await computers();
        const stopped = await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent: 'stop', when: 'now', expectedRevision: intentRevision } } });
        expect(stopped).toMatchObject({ machine: { id: managedId } });
        await vi.waitFor(() => { expect([...web.servers.values()].map(server => server.power)).toEqual(['off']); }, { timeout: 10_000 });
        await worker.settled();

        const byHand = await press({ reuse: true, run: randomUUID() });
        expect(byHand).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });
        const scheduled = await preset.admitRun();
        worker.wake();
        await vi.waitFor(async () => {
            expect(await runState(scheduled.id)).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached', assignments: [] });
        });
        expect([...web.servers.values()].map(server => server.power)).toEqual(['off']);
        expect(await computers()).toMatchObject([{ id: managedId, enrolledMachineId: machineId }]);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it('refuses another person, a full Preset and a press on it before anything is made', async () => {
    const { web, ssh, preset, startWorker, press, signIn, computers } = await openPress();
    const worker = startWorker();
    try {
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect((await press({ token: await signIn(stranger.id) })).status).toBeGreaterThanOrEqual(400);
        expect(await computers()).toHaveLength(0);
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
        expect((await press()).status).toBe(200);
        expect(await press()).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });
        await worker.settled();
        expect(await computers()).toHaveLength(1);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it('makes no computer for a Run started by hand while the Account gives new ones restricted access', async () => {
    const { web, ssh, preset, press, computers } = await openPress();
    try {
        await db.account.update({ where: { id: preset.account.id }, data: { cloudMachineDefaultAccess: 'restricted' } });
        expect(await press({ start: false, reuse: true })).toMatchObject({ status: 409, body: { code: 'full_access_required' } });
        expect(await computers()).toHaveLength(0);
        expect(web.creates()).toBe(0);
    } finally { await ssh.close(); }
}, 90_000);

it.each(['absent', 'unknown', 'changed key'] as const)('reconciles an unanswered canceled creation before the next Start (%s)', async outcome => {
    const { web, ssh, preset, press, post, person } = await openPress();
    const rotatedToken = 'changed-provider-team-token';
    const provider = outcome === 'changed key' ? createHostedServerProviderWeb('hetzner', rotatedToken) : web;
    const tokenResourceId = randomUUID();
    const storedSecret = (resourceId: string, value: PluginJsonValueV2) => encodeSensitiveContentForAtRestStorage({
        contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
        contentSchema: SavedSecretResourceStoredContentV1Schema, content: { t: 'plain', v: value },
    });
    let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
    try {
        await db.managedMachinePreset.update({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
        if (outcome === 'changed key') {
            const accountId = preset.account.id;
            const link = await db.savedSecretResource.findFirstOrThrow({ where: { ownerAccountId: accountId } });
            const ref = { service: { pluginId: HETZNER_PLUGIN_ID, localId: ACCOUNT_ID }, accountId: 'original-team' };
            expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, {
                accountId, resourceId: tokenResourceId, displayName: 'Hetzner token', kind: 'token', encryptionMode: 'plain',
                storedContent: { t: 'plain', v: { v: 1, name: 'Hetzner token', kind: 'token', value: token } },
                nextSettings: null, profileMutations: [],
                referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
                connectedAccountCredentialMutation: {
                    ref, authenticationModeId: 'token', expectedCredentialRevision: null, metadata: { scopes: [] },
                    savedSecretResourceIds: [tokenResourceId],
                    content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(tokenResourceId) } } },
                },
            }))).toMatchObject({ ok: true });
            await db.savedSecretResource.update({ where: { id: link.id }, data: {
                storedContent: storedSecret(link.id, { v: 3, name: 'Hetzner', kind: 'token',
                    source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] }),
            } });
        }
        const pressed = await press();
        expect(pressed).toMatchObject({ status: 200 });
        const { id: managedId, intentRevision: expectedIntentRevision } = pressed.body.machine;
        expect(await submitManagedAcquire({ homeId, managedId, expectedIntentRevision, requestId: pressed.requestId }))
            .toMatchObject({ submitted: true, machine: { allocation: 'may-exist' } });
        expect(await post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'),
            { homeId, managedId, expectedIntentRevision })).toMatchObject({ status: 200 });
        const canceled = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        expect(canceled).toMatchObject({ creationState: 'canceled', allocation: 'may-exist' });
        if (outcome === 'changed key') {
            await db.savedSecretResource.update({ where: { id: tokenResourceId }, data: {
                storedContent: storedSecret(tokenResourceId, { v: 1, name: 'Hetzner token', kind: 'token', value: rotatedToken }),
                updatedAt: new Date(canceled.createdAt.getTime() + 1),
            } });
        }
        expect(await press()).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });

        const lookups: string[] = [];
        const fetchProvider: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/servers' && url.searchParams.has('label_selector')) {
                lookups.push(url.searchParams.get('label_selector')!);
                if (outcome === 'unknown') return new Response(null, { status: 503 });
            }
            return provider.fetch(input, init);
        };
        worker = startHostedPresetWorker({ redisEnabled: false, fetch: fetchProvider, onError: vi.fn() });
        await worker.settled();
        await worker.stop();
        worker = undefined;
        expect(lookups).toContain(`happier-managed=${managedId}`);
        if (outcome === 'changed key') expect(provider.calls).toContain('GET /servers');
        expect(provider.creates()).toBe(0);
        const next = await press();
        expect(next).toMatchObject(outcome === 'absent'
            ? { status: 200, body: { machine: { allocation: 'unsubmitted' } } }
            : { status: 409, body: { code: 'preset_limit_reached' } });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
            .toMatchObject({ creationState: 'canceled', allocation: outcome === 'absent' ? 'confirmed-absent' : 'may-exist' });
    } finally { await worker?.stop(); await ssh.close(); }
});

it('deletes the server when the person cancels while the provider is still making it', async () => {
    const { web, ssh, request, press, post, person, computers } = await openPress();
    let asked = () => {};
    let go = () => {};
    const creating = new Promise<void>(resolve => { asked = resolve; });
    const open = new Promise<void>(resolve => { go = resolve; });
    const worker = startHostedPresetWorker({ serverRole: 'all', redisEnabled: false, onError: vi.fn(), fallbackPollMs: 50, fetch: async (url, init) => {
        if (init?.method === 'POST' && new URL(String(url)).pathname === '/v1/servers') { asked(); await open; }
        return await request(url, init);
    } });
    try {
        await press();
        await creating;
        const { id: managedId, intentRevision } = (await computers())[0]!;
        expect((await post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'),
            { homeId, managedId, expectedIntentRevision: intentRevision })).status).toBe(200);
        // Time enough for the Home to look for a server that isn't there yet.
        await new Promise(resolve => setTimeout(resolve, 1_000));
        expect(web.creates()).toBe(0);
        go();
        await vi.waitFor(() => { expect(web.creates()).toBe(1); }, { timeout: 10_000 });
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
    } finally { go(); await worker.stop(); await ssh.close(); }
}, 60_000);

it('stops a held Run twice while its computer is being made', async () => {
    const { web, ssh, press, post, person, computers } = await openPress();
    try {
        const runId = randomUUID();
        const pressed = await press({ reuse: true, run: runId });
        expect(pressed).toMatchObject({ status: 200, body: { machine: { homeCreation: { pending: true } } } });
        const { id: managedId, intentRevision: expectedIntentRevision } = pressed.body.machine;
        const stop = () => post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'),
            { homeId, managedId, expectedIntentRevision, runId });
        expect(await stop()).toMatchObject({ status: 200 });
        expect(await stop()).toMatchObject({ status: 200 });
        expect(await computers()).toMatchObject([{ creationState: 'canceled', enrolledMachineId: null }]);
        expect(web.creates()).toBe(0);
    } finally { await ssh.close(); }
}, 90_000);

it('gives a Run started by hand the preset\'s own free computer, and shares the one it makes with later Runs', async () => {
    const after = await openServerAfterItsRun();
    const { web, ssh, preset, worker, machineId, report, finish, placed, computers, row } = after;
    const { press, signIn, joined } = await openPress(after);
    const byHand = (options: { token?: string } = {}) => press({ start: false, reuse: true, ...options });
    try {
        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
        await report('idle');
        const { id: managedId, intentRevision } = await row();
        const free = { status: 200, body: { machine: { id: managedId, enrolledMachineId: machineId } } };
        expect(await press({ reuse: true, run: randomUUID() })).toMatchObject(free);
        await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent: 'stop', when: 'now', expectedRevision: intentRevision } } });
        await vi.waitFor(() => { expect([...web.servers.values()][0]?.power).toBe('off'); }, { timeout: 10_000 });
        await worker.settled();
        const asleep = await byHand();
        expect(asleep).toMatchObject(free);
        // Its own person starts it and the Run on it; the Home keeps nothing of this request.
        expect(asleep.body.machine).toMatchObject({ homePower: true, observation: { power: 'stopped' } });
        expect(asleep.body.machine).not.toHaveProperty('homeCreation');
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect((await byHand({ token: await signIn(stranger.id) })).status).toBeGreaterThanOrEqual(400);
        // A person who asks for a new computer never gets this one.
        expect(await press()).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });

        const running = await preset.admitRun();
        worker.wake();
        expect(await placed(running.id)).toBe(machineId);
        expect(await byHand()).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });
        expect(await computers()).toHaveLength(1);

        await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: null } });
        const made = await byHand();
        expect(made).toMatchObject({ status: 200, body: { machine: { homeCreation: { pending: true } } } });
        const guest = await joined(made.body.machine.id);
        expect((await guest.ask({ requestId: made.requestId })).status).toBe(200);
        await worker.settled();
        await db.machine.update({ where: { id: guest.machineId }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date() } });
        const scheduled = await preset.admitRun();
        worker.wake();
        expect(await placed(scheduled.id)).toBe(guest.machineId);
        expect(web.creates()).toBe(2);
        await finish(running.id);
        await worker.stop();

        // Paid by credits: its own archived computer can't be woken by hand.
        const { launch } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.presetId } });
        const paid = JSON.parse(JSON.stringify(launch));
        delete paid.content.v.hostedProviderSecretRef;
        paid.content.v.funding = { kind: 'home', size: 'small' };
        await db.managedMachinePreset.update({ where: { id: preset.presetId }, data: { launch: paid, simultaneousMaximum: 2 } });
        await db.managedMachine.updateMany({ where: { presetId: preset.presetId }, data: { desired: 'stop', desiredWhen: 'now', bootstrapCredentialRef: Prisma.DbNull } });
        expect(await byHand()).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });
        expect(await computers()).toHaveLength(2);
    } finally { vi.unstubAllEnvs(); await worker.stop(); await ssh.close(); }
}, 120_000);

it('goes on with the same computer when the Home restarts in between, and a computer alone needs no Start', async () => {
    const { web, ssh, startWorker, press, joined, computers, shown } = await openPress();
    let there = false;
    ssh.state.onCommand = async step => { if (step === 'enroll-remote' && !there) { there = true; await new Promise(() => {}); } };
    let worker = startWorker();
    try {
        const { requestId } = await press({ start: false });
        await vi.waitFor(() => { expect(there).toBe(true); }, { timeout: 20_000 });
        await worker.stop();
        worker = startWorker();
        const { managedId, ask } = await joined();
        expect(await ask()).toEqual({ status: 200, body: { creation: { managedId, requestId } } });
        expect((await ask({ requestId: randomUUID() })).status).toBe(409);
        expect(await ask({ requestId })).toEqual({ status: 200, body: { creation: null } });
        expect((await shown(managedId)).machine.homeCreation).toEqual({});
        expect(web.creates()).toBe(1);
        expect(await computers()).toHaveLength(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

it('keeps an existing SSH server without delivering sign-in when Broker custody cannot be verified', async () => {
    const { web, ssh, startWorker, account, press, computers, shown } = await openPress();
    let interrupted = false;
    let release = () => {};
    const blocked = new Promise<void>(resolve => { release = resolve; });
    ssh.state.onCommand = async step => {
        if (step === 'installation-public-key') {
            interrupted = true;
            await blocked;
        }
    };
    let worker = startWorker();
    try {
        expect((await press({ start: false })).status).toBe(200);
        await vi.waitFor(() => { expect(interrupted).toBe(true); }, { timeout: 20_000 });
        await worker.stop();
        const [computer] = await computers();
        expect(web.servers.size).toBe(1);
        expect(ssh.steps).not.toContain('enroll-remote');
        const priorSshSteps = [...ssh.steps];

        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://broker.example.test');
        ssh.state.onCommand = undefined;
        worker = startWorker();
        worker.wake();
        await vi.waitFor(async () => {
            expect((await shown(computer!.id)).machine.homeCreation).toEqual({ errorCode: 'broker_ssh_custody_unverified' });
        }, { timeout: 15_000 });
        await worker.settled();
        expect(ssh.steps).toEqual(priorSshSteps);
        expect(web.calls.filter(call => call.startsWith('DELETE '))).toEqual([]);
        expect(web.servers.size).toBe(1);
        expect(web.creates()).toBe(1);

        const [retained] = await computers();
        await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
            action: 'machines.managed.delete', requestId: randomUUID(),
            input: { homeId, managedId: retained!.id, intent: 'delete', when: 'now', expectedRevision: retained!.intentRevision, reviewedDependencies: true },
        } });
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
    } finally { release(); await worker.stop(); await ssh.close(); vi.unstubAllEnvs(); }
}, 90_000);

it.each(['cancel', 'delete'] as const)('removes the server and never hands out the Start after the person asked for %s', async action => {
    const { web, ssh, startWorker, account, person, post, press, computers } = await openPress();
    let reached = () => {};
    let go = () => {};
    const there = new Promise<void>(resolve => { reached = resolve; });
    const open = new Promise<void>(resolve => { go = resolve; });
    ssh.state.onCommand = async step => { if (step === 'installation-public-key') { reached(); await open; } };
    const worker = startWorker();
    try {
        await press();
        await there;
        const { id: managedId, intentRevision } = (await computers())[0]!;
        const ended = action === 'cancel'
            ? await post(person, managedMachineActionEndpointPathV1('machines.managed.cancel'), { homeId, managedId, expectedIntentRevision: intentRevision })
            : { status: 200, body: await admitManagedControl({ actorAccountId: account.id, custodianAccountId: account.id, input: {
                action: 'machines.managed.delete', requestId: randomUUID(),
                input: { homeId, managedId, intent: 'delete', when: 'now', expectedRevision: intentRevision, reviewedDependencies: true } } }) };
        expect(ended.status, JSON.stringify(ended.body)).toBe(200);
        go();
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
        await worker.settled();
        expect((await computers())[0]).toMatchObject({ enrolledMachineId: null });
        expect(web.creates()).toBe(1);
    } finally { go(); await worker.stop(); await ssh.close(); }
}, 90_000);

it.each([
    { when: 'it never signs in', failing: 'enroll-remote', errorCode: 'machine_registration_unconfirmed', minutes: 10 },
    // Its setup went through, so nothing fails: the time it may have nothing to do is what ends it.
    { when: 'it never reports after its setup', failing: 'service', errorCode: 'provider_unavailable', minutes: 60 },
])('tells the person who pressed why the computer did not come and turns it off when $when', async ({ failing, errorCode, minutes }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - minutes * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, startWorker, press, computers, shown, agentStart } = await openPress(await openServerJourney('hetzner', { retention: { kind: 'unused', afterMs: 30 * 60_000, effect: 'stop' } }));
    ssh.state.onCommand = step => step !== failing ? undefined : failing === 'service' ? { status: 0, stdout: '{"ok":true}\n' } : guestCannotSignIn('tls_error');
    const worker = startWorker();
    try {
        await press();
        await vi.waitFor(() => { expect(ssh.steps).toContain(failing); }, { timeout: 20_000 });
        const { id, enrolledMachineId } = (await computers())[0]!;
        expect((await shown(id)).machine.homeCreation).toEqual({ pending: true });
        // The database keeps its own clock for the day a computer signed in.
        await db.machine.update({ where: { id: enrolledMachineId! }, data: { lastActiveAt: new Date() } });
        vi.useRealTimers();
        // The Home's next look at this computer, for which its timer still counts by the other clock.
        emitHostedPresetWake({ kind: 'machine', machineId: enrolledMachineId! });
        await vi.waitFor(async () => { expect((await shown(id)).machine.homeCreation).toEqual({ errorCode }); }, { timeout: 20_000 });
        await vi.waitFor(() => { expect([...web.servers.values()].map(server => server.power)).toEqual(['off']); }, { timeout: 20_000 });
        expect(JSON.stringify(await computers())).not.toContain(agentStart.initialInput.text);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

describe('a Run started by hand while the preset\'s own computer sleeps', () => {
    const openAsleep = async (options?: Parameters<typeof openServerAfterItsRun>[0]) => {
        const after = await openServerAfterItsRun(options);
        const opened = await openPress(after);
        await db.managedMachinePreset.updateMany({ where: { id: after.preset.presetId }, data: { simultaneousMaximum: 1 } });
        const power = () => [...after.web.servers.values()].map(server => server.power);
        const stop = async () => {
            const { id: managedId, intentRevision } = await after.row();
            await admitManagedControl({ actorAccountId: after.preset.account.id, custodianAccountId: after.preset.account.id, input: {
                action: 'machines.managed.power.set', requestId: randomUUID(),
                input: { homeId, managedId, intent: 'stop', when: 'now', expectedRevision: intentRevision } } });
        };
        await stop();
        await vi.waitFor(() => { expect(power()).toEqual(['off']); }, { timeout: 10_000 });
        await after.worker.settled();
        const { id } = await after.row();
        const run = randomUUID();
        return { ...after, ...opened, id, run, power, stop, byHand: () => opened.press({ reuse: true, run }),
            creation: async () => (await opened.shown(id)).machine.homeCreation };
    };

    it('wakes it, and the computer itself starts the Run once', async () => {
        const { web, ssh, worker, machineId, id, run, power, byHand, creation, joined, press, computers, placed, preset, onError } = await openAsleep();
        try {
            const pressed = await byHand();
            const waiting = { pending: true, run: { runId: run, title: 'Nightly tidy', workflow: 'nightly-tidy' } };
            expect(pressed).toMatchObject({ status: 200, body: { machine: { id, enrolledMachineId: machineId, homeCreation: { pending: true } } } });
            // The same press again, for example from the page after a reload, asks for nothing new.
            expect(await press({ reuse: true, run, requestId: pressed.requestId })).toMatchObject({ status: 200, body: { machine: { id } } });
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
            await worker.settled();
            expect(await creation()).toEqual(waiting);
            // Nobody else gets it meanwhile.
            expect(await press({ reuse: true, run: randomUUID() })).toMatchObject({ status: 409, body: { code: 'preset_limit_reached' } });
            const guest = await joined(id);
            expect((await guest.ask()).body.creation).toMatchObject({ requestId: pressed.requestId, agentStart: { workflowRun: { runId: run } } });
            expect((await guest.ask({ requestId: pressed.requestId })).status).toBe(200);
            expect((await guest.ask()).body).toEqual({ creation: null });
            expect(await creation()).toBeUndefined();
            expect(web.creates()).toBe(1);
            expect(onError).not.toHaveBeenCalled();
            // It is the preset's free computer again.
            await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date() } });
            const next = await preset.admitRun();
            worker.wake();
            expect(await placed(next.id)).toBe(machineId);
            expect(await computers()).toHaveLength(1);
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('lets the Run wait there while a stopped one is still ending', async () => {
        const { ssh, worker, machineId, id, run, power, byHand, joined, preset } = await openAsleep();
        try {
            const accountId = preset.account.id;
            // It was stopped while this computer was away.
            const { count } = await db.automationRun.updateMany({ where: { accountId, managedCreationId: id }, data: { state: 'cancelled', workflowCustodyState: 'pending' } });
            expect(count).toBe(1);
            expect(await byHand()).toMatchObject({ status: 200, body: { machine: { id, homeCreation: { pending: true } } } });
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
            await worker.settled();
            const { agentStart } = (await (await joined(id)).ask()).body.creation;
            expect(agentStart.workflowRun.runId).toBe(run);
            const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: automationAccountCurrentnessSelect }))!;
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
                    document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
                context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
            const admitted = await admitWorkflowRun({ accountId, machineId, runId: run, accountCurrentness, origin: { kind: 'direct' },
                acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: run }, acceptedSnapshot })) });
            const waiting = async () => (await inTx(tx => readAutomationRunClaimExclusionsInTx(tx, { accountId }))).waitingRunIds;
            expect(admitted.run).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached' });
            expect(await waiting()).toEqual([run]);
            await db.automationRun.updateMany({ where: { accountId, managedCreationId: id }, data: { workflowCustodyState: 'settled' } });
            expect(await waiting()).toEqual([]);
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('ends the start when the person stops the computer, and never starts that Run later', async () => {
        const { ssh, worker, id, power, stop, byHand, creation, joined, preset, row } = await openAsleep();
        try {
            await byHand();
            await stop();
            await vi.waitFor(async () => { expect(await row()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } }); }, { timeout: 10_000 });
            await worker.settled();
            expect(power()).toEqual(['off']);
            expect(await creation()).toEqual({ errorCode: 'creation_canceled', run: expect.anything() });
            const { intentRevision } = await row();
            await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
                action: 'machines.managed.power.set', requestId: randomUUID(),
                input: { homeId, managedId: id, intent: 'start', when: 'now', expectedRevision: intentRevision } } });
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
            expect((await (await joined(id)).ask()).body).toEqual({ creation: null });
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('stops a held Run twice and lets its late guest finish waking without taking the Run', async () => {
        const { web, ssh, worker, id, run: runId, power, byHand, creation, joined, post, person, signIn, row } = await openAsleep();
        try {
            expect(await byHand()).toMatchObject({ status: 200, body: { machine: { homeCreation: { pending: true } } } });
            expect(await creation()).toMatchObject({ pending: true, run: { runId } });
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
            const { intentRevision: expectedIntentRevision } = await row();
            const stop = (token = person) => post(token, managedMachineActionEndpointPathV1('machines.managed.cancel'),
                { homeId, managedId: id, expectedIntentRevision, runId });
            const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
            expect((await stop(await signIn(stranger.id))).status).toBeGreaterThanOrEqual(400);
            expect(await stop()).toMatchObject({ status: 200 });
            expect(await stop()).toMatchObject({ status: 200 });
            expect((await (await joined(id)).ask()).body).toEqual({ creation: null });
            expect(await creation()).toEqual({ errorCode: 'creation_canceled', run: expect.objectContaining({ runId }) });
            expect(await db.automationRun.findUnique({ where: { id: runId } })).toBeNull();
            expect(power()).toEqual(['on']);
            expect(web.creates()).toBe(1);
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('keeps why it could not start for the person, and takes the next press', async () => {
        const { web, ssh, worker, run, power, byHand, creation, row } = await openAsleep();
        try {
            web.state.refuseStart = true;
            await byHand();
            await vi.waitFor(async () => { expect(await creation()).toEqual({ errorCode: expect.any(String), run: expect.objectContaining({ runId: run }) }); }, { timeout: 10_000 });
            await worker.settled();
            expect(await row()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
            expect(power()).toEqual(['off']);
            web.state.refuseStart = false;
            expect(await byHand()).toMatchObject({ status: 200, body: { machine: { homeCreation: { pending: true } } } });
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('keeps why for the person when the provider no longer has it, and gives the next press a new one', async () => {
        const { web, ssh, worker, id, run, byHand, creation, computers, preset, press } = await openAsleep();
        try {
            web.servers.clear();
            await byHand();
            await vi.waitFor(async () => { expect(await creation()).toEqual({ errorCode: 'resource_absent', run: expect.objectContaining({ runId: run }) }); }, { timeout: 15_000 });
            await worker.settled();
            const gone = (await computers()).find(row => row.id === id)!;
            expect(gone).toMatchObject({ allocation: 'confirmed-absent', archivedAt: null });
            expect(await press({ reuse: true, run: randomUUID() })).toMatchObject({ status: 200, body: { machine: { id: expect.not.stringMatching(id), homeCreation: { pending: true } } } });
            // The person takes the old one off their list.
            await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
                action: 'machines.managed.retire', requestId: randomUUID(),
                input: { homeId, managedId: id, expectedIntentRevision: gone.intentRevision, manualResponsibility: true } } });
            expect((await computers()).find(row => row.id === id)!.archivedAt).not.toBeNull();
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('tells the person when it is on again and nothing is heard from it', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60 * 60_000 });
        onTestFinished(() => { vi.useRealTimers(); });
        const { ssh, worker, machineId, run, power, byHand, creation, row } = await openAsleep();
        try {
            for (const guest of ssh.guests.values()) guest.service = false;
            ssh.state.onCommand = step => step === 'service' ? { status: 0, stdout: '{"ok":true}\n' } : undefined;
            await byHand();
            await vi.waitFor(() => { expect(power()).toEqual(['on']); }, { timeout: 10_000 });
            await worker.settled();
            vi.useRealTimers();
            emitHostedPresetWake({ kind: 'machine', machineId });
            await vi.waitFor(async () => { expect(await creation()).toEqual({ errorCode: 'daemon_not_running', run: expect.objectContaining({ runId: run }) }); }, { timeout: 20_000 });
            await vi.waitFor(async () => { expect(await row()).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } }); }, { timeout: 10_000 });
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('leaves one that is paid by credits to the page, which wakes it and starts the Run', async () => {
        const { ssh, worker, id, run, power, byHand, creation, row, preset } = await openAsleep();
        try {
            await worker.stop();
            const { launch } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.presetId } });
            const paid = JSON.parse(JSON.stringify(launch));
            delete paid.content.v.hostedProviderSecretRef;
            paid.content.v.funding = { kind: 'home', size: 'small' };
            await db.managedMachinePreset.update({ where: { id: preset.presetId }, data: { launch: paid } });
            const made = JSON.parse(JSON.stringify((await row()).launch));
            made.content.v.funding = { kind: 'home' };
            await db.managedMachine.update({ where: { id }, data: { launch: made, bootstrapCredentialRef: Prisma.DbNull } });
            expect(await byHand()).toMatchObject({ status: 200, body: { machine: { id, homePower: true, observation: { power: 'stopped' } } } });
            expect(await creation()).toBeUndefined();
            expect(await row()).toMatchObject({ desired: 'stop' });
            expect((await row()).admittedActionRequestId).not.toBe(run);
            expect(power()).toEqual(['off']);
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);

    it('gives it to one of two that want it in the same moment, and tells the other', async () => {
        const { web, ssh, worker, run, byHand, press, creation } = await openAsleep();
        try {
            const other = randomUUID();
            const answers = await Promise.all([byHand(), press({ reuse: true, run: other })]);
            expect(answers.map(answer => answer.status).sort()).toEqual([200, 409]);
            expect(answers.find(answer => answer.status === 409)!.body.code).toBe('preset_limit_reached');
            expect((await creation()).run.runId).toBe(answers[0].status === 200 ? run : other);
            expect(web.creates()).toBe(1);
        } finally { await worker.stop(); await ssh.close(); }
    }, 90_000);
});

it.each(['a scheduled Run', 'a Run started by hand'])('lets the next Run started by hand finish the one allowed computer that %s could not set up', async first => {
    const tenMinutesAgo = () => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 }); };
    tenMinutesAgo();
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, startWorker, runState, press, computers, shown, joined, placed } = await openPress();
    await db.managedMachinePreset.updateMany({ where: { id: preset.presetId }, data: { simultaneousMaximum: 1 } });
    const byHand = () => press({ start: false, reuse: true });
    const errorCode = 'machine_registration_unconfirmed';
    const power = () => [...web.servers.values()].map(server => server.power);
    /** The time a silent computer gets passes; the server goes off. */
    const givesUp = async (settled: () => Promise<void>) => {
        const tries = ssh.steps.filter(step => step === 'enroll-remote').length;
        await vi.waitFor(() => { expect(ssh.steps.filter(step => step === 'enroll-remote').length).toBeGreaterThan(tries); }, { timeout: 20_000 });
        await db.machine.updateMany({ where: { id: (await computers())[0]!.enrolledMachineId! }, data: { lastActiveAt: new Date() } });
        vi.useRealTimers();
        await vi.waitFor(settled, { timeout: 20_000 });
        await vi.waitFor(async () => { expect(await computers()).toMatchObject([{ desired: 'stop', observation: { power: 'stopped' } }]); }, { timeout: 20_000 });
        expect(power()).toEqual(['off']);
    };
    const handStartFailed = async () => { expect((await shown((await computers())[0]!.id)).machine.homeCreation).toEqual({ errorCode }); };
    ssh.state.onCommand = step => step === 'enroll-remote' ? guestCannotSignIn('tls_error') : undefined;
    const worker = startWorker();
    try {
        if (first === 'a scheduled Run') {
            const run = await preset.admitRun();
            worker.wake();
            await givesUp(async () => { expect(await runState(run.id)).toMatchObject({ state: 'failed', errorCode }); });
        } else {
            expect((await byHand()).status).toBe(200);
            await givesUp(handStartFailed);
        }
        const { id, enrolledMachineId } = (await computers())[0]!;

        // It fails again: the person hears the same reason, and it is off again.
        tenMinutesAgo();
        const again = await byHand();
        expect(again).toMatchObject({ status: 200, body: { machine: { id, homeCreation: { pending: true } } } });
        expect(await press({ start: false, reuse: true, requestId: again.requestId })).toMatchObject({ status: 200, body: { machine: { id } } });
        await givesUp(handStartFailed);

        ssh.state.onCommand = undefined;
        const last = await byHand();
        expect(last).toMatchObject({ status: 200, body: { machine: { id, homeCreation: { pending: true } } } });
        const guest = await joined(id);
        expect(guest.machineId).toBe(enrolledMachineId);
        expect((await guest.ask({ requestId: last.requestId })).status).toBe(200);
        expect((await shown(id)).machine).not.toHaveProperty('homeCreation');
        expect(power()).toEqual(['on']);
        expect(web.creates()).toBe(1);

        // It is an ordinary computer of the preset now.
        await worker.settled();
        await db.machine.update({ where: { id: guest.machineId }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date() } });
        const scheduled = await preset.admitRun();
        worker.wake();
        expect(await placed(scheduled.id)).toBe(guest.machineId);
        expect(await computers()).toHaveLength(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it.each(['a scheduled Run', 'the person'])('finishes the setup of a computer that never came online for %s when somebody turns it on', async first => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const { web, ssh, preset, startWorker, press, computers, shown, joined, placed } = await openPress();
    ssh.state.onCommand = step => step === 'enroll-remote' ? guestCannotSignIn('tls_error') : undefined;
    const worker = startWorker();
    try {
        if (first === 'the person') expect((await press({ start: false })).status).toBe(200);
        else { await preset.admitRun(); worker.wake(); }
        await vi.waitFor(() => { expect(ssh.steps.filter(step => step === 'enroll-remote').length).toBeGreaterThan(1); }, { timeout: 20_000 });
        const { id, enrolledMachineId } = (await computers())[0]!;
        await db.machine.update({ where: { id: enrolledMachineId! }, data: { lastActiveAt: new Date() } });
        vi.useRealTimers();
        await vi.waitFor(async () => { expect(await computers()).toMatchObject([{ desired: 'stop', observation: { power: 'stopped' } }]); }, { timeout: 20_000 });
        await worker.settled();

        ssh.state.onCommand = undefined;
        await admitManagedControl({ actorAccountId: preset.account.id, custodianAccountId: preset.account.id, input: {
            action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId: id, intent: 'start', when: 'now', expectedRevision: (await computers())[0]!.intentRevision } } });
        expect((await shown(id)).machine.homeCreation).toEqual({ pending: true });
        const guest = await joined(id);
        expect(guest.machineId).toBe(enrolledMachineId);
        const { creation } = (await guest.ask()).body;
        expect(creation).toMatchObject({ managedId: id });
        expect((await guest.ask({ requestId: creation.requestId })).status).toBe(200);
        expect((await shown(id)).machine).toMatchObject({ desired: 'start' });
        expect(web.creates()).toBe(1);

        // One made for the preset's Runs is still theirs; one a person made stays that person's.
        await worker.settled();
        await db.machine.update({ where: { id: guest.machineId }, data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: new Date() } });
        const run = await preset.admitRun();
        worker.wake();
        const machineId = await placed(run.id);
        if (first === 'the person') expect(machineId).not.toBe(guest.machineId);
        else expect(machineId).toBe(guest.machineId);
    } finally { await worker.stop(); await ssh.close(); }
}, 120_000);

it('says why a computer cannot be made, removes the server and forgets the Start', async () => {
    const { web, ssh, startWorker, press, computers, shown, agentStart } = await openPress();
    ssh.state.unsupported = true;
    const worker = startWorker();
    try {
        await press();
        await vi.waitFor(async () => { expect((await computers())[0] && (await shown((await computers())[0]!.id)).machine.homeCreation)
            .toEqual({ errorCode: 'dedicated_identity_unsupported' }); }, { timeout: 20_000 });
        await vi.waitFor(() => { expect(web.servers.size).toBe(0); }, { timeout: 20_000 });
        expect(JSON.stringify(await computers())).not.toContain(agentStart.initialInput.text);
        expect(web.creates()).toBe(1);
    } finally { await worker.stop(); await ssh.close(); }
}, 90_000);

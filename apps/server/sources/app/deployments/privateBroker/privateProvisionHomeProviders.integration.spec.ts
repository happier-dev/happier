import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, derivePrivateProvisionBrokerIdsV1, PrivateProvisionBrokerOperationReceiptV1Schema, type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { deleteAutomation, setAutomationEnabled } from '@/app/automations/automationCrudService';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { destroyHostedPresetMachine } from '@/app/machines/managed/hostedMachineCleanup';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { readManagedAdmissionState, storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { readHomeCompute } from '@/app/sandboxes/homeComputeAdministration';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { BROKER_RENTAL_HOME_PATH_V1 } from './privateBrokerRentalWire';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { computeProviderSettings, createSignedArm } from './privateProvisionBroker.testFixture';

const homeId = `srv_${'h'.repeat(32)}`;
const brokerId = 'private-broker';
const brokerOrigin = 'https://broker.example.test';
const submitToken = randomBytes(32).toString('base64url');
const initialEnv = snapshotEnv();
const closing: (() => Promise<unknown> | void)[] = [];

beforeAll(async () => { await (await createLightSqliteHarness({ tempDirPrefix: 'private-home-providers-template-' })).close(); }, 120_000);
afterEach(async () => {
    for (const close of closing.splice(0).reverse()) await close();
    vi.useRealTimers();
    restoreEnv(initialEnv);
}, 60_000);

/**
 * An encrypted person's waiting one-time Run, their Home and the operator's private Broker, each with its own provider list.
 * Only the provider's web address and the computer behind it are stand-ins.
 */
async function openHomeAndBroker(lists: Readonly<{ home: readonly string[]; broker: readonly string[] }>,
    alter: (arm: PrivateProvisionBrokerArmV1) => object = arm => arm, funding: PrivateProvisionBrokerArmV1['funding'] = { kind: 'home', size: 'small' },
    schedule?: Parameters<typeof createSignedArm>[0]['schedule'], firstDueAt = Date.now() - 1_000,
    { maxLeaseSeconds = 3_600, credits = 10_000, homeDescriptor }: Readonly<{
        maxLeaseSeconds?: number; credits?: number; homeDescriptor?: PrivateProvisionBrokerArmV1['home'];
    }> = {}) {
    const home = await createLightSqliteHarness({ tempDirPrefix: 'private-home-providers-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), ...computeProviderSettings(lists.home, 'boat'), HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }), HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken } });
    closing.push(() => home.close());
    const { accountId, currentRecipient } = await createRotatedE2eeAccount({ seed: 82 });
    // The fixture rotates the recovery seed by twelve before publishing its current key.
    const recoverySecret = new Uint8Array(32).fill(94);
    const wrapping = await createXWingDraft11Recipient(new Uint8Array(randomBytes(32)));
    const key = { keyId: 'wrap-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
    const { arm, scheduledFor, runId, managedId } = await createSignedArm({ brokerId, homeId, accountId, ...key, recoverySecret,
        funding, schedule, scheduledAt: firstDueAt, maxLeaseSeconds, ...(homeDescriptor ? { change: { home: homeDescriptor } } : {}) });

    const storage = await createBrokerTestDatabase();
    closing.push(() => storage.close());
    const web = createBoatWeb(homeId);
    const vendor: { calls: { key: string; call: string }[]; answersCreate?: (key: string) => Response | undefined; losesRenewal?: boolean;
        answersSandbox?: (id: string, method: string) => Response | undefined;
        roundRenewalExpiry?: boolean;
        /** Happens after the provider moved its delete time and before the Broker hears of it. */
        onRenewed?: () => Promise<void> } = { calls: [] };
    const brokerEnv: NodeJS.ProcessEnv = { ...computeProviderSettings(lists.broker, 'boat') };
    const openBroker = () => createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, key, computeEnv: brokerEnv,
        submissionTokens: [{ homeId, token: submitToken }],
        fetchProvider: async (url, init) => {
            const { origin, pathname } = new URL(String(url));
            const call = `${init?.method ?? 'GET'} ${pathname}`;
            if (origin === 'https://boat.dev') {
                const providerKey = new Headers(init?.headers).get('authorization')!.slice('Bearer '.length);
                vendor.calls.push({ key: providerKey, call });
                const answer = call === 'POST /api/v1/sandboxes' ? vendor.answersCreate?.(providerKey) : undefined;
                if (answer) return answer;
                const id = /^\/api\/v1\/sandboxes\/([^/]+)$/.exec(pathname)?.[1];
                const sandboxAnswer = id && vendor.answersSandbox?.(id, init?.method ?? 'GET');
                if (sandboxAnswer) return sandboxAnswer;
            }
            const response = await web.request(url, init);
            if (init?.method === 'PATCH') {
                await vendor.onRenewed?.();
                if (vendor.roundRenewalExpiry && response.ok) {
                    const reply = z.looseObject({ sandbox: z.looseObject({ archiveAfter: z.string() }) })
                        .parse(await response.json());
                    const expiresAt = Math.floor(Date.parse(reply.sandbox.archiveAfter) / 1000) * 1000;
                    return Response.json({ ...reply, sandbox: { ...reply.sandbox, archiveAfter: new Date(expiresAt).toISOString() } });
                }
            }
            return response;
        } });
    let broker = await openBroker();
    closing.push(() => broker.close());

    const requests: Record<string, unknown>[] = [];
    const transport: {
        firstProvision?: (send: () => Promise<Response>) => Promise<Response>;
        loseProvisionReplyFor?: string;
    } = {};
    const ask = async (path: string, payload: string, token = submitToken) => await broker.app.inject({ method: 'POST', url: path, payload,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const { origin, pathname } = new URL(String(url));
        if (origin !== brokerOrigin) throw new Error(`The Home must ask only the Broker, not ${String(url)}`);
        const request: Record<string, unknown> = JSON.parse(String(init?.body));
        const standingCensus = pathname === BROKER_RENTAL_HOME_PATH_V1 && request.command === 'due'
            && Array.isArray(request.managedIds) && request.managedIds.length === 0;
        // The operation assertions count provisioning and lifecycle commands. The real Broker still answers the census.
        if (!standingCensus) requests.push(request);
        const send = async () => {
            const response = await ask(pathname, String(init?.body));
            return new Response(response.body, { status: response.statusCode });
        };
        if (transport.firstProvision && request?.operation === 'managed.provision' && request.provider === 'first') {
            const intercept = transport.firstProvision;
            delete transport.firstProvision;
            return await intercept(send);
        }
        const response = await send();
        if (request?.operation === 'managed.provision' && request.provider === transport.loseProvisionReplyFor) {
            delete transport.loseProvisionReplyFor;
            throw new TypeError('fetch failed');
        }
        if (vendor.losesRenewal && request?.intent === 'renew') { vendor.losesRenewal = false; throw new TypeError('fetch failed'); }
        return response;
    });
    closing.push(() => upstream.mockRestore());
    expect((await ask(PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, JSON.stringify({ arm }))).json()).toEqual({ state: 'armed' });

    const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx,
        { ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [] }));
    const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId: arm.presetId, mode: 'e2ee', content: { v: 1, name: 'My computer', funding },
        recipientCensus: census.recipients, randomBytes, actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey } });
    await db.managedMachinePreset.create({ data: { id: arm.presetId, homeId, custodianAccountId: accountId, name: 'My computer',
        launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }) } });
    const { automationId, templateVersion, triggerId } = arm;
    await db.automation.create({ data: { id: automationId, accountId, name: 'At night', enabled: true, templateVersion, templateCiphertext: 'sealed-workflow',
        armedWorkflowGrant: { v: 1, homeId, accountId, automationId, templateVersion, armingGrantId: arm.armId, resources: [],
            issuerMode: 'private_provision_broker', brokerArm: alter(arm), tokenEpoch: 0,
            recipientBindingDigest: encodeBase64(new Uint8Array(randomBytes(32)), 'base64url') } } });
    const occurrence = { v: 1, kind: 'schedule', scheduledFor } as const;
    const at = new Date(scheduledFor);
    await db.automationRun.create({ data: { id: runId, accountId, automationId, scheduledAt: at, dueAt: at, triggerId, causeTriggerKind: 'schedule',
        causeTriggerRevision: 1, causeScheduledFor: at, causeOccurredAt: at, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
        executionInputEnvelope: 'sealed-workflow', workflowCustodyState: 'pending', admittedPresetPlacement: { kind: 'hosted', homeId, presetId: arm.presetId, templateVersion } } });
    const addHours = (credits: number, key: string) => inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits, key }));
    await addHours(credits, 'hours');

    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerManagedMachineRoutes(app);
    closing.push(() => app.close());
    const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const errors: unknown[] = [];
    const row = () => db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    const askBrokerToProvision = (scheduledFor: number, leaseExpiresAt: number) => ask(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, JSON.stringify({
        v: 1, operation: 'managed.provision', brokerId, armId: arm.armId, scheduledFor, provider: 'first', leaseExpiresAt,
    }));
    return {
        web, vendor, brokerEnv, managedId, row, transport, automation: { accountId, automationId },
        async restartBroker() {
            await broker.close();
            broker = await openBroker();
        },
        /** Everything the Home asked the Broker, in short. */
        asked: () => requests.map(({ operation, provider, intent }) => [operation, provider ?? intent].filter(Boolean).join(' ')),
        run: () => db.automationRun.findUniqueOrThrow({ where: { id: runId } }),
        lease: () => db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } }),
        why: () => errors.map(error => error instanceof Error ? error.stack : String(error)).join('\n'),
        scheduledFor, addHours,
        /** The one-time Run as its computer left it in the middle of its work. */
        runGoesOn: async () => {
            const { enrolledMachineId } = await row();
            const now = new Date();
            await db.automationRunAssignment.deleteMany({ where: { runId } });
            await db.automationRun.update({ where: { id: runId }, data: { state: 'running', startedAt: now, claimedAt: now, leaseExpiresAt: now, attempt: 1,
                claimedByMachineId: enrolledMachineId, workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', workflowCheckpointEnvelope: '{}',
                assignments: { create: { machineId: enrolledMachineId!, priority: 0 } },
                workflowInvocations: { create: { id: randomUUID(), sequence: 0n, parentRecordId: null, memberOrdinal: 0n, attempt: 0n,
                    lifecycle: 'running', contentEnvelope: '{}' } } } });
        },
        wakeComputer: async () => emitHostedPresetWake({ kind: 'machine', machineId: (await row()).enrolledMachineId! }),
        endsAt: async () => readManagedAdmissionState((await row()).admittedInput).privateProvisionBroker?.receipt?.expiresAt,
        askBrokerToRenew: async (leaseExpiresAt: number) => (await ask(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, JSON.stringify({ v: 1,
            operation: 'managed.lifecycle', intent: 'renew', brokerId, armId: arm.armId, scheduledFor, leaseExpiresAt }))).json(),
        /** The Home erases this Account and has the Broker delete its computer. */
        eraseAtBroker: async () => (await ask(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, JSON.stringify({ v: 1,
            operation: 'managed.lifecycle', intent: 'cleanup', brokerId, armId: arm.armId, scheduledFor, erasureAccountId: accountId }))).json(),
        keptByBroker: async () => (await storage.database.query<{ result: { kind?: string; expiresAt?: number } | null }>(
            'SELECT result FROM broker_computer_operation')).rows,
        start(now?: () => Date) {
            const worker = startHostedPresetWorker({ serverRole: 'all', ...(now ? { now } : {}), onError: error => errors.push(error) });
            closing.push(() => worker.stop());
            return worker;
        },
        control: async (action: 'power.set' | 'delete', input: object) => {
            const response = await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control', headers: { authorization: `Bearer ${token}` },
                payload: { action: `machines.managed.${action}`, requestId: randomUUID(),
                    input: { homeId, managedId, when: 'now', expectedRevision: (await row()).intentRevision, ...input } } });
            expect(response.statusCode, response.body).toBe(200);
        },
        /** A Home that asks for a computer of any due time. */
        askBrokerToProvision,
        askBrokerAt: async (scheduledFor: number, leaseExpiresAt: number) => (await askBrokerToProvision(scheduledFor, leaseExpiresAt)).statusCode,
        managedIdAt: (scheduledFor: number) => derivePrivateProvisionBrokerIdsV1(arm, scheduledFor).managedId,
        /** A Home that asks for another entry than the one the Broker recorded. */
        askBrokerFor: async (provider: string) => (await ask(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, JSON.stringify({ v: 1, operation: 'managed.provision',
            brokerId, armId: arm.armId, scheduledFor, provider,
            leaseExpiresAt: (await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).expiresAt.getTime() }))).statusCode,
    };
}

const noCredit = () => Response.json({ ok: false, code: 'billing_required' }, { status: 402 });
const soon = { timeout: 45_000, interval: 100 };

it('applies each Home and Broker provider size rule to a scheduled Workflow', async () => {
    const { web, vendor, brokerEnv, asked, lease, start, why } = await openHomeAndBroker({
        home: ['first', 'excluded', 'second'], broker: ['first', 'excluded', 'second'],
    });
    const limitToStandard = (env: NodeJS.ProcessEnv, id: string) => {
        const entries: { id: string }[] = JSON.parse(env.HAPPIER_COMPUTE_PROVIDERS!);
        env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify(entries.map(entry =>
            entry.id === id ? { ...entry, allowedSizes: ['standard'] } : entry));
    };
    limitToStandard(process.env, 'excluded');
    limitToStandard(brokerEnv, 'first');
    start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'second' }); }, soon);
    expect(asked()).toEqual(['managed.provision first', 'managed.provision second', 'managed.provision.complete']);
    expect(vendor.calls.filter(({ call }) => call === 'POST /api/v1/sandboxes').map(({ key }) => key)).toEqual(['key-of-second']);
    expect(web.state.created).toBe(1);
}, 60_000);

it('gets the computer from the next provider when the first one made nothing, and stops and deletes it there after a reorder', async () => {
    const { web, vendor, brokerEnv, managedId, asked, lease, row, start, control, why } = await openHomeAndBroker({ home: ['first', 'second'], broker: ['first', 'second'] });
    vendor.answersCreate = key => key === 'key-of-first' ? noCredit() : undefined;
    start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'second' }); }, soon);
    expect(asked()).toEqual(['managed.provision first', 'managed.provision second', 'managed.provision.complete']);
    const [sandboxId, sandbox] = [...web.sandboxes][0]!;
    expect(sandbox).toMatchObject({ managedId, type: 'small' });
    expect(web.state.created).toBe(1);
    expect(vendor.calls.filter(({ call }) => call === 'POST /api/v1/sandboxes').map(({ key }) => key)).toEqual(['key-of-first', 'key-of-second']);
    const { enrolledMachineId } = await row();
    await expect(db.machine.findUniqueOrThrow({ where: { id: enrolledMachineId! } })).resolves.toMatchObject({ accessClass: 'restricted' });

    // The operator puts another provider first and takes this one off for new computers, on both sides.
    const reordered = { HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([...JSON.parse(computeProviderSettings(['third', 'first'], 'boat').HAPPIER_COMPUTE_PROVIDERS),
        ...JSON.parse(computeProviderSettings(['second'], 'boat', 'draining').HAPPIER_COMPUTE_PROVIDERS)]),
    HAPPIER_COMPUTE_PROVIDER_KEYS: computeProviderSettings(['first', 'second', 'third'], 'boat').HAPPIER_COMPUTE_PROVIDER_KEYS };
    Object.assign(process.env, reordered);
    Object.assign(brokerEnv, reordered);
    vendor.calls.length = 0;
    await control('power.set', { intent: 'stop' });
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'hibernated' }); }, soon);
    expect(sandbox.state).toMatch(/^archiv/);
    await control('delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(() => { expect(web.sandboxes.size, why()).toBe(0); }, soon);
    expect(vendor.calls.map(({ call }) => call)).toContain(`DELETE /api/v1/sandboxes/${sandboxId}`);
    expect(new Set(vendor.calls.map(({ key }) => key))).toEqual(new Set(['key-of-second']));
}, 120_000);

it('returns a preflight refusal when the signed Home descriptor only offers localhost', async () => {
    const { askBrokerToProvision, scheduledFor } = await openHomeAndBroker({ home: ['first'], broker: ['first'] },
        undefined, undefined, undefined, undefined, { homeDescriptor: {
            v: 1, revision: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://localhost',
            endpoints: [{ kind: 'https', url: 'https://localhost' }],
        } });
    const answer = await askBrokerToProvision(scheduledFor, Date.now() + 10 * 60_000);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.json()).toMatchObject({ errorCode: 'target_unavailable' });
}, 90_000);

const providerUnavailableRefusal = { state: 'nothing_made', code: 'provider_unavailable' };

it('deletes an exact Boat sandbox with degraded guest health and settles only after absence', async () => {
    const { web, vendor, lease, row, start, control, why } = await openHomeAndBroker({ home: ['first'], broker: ['first'] });
    const worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await worker.stop();
    const [sandboxId] = [...web.sandboxes.keys()];
    await control('delete', { intent: 'delete', reviewedDependencies: true });

    const cleanup = async () => destroyHostedPresetMachine(await row(), { signal: new AbortController().signal, fetch: globalThis.fetch });
    const deleteCalls = () => vendor.calls.map(({ call }) => call).filter(call => call.startsWith('DELETE '));
    // Boat GET sandbox.info can confirm identity independently of its guest health.
    const degraded = (id: string) => Response.json({ ok: true, type: 'sandbox.info', sandbox: { id, state: 'ready', health: 'degraded' } });
    for (const refuse of [() => degraded('bx_abcdefgh'),
        () => Response.json({ ok: false, code: 'api_key_org_forbidden' }, { status: 403 }),
        () => Response.json({ ok: false, code: 'service_unavailable' }, { status: 503 })]) {
        vendor.answersSandbox = (_id, method) => method === 'GET' ? refuse() : undefined;
        await expect(cleanup()).rejects.toThrow();
        expect(deleteCalls()).toEqual([]);
        expect(await lease()).toMatchObject({ status: 'running' });
    }

    vendor.answersSandbox = (id, method) => method === 'GET' ? degraded(id) : undefined;
    await expect(cleanup()).rejects.toThrow();
    expect(deleteCalls()).toEqual([`DELETE /api/v1/sandboxes/${sandboxId}`]);
    expect(await lease()).toMatchObject({ status: 'running' });
    expect(await row()).toMatchObject({ allocation: 'bound' });

    delete vendor.answersSandbox;
    await expect(cleanup()).resolves.toBe(true);
    expect(deleteCalls()).toHaveLength(1);
    expect(await lease()).toMatchObject({ status: 'settled' });
    expect(await row()).toMatchObject({ allocation: 'confirmed-absent' });
}, 120_000);

it.each(['entry', 'key'] as const)('uses the second provider when the first provider’s Broker %s is missing', async missing => {
    const { web, vendor, brokerEnv, managedId, asked, lease, start, why } = await openHomeAndBroker({
        home: ['first', 'second'], broker: missing === 'entry' ? ['second'] : ['first', 'second'],
    });
    if (missing === 'key') brokerEnv.HAPPIER_COMPUTE_PROVIDER_KEYS = computeProviderSettings(['second'], 'boat').HAPPIER_COMPUTE_PROVIDER_KEYS;
    await start().settled();
    expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'second' });
    expect(asked()).toEqual(['managed.provision first', 'managed.provision second', 'managed.provision.complete']);
    expect([...web.sandboxes.values()].map(sandbox => sandbox.managedId)).toEqual([managedId]);
    expect(web.state.created).toBe(1);
    expect(new Set(vendor.calls.map(({ key }) => key))).toEqual(new Set(['key-of-second']));
}, 120_000);

it.each(['repeat', 'concurrent', 'restart'] as const)('replays the recorded refusal on %s and makes one computer at the next provider', async scenario => {
    const { web, vendor, brokerEnv, managedId, transport, restartBroker, asked, lease, start, why } = await openHomeAndBroker({
        home: ['first', 'second'], broker: ['second'],
    });
    const replies: { status: number; body: unknown }[] = [];
    transport.firstProvision = async send => {
        let responses: Response[];
        if (scenario === 'concurrent') {
            responses = await Promise.all([send(), send()]);
        } else {
            const first = await send();
            // Replay the request before the Home sees any reply. The entry is available again by then.
            Object.assign(brokerEnv, computeProviderSettings(['first', 'second'], 'boat'));
            if (scenario === 'restart') await restartBroker();
            responses = [first, await send()];
        }
        for (const response of responses) replies.push({ status: response.status, body: await response.clone().json() });
        return responses[1]!;
    };
    await start().settled();
    expect(replies).toEqual([
        { status: 200, body: providerUnavailableRefusal }, { status: 200, body: providerUnavailableRefusal },
    ]);
    expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'second' });
    expect(asked()).toEqual(['managed.provision first', 'managed.provision second', 'managed.provision.complete']);
    expect([...web.sandboxes.values()].map(sandbox => sandbox.managedId)).toEqual([managedId]);
    expect(web.state.created).toBe(1);
    expect(vendor.calls.filter(({ call }) => call === 'POST /api/v1/sandboxes').map(({ key }) => key)).toEqual(['key-of-second']);
}, 120_000);

it('ends the Run on the second definite refusal after Home restarts, even with a third provider available', async () => {
    const providers = ['first', 'second', 'third'];
    const { vendor, run, lease, start, why, asked, transport } = await openHomeAndBroker({ home: providers, broker: providers });
    vendor.answersCreate = key => key === 'key-of-third' ? undefined : noCredit();
    transport.loseProvisionReplyFor = 'second';
    const worker = start();
    await worker.settled();
    await worker.stop();
    expect(await lease(), why()).toMatchObject({ provider: 'second', status: 'reserved' });
    expect(await run()).toMatchObject({ state: 'queued' });
    await start().settled();
    expect(vendor.calls.filter(({ call }) => call === 'POST /api/v1/sandboxes').map(({ key }) => key), why())
        .toEqual(['key-of-first', 'key-of-second']);
    expect(asked().filter(call => call.startsWith('managed.provision '))).toEqual(['managed.provision first', 'managed.provision second', 'managed.provision second']);
    expect(await run()).toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
    expect(await lease()).toMatchObject({ provider: 'second', status: 'failed', settledCredits: 0 });
    const { id: actorAccountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
    const unpaid = { lastStart: { result: 'failed', code: 'native_billing_required' } };
    expect(await readHomeCompute({ env: process.env, revision: 0, actorAccountId, now: new Date() }))
        .toMatchObject({ ok: true, result: { providers: [unpaid, unpaid, expect.not.objectContaining({ lastStart: unpaid.lastStart })] } });
}, 120_000);

it('refuses to enroll a Workflow computer when its provision answer substitutes the installation key', async () => {
    const { web, transport, asked, row, run, start, why } = await openHomeAndBroker({ home: ['first'], broker: ['first'] });
    const replacement = await createXWingDraft11Recipient(new Uint8Array(randomBytes(32)));
    transport.firstProvision = async send => {
        const response = await send();
        expect(response.status).toBe(200);
        const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.parse(await response.json());
        const installationXWingPk = encodeBase64(replacement.publicKey, 'base64url');
        expect(receipt.installation.installationXWingPk).not.toBe(installationXWingPk);
        return Response.json({ ...receipt, installation: { ...receipt.installation, installationXWingPk } });
    };

    start();
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({ state: 'failed', errorCode: 'automation_rearm_required' }); }, soon);
    expect(await row()).toMatchObject({ enrolledMachineId: null });
    expect(asked()).not.toContain('managed.provision.complete');
    expect(web.state.created).toBe(1);
}, 120_000);

it.each(['after', 'before'] as const)('makes one computer at the first provider when its answer gets lost %s it was made', async losesCreate => {
    const { web, managedId, asked, lease, start, why } = await openHomeAndBroker({ home: ['first', 'second'], broker: ['first', 'second'] });
    web.state.losesCreate = losesCreate;
    start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'first' }); }, soon);
    expect(asked().filter(request => request.includes('second'))).toEqual([]);
    expect([...web.sandboxes.values()].map(({ managedId }) => managedId)).toEqual([managedId]);
    expect(web.state.created).toBe(1);
}, 120_000);

it('stays at a provider that did not answer, also when it refuses later and the Home asks for another', async () => {
    const { web, vendor, brokerEnv, asked, lease, start, askBrokerFor, why } = await openHomeAndBroker({ home: ['first', 'second'], broker: ['first', 'second'] });
    let creates = 0;
    vendor.answersCreate = () => { if (++creates === 1) throw new TypeError('fetch failed'); return noCredit(); };
    const worker = start();
    await worker.settled();
    emitHostedPresetWake();
    await worker.settled();
    expect(await askBrokerFor('second')).toBe(403);
    expect(await askBrokerFor('first')).toBe(503);
    expect(await askBrokerFor('second'), why()).toBe(403);
    Object.assign(brokerEnv, computeProviderSettings(['second'], 'boat'));
    expect(await askBrokerFor('first')).toBe(409);
    expect(await askBrokerFor('elsewhere')).toBe(409);
    expect(asked().filter(request => request.includes('second'))).toEqual([]);
    expect(await lease()).toMatchObject({ provider: 'first' });
    expect(web.state.created).toBe(0);
    expect(new Set(vendor.calls.map(({ key }) => key))).toEqual(new Set(['key-of-first']));
}, 120_000);

it.each([
    { why: 'the Broker does not know the entry the Home names', home: ['elsewhere'], errorCode: 'provider_unavailable', asks: ['managed.provision elsewhere', 'managed.lifecycle cleanup'] },
    { why: 'the person has a new recovery key since', home: ['first'], errorCode: 'automation_rearm_required', asks: [],
        alter: (arm: PrivateProvisionBrokerArmV1) => ({ ...arm, accountSigningPublicKey: arm.withdrawalPublicKey }) },
    { why: 'the person is not in the Team that should pay', home: ['first'], errorCode: 'insufficient_credits', asks: [],
        funding: { kind: 'home', size: 'small', teamId: 'team-of-others' } as const },
])('ends the Run without a computer when $why', async ({ home, errorCode, asks, alter, funding }) => {
    const { vendor, asked, run, start, why } = await openHomeAndBroker({ home, broker: ['first'] }, alter, funding);
    start();
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({ state: 'failed', errorCode }); }, soon);
    expect(asked()).toEqual(asks);
    expect(vendor.calls).toEqual([]);
}, 120_000);

it.each([
    { what: 'paused the Workflow', act: (its: { accountId: string; automationId: string }) => setAutomationEnabled({ ...its, enabled: false }) },
    { what: 'deleted the Workflow', act: deleteAutomation },
    { what: 'signed out everywhere', act: ({ accountId }: { accountId: string }) => auth.signOutEverywhere(accountId) },
])('asks the Broker for no computer once the person $what, also while the Broker still holds the form', async ({ act }) => {
    const { vendor, asked, run, start, why, automation } = await openHomeAndBroker({ home: ['first'], broker: ['first'] });
    await act(automation);
    start();
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({ state: 'failed', errorCode: 'automation_rearm_required' }); }, soon);
    expect(asked()).toEqual([]);
    expect(vendor.calls).toEqual([]);
}, 120_000);

it('makes one computer for each due time of a repeating Workflow and none for any other time', async () => {
    const everyMs = 60_000;
    const first = Date.now() - 2 * everyMs - 5_000;
    const { web, vendor, askBrokerAt, managedIdAt } = await openHomeAndBroker({ home: ['first'], broker: ['first'] }, undefined, undefined,
        { kind: 'interval', everyMs, timezone: null, scheduleExpr: null }, first);
    const leaseExpiresAt = Date.now() + 600_000;
    const wrong = { 'before the first': first - everyMs, 'between two': first + 1, 'not come yet': first + 3 * everyMs };
    for (const [why, at] of Object.entries(wrong)) expect(await askBrokerAt(at, leaseExpiresAt), why).toBe(409);
    expect(vendor.calls).toEqual([]);
    for (const at of [first, first, first + everyMs]) expect(await askBrokerAt(at, leaseExpiresAt)).toBe(200);
    expect([...web.sandboxes.values()].map(({ managedId }) => managedId)).toEqual([managedIdAt(first), managedIdAt(first + everyMs)]);
    expect(web.state.created).toBe(2);
}, 120_000);

it('ends a late scheduled computer at the occurrence deadline even when its first hold runs longer', async () => {
    const minute = 60_000;
    const due = Date.now() - 20 * minute;
    const maxLeaseSeconds = 40 * 60;
    const deadline = due + maxLeaseSeconds * 1_000;
    const { web, vendor, lease, endsAt, askBrokerToProvision, keptByBroker, start, why } = await openHomeAndBroker(
        { home: ['first'], broker: ['first'] }, undefined, undefined, undefined, due, { maxLeaseSeconds });
    const worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await worker.stop();

    const heldUntil = (await lease())!.expiresAt.getTime();
    expect(heldUntil).toBeGreaterThan(deadline);
    expect(await endsAt()).toBe(deadline);
    const [stored] = await keptByBroker();
    const callsBeforeReplay = vendor.calls.length;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline);
    try {
        const replay = await askBrokerToProvision(due, heldUntil);
        expect(replay.statusCode).toBe(200);
        expect(replay.json()).toEqual(stored?.result);
        expect(vendor.calls).toHaveLength(callsBeforeReplay);
    } finally {
        clock.mockRestore();
    }

    start(() => new Date(deadline));
    await vi.waitFor(async () => {
        expect(web.sandboxes.size, why()).toBe(0);
        expect(await lease()).toMatchObject({ status: 'settled' });
    }, soon);
}, 120_000);

it('makes no new computer for a valid scheduled occurrence whose signed time has elapsed', async () => {
    const maxLeaseSeconds = 300;
    const due = Date.now() - 2 * maxLeaseSeconds * 1_000;
    const { vendor, askBrokerAt, keptByBroker } = await openHomeAndBroker(
        { home: ['first'], broker: ['first'] }, undefined, undefined, undefined, due, { maxLeaseSeconds });
    expect(await askBrokerAt(due, Date.now() + maxLeaseSeconds * 1_000)).toBe(403);
    expect(vendor.calls).toEqual([]);
    expect(await keptByBroker()).toEqual([]);
}, 120_000);

it('gives a computer whose Run goes on its next hours, up to the signed longest time, and says so when that ends the Run', async () => {
    const minute = 60_000;
    const { web, vendor, asked, run, runGoesOn, lease, scheduledFor, addHours, endsAt, askBrokerToRenew, wakeComputer, start, why } = await openHomeAndBroker(
        { home: ['first'], broker: ['first'] }, undefined, undefined, undefined, undefined, { maxLeaseSeconds: 100 * 60, credits: 167 });
    let worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await runGoesOn();
    // The last twenty minutes: nobody can pay for more yet, so its end stays.
    const firstEnd = (await lease())!.expiresAt.getTime();
    await wakeComputer();
    await worker.settled();
    expect(await endsAt()).toBe(firstEnd);
    await addHours(10_000, 'more-hours');
    // The Broker renews it, but its answer gets lost: the same hour is asked for again, and no second one is held.
    vendor.losesRenewal = true;
    await wakeComputer();
    await vi.waitFor(async () => { expect((await lease())!.expiresAt.getTime(), why()).toBe(firstEnd + 60 * minute); expect(vendor.losesRenewal).toBe(false); }, soon);
    await worker.settled();
    expect(await endsAt()).toBe(firstEnd);
    const callsBeforeReplay = vendor.calls.length;
    vendor.answersSandbox = () => Response.json({ ok: false }, { status: 503 });
    await wakeComputer();
    await vi.waitFor(async () => { expect(await endsAt(), why()).toBe(firstEnd + 60 * minute); }, soon);
    expect(vendor.calls).toHaveLength(callsBeforeReplay);
    delete vendor.answersSandbox;
    expect((await lease())!.expiresAt.getTime()).toBe(firstEnd + 60 * minute);
    // The provider would otherwise delete it at the first end.
    expect([...web.sandboxes.values()][0]!.ttlSeconds).toBeGreaterThan(79 * 60);
    expect(asked().filter(request => request === 'managed.lifecycle renew')).toHaveLength(2);

    await worker.stop();
    const longest = scheduledFor + 100 * minute;
    worker = start(() => new Date(firstEnd + 40 * minute));
    await vi.waitFor(async () => { expect(await endsAt(), why()).toBe(longest); }, soon);
    // Nobody gets more than was signed, and a repeated question has the same answer.
    const { receipt } = await askBrokerToRenew(longest + 24 * 60 * minute);
    expect(receipt).toMatchObject({ expiresAt: longest });
    expect(await askBrokerToRenew(longest)).toEqual({ state: 'renewed', receipt });
    expect(await run()).toMatchObject({ state: 'running' });

    await worker.stop();
    start(() => new Date(longest));
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({ state: 'outcome_uncertain', errorCode: 'workflow_machine_time_limit' }); }, soon);
    await vi.waitFor(() => { expect(web.sandboxes.size, why()).toBe(0); }, soon);
    expect(web.state.created).toBe(1);
}, 180_000);

it.each(['archived with expired data', 'archiving during the TTL update'] as const)('keeps the original Broker receipt when Boat is %s', async state => {
    const { web, vendor, scheduledFor, askBrokerAt, askBrokerToRenew, keptByBroker } = await openHomeAndBroker({ home: ['first'], broker: ['first'] });
    const firstEnd = Date.now() + 10 * 60_000;
    expect(await askBrokerAt(scheduledFor, firstEnd)).toBe(200);
    const storedExpiry = async () => (await keptByBroker()).map(row => row.result?.expiresAt);
    expect(await storedExpiry()).toEqual([firstEnd]);

    // Boat GET sandbox.info preserves the ID after retention deletes the disk.
    const id = [...web.sandboxes.keys()][0];
    vendor.answersSandbox = (sandboxId, method) => {
        if (sandboxId !== id) return;
        if (state === 'archived with expired data' && method === 'GET') {
            return Response.json({ ok: true, type: 'sandbox.info', sandbox: { id, state: 'archived', ttlSeconds: 7200,
                archiveAfter: null, dataExpiredAt: new Date().toISOString() } });
        }
        if (state === 'archiving during the TTL update' && method === 'PATCH') {
            return Response.json({ ok: true, type: 'sandbox.info', sandbox: { id, state: 'archiving', ttlSeconds: 7200,
                archiveAfter: new Date(firstEnd + 60_000).toISOString(), dataExpiredAt: null } });
        }
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        expect('receipt' in await askBrokerToRenew(firstEnd + 60_000)).toBe(false);
        expect(await storedExpiry()).toEqual([firstEnd]);
    }
    expect(vendor.calls.some(({ call }) => call.endsWith('/resume'))).toBe(false);
    expect(web.state.created).toBe(1);
}, 120_000);

it('keeps a recovered Boat ID without signing an initial receipt if Boat archived it before bootstrap', async () => {
    const { web, vendor, scheduledFor, askBrokerAt, keptByBroker } = await openHomeAndBroker({ home: ['first'], broker: ['first'] });
    web.state.losesCreate = 'after';
    vendor.answersSandbox = (id, method) => method === 'GET' && web.sandboxes.has(id)
        ? Response.json({ ok: true, type: 'sandbox.info', sandbox: { id, state: 'archived', ttlSeconds: 7200,
            archiveAfter: null, dataExpiredAt: null } })
        : undefined;
    const leaseExpiresAt = Date.now() + 10 * 60_000;
    for (let attempt = 0; attempt < 2; attempt++) {
        expect(await askBrokerAt(scheduledFor, leaseExpiresAt)).toBe(503);
        expect((await keptByBroker()).map(row => ({ kind: row.result?.kind, expiresAt: row.result?.expiresAt })))
            .toEqual([{ kind: 'bound', expiresAt: undefined }]);
    }
    expect(vendor.calls.some(({ call }) => call.endsWith('/resume') || call.endsWith('/commands'))).toBe(false);
    expect(web.state.created).toBe(1);
}, 120_000);

it.each(['an old admission without a refusal', 'a refused renewal followed by an hours refill'] as const)('says that the hours ended the Broker Run for %s', async reason => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { web, run, row, runGoesOn, lease, start, addHours, why } = await openHomeAndBroker({ home: ['first'], broker: ['first'] },
        undefined, undefined, undefined, undefined, { maxLeaseSeconds: 24 * 60 * 60, credits: 500 });
    let worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await runGoesOn();
    const end = (await lease())!.expiresAt;
    await worker.stop();
    const refusal = async () => readManagedAdmissionState((await row()).admittedInput).privateProvisionBroker?.renewalRefusal;
    expect(await refusal()).toBeUndefined();
    if (reason === 'a refused renewal followed by an hours refill') {
        const refusalAt = new Date(end.getTime() - 25 * 60_000);
        vi.setSystemTime(refusalAt);
        worker = start(() => refusalAt);
        await worker.settled();
        expect(await refusal()).toEqual({ code: 'insufficient_credits', heldUntil: end.getTime() });
        await worker.stop();
        await addHours(1_000, 'late-refill');
    }
    vi.setSystemTime(end);
    start(() => end);
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({ state: 'outcome_uncertain', errorCode: 'workflow_machine_hours_used' }); }, soon);
    await vi.waitFor(() => { expect(web.sandboxes.size, why()).toBe(0); }, soon);
}, 120_000);

it('attributes a rounded Broker expiry to the refused renewal', async () => {
    const startAt = new Date();
    startAt.setMilliseconds(750);
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const { web, vendor, run, row, runGoesOn, lease, start, addHours, endsAt, why } = await openHomeAndBroker(
        { home: ['first'], broker: ['first'] }, undefined, undefined, undefined, undefined, { maxLeaseSeconds: 24 * 60 * 60, credits: 500 });
    let worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await runGoesOn();
    const firstEnd = (await lease())!.expiresAt.getTime();
    await worker.stop();

    const renewAt = new Date(firstEnd - 25 * 60_000);
    vi.setSystemTime(renewAt);
    await addHours(500, 'next-hour');
    vendor.roundRenewalExpiry = true;
    worker = start(() => renewAt);
    await worker.settled();
    const heldUntil = (await lease())!.expiresAt.getTime();
    expect(heldUntil).toBe(firstEnd + 3600_000);
    const providerEnd = Math.floor(heldUntil / 1000) * 1000;
    expect(await endsAt(), why()).toBe(providerEnd);
    expect(providerEnd).toBeLessThan(heldUntil);
    await worker.stop();

    const refusalAt = new Date(heldUntil - 25 * 60_000);
    vi.setSystemTime(refusalAt);
    worker = start(() => refusalAt);
    await worker.settled();
    expect(readManagedAdmissionState((await row()).admittedInput).privateProvisionBroker?.renewalRefusal)
        .toEqual({ code: 'insufficient_credits', heldUntil });
    expect(await run()).toMatchObject({ state: 'running' });
    await worker.stop();

    const end = new Date(providerEnd);
    vi.setSystemTime(end);
    start(() => end);
    await vi.waitFor(() => { expect(web.sandboxes.size, why()).toBe(0); }, soon);
    expect(await run(), why()).toMatchObject({ state: 'outcome_uncertain', errorCode: 'workflow_machine_hours_used' });
}, 120_000);

it.each(['monthly provider limit', 'daily Home limit across UTC midnight', 'monthly limit lifted before the hold ends'] as const)('keeps the Broker Run outcome for the %s', async reason => {
    const daily = reason === 'daily Home limit across UTC midnight';
    const lifted = reason === 'monthly limit lifted before the hold ends';
    const startAt = new Date();
    startAt.setUTCHours(23, 24, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const ids = ['first', 'backup'];
    const { web, run, row, runGoesOn, lease, start, endsAt, asked, why } = await openHomeAndBroker(
        { home: ids, broker: ids }, undefined, undefined, undefined, undefined, { maxLeaseSeconds: 24 * 60 * 60 });
    const provider = { pluginId: 'happier.machine.boat', localId: 'boat' };
    const providers = (monthlySpendUsd?: number) => JSON.stringify([
        { id: 'first', provider, state: 'active', standardHourUsd: 1, monthlySpendUsd },
        { id: 'backup', provider, state: 'active' },
    ]);
    if (daily) process.env.HAPPIER_COMPUTE_DAILY_SPEND_USD = '0.28';
    process.env.HAPPIER_COMPUTE_PROVIDERS = providers(daily ? undefined : 0.28);
    let worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running', provider: 'first' }); }, soon);
    await runGoesOn();
    const end = (await lease())!.expiresAt;

    await worker.stop();
    const refusalAt = new Date(end.getTime() - 25 * 60_000);
    if (daily) expect(refusalAt.getUTCDate()).not.toBe(end.getUTCDate());
    vi.setSystemTime(refusalAt);
    worker = start(() => refusalAt);
    await worker.settled();
    expect(await lease(), why()).toMatchObject({ status: 'running', expiresAt: end, provider: 'first' });
    expect(await endsAt()).toBe(end.getTime());
    expect(asked()).not.toContain('managed.lifecycle renew');
    expect(await run()).toMatchObject({ state: 'running' });
    expect(web.sandboxes.size).toBe(1);

    await worker.stop();
    if (lifted) {
        const refusal = async () => readManagedAdmissionState((await row()).admittedInput).privateProvisionBroker?.renewalRefusal;
        expect(await refusal()).toEqual({ code: 'spend_limit_reached', heldUntil: end.getTime() });
        process.env.HAPPIER_COMPUTE_PROVIDERS = providers();
        start(() => refusalAt);
        await vi.waitFor(async () => { expect(await endsAt(), why()).toBeGreaterThan(end.getTime()); }, soon);
        expect(await refusal()).toBeUndefined();
        expect(await run()).toMatchObject({ state: 'running' });
        return;
    }
    vi.setSystemTime(end);
    start(() => end);
    await vi.waitFor(async () => { expect(await run(), why()).toMatchObject({
        state: 'outcome_uncertain', errorCode: 'spend_limit_reached',
    }); }, soon);
    // The Broker's existing Run-scoped allocation ends in deletion, like when personal hours run out.
    await vi.waitFor(() => { expect(web.sandboxes.size, why()).toBe(0); }, soon);
    expect(web.state.created).toBe(1);
}, 120_000);

it('keeps nothing of an erased Account whose computer was just getting its next hour', async () => {
    const { web, vendor, lease, askBrokerToRenew, eraseAtBroker, keptByBroker, start, why } = await openHomeAndBroker(
        { home: ['first'], broker: ['first'] }, undefined, undefined, undefined, undefined, { maxLeaseSeconds: 24 * 60 * 60, credits: 167 });
    const worker = start();
    await vi.waitFor(async () => { expect(await lease(), why()).toMatchObject({ status: 'running' }); }, soon);
    await worker.stop();
    // The Home asks until the provider says that the computer is gone.
    vendor.onRenewed = () => vi.waitFor(async () => { expect(await eraseAtBroker()).toEqual({ state: 'cleaned' }); }, soon);
    expect(await askBrokerToRenew((await lease())!.expiresAt.getTime() + 60 * 60_000)).not.toHaveProperty('receipt');
    expect(web.sandboxes.size).toBe(0);
    expect(await keptByBroker()).toEqual([{ result: { state: 'cleaned' } }]);
}, 120_000);

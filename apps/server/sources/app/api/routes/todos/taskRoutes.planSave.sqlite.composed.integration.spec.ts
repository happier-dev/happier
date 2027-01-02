import { randomBytes, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { getUsageQueryKey, usageQueryToAnalyticsRequest, type UsageQueryBatchInput } from '@happier-dev/protocol/inputs/usageQuery';
import { InternalTaskCreateOutputSchema, InternalTaskListOutputSchema, InternalTaskReadOutputSchema, InternalTaskTransitionOutputSchema, type InternalTaskActionId } from '@happier-dev/protocol/actions/internalTaskActions';
import { UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { checkWorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { createAccountKvCipher, type AccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { writeTodoPlanRunPiecesV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import { createTaskResourceClientV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows';
import { PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { PlanOutputV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { encodeSessionOwnerMetadataEnvelopeV1, SessionSharedMetadataV1Schema } from '@happier-dev/protocol';
import type { TodoWorkSpendingPortV1 } from '@happier-dev/protocol/todos/todoWorkSpendingV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { applyTodoSessionLinkV1, digestTodoWorkerSessionIdV1, hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, selectTodoStatusSessionsV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createDiscussion } from '@/app/discussions/mutations';
import { getDiscussion } from '@/app/discussions/queries';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { seedCountedUsageFacts } from '@/testkit/countedUsageFacts';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { registerAccountUsageRoutes } from '../account/registerAccountUsageRoutes';
import { sessionRoutes } from '../session/sessionRoutes';
import { changePersonTaskOffer, endPersonTaskOfferAccess, readPersonOfferAccess, type PersonTaskActions } from '../../../../../../ui/sources/components/sessions/stayInCharge/personTaskOffer';
import { readTaskJobPersonAccess, readTaskJobPieces } from '../../../../../../ui/sources/components/sharing/tasks/taskJobAccess';
import { machinesRoutes } from '../machines/machinesRoutes';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../../../packages/plugins/triage/src/internalTasks/configuration.js';
import type { getInternalTask, scanInternalTasks } from '../../../../../../../packages/plugins/triage/src/internalTasks/source.js';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../../../../../../../packages/plugins/triage/src/manifest.js';
import { qualifySourceObservation } from '../../../../../../../packages/plugins/triage/src/corpus/fold/qualify.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../../../../../../packages/plugins/triage/src/projection/listWindow.js';
import { planTriageListItemsV1 } from '../../../../../../../packages/plugins/triage/src/ui/list/sections.js';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { kvRoutes } from '../kv/kvRoutes';
import { taskRoutes } from './taskRoutes';

type Mode = 'plain' | 'e2ee';
type StoredRow = { key: string; value: string | null; version: number };

async function signedInAccount(mode: Mode) {
    const { id } = await db.account.create({ data: mode === 'e2ee'
        ? { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } : { encryptionMode: 'plain' }, select: { id: true } });
    return signIn(id, mode);
}

async function signIn(id: string, mode: Mode) {
    const token = await auth.createToken(id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    return { id, mode, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) } };
}

/** One signed-in device: its Account's KV and Task routes over HTTP. Only the client's cipher is a stand-in; the Home never opens it. */
function device(baseUrl: string, account: Awaited<ReturnType<typeof signedInAccount>>, batchBaseUrl = baseUrl, options?: {
    accountCipher?: AccountKvCipher;
    taskCrypto?: Pick<TaskResourceClientOptionsV1['crypto'], 'open' | 'openKey'> & Partial<Pick<TaskResourceClientOptionsV1['crypto'], 'seal'>>;
    spending?: Parameters<typeof executeInternalTaskAction>[0]['spending'];
}) {
    const scope = { serverId: 'home', accountId: account.id };
    const state = { dropReply: false, longestUrl: 0, conflicts: [] as StoredRow[][], beforeBatch: undefined as (() => Promise<void>) | undefined, failUnshareFor: undefined as string | undefined };
    const flip = (bytes: Uint8Array) => bytes.map(byte => byte ^ 0xff);
    const seal = (value: unknown) => privacyKit.encodeBase64(flip(new TextEncoder().encode(JSON.stringify(value))));
    const openSealed = (value: string) => JSON.parse(new TextDecoder().decode(flip(privacyKit.decodeBase64(value)))) as unknown;
    const encode = async (value: unknown) => options?.accountCipher?.seal(value) ?? privacyKit.encodeBase64(new TextEncoder().encode(JSON.stringify(
        account.mode === 'plain' ? { t: 'plain', v: value } : { t: 'encrypted', c: seal(value) })));
    const decode = async (row: StoredRow) => {
        if (row.value === null) return { key: row.key, value: null, version: row.version };
        if (options?.accountCipher) {
            return { key: row.key, value: (await options.accountCipher.open(row.value)).value, version: row.version };
        }
        const stored = JSON.parse(new TextDecoder().decode(privacyKit.decodeBase64(row.value))) as { v?: unknown; c?: string };
        return { key: row.key, value: stored.c === undefined ? stored.v : openSealed(stored.c), version: row.version };
    };
    const send = async (method: string, path: string, body?: unknown) => {
        state.longestUrl = Math.max(state.longestUrl, path.length);
        const origin = path === '/v1/tasks/batch' ? batchBaseUrl : baseUrl;
        const response = await fetch(`${origin}${path}`, { method, headers: account.headers,
            body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body) });
        return { status: response.status, body: await response.json() as unknown };
    };
    const port: AccountJsonKvCollectionPort = {
        read: async key => {
            const { status, body } = await send('GET', `/v1/kv/${encodeURIComponent(key)}`);
            if (status === 404) return { value: null, version: -1 };
            expect(status, JSON.stringify(body)).toBe(200);
            return decode(body as StoredRow);
        },
        list: async prefix => {
            const { status, body } = await send('GET', `/v1/kv?limit=1000&prefix=${encodeURIComponent(prefix)}`);
            expect(status, JSON.stringify(body)).toBe(200);
            return Promise.all((body as { items: StoredRow[] }).items.map(decode));
        },
        mutate: async mutations => {
            const { status, body } = await send('POST', '/v1/kv', { mutations: await Promise.all(mutations.map(async row => ({ ...row, value: await encode(row.value) }))) });
            if (state.dropReply) { state.dropReply = false; throw new Error('connection lost'); }
            if (status === 409) {
                const { errors } = body as { errors: StoredRow[] };
                state.conflicts.push(errors);
                return { success: false, errors: await Promise.all(errors.map(decode)) };
            }
            expect(status, JSON.stringify(body)).toBe(200);
            return body as { success: true; results: { key: string; version: number }[] };
        },
    };
    const grantTransport = { disconnectAfter: [] as string[], disconnected: false,
        failGrant: undefined as string | undefined };
    const resources: TaskResourceClientOptionsV1 = { accountId: account.id, requireCurrent() {},
        request: async ({ method, path, body }) => {
            if (grantTransport.disconnected) throw new Error('device disconnected');
            if (method === 'PUT' && grantTransport.failGrant === path) {
                return { status: 503, body: { error: 'task_storage_unavailable' } };
            }
            if (method === 'DELETE' && state.failUnshareFor && path.endsWith(`/${state.failUnshareFor}/grants`)) {
                return { status: 503, body: { error: 'task_storage_unavailable' } };
            }
            if (path === '/v1/tasks/batch') await state.beforeBatch?.();
            const result = await send(method, path, body);
            if (method === 'PUT' && grantTransport.disconnectAfter.includes(path) && result.status === 200) {
                grantTransport.disconnected = true;
            }
            if (path === '/v1/tasks/batch' && state.dropReply) { state.dropReply = false; throw new Error('connection lost'); }
            return result;
        },
        crypto: { randomBytes: length => new Uint8Array(randomBytes(length)), openAccount: async value => options?.accountCipher?.open(value) ?? { value: openSealed(value) },
            sealAccount: async value => options?.accountCipher?.sealEncrypted(value) ?? seal(value), openKey: async () => null,
            open: async value => openSealed(value), seal: async value => seal(value), ...options?.taskCrypto } };
    const run = (actionId: InternalTaskActionId, input: unknown, claimant?: { sessionId: string }, spending?: TodoWorkSpendingPortV1) =>
        executeInternalTaskAction({ actionId, input, scope, port, resources, requireCurrent() {}, createId: () => 'unused', claimant, spending: spending ?? options?.spending,
            ...(claimant ? { acceptanceAuthor: { kind: 'session' as const, sessionId: claimant.sessionId } } : {}) });
    return { state, grantTransport, port, run, send,
        writePieces: (args: Pick<Parameters<typeof writeTodoPlanRunPiecesV1>[0], 'attempt' | 'change'>) =>
            writeTodoPlanRunPiecesV1({ ...args, scope, port, resources: createTaskResourceClientV1(resources) }),
        save: async (plan: object) => InternalTaskCreateOutputSchema.parse(await run('tasks.internal.create', { plan })),
        lookUp: async (plan: object) => InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', { plan })),
        remove: (taskId: string) => run('tasks.internal.delete', { taskId }) };
}

type EncryptedAccount = Awaited<ReturnType<typeof createEnrolledE2eeFixtureAccount>>;
const sealTask = async (value: unknown, key: Uint8Array) => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key));

/** A signed-in device that seals and opens with its Account's own keys. */
async function encryptedDevice(baseUrl: string, keys: Pick<EncryptedAccount, 'id' | 'cliEncryption' | 'openDataKey'>) {
    const account = await signIn(keys.id, 'e2ee');
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: keys.id } });
    const taskCrypto = {
        openKey: (envelope: string) => keys.openDataKey(privacyKit.decodeBase64(envelope), 'task'),
        open: async (sealed: string, key: Uint8Array) => {
            const result = await openSessionDataKeyBundleV0(privacyKit.decodeBase64(sealed), key);
            if (result.status !== 'authenticated') throw new Error(result.status);
            return result.value;
        },
        seal: sealTask,
    };
    return { ...device(baseUrl, account, baseUrl, { taskCrypto, accountCipher: createAccountKvCipher({
        mode: 'e2ee', material: keys.cliEncryption,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
        dataKeyCipher: key => ({
            seal: value => sealTask(value, key),
            open: value => openSessionDataKeyBundleV0(privacyKit.decodeBase64(value), key),
        }),
    }) }), account, taskCrypto };
}

/** The first share of a Task: its content moves under a key of its own, sealed to both people. */
async function shareEncryptedTask(author: Awaited<ReturnType<typeof encryptedDevice>>, readerId: string, taskId: string, accessLevel: 'view' | 'edit') {
    const { value, version } = await author.port.read(`todo.${taskId}`);
    const dataKey = randomBytes(32);
    const [ownerKeyEnvelope, readerKeyEnvelope] = await Promise.all([author.account.id, readerId]
        .map(id => sealResourceRecipientEnvelopeFixture(id, 'task', dataKey)));
    const share = await author.send('PUT', `/v1/tasks/${author.account.id}/${taskId}/grants`, {
        principal: { kind: 'account', accountId: readerId }, accessLevel,
        promotion: { expectedVersion: version, content: { t: 'encrypted', k: 'task', c: await sealTask(value, dataKey) },
            ownerKeyEnvelope, recipientKeyEnvelopes: [readerKeyEnvelope] },
    });
    expect(share.status, JSON.stringify(share.body)).toBe(200);
}

/** The agent names its Tasks anew each time it offers the same work. */
const proposal = (prefix: string) => ({ source: { kind: 'plan_run', id: 'run' }, sessionId: 'lead', title: 'Move the project', tasks: [
    { id: `${prefix}-build`, title: 'Build' },
    { id: `${prefix}-review`, title: 'Review', blockedBy: [`${prefix}-build`], baseFromTaskId: `${prefix}-build` },
] });

describe('Saved plan through the Home', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-plan-save-', initAuth: true, initEncrypt: true, initFiles: true,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('holds saved plan pieces when the %s Workflow Run is admitted', async mode => {
        const keys = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : undefined;
        const account = keys ? await signIn(keys.id, 'e2ee') : await signedInAccount('plain');
        const accountId = account.id;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
        const lead = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: mode } });
        const runId = randomUUID();
        const origin = { kind: 'direct' as const, originSessionId: lead.id };
        const inputName = PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1;
        const tasks = [{ id: 'one', title: 'Write the first page' }, { id: 'two', title: 'Write the second page' }];
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = keys ? await encryptedDevice(baseUrl, keys) : device(baseUrl, account);
            const saved = await author.save({ source: { kind: 'plan_run', id: runId }, sessionId: lead.id, title: 'Write the handbook', tasks });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const inputPieces = tasks.map(task => ({
                ...task,
                task: { taskId: saved.tasks.find(savedTask => savedTask.planTaskId === task.id)!.taskId },
            }));
            const taskIds = saved.tasks.map(({ taskId }) => taskId);
            const attempt = { sessionId: lead.id, runId };
            const take = () => author.writePieces({ attempt, change: { kind: 'take', taskIds } });
            const readPiece = async (taskId: string) => {
                const reply = InternalTaskReadOutputSchema.parse(await author.run('tasks.internal.read', { taskId }));
                if (reply.status !== 'applied') throw new Error(JSON.stringify(reply));
                return reply.todo;
            };
            const [first, second] = taskIds;
            await author.writePieces({ attempt: { sessionId: lead.id, runId: randomUUID() }, change: { kind: 'take', taskIds: [second!] } });
            const other = (await readPiece(second!)).attemptBinding;
            expect(other?.runId).toBeDefined();
            await expect(take()).rejects.toMatchObject({ code: 'task_claimed' });
            expect((await readPiece(first!)).attemptBinding).toBeUndefined();
            await author.writePieces({ attempt: { sessionId: lead.id, runId: other!.runId! }, change: { kind: 'give_back', taskIds: [second!] } });
            await take();
            await author.writePieces({ attempt, change: { kind: 'give_back', taskIds } });
            for (const id of taskIds) expect((await readPiece(id)).attemptBinding).toBeUndefined();
            await take();
            const versions = await Promise.all(taskIds.map(async id => (await readPiece(id)).version));
            await take();
            expect(await Promise.all(taskIds.map(async id => (await readPiece(id)).version))).toEqual(versions);
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: {
                    version: 1, inputs: [{ name: inputName, valueType: 'json', required: true }],
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                    blocks: [{
                        kind: 'loop', id: 'write-each-page',
                        repetition: { kind: 'items', items: { kind: 'input', name: inputName }, execution: 'sequential', failurePolicy: 'fail_stop' },
                        body: [{ kind: 'step', id: 'write', document: { text: 'Write the page', references: [], attachments: [] },
                            input: [], result: { kind: 'text' } }],
                    }],
                },
                context: { source: { kind: 'inline' }, inputs: { [inputName]: inputPieces }, machineId: machine.id,
                    executionTarget: { kind: 'session' }, origin, authorization: { principal: { kind: 'host' } },
                    workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } } },
            });
            const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId));
            if (!accountCurrentness) throw new Error('Expected the Account currentness witness');
            const runDataKey = keys ? randomBytes(32) : undefined;
            const sealed = sealWorkflowRunAcceptedEnvelopesV1({ accountId, runId, acceptedSnapshot,
                ...(runDataKey ? { mode: 'e2ee', runDataKey, randomBytes } : { mode: 'plain' }) });
            const recipientKeyEnvelopes = runDataKey
                ? [await sealResourceRecipientEnvelopeFixture(accountId, 'workflow-run', runDataKey)] : undefined;

            await expect(admitWorkflowRun({ accountId, runId, machineId: machine.id, origin,
                accountCurrentness, ...sealed, recipientKeyEnvelopes }))
                .resolves.toMatchObject({ kind: 'created', run: { id: runId, state: 'queued' } });

            for (const { taskId } of saved.tasks) {
                const read = InternalTaskReadOutputSchema.parse(await author.run('tasks.internal.read', { taskId }));
                if (read.status !== 'applied') throw new Error(JSON.stringify(read));
                expect.soft(read.todo.attemptBinding).toEqual({ sessionId: lead.id, runId });
                await expect.soft(author.run('tasks.internal.transition', {
                    taskId, expectedVersion: read.todo.version, state: 'started',
                    claim: { kind: 'take', takeKey: 'second-press', attemptBinding: { sessionId: 'second-worker' } },
                })).resolves.toMatchObject({ status: 'refused', reason: 'task_claimed' });
            }
            await expect(author.run('tasks.internal.transition', {
                taskId: second!, expectedVersion: (await readPiece(second!)).version, state: 'completed',
            })).resolves.toMatchObject({ status: 'applied', todo: { state: 'completed' } });
            await author.writePieces({ attempt, change: { kind: 'give_back', taskIds } });
            expect(await readPiece(first!)).toMatchObject({ state: 'backlog' });
            expect(await readPiece(second!)).toMatchObject({ state: 'completed' });
        }, { authentication: 'real' });
    });

    async function withPersonOffer(run: (fixture: {
        address: { ownerAccountId: string; taskId: string };
        pieces: readonly { ownerAccountId: string; taskId: string }[];
        nora: Awaited<ReturnType<typeof signedInAccount>>;
        sam: Awaited<ReturnType<typeof signedInAccount>>;
        eve: Awaited<ReturnType<typeof signedInAccount>>;
        author: ReturnType<typeof device>;
        recipient: ReturnType<typeof device>;
        secondDevice: ReturnType<typeof device>;
        read: (viewer: ReturnType<typeof device>) => Promise<Extract<ReturnType<typeof InternalTaskReadOutputSchema.parse>, { status: 'applied' }>['todo']>;
        offer: (change: { ask: string } | 'take_back') => ReturnType<typeof changePersonTaskOffer>;
    }) => Promise<void>, priorAccess: 'none' | 'view' | 'admin' = 'none') {
        const [nora, sam, eve] = await Promise.all([signedInAccount('plain'), signedInAccount('plain'), signedInAccount('plain')]);
        await makeShareEligibleForTest(nora.id, [sam.id, eve.id]);
        await db.account.update({ where: { id: nora.id }, data: { name: 'Nora' } });
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); artifactsRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, nora);
            const recipient = device(baseUrl, sam);
            const saved = await author.save(proposal('person-offer'));
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: nora.id, taskId: saved.jobTaskId };
            const scope = { serverId: 'home', accountId: nora.id };
            const read = async (viewer: typeof author) => {
                const result = InternalTaskReadOutputSchema.parse(await viewer.run('tasks.internal.read', address));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                return result.todo;
            };
            const execute: PersonTaskActions = async (action, input) => ({ ok: true, result: await author.run(action, input) });
            const offer = async (change: { ask: string } | 'take_back') =>
                changePersonTaskOffer({ execute, address, shown: await read(author), lead: 'lead', scope, change });
            if (priorAccess !== 'none') {
                expect(await author.run('tasks.internal.share', { ...address, scope,
                    principal: { kind: 'account', accountId: sam.id }, accessLevel: priorAccess })).toMatchObject({ status: 'applied' });
            }
            const offered = await offer({ ask: sam.id });
            expect(offered).toMatchObject({ kind: 'applied', task: { ask: { by: nora.id, to: sam.id } } });
            if (offered.kind !== 'applied') throw new Error('Expected the offer to be saved');
            expect(offered.task.ask?.accessBefore).toBe(priorAccess === 'admin' ? undefined : priorAccess);
            const pieces = saved.tasks.map(piece => ({ ownerAccountId: nora.id, taskId: piece.taskId }));
            await run({ address, pieces, nora, sam, eve, author, recipient, secondDevice: device(baseUrl, nora), read, offer });
        }, { authentication: 'real' });
    }

    it('repairs an accepted half-shared job through the Home without asking again', async () => {
        const [nora, sam] = await Promise.all([signedInAccount('plain'), signedInAccount('plain')]);
        await makeShareEligibleForTest(nora.id, [sam.id]);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); artifactsRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, nora);
            const recipient = device(baseUrl, sam);
            const saved = await author.save(proposal('interrupted-offer'));
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: nora.id, taskId: saved.jobTaskId };
            const first = { ...address, taskId: saved.tasks[0]!.taskId };
            const second = { ...address, taskId: saved.tasks[1]!.taskId };
            const grantPath = (target: typeof address) => `/v1/tasks/${target.ownerAccountId}/${target.taskId}/grants`;
            const scope = { serverId: 'home', accountId: nora.id };
            const read = async (viewer: typeof author) => {
                const result = InternalTaskReadOutputSchema.parse(await viewer.run('tasks.internal.read', address));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                return result.todo;
            };
            const offer = (viewer: typeof author, shown: Awaited<ReturnType<typeof read>>) =>
                changePersonTaskOffer({ execute: async (action, input) => ({ ok: true, result: await viewer.run(action, input) }),
                    address, shown, lead: 'lead', scope, change: { ask: sam.id } });

            const untouched = await author.save({ ...proposal('other-job'), source: { kind: 'plan_run', id: 'other-run' } });
            if (untouched.status !== 'plan_applied') throw new Error(JSON.stringify(untouched));
            const unrelated = { ...address, taskId: untouched.tasks[0]!.taskId };
            author.grantTransport.disconnectAfter = [grantPath(first), grantPath(second)];
            expect(await offer(author, await read(author))).toMatchObject({ kind: 'readFailed' });
            const settled = await Promise.all([first, second].map(piece => recipient.run('tasks.internal.read', piece)));
            expect(settled.map(row => row.status).sort()).toEqual(['applied', 'refused']);
            const missing = settled[0]!.status === 'refused' ? first : second;
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });

            const reopened = device(baseUrl, nora);
            const taken = await read(reopened);
            reopened.grantTransport.failGrant = grantPath(missing);
            expect(await offer(reopened, taken)).toMatchObject({ kind: 'shareFailed', pieces: 1, job: false });
            expect(await read(reopened)).toEqual(taken);
            expect(await recipient.run('tasks.internal.read', missing)).toMatchObject({ status: 'refused' });

            reopened.grantTransport.failGrant = undefined;
            expect(await offer(reopened, taken)).toMatchObject({ kind: 'applied', shared: { access: { fullyShared: true } } });
            expect(await read(reopened)).toEqual(taken);
            for (const piece of [first, second]) {
                expect(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'applied', todo: { access: 'edit' } });
            }
            expect(await recipient.run('tasks.internal.read', unrelated)).toMatchObject({ status: 'refused' });

            expect(await reopened.run('tasks.internal.share', { ...missing, scope, principal: { kind: 'account', accountId: sam.id }, accessLevel: 'view' }))
                .toMatchObject({ status: 'applied' });
            expect(await offer(reopened, taken)).toMatchObject({ kind: 'applied', shared: { access: { fullyShared: false } } });
            expect(await recipient.run('tasks.internal.read', missing)).toMatchObject({ status: 'applied', todo: { access: 'view' } });
        }, { authentication: 'real' });
    });

    it('does not reopen pieces from a stale Retry after the recipient is removed', async () => {
        await withPersonOffer(async ({ address, pieces, nora, sam, author, recipient, secondDevice, read }) => {
            const scope = { serverId: 'home', accountId: nora.id };
            const principal = { kind: 'account', accountId: sam.id };
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });

            expect(await author.run('tasks.internal.unshare', { ...pieces[0]!, scope, principal })).toMatchObject({ status: 'access' });
            const execute: PersonTaskActions = async (action, input) => ({ ok: true, result: await author.run(action, input) });
            const shown = await read(author);
            const inventory = await readTaskJobPieces(execute, address, true);
            const access = await readTaskJobPersonAccess(execute, address, sam.id, inventory);
            expect(access.missingPieces).toEqual([expect.objectContaining({ address: pieces[0], canRepair: true })]);
            expect(await secondDevice.run('tasks.internal.unshare', { ...address, scope, principal })).toMatchObject({ status: 'access', grants: [] });
            const result = await changePersonTaskOffer({ execute, address, shown, lead: 'lead', scope, change: { ask: sam.id },
                retryPieceIds: new Set(access.missingPieces.map(piece => piece.address.taskId)) });

            for (const target of [address, ...pieces]) {
                expect(await recipient.run('tasks.internal.read', target), target.taskId).toMatchObject({ status: 'refused', reason: 'task_not_found' });
            }
            expect(result).toMatchObject({ kind: 'shareFailed', pieces: 0, job: true });
        });
    });

    it.each(['none', 'admin'] as const)('settles Retry after a second device takes back the job (prior access: %s)', async priorAccess => {
        await withPersonOffer(async ({ address, pieces, nora, sam, author, recipient, secondDevice, read }) => {
            const scope = { serverId: 'home', accountId: nora.id };
            const principal = { kind: 'account', accountId: sam.id };
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            for (const piece of pieces) {
                expect(await author.run('tasks.internal.unshare', { ...piece, scope, principal })).toMatchObject({ status: 'access', grants: [] });
            }
            const shown = await read(author);
            const executeSecond: PersonTaskActions = async (action, input) => ({ ok: true, result: await secondDevice.run(action, input) });
            let withdrawn: Awaited<ReturnType<typeof changePersonTaskOffer>> | undefined;
            const execute: PersonTaskActions = async (action, input) => {
                const result = await author.run(action, input);
                if (action === 'tasks.internal.share' && result.status === 'applied' && !withdrawn) {
                    withdrawn = await changePersonTaskOffer({ execute: executeSecond, address, shown: await read(secondDevice),
                        lead: 'lead', scope, change: 'take_back' });
                }
                return { ok: true, result };
            };
            const inventory = await readTaskJobPieces(execute, address, true);
            const access = await readTaskJobPersonAccess(execute, address, sam.id, inventory);
            expect(access.missingPieces).toHaveLength(2);
            const result = await changePersonTaskOffer({ execute, address, shown, lead: 'lead', scope, change: { ask: sam.id },
                retryPieceIds: new Set(access.missingPieces.map(piece => piece.address.taskId)) });

            expect(withdrawn).toMatchObject({ kind: 'applied', task: { owner: nora.id } });
            const latest = await read(author);
            expect(latest.ask).toBeUndefined();
            for (const target of [address, ...pieces]) {
                expect(await recipient.run('tasks.internal.read', target), target.taskId).toMatchObject(priorAccess === 'admin'
                    ? { status: 'applied', todo: { access: target === address ? 'admin' : 'edit' } }
                    : { status: 'refused', reason: 'task_not_found' });
            }
            expect(result).toMatchObject({ kind: 'changed', task: latest });
        }, priorAccess);
    });

    it('refuses accepted sharing repair by the admin who asked', async () => {
        const [nora, sam, admin] = await Promise.all([signedInAccount('plain'), signedInAccount('plain'), signedInAccount('plain')]);
        await makeShareEligibleForTest(nora.id, [sam.id, admin.id]);
        await makeShareEligibleForTest(admin.id, sam.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); artifactsRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, nora);
            const inviter = device(baseUrl, admin);
            const recipient = device(baseUrl, sam);
            const saved = await author.save(proposal('admin-offer'));
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: nora.id, taskId: saved.jobTaskId };
            const pieces = saved.tasks.map(({ taskId }) => ({ ...address, taskId }));
            const scope = { serverId: 'home', accountId: nora.id };
            for (const target of [address, ...pieces]) {
                expect(await author.run('tasks.internal.share', { ...target, scope,
                    principal: { kind: 'account', accountId: admin.id }, accessLevel: 'admin' })).toMatchObject({ status: 'applied' });
            }
            for (const target of [address, pieces[0]!]) {
                expect(await author.run('tasks.internal.share', { ...target, scope,
                    principal: { kind: 'account', accountId: sam.id }, accessLevel: 'edit' })).toMatchObject({ status: 'applied' });
            }
            const read = async (viewer: typeof author) => {
                const result = InternalTaskReadOutputSchema.parse(await viewer.run('tasks.internal.read', address));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                return result.todo;
            };
            expect(await inviter.run('tasks.internal.edit', { ...address, expectedVersion: (await read(inviter)).version, ask: { ask: sam.id } }))
                .toMatchObject({ status: 'applied', todo: { ask: { by: admin.id, to: sam.id } } });
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            const reopened = device(baseUrl, admin);
            const taken = await read(reopened);
            expect(await changePersonTaskOffer({
                execute: async (action, input) => ({ ok: true, result: await reopened.run(action, input) }),
                address, shown: taken, lead: taken.savedLeadSessionId,
                scope: { serverId: 'home', accountId: admin.id }, change: { ask: sam.id },
            })).toMatchObject({ kind: 'refused', reason: 'task_access_forbidden' });
            expect(await read(reopened)).toEqual(taken);
            const settled = await Promise.all(pieces.map(piece => recipient.run('tasks.internal.read', piece)));
            expect(settled.map(row => row.status).sort()).toEqual(['applied', 'refused']);
        }, { authentication: 'real' });
    });

    it('offers the job to Eve after Nora accepts it from Sam', async () => {
        await withPersonOffer(async ({ address, nora, sam, eve, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id } });
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, fields: { owner: nora.id } }))
                .toMatchObject({ status: 'applied', todo: { ask: { by: sam.id, to: nora.id } } });
            expect(await offer({ ask: eve.id })).toMatchObject({ kind: 'changed' });
            expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: (await read(author)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: nora.id, ask: { by: sam.id, to: nora.id, answer: 'taken' } } });

            expect(await offer({ ask: eve.id })).toMatchObject({ kind: 'applied', task: { ask: { by: nora.id, to: eve.id } } });
        });
    });

    it.each(['offer to Eve', 'take back'] as const)('preserves the view grant Nora gave Sam after Not now when she chooses to %s', async choice => {
        await withPersonOffer(async ({ address, sam, eve, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'not_now' }))
                .toMatchObject({ status: 'applied', todo: { ask: { answer: 'not_now' } } });
            expect(await author.run('tasks.internal.share', { ...address, scope: { serverId: 'home', accountId: address.ownerAccountId },
                principal: { kind: 'account', accountId: sam.id }, accessLevel: 'view' })).toMatchObject({ status: 'applied' });
            expect(await read(recipient)).toMatchObject({ access: 'view' });

            expect(await offer(choice === 'offer to Eve' ? { ask: eve.id } : 'take_back')).toMatchObject({ kind: 'applied' });
            expect(await recipient.run('tasks.internal.read', address)).toMatchObject({ status: 'applied', todo: { access: 'view' } });
        });
    });

    it.each(['none', 'view'] as const)('takes back the accepted job and restores prior access (%s)', async accessBefore => {
        await withPersonOffer(async ({ address, nora, sam, author, recipient, read, offer }) => {
            const opened = await read(author);
            const response = await recipient.run('tasks.internal.edit', { ...address, expectedVersion: opened.version, ask: 'take' });
            expect(response).toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            expect(await read(author)).toMatchObject({ savedLeadSessionId: opened.savedLeadSessionId });
            expect(await read(recipient)).toMatchObject({ access: 'edit' });

            const accepted = await read(recipient);
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: accepted.version, ask: 'take_back' }))
                .toMatchObject({ status: 'refused', reason: 'task_ask_not_open' });
            expect(await read(recipient)).toMatchObject({ owner: sam.id, access: 'edit', ask: { answer: 'taken' } });

            const withdrawn = await offer('take_back');
            expect(withdrawn.kind, JSON.stringify(withdrawn)).toBe('applied');
            expect(withdrawn.accessEnded).toEqual([sam.id]);
            const restored = await read(author);
            expect(restored).toMatchObject({ owner: nora.id, savedLeadSessionId: opened.savedLeadSessionId });
            expect(restored).not.toHaveProperty('ask');
            expect(await recipient.run('tasks.internal.read', address)).toMatchObject(accessBefore === 'view'
                ? { status: 'applied', todo: { access: 'view' } }
                : { status: 'refused', reason: 'task_not_found' });
        }, accessBefore);
    });

    it.each(['accepted', 'unanswered'] as const)('withdraws an %s offer and only notifies Sam after acceptance', async answer => {
        await withPersonOffer(async ({ address, nora, sam, author, recipient, read, offer }) => {
            if (answer === 'accepted') {
                expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                    .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            }
            const before = await read(author);
            expect(await offer('take_back')).toMatchObject({ kind: 'applied' });
            expect(await recipient.run('tasks.internal.read', address)).toMatchObject({ status: 'refused', reason: 'task_not_found' });
            expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: before.version, ask: 'take_back' }))
                .toMatchObject({ status: 'refused', reason: 'task_version_conflict' });

            const notices = await db.artifact.findMany({ where: { accountId: sam.id, deletedAt: null }, select: { id: true } });
            expect(notices).toHaveLength(answer === 'accepted' ? 1 : 0);
            if (answer === 'accepted') {
                const notice = await recipient.send('GET', `/v1/artifacts/${notices[0]!.id}`);
                expect(notice.status).toBe(200);
                const header = decodePlainArtifactStoredContent((notice.body as { header: string }).header);
                expect(header).toMatchObject({ type: 'update',
                    source: { topic: 'task_ask', event: 'taken_back', actorName: 'Nora', actorAccountId: nora.id, task: address },
                });
                expect(JSON.stringify(header)).not.toContain('Move the project');
            }
        });
    });

    it('offers and takes back the job while Nora’s helper keeps its claim', async () => {
        await withPersonOffer(async ({ address, pieces, nora, sam, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            const piece = pieces[0]!;
            const attemptBinding = { sessionId: 'noras-helper' };
            expect(await author.run('tasks.internal.transition',
                { ...piece, expectedVersion: 0, state: 'started', claim: { kind: 'take', takeKey: 'noras-take' } }, attemptBinding))
                .toMatchObject({ status: 'applied', todo: { attemptBinding } });

            const scope = { serverId: 'home', accountId: nora.id };
            const execute: PersonTaskActions = async (action, input) => ({ ok: true, result: await author.run(action, input) });
            const descendants = await readTaskJobPieces(execute, address, true);
            expect.soft((await readTaskJobPersonAccess(execute, address, sam.id, descendants)).piecesAllowTakeBack).toBe(true);
            expect(await offer('take_back')).toMatchObject({ kind: 'applied' });
            expect(await author.run('tasks.internal.read', piece)).toMatchObject({ status: 'applied', todo: { attemptBinding } });
        });
    });

    it('ordinary unshare removes Sam from a piece Sam is responsible for', async () => {
        await withPersonOffer(async ({ address, pieces, nora, sam, author, recipient }) => {
            const piece = pieces[0]!;
            expect(await author.run('tasks.internal.edit', { ...piece, expectedVersion: 0, ask: { ask: sam.id } }))
                .toMatchObject({ status: 'applied', todo: { ask: { to: sam.id } } });
            const offered = InternalTaskReadOutputSchema.parse(await recipient.run('tasks.internal.read', piece));
            if (offered.status !== 'applied') throw new Error(JSON.stringify(offered));
            expect(await recipient.run('tasks.internal.edit', { ...piece, expectedVersion: offered.todo.version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });

            const removal = await author.run('tasks.internal.unshare', { ...address,
                scope: { serverId: 'home', accountId: nora.id }, principal: { kind: 'account', accountId: sam.id },
            });
            expect(removal).toMatchObject({ status: 'access', grants: [] });
            expect(removal).not.toHaveProperty('pieceRemoval');
            expect(removal).not.toHaveProperty('keptPieceIds');
            expect(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'refused', reason: 'task_not_found' });
        });
    });

    it('names the piece Sam keeps when an unshare leaves Sam’s own pieces alone', async () => {
        await withPersonOffer(async ({ address, pieces, nora, sam, author, recipient }) => {
            const [piece, otherPiece] = pieces;
            expect(await author.run('tasks.internal.edit', { ...piece, expectedVersion: 0, ask: { ask: sam.id } }))
                .toMatchObject({ status: 'applied', todo: { ask: { to: sam.id } } });

            const removal = await author.run('tasks.internal.unshare', { ...address,
                scope: { serverId: 'home', accountId: nora.id }, principal: { kind: 'account', accountId: sam.id },
                preserveResponsibleOrAskedPieces: true,
            });
            expect(removal).toMatchObject({ status: 'access', grants: [], keptPieceIds: [piece!.taskId] });
            expect(removal).not.toHaveProperty('pieceRemoval');
            expect(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'applied' });
            expect(await recipient.run('tasks.internal.read', otherPiece)).toMatchObject({ status: 'refused', reason: 'task_not_found' });
        });
    });

    it('refuses to take back a job after Sam’s chat claims a piece', async () => {
        await withPersonOffer(async ({ address, pieces, sam, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            const accepted = await read(author);
            const piece = pieces[0]!;
            const claimed = InternalTaskTransitionOutputSchema.parse(await recipient.run('tasks.internal.transition',
                { ...piece, expectedVersion: 0, state: 'started', claim: { kind: 'take', takeKey: 'sams-take' } }, { sessionId: 'sams-chat' }));
            expect(claimed).toMatchObject({ status: 'applied', claimOwnedByCall: true, todo: { attemptBinding: { sessionId: 'sams-chat' } } });
            expect((await read(author)).version).toBe(accepted.version);

            expect(await offer('take_back')).toMatchObject({ kind: 'changed', task: accepted });
            expect(await read(author)).toEqual(accepted);
            expect(await read(recipient)).toMatchObject({ owner: sam.id, access: 'edit', ask: { answer: 'taken' } });
            expect(await recipient.run('tasks.internal.read', piece)).toMatchObject({
                status: 'applied', todo: { access: 'edit', attemptBinding: { sessionId: 'sams-chat' } },
            });
        });
    });

    it('takes the job back when Sam’s unkeyed claim cannot be attributed', async () => {
        await withPersonOffer(async ({ address, pieces, sam, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            const piece = pieces[0]!;
            const attemptBinding = { sessionId: 'sams-chat' };
            expect(await recipient.run('tasks.internal.transition',
                { ...piece, expectedVersion: 0, state: 'started', claim: { kind: 'take' } }, attemptBinding))
                .toMatchObject({ status: 'applied', todo: { attemptBinding } });

            expect(await offer('take_back')).toMatchObject({ kind: 'applied' });
            expect(await author.run('tasks.internal.read', piece)).toMatchObject({ status: 'applied', todo: { attemptBinding } });
        });
    });

    it.each(['responsible', 'asked'] as const)('keeps Sam’s access to a piece where Sam was separately %s', async involvement => {
        await withPersonOffer(async ({ address, pieces, sam, author, recipient, read, offer }) => {
            expect(await recipient.run('tasks.internal.edit', { ...address, expectedVersion: (await read(recipient)).version, ask: 'take' }))
                .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            const [piece, otherPiece] = pieces;
            const readPiece = async () => {
                const result = InternalTaskReadOutputSchema.parse(await recipient.run('tasks.internal.read', piece));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                return result.todo;
            };
            expect(await author.run('tasks.internal.edit', { ...piece, expectedVersion: (await readPiece()).version, ask: { ask: sam.id } }))
                .toMatchObject({ status: 'applied', todo: { ask: { to: sam.id } } });
            if (involvement === 'responsible') {
                expect(await recipient.run('tasks.internal.edit', { ...piece, expectedVersion: (await readPiece()).version, ask: 'take' }))
                    .toMatchObject({ status: 'applied', todo: { owner: sam.id, ask: { answer: 'taken' } } });
            }
            expect(await offer('take_back')).toMatchObject({ kind: 'applied' });
            expect(await recipient.run('tasks.internal.read', otherPiece)).toMatchObject({ status: 'refused', reason: 'task_not_found' });
            expect(await readPiece()).toMatchObject({ access: 'edit', ask: { to: sam.id } });
        });
    });

    it('reopens a three-piece job after a person accepts and chooses their own lead', async () => {
        const [owner, sam, editor] = await Promise.all([signedInAccount('plain'), signedInAccount('plain'), signedInAccount('plain')]);
        await makeShareEligibleForTest(owner.id, [sam.id, editor.id]);
        const chat = (accountId: string) => db.session.create({ data: {
            accountId, tag: randomBytes(8).toString('hex'), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify(SessionSharedMetadataV1Schema.parse({ v: 1 })),
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1({ t: 'plain', v: { v: 1 } }),
        } });
        const [origin, oldLead, newLead, editorChat, helper] = await Promise.all([chat(owner.id), chat(owner.id), chat(sam.id), chat(editor.id), chat(owner.id)]);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); sessionRoutes(app); machinesRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const recipient = device(baseUrl, sam);
            const machineAccess = () => recipient.send('GET', `/v1/machines/${machine.id}`);
            const helperAccess = () => recipient.send('GET', `/v2/sessions/${helper.id}?projection=status`);
            const attach = await author.send('POST', `/v1/sessions/${helper.id}/manager`,
                { managerSessionId: oldLead.id, expectedManagerSessionId: null });
            expect(attach.status, JSON.stringify(attach.body)).toBe(200);
            const initialMachineAccess = (await machineAccess()).status;
            const initialHelperAccess = (await helperAccess()).status;
            expect([403, 404]).toContain(initialMachineAccess);
            expect([403, 404]).toContain(initialHelperAccess);
            const saved = await author.save({ ...proposal('person'), sessionId: origin.id, tasks: [
                ...proposal('person').tasks, { id: 'person-docs', title: 'Document' },
            ] });
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: owner.id, taskId: saved.jobTaskId };
            const read = async (viewer: typeof author, target = address) => {
                const task = InternalTaskReadOutputSchema.parse(await viewer.run('tasks.internal.read', target));
                if (task.status !== 'applied') throw new Error(JSON.stringify(task));
                return task.todo;
            };
            expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: (await read(author)).version,
                expectedLeadSessionId: origin.id, fields: { assignee: { kind: 'session', sessionId: oldLead.id } } })).toMatchObject({ status: 'applied' });
            const exact = await read(author);
            const list = await author.run('tasks.internal.list', {});
            const jobInList = list.status === 'ok' ? list.todos.find(task => task.id === address.taskId) : undefined;
            expect.soft(jobInList).toBeDefined();
            for (const task of [exact, jobInList]) {
                if (!task) continue;
                expect.soft(task.hadEarlierWorker).toBeUndefined();
                expect.soft(selectTodoStatusSessionsV1(undefined, () => [origin.id], hasTodoEarlierWorkV1(task), task.savedLeadSessionId))
                    .toEqual([oldLead.id]);
            }
            const scope = { serverId: 'home', accountId: owner.id };
            expect(await author.run('tasks.internal.share', { ...address, scope,
                principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit' })).toMatchObject({ status: 'applied' });
            let loseEdit = false;
            let shareFailure: string | undefined;
            let failRead = false;
            let failReadAfterSharing = false;
            const execute: PersonTaskActions = async (action, input) => {
                if (action === 'tasks.internal.read' && failRead) throw new Error('read connection lost');
                if (action === 'tasks.internal.share' && (input as { taskId: string }).taskId === shareFailure) {
                    return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
                }
                const result = await author.run(action, input);
                if (action === 'tasks.internal.share' && failReadAfterSharing) failRead = true;
                if (action === 'tasks.internal.edit' && loseEdit) {
                    loseEdit = false;
                    expect(result.status).toBe('applied');
                    failRead = true;
                    throw new Error('acknowledgement lost after the Home saved it');
                }
                return { ok: true, result };
            };
            const offer = (shown: Awaited<ReturnType<typeof read>>, change: { ask: string } | 'take_back') =>
                changePersonTaskOffer({ execute, address, shown, lead: oldLead.id, scope, change });
            const shown = await read(author);
            failRead = true;
            expect(await offer(shown, { ask: sam.id })).toEqual({ kind: 'readFailed' });
            failRead = false;
            shareFailure = address.taskId;
            expect.soft(await offer(shown, { ask: sam.id })).toMatchObject({ kind: 'shareFailed', pieces: 0, job: true });
            for (const { taskId } of saved.tasks) {
                expect.soft(await recipient.run('tasks.internal.read', { ...address, taskId })).toMatchObject({ status: 'refused' });
            }
            shareFailure = saved.tasks[0]!.taskId;
            expect(await offer(shown, { ask: sam.id })).toMatchObject({ kind: 'shareFailed', pieces: 1, job: false,
                shared: { accountId: sam.id, access: { addresses: [], canStillOpen: false } } });
            expect((await read(author)).ask).toBeUndefined();
            shareFailure = undefined;
            failReadAfterSharing = true;
            const sharedAddresses = [address, ...saved.tasks.map(({ taskId }) => ({ ...address, taskId }))];
            expect(await offer(shown, { ask: sam.id })).toMatchObject({ kind: 'readFailed',
                shared: { accountId: sam.id, access: { addresses: [address], canStillOpen: true } } });
            failReadAfterSharing = false;
            failRead = false;
            expect(await endPersonTaskOfferAccess({ execute, address, scope, accountId: sam.id, accessBefore: 'none' }))
                .toMatchObject({ kind: 'ended' });
            expect(await author.run('tasks.internal.share', { ...address, scope,
                principal: { kind: 'account', accountId: sam.id }, accessLevel: 'view' })).toMatchObject({ status: 'applied' });
            loseEdit = true;
            expect(await offer(shown, { ask: sam.id })).toMatchObject({ kind: 'refused', reason: 'outcome_unknown',
                task: null,
                shared: { accountId: sam.id, access: { addresses: [address] } } });
            failRead = false;
            expect((await read(author)).ask).toMatchObject({ to: sam.id, by: owner.id });
            expect(await offer(await read(author), { ask: sam.id })).toMatchObject({ kind: 'applied',
                shared: { accountId: sam.id, access: { addresses: expect.arrayContaining(sharedAddresses) } } });
            expect((await read(author)).ask).toHaveProperty('accessBefore', 'view');
            expect((await read(recipient)).ask).toMatchObject({ by: owner.id, to: sam.id });
            expect((await read(recipient)).ask).not.toHaveProperty('accessBefore');
            expect((await read(device(baseUrl, editor))).ask).not.toHaveProperty('accessBefore');
            expect(await offer(shown, { ask: editor.id })).toMatchObject({ kind: 'changed', task: { ask: { to: sam.id } } });
            const change = async (viewer: typeof author, ask: unknown) =>
                viewer.run('tasks.internal.edit', { ...address, expectedVersion: (await read(viewer)).version, ask });
            const choose = async (account: typeof sam, sessionId: string) => {
                const caller = device(baseUrl, account);
                const executor = createActionExecutor({
                    internalTaskAction: request => caller.run(request.actionId, request.input),
                    sessionStatusGet: async ({ sessionId }) => {
                        const reply = await caller.send('GET', `/v2/sessions/${sessionId}?accessProjectionVersion=1`);
                        return reply.status === 200 ? reply.body : { ok: false, code: 'session_access_denied' };
                    },
                });
                return executor.execute('tasks.internal.edit', { ...address, expectedVersion: (await read(caller)).version,
                    expectedLeadSessionId: null, fields: { assignee: { kind: 'session', sessionId } } },
                { surface: 'ui', authority: 'present_user', serverId: 'home', expectedAccountId: account.id, actionCaller: { kind: 'host' } });
            };
            const trySelfAssignedLead = async (after: string) => {
                expect(await change(recipient, { ask: sam.id })).toMatchObject({ status: 'applied' });
                expect(await change(recipient, 'take')).toMatchObject({ status: 'applied' });
                expect.soft((await read(recipient)).canChooseSavedLead, after).toBeUndefined();
                expect.soft(await choose(sam, newLead.id), after).toMatchObject(refused);
                // Restore the legitimate lead and responsibility before the next offer, even on RED.
                const current = await read(author);
                if (current.savedLeadSessionId !== oldLead.id) {
                    expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: current.version,
                        expectedLeadSessionId: current.savedLeadSessionId, fields: { assignee: { kind: 'session', sessionId: oldLead.id } } }))
                        .toMatchObject({ status: 'applied' });
                }
                expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: (await read(author)).version,
                    fields: { owner: owner.id } })).toMatchObject({ status: 'applied' });
            };
            const refused = { ok: true, result: { status: 'refused', reason: 'task_not_found' } };
            expect(await choose(editor, editorChat.id), 'somebody who only can edit the Task').toMatchObject(refused);
            expect(await choose(sam, newLead.id), 'asked but has not accepted').toMatchObject(refused);
            expect(await offer(await read(author), 'take_back')).toMatchObject({ kind: 'applied' });
            expect(await readPersonOfferAccess(execute, address, sam.id)).toMatchObject({ canOpen: true });
            expect(await readPersonOfferAccess(execute, address, editor.id)).toMatchObject({ canOpen: true });
            expect(await recipient.run('tasks.internal.read', address)).toMatchObject({ status: 'applied' });
            expect(await offer(await read(author), { ask: sam.id })).toMatchObject({ kind: 'applied' });
            expect(await change(recipient, 'not_now')).toMatchObject({ status: 'applied' });
            expect(await readPersonOfferAccess(execute, address, sam.id)).toMatchObject({ canOpen: true });
            expect(await choose(sam, newLead.id), 'said Not Now').toMatchObject(refused);
            expect(await read(device(baseUrl, owner))).toMatchObject({ ask: { answer: 'not_now' }, savedLeadSessionId: oldLead.id });
            await trySelfAssignedLead('self-asked after Not now');
            expect(await offer(await read(author), { ask: sam.id })).toMatchObject({ kind: 'applied' });
            expect(await change(recipient, 'take')).toMatchObject({ status: 'applied', todo: { owner: sam.id } });
            expect(await read(recipient)).toMatchObject({ canChooseSavedLead: true });
            expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: (await read(author)).version,
                fields: { owner: null } })).toMatchObject({ status: 'applied' });
            expect(await choose(sam, newLead.id), 'the accepted person after being taken off').toMatchObject(refused);
            await trySelfAssignedLead('self-asked after being taken off');
            expect(await author.run('tasks.internal.share', { ...address, scope,
                principal: { kind: 'account', accountId: sam.id }, accessLevel: 'view' })).toMatchObject({ status: 'applied' });
            expect(await offer(await read(author), { ask: sam.id })).toMatchObject({
                kind: 'applied', task: { ask: { accessBefore: 'view' } },
            });
            expect(await change(recipient, 'take')).toMatchObject({ status: 'applied', todo: { owner: sam.id } });
            expect(await choose(sam, oldLead.id), 'chooses a Session that belongs to someone else')
                .toMatchObject({ ok: false, errorCode: 'session_access_denied' });
            const changed = await changePersonTaskOffer({
                execute: async (action, input) => {
                    if (action === 'tasks.internal.edit') {
                        expect(await choose(sam, newLead.id)).toMatchObject({ ok: true, result: { status: 'applied' } });
                    }
                    return execute(action, input);
                },
                address, shown: await read(author), lead: oldLead.id, scope, change: 'take_back',
            });
            expect(changed).toMatchObject({
                kind: 'changed', task: { owner: sam.id, savedLeadSessionId: newLead.id },
                accessKept: [{ accountId: sam.id, accessBefore: 'view' }],
            });
            const chosen = await read(author);
            expect(await offer(chosen, 'take_back')).toMatchObject({ kind: 'changed', task: { savedLeadSessionId: newLead.id } });
            expect(await read(recipient)).toMatchObject({
                owner: sam.id, access: 'edit', ask: { answer: 'taken' }, assignee: { sessionId: newLead.id },
            });
            for (const { taskId } of saved.tasks) {
                const piece = await read(device(baseUrl, sam), { ...address, taskId });
                expect(piece).toMatchObject({ access: 'edit', parentId: address.taskId });
                expect(piece.ask).toBeUndefined();
            }
            expect(await author.run('tasks.internal.edit', { ...address, fields: { workSpendingLimit: {
                amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause',
            } } })).toMatchObject({ status: 'applied' });
            const checks: Parameters<TodoWorkSpendingPortV1['check']>[0][] = [];
            await author.run('tasks.internal.list', { ready: true }, { sessionId: oldLead.id }, {
                async check(check) {
                    checks.push(check);
                    return { status: 'reached', response: 'pause', amount: 12, bound: 'exact' };
                },
                async notice() {},
            });
            expect(checks).toMatchObject([{
                leadSessionIds: [origin.id],
                workerSessionDigests: expect.arrayContaining([digestTodoWorkerSessionIdV1(oldLead.id)]),
            }]);
            expect(checks[0]?.members.map(member => member.sessionId)).not.toContain(newLead.id);
            expect(checks[0]?.members.map(member => member.sessionId)).not.toContain(helper.id);
            const allow = (viewer: typeof author) => viewer.run('tasks.internal.edit', { ...address, fields: { hold: null } });
            const held = await read(author);
            expect(held.hold?.at).toBe(held.workSpendingLimitReachedAt);
            expect(held.workSpendingLimitReachedAt).toEqual(expect.any(Number));
            expect.soft(await allow(recipient), 'recipient cannot release the owner’s spending hold')
                .toMatchObject({ status: 'refused', reason: 'task_not_found' });
            expect(await allow(author)).toMatchObject({ status: 'applied' });
            expect(await author.run('tasks.internal.edit', { ...address, fields: { hold: {} } })).toMatchObject({ status: 'applied' });
            expect(await allow(recipient)).toMatchObject({ status: 'applied' });

            const stuckPiece = saved.tasks[0]!.taskId;
            const principal = { kind: 'account', accountId: sam.id } as const;
            const remove = () => author.run('tasks.internal.unshare', { ...address, scope, principal });
            author.state.failUnshareFor = stuckPiece;
            expect.soft(await remove(), 'one piece still open after a failed removal')
                .toMatchObject({ status: 'access', pieceRemoval: { remaining: 1, unchecked: 0 } });
            expect.soft(await recipient.run('tasks.internal.read', address), 'job access is already gone').toMatchObject({ status: 'refused' });
            expect.soft(await read(recipient, { ...address, taskId: stuckPiece })).toMatchObject({ access: 'edit' });
            expect.soft(await recipient.run('tasks.internal.read', { ...address, taskId: saved.tasks[1]!.taskId }))
                .toMatchObject({ status: 'refused' });
            const pieces = await readTaskJobPieces(execute, address, true);
            expect.soft(await readTaskJobPersonAccess(execute, address, sam.id, pieces)).toMatchObject({
                addresses: [{ ...address, taskId: stuckPiece }], canStillOpen: true,
            });
            author.state.failUnshareFor = undefined;
            expect(await remove()).toMatchObject({ status: 'access' });
            for (const target of [address, ...saved.tasks.map(({ taskId }) => ({ ...address, taskId }))]) {
                expect.soft(await recipient.run('tasks.internal.read', target), target.taskId).toMatchObject({ status: 'refused' });
            }
            expect((await helperAccess()).status).toBe(initialHelperAccess);
            expect((await machineAccess()).status).toBe(initialMachineAccess);

            expect(await author.run('tasks.internal.edit', { ...address, expectedVersion: (await read(author)).version,
                fields: { owner: owner.id } }))
                .toMatchObject({ status: 'applied', todo: { owner: owner.id, savedLeadSessionId: newLead.id } });
        }, { authentication: 'real' });
    });

    it('removes job access despite damaged Tasks and reports pieces an admin cannot remove', async () => {
        const [owner, sam, admin] = await Promise.all([signedInAccount('plain'), signedInAccount('plain'), signedInAccount('plain')]);
        await makeShareEligibleForTest(owner.id, [sam.id, admin.id]);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const recipient = device(baseUrl, sam);
            const administrator = device(baseUrl, admin);
            const saved = await author.save(proposal('remove-person'));
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: owner.id, taskId: saved.jobTaskId };
            const piece = { ...address, taskId: saved.tasks[0]!.taskId };
            const principal = { kind: 'account', accountId: sam.id } as const;
            const adminPrincipal = { kind: 'account', accountId: admin.id } as const;
            const share = (target: typeof address, who: typeof principal, accessLevel: 'edit' | 'admin') =>
                author.run('tasks.internal.share', { ...target, scope: { serverId: 'home', accountId: owner.id }, principal: who, accessLevel });
            for (const target of [address, piece]) {
                expect(await share(target, principal, 'edit')).toMatchObject({ status: 'applied' });
                expect(await share(target, adminPrincipal, target === address ? 'admin' : 'edit')).toMatchObject({ status: 'applied' });
                expect(await recipient.run('tasks.internal.read', target)).toMatchObject({ status: 'applied' });
            }
            expect.soft(await administrator.run('tasks.internal.unshare', { ...address, principal,
                scope: { serverId: 'home', accountId: admin.id } })).toMatchObject({ status: 'access', pieceRemoval: { remaining: 1, unchecked: 0 } });
            expect(await recipient.run('tasks.internal.read', address)).toMatchObject({ status: 'refused' });
            expect(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'applied' });

            expect(await share(address, principal, 'edit')).toMatchObject({ status: 'applied' });
            const damaged = await author.run('tasks.internal.create', { fields: { title: 'Unrelated damaged Task' } });
            if (damaged.status !== 'applied' || !('todo' in damaged)) throw new Error(JSON.stringify(damaged));
            const damage = (taskId: string) => db.userKVStore.update({
                where: { accountId_key: { accountId: owner.id, key: `todo.${taskId}` } },
                data: { value: Buffer.from(JSON.stringify({ t: 'plain', v: { malformed: true } })) },
            });
            await damage(damaged.todo.id);
            const remove = () => author.run('tasks.internal.unshare', { ...address, principal,
                scope: { serverId: 'home', accountId: owner.id } });
            expect.soft(await remove()).toMatchObject({ status: 'access', pieceRemoval: { unchecked: 1 } });
            expect.soft(await recipient.run('tasks.internal.grants', address)).toMatchObject({ status: 'refused' });
            expect.soft(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'refused' });

            expect(await share(address, principal, 'edit')).toMatchObject({ status: 'applied' });
            expect(await share(piece, principal, 'edit')).toMatchObject({ status: 'applied' });
            await damage(address.taskId);
            expect.soft(await remove()).toMatchObject({ status: 'access' });
            expect.soft(await recipient.run('tasks.internal.grants', address)).toMatchObject({ status: 'refused' });
            expect.soft(await recipient.run('tasks.internal.read', piece)).toMatchObject({ status: 'refused' });
        }, { authentication: 'real' });
    });

    it('leaves two deleted helpers deleted when their stale offer includes a new helper', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const phone = device(baseUrl, owner);
            const laptop = device(baseUrl, owner);
            const old = [{ id: 'run:old-a', title: 'Build' }, { id: 'run:old-b', title: 'Test' }];
            const offer = { source: { kind: 'session_work', id: 'offer' }, sessionId: 'lead', tasks: old };
            const first = await phone.save(offer);
            if (first.status !== 'plan_applied') throw new Error(JSON.stringify(first));
            for (const { taskId } of first.tasks) expect(await phone.remove(taskId)).toMatchObject({ status: 'deleted' });

            expect(await laptop.lookUp(offer)).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
            const next = { id: 'run:new', title: 'Deploy' };
            const saved = await laptop.save({ ...offer, tasks: [...old, next] });
            expect(saved).toMatchObject({ status: 'plan_applied', alreadySaved: old.map(task => task.id), tasks: [{ planTaskId: next.id }] });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            expect(saved.jobTaskId).toBe(first.jobTaskId);
            expect(laptop.state.conflicts).toEqual([expect.arrayContaining(first.tasks.map(({ taskId }) =>
                expect.objectContaining({ key: `todo.${taskId}`, version: 1, value: null })))]);
            const persisted = await db.userKVStore.findMany({ where: { accountId: owner.id, key: { in: first.tasks.map(({ taskId }) => `todo.${taskId}`) } } });
            expect(persisted.map(row => row.value)).toEqual([null, null]);
        }, { authentication: 'real' });
    });

    it.each(['release', 'save an ended attempt'] as const)('keeps the former Session private in a shared Task after %s', async mode => {
        const owner = await signedInAccount('plain');
        const reader = await signedInAccount('plain');
        await makeShareEligibleForTest(owner.id, reader.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const viewer = device(baseUrl, reader);
            const helperSessionId = 'builder-session';
            const attempt = { sessionId: helperSessionId, runId: 'builder-run' };
            const saved = await author.save({ source: { kind: 'session_work', id: `session:${helperSessionId}` }, sessionId: 'lead', tasks: [
                { id: `session:${helperSessionId}`, title: 'Build',
                    ...(mode === 'release' ? { work: { state: 'working', attempt } } : { endedAttempt: attempt }) },
            ] });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const { taskId } = saved.tasks[0]!;
            if (mode === 'release') {
                expect(await author.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'unstarted',
                    claim: { kind: 'release' } }, attempt)).toMatchObject({ status: 'applied' });
            }

            const url = `/v1/tasks/${owner.id}/${taskId}`;
            const share = await app.inject({ method: 'PUT', url: `${url}/grants`, headers: owner.headers,
                payload: { principal: { kind: 'account', accountId: reader.id }, accessLevel: 'view' } });
            expect(share.statusCode, share.body).toBe(200);
            const resource = await app.inject({ method: 'GET', url, headers: reader.headers });
            expect(resource.statusCode, resource.body).toBe(200);
            expect(resource.json()).toMatchObject({ content: { t: 'plain', v: { id: taskId } } });
            expect(resource.body).not.toContain(helperSessionId);
            const exact = await viewer.run('tasks.internal.read', { ownerAccountId: owner.id, taskId });
            expect(exact).toMatchObject({ status: 'applied', todo: { id: taskId, hadEarlierWorker: true } });
            expect(JSON.stringify(exact)).not.toContain(helperSessionId);
            expect(JSON.stringify(exact)).not.toContain('formerWorkers');
        }, { authentication: 'real' });
    });

    it('does not expose a released helper Session in the content opened by an E2EE viewer', async () => {
        const ownerKeys = await createEnrolledE2eeFixtureAccount();
        const readerKeys = await createEnrolledE2eeFixtureAccount();
        await makeShareEligibleForTest(ownerKeys.id, readerKeys.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = await encryptedDevice(baseUrl, ownerKeys);
            const viewer = await encryptedDevice(baseUrl, readerKeys);
            const helperSessionId = 'builder-session-e2ee';
            const saved = await author.save({ source: { kind: 'session_work', id: `session:${helperSessionId}` }, sessionId: 'lead', tasks: [
                { id: `session:${helperSessionId}`, title: 'Build', work: { state: 'working', attempt: { sessionId: helperSessionId } } },
            ] });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const { taskId } = saved.tasks[0]!;
            expect(await author.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'unstarted',
                claim: { kind: 'release' } }, { sessionId: helperSessionId })).toMatchObject({ status: 'applied' });

            await shareEncryptedTask(author, readerKeys.id, taskId, 'view');
            const resource = await app.inject({ method: 'GET', url: `/v1/tasks/${ownerKeys.id}/${taskId}`, headers: viewer.account.headers });
            expect(resource.statusCode, resource.body).toBe(200);
            const { content, encryptedDataKey } = resource.json();
            expect(content).toMatchObject({ t: 'encrypted', k: 'task' });
            const readerKey = await viewer.taskCrypto.openKey(encryptedDataKey);
            const opened = await viewer.taskCrypto.open(content.c, readerKey!);
            expect(opened).toMatchObject({ id: taskId });
            expect.soft(JSON.stringify(opened)).not.toContain(helperSessionId);
            const exact = await viewer.run('tasks.internal.read', { ownerAccountId: ownerKeys.id, taskId });
            expect(exact).toMatchObject({ status: 'applied', todo: { id: taskId, hadEarlierWorker: true } });
            expect(JSON.stringify(exact)).not.toContain(helperSessionId);
        }, { authentication: 'real' });
    });

    describe('further work beside an encrypted Task that others can open', () => {
        const work = (name: string) => ({ sessionId: 'lead', source: { kind: 'session_work' as const, id: name }, title: 'Release job',
            tasks: [{ id: name, title: name }] });
        type Device = Awaited<ReturnType<typeof encryptedDevice>>;
        const applied = async (saving: ReturnType<Device['save']>) => {
            const saved = await saving;
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            return { jobTaskId: saved.jobTaskId, taskId: saved.tasks[0]!.taskId };
        };
        const readTask = async (viewer: Device, address: { ownerAccountId: string; taskId: string }) => {
            const read = InternalTaskReadOutputSchema.parse(await viewer.run('tasks.internal.read', address));
            if (read.status !== 'applied') throw new Error(JSON.stringify(read));
            return read.todo;
        };
        async function withTwoPeople(run: (people: {
            author: Device; reader: Device; unopened: Device; address: (taskId: string) => { ownerAccountId: string; taskId: string };
        }) => Promise<void>) {
            const [ownerKeys, readerKeys] = [await createEnrolledE2eeFixtureAccount(), await createEnrolledE2eeFixtureAccount()];
            await makeShareEligibleForTest(ownerKeys.id, readerKeys.id);
            await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
                const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
                const author = await encryptedDevice(baseUrl, ownerKeys);
                await run({ author, reader: await encryptedDevice(baseUrl, readerKeys),
                    unopened: await encryptedDevice(baseUrl, { ...ownerKeys, openDataKey: async () => null }),
                    address: taskId => ({ ownerAccountId: ownerKeys.id, taskId }) });
            }, { authentication: 'real' });
        }

        it('adds a third part to a shared job, which only its owner can open until it is shared too', async () => {
            await withTwoPeople(async ({ author, reader, address }) => {
                const first = await applied(author.save(work('Build')));
                const { jobTaskId, taskId: secondId } = await applied(author.save(work('Test')));
                await shareEncryptedTask(author, reader.account.id, jobTaskId!, 'view');

                author.state.dropReply = true;
                expect(await author.save(work('Docs'))).toMatchObject({ status: 'uncertain' });
                const third = await applied(author.save(work('Docs')));
                expect(third.jobTaskId).toBe(jobTaskId);
                expect(await readTask(author, address(third.taskId))).toMatchObject({ title: 'Docs', parentId: jobTaskId });
                expect((await author.port.read('todo.index')).value).toMatchObject({ undoneOrder: [jobTaskId, first.taskId, secondId, third.taskId] });

                expect(await readTask(reader, address(jobTaskId!))).toMatchObject({ title: 'Release job', group: true });
                expect(await reader.run('tasks.internal.read', address(third.taskId))).toMatchObject({ status: 'refused', reason: 'task_not_found' });
                await shareEncryptedTask(author, reader.account.id, third.taskId, 'view');
                expect(await readTask(reader, address(third.taskId))).toMatchObject({ title: 'Docs' });
            });
        });

        it.each(['the next helper', 'a plan that joins it'] as const)('moves a shared Task into a job with %s', async how => {
            await withTwoPeople(async ({ author, reader, address }) => {
                const { taskId } = await applied(author.save(work('Build')));
                await shareEncryptedTask(author, reader.account.id, taskId, 'view');
                const second = await applied(author.save(how === 'the next helper' ? work('Test')
                    : { ...work('Test'), source: { kind: 'plan_run', id: 'run' }, joins: taskId }));
                expect(second.jobTaskId).toBeDefined();
                for (const id of [taskId, second.taskId]) {
                    expect(await readTask(author, address(id))).toMatchObject({ parentId: second.jobTaskId });
                }
                expect(await readTask(reader, address(taskId))).toMatchObject({ title: 'Build' });
                expect(await reader.run('tasks.internal.read', address(second.jobTaskId!))).toMatchObject({ status: 'refused', reason: 'task_not_found' });
            });
        });

        it('adds to a job another person took over and changed at the same moment, without undoing either', async () => {
            await withTwoPeople(async ({ author, reader, address }) => {
                await applied(author.save(work('Build')));
                const { jobTaskId } = await applied(author.save(work('Test')));
                const job = address(jobTaskId!);
                await shareEncryptedTask(author, reader.account.id, job.taskId, 'edit');
                const edit = async (person: Device, change: object) => expect(await person.run('tasks.internal.edit',
                    { ...job, expectedVersion: (await readTask(person, job)).version, ...change })).toMatchObject({ status: 'applied' });
                await edit(author, { ask: { ask: reader.account.id } });
                await edit(reader, { ask: 'take' });

                author.state.beforeBatch = async () => {
                    author.state.beforeBatch = undefined;
                    await edit(reader, { fields: { title: 'My release' } });
                };
                const third = await applied(author.save(work('Docs')));
                expect(third.jobTaskId).toBe(jobTaskId);
                for (const person of [author, reader]) {
                    expect(await readTask(person, job)).toMatchObject({ title: 'My release', owner: reader.account.id, ask: { answer: 'taken' } });
                }
            });
        });

        it('changes nothing when this device cannot open the shared job', async () => {
            await withTwoPeople(async ({ author, reader, unopened }) => {
                await applied(author.save(work('Build')));
                const { jobTaskId } = await applied(author.save(work('Test')));
                await shareEncryptedTask(author, reader.account.id, jobTaskId!, 'view');
                const stored = () => db.userKVStore.findMany({ where: { accountId: author.account.id }, orderBy: { key: 'asc' } });
                const before = await stored();
                expect(await unopened.save(work('Docs'))).toEqual({ status: 'refused', reason: 'task_content_unavailable' });
                expect(await stored()).toEqual(before);
            });
        });
    });

    it('saves an Allow in encrypted Task content and rechecks the next agent Take', async () => {
        const ownerKeys = await createEnrolledE2eeFixtureAccount();
        const owner = await signIn(ownerKeys.id, 'e2ee');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
            const accountCipher = createAccountKvCipher({
                mode: 'e2ee', material: ownerKeys.cliEncryption,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
                dataKeyCipher: key => ({
                    seal: async value => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
                    open: value => openSessionDataKeyBundleV0(privacyKit.decodeBase64(value), key),
                }),
            });
            let used = 12;
            const author = device(baseUrl, owner, baseUrl, { accountCipher, spending: {
                check: request => checkWorkSpendingLimitV1(request, async ({ queries }) => ({
                    v: 1, results: queries.map(query => ({
                        key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, sources: [], pending: false,
                        accounting: { v: 1, totals: { eventCount: 1, cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
                            tokens: { input: used, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: used } },
                            coverage: { status: 'complete', reasons: [], range: { complete: true }, missingDimensions: [], ranked: [], sources: [] } },
                    })),
                })),
                notice: async () => {},
            } });
            const saved = await author.save({
                ...proposal('encrypted-spending'),
                tasks: [{ id: 'build', title: 'Build' }, { id: 'review', title: 'Review' }],
            });
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const jobId = saved.jobTaskId;
            const edit = (fields: object) => author.run('tasks.internal.edit', { taskId: jobId, fields });
            expect(await edit({ workSpendingLimit: {
                amount: '10', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause',
            } })).toMatchObject({ status: 'applied' });
            const take = (taskId: string) => author.run('tasks.internal.transition',
                { taskId, expectedVersion: 0, state: 'started', claim: { kind: 'take' } }, { sessionId: 'worker' });
            const [first, second] = saved.tasks;
            expect(await take(first!.taskId)).toMatchObject({ status: 'refused', reason: 'task_not_ready' });
            expect(await edit({ hold: null })).toMatchObject({ status: 'applied' });
            expect(await take(first!.taskId)).toMatchObject({ status: 'applied' });
            expect((await author.port.read(`todo.${jobId}`)).value).toHaveProperty('workSpendingAllowedAmount', 12);
            expect(await author.run('tasks.internal.read', { taskId: jobId })).not.toHaveProperty('todo.workSpendingAllowedAmount');
            used = 13;
            expect(await take(second!.taskId)).toMatchObject({ status: 'refused', reason: 'task_not_ready' });
        }, { authentication: 'real' });
    });

    it.each(['deleted', 'deleted with retained Usage', 'deleted linked member with unrelated gap', 'other Account', 'released', 'canceled'] as const)('pauses using Account Usage with a %s helper', async scenario => {
        const owner = await signedInAccount('plain');
        const helperAccount = scenario === 'other Account' ? await signedInAccount('plain') : owner;
        const lead = await db.session.create({ data: { accountId: owner.id, tag: 'lead', metadata: '{}', encryptionMode: 'plain' } });
        const helper = await db.session.create({ data: { accountId: helperAccount.id, tag: 'helper', metadata: '{}', encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); registerAccountUsageRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const decisions: Awaited<ReturnType<typeof checkWorkSpendingLimitV1>>[] = [];
            const readUsage = async ({ queries }: UsageQueryBatchInput) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch', headers: owner.headers,
                    payload: { queries: queries.map(query => usageQueryToAnalyticsRequest(query)) } });
                expect(response.statusCode, response.body).toBe(200);
                const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
                return { v: 1 as const, results: queries.map((query, index) => {
                    const slice = batch.results[index];
                    return { key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query,
                        sources: slice && 'error' in slice ? [{ source: 'accounting', status: 'error' as const, errorCode: slice.error === 'not_found' ? 'denied' : slice.error }] : [],
                        pending: false, ...(slice && 'value' in slice ? { accounting: slice.value } : {}) };
                }) };
            };
            const author = device(baseUrl, owner, baseUrl, { spending: {
                check: async request => {
                    const decision = await checkWorkSpendingLimitV1(request, readUsage);
                    decisions.push(decision);
                    return decision;
                },
                notice: async () => {},
            } });
            const linkedOnly = scenario === 'deleted linked member with unrelated gap';
            const saved = await author.save({ ...proposal(scenario), sessionId: lead.id, tasks: [
                { id: 'worked', title: 'Worked', ...(!linkedOnly && { work: { state: 'working', attempt: { sessionId: helper.id } } }) },
                { id: 'next', title: 'Next' },
            ] });
            if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error(JSON.stringify(saved));
            const { taskId } = saved.tasks.find(task => task.planTaskId === 'worked')!;
            const outgoing = scenario === 'canceled' ? { state: 'canceled' } : { state: 'unstarted', claim: { kind: 'release' } };
            if (linkedOnly) {
                const key = `todo.${taskId}`;
                await applyTodoSessionLinkV1({ taskId, scope: { serverId: 'home', accountId: owner.id },
                    session: { serverId: 'home', accountId: owner.id, sessionId: helper.id } }, {
                    read: () => author.port.read(key),
                    compareAndSet: async (value, version) => {
                        const result = await author.port.mutate([{ key, value, version }]);
                        if (!result.success) throw new Error('Fixture link conflicted');
                        return { success: true, version: result.results[0]!.version };
                    },
                }, { requireCurrent() {} });
            } else {
                expect(await author.run('tasks.internal.transition', { taskId, expectedVersion: 0, ...outgoing }, { sessionId: helper.id }))
                    .toMatchObject({ status: 'applied' });
            }
            const leadTokens = linkedOnly || scenario === 'deleted' || scenario === 'other Account' ? 12 : 1;
            const observedAtMs = Date.now() - 1_000;
            const leadFact = { id: lead.id, sessionId: lead.id, observedAtMs, tokens: leadTokens, measured: true };
            const helperFact = { id: helper.id, sessionId: helper.id, observedAtMs, tokens: 11, measured: true };
            if (scenario.startsWith('deleted')) expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: owner.id,
                sessionId: helper.id })).toEqual({ ok: true });
            const facts = helperAccount.id === owner.id && scenario !== 'deleted' && !linkedOnly
                ? [leadFact, helperFact] : [leadFact];
            let unrelatedSessionId: string | undefined;
            if (linkedOnly) {
                const unrelated = await db.session.create({ data: { accountId: owner.id, tag: 'unrelated', metadata: '{}', encryptionMode: 'plain' } });
                unrelatedSessionId = unrelated.id;
                facts.push({ id: unrelated.id, sessionId: unrelated.id, observedAtMs, tokens: 100, measured: true });
            }
            await seedCountedUsageFacts(owner.id, 'happier', facts);
            if (unrelatedSessionId) await db.usageCounted.updateMany({
                where: { accountId: owner.id, sessionId: unrelatedSessionId },
                data: { coverageReasons: ['missing_baseline'] },
            });
            if (helperAccount.id !== owner.id) await seedCountedUsageFacts(helperAccount.id, 'happier', [helperFact]);
            expect(await author.run('tasks.internal.edit', { taskId: saved.jobTaskId, fields: {
                workSpendingLimit: { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' },
            } })).toMatchObject({ status: 'applied' });
            const ready = await author.run('tasks.internal.list', { ready: true });
            expect(decisions).toMatchObject([{ status: 'reached', amount: 12 }]);
            expect(ready).toMatchObject({ status: 'ok', todos: [] });
            expect(await author.run('tasks.internal.read', { taskId: saved.jobTaskId })).toMatchObject({ status: 'applied',
                todo: { hold: { at: expect.any(Number) }, workSpendingLimitReachedAt: expect.any(Number) } });
        }, { authentication: 'real' });
    });

    it.each(['group', 'ordinary'] as const)('shows no full count or Done for a partly shared %s phase', async (kind) => {
        const owner = await signedInAccount('plain');
        const reader = await signedInAccount('plain');
        await makeShareEligibleForTest(owner.id, reader.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const viewer = device(baseUrl, reader);
            const phase = { id: 'phase', title: 'Build phase' };
            const group = kind === 'group';
            const saved = await author.save({ ...proposal('first'), ...(group ? { milestones: [phase] } : {}), tasks: [
                ...(group ? [] : [phase]),
                { id: 'visible', title: 'Visible Task', ...(group ? { milestoneId: phase.id } : {}) },
                { id: 'private', title: 'Private Task', ...(group ? { milestoneId: phase.id } : {}) },
            ] });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const phaseId = saved.phases?.[0]?.taskId ?? saved.tasks.find(task => task.planTaskId === phase.id)!.taskId;
            const visible = saved.tasks.find(task => task.planTaskId === 'visible')!.taskId;
            const privateTask = saved.tasks.find(task => task.planTaskId === 'private')!.taskId;
            if (!group) {
                for (const taskId of [visible, privateTask]) {
                    expect(await author.run('tasks.internal.edit', { taskId, fields: { parentId: phaseId } }))
                        .toMatchObject({ status: 'applied' });
                }
            }
            expect(await author.run('tasks.internal.transition', { taskId: visible, state: 'completed' }))
                .toMatchObject({ status: 'applied' });
            for (const taskId of [phaseId, visible]) {
                const grant = await app.inject({ method: 'PUT', url: `/v1/tasks/${owner.id}/${taskId}/grants`, headers: owner.headers,
                    payload: { principal: { kind: 'account', accountId: reader.id }, accessLevel: 'view' } });
                expect(grant.statusCode, grant.body).toBe(200);
            }

            const actions = { execute: async (id: string, input: unknown) => {
                if (id === 'tasks.internal.list') return InternalTaskListOutputSchema.parse(await viewer.run(id, input));
                if (id === 'tasks.internal.read') return InternalTaskReadOutputSchema.parse(await viewer.run(id, input));
                throw new Error(`Unexpected Task Action ${id}`);
            } } as PluginServices['actions'];
            const native = InternalTaskListOutputSchema.parse(await viewer.run('tasks.internal.list', {}));
            const finished = InternalTaskListOutputSchema.parse(await viewer.run('tasks.internal.list', { state: 'completed' }));
            if (native.status !== 'ok' || finished.status !== 'ok') throw new Error('Expected Task inventories');
            expect(native.unavailableTasks).toBeUndefined();
            expect(native.todos.map(todo => todo.id).sort()).toEqual([phaseId, visible].sort());
            expect(finished.todos.map(todo => todo.id)).toEqual([visible]);
            expect(await viewer.run('tasks.internal.read', { taskId: phaseId, ownerAccountId: owner.id }))
                .toMatchObject({ status: 'applied', todo: { id: phaseId, done: false } });

            const instance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
            const localRef = internalTaskLocalRefV1(phaseId, owner.id);
            const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN, services: { actions } });
            try {
                const scan = await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 10 } }) as Awaited<ReturnType<typeof scanInternalTasks>>;
                const exact = await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }) as Awaited<ReturnType<typeof getInternalTask>>;
                if (scan.kind !== 'complete' || exact.kind !== 'present') throw new Error(JSON.stringify({ scan, exact }));
                const sharedChildren = { total: 1, entries: [{ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(visible, owner.id) }] };
                const listed = scan.observations.find(row => row.localRef.entryId === phaseId);
                expect.soft(listed && 'snapshot' in listed ? listed.snapshot.relations?.children : undefined).toEqual(sharedChildren);
                expect.soft(exact.snapshot.relations?.children).toEqual(sharedChildren);
                const observations = scan.observations.map(observation => {
                    const qualified = qualifySourceObservation({ source: instance.instance.source, declaredKindIds: ['task'],
                        sourceInstanceId: instance.instance.sourceInstanceId, observedAtMs: 100, observation });
                    if (qualified.status !== 'qualified') throw new Error('Expected a qualified Task');
                    return qualified.observation;
                });
                const window = foldTriageListWindow({
                    observations, lanes: [{ ...instance.instance, health: { kind: 'walkFinished' }, exhausted: true }],
                    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [instance.instance.sourceInstanceId],
                    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 100,
                });
                const items = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => null,
                    tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
                const boardPhase = items.find(item => item.row.entryRef.entryId === phaseId);
                expect.soft(boardPhase).toBeDefined();
                expect.soft(boardPhase?.statusGroup).not.toBe('completed');
            } finally { await kit.dispose(); }
        }, { authentication: 'real' });
    });

    it.each(['owner', 'editor'] as const)('lets the %s release and Take a Run-held Task using Home alone', async who => {
        const owner = await signedInAccount('plain');
        const peer = await signedInAccount('plain');
        await makeShareEligibleForTest(owner.id, peer.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const editor = device(baseUrl, peer);
            const actor = who === 'owner' ? author : editor;
            const holder = { sessionId: 'offline-lead', runId: 'workflow-run' };
            const saved = await author.save({
                source: { kind: 'session_work', id: holder.runId }, sessionId: holder.sessionId,
                tasks: [{ id: 'later', title: 'Verify the draft', work: { state: 'working', attempt: holder } }],
            });
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const address = { ownerAccountId: owner.id, taskId: saved.tasks[0]!.taskId };
            const grant = await app.inject({ method: 'PUT', url: `/v1/tasks/${owner.id}/${address.taskId}/grants`,
                headers: owner.headers, payload: { principal: { kind: 'account', accountId: peer.id }, accessLevel: 'edit' } });
            expect(grant.statusCode, grant.body).toBe(200);

            const read = () => actor.run('tasks.internal.read', address).then(InternalTaskReadOutputSchema.parse);
            const before = await read();
            if (before.status !== 'applied') throw new Error(JSON.stringify(before));
            expect(before.todo.attemptBinding).toEqual(holder);
            const take = (expectedVersion: number | undefined) => actor.run('tasks.internal.transition', {
                ...address, expectedVersion, state: 'started', claim: { kind: 'take', takeKey: 'verify',
                    attemptBinding: { sessionId: 'new-worker' } },
            });
            const ready = () => actor.run('tasks.internal.list', { ready: true });
            const automationInventory = () => author.run('tasks.internal.list', { includeAutomationReadiness: true });
            expect(await ready()).toMatchObject({ status: 'ok', todos: [] });
            expect(await automationInventory()).toMatchObject({ status: 'ok', todos: expect.arrayContaining([
                expect.objectContaining({ id: address.taskId, readiness: { ready: false, reason: 'task_claimed' } }),
            ]) });
            expect(await take(before.todo.version)).toMatchObject({ status: 'refused', reason: 'task_claimed' });

            expect(await actor.run('tasks.internal.transition', { ...address, expectedVersion: before.todo.version,
                state: 'unstarted', claim: { kind: 'release', attemptBinding: holder } })).toMatchObject({ status: 'applied' });
            const released = await read();
            if (released.status !== 'applied') throw new Error(JSON.stringify(released));
            expect(released.todo).toMatchObject({ state: 'unstarted' });
            expect(released.todo.attemptBinding).toBeUndefined();
            expect(await ready()).toMatchObject({ status: 'ok', todos: [{ id: address.taskId }] });
            expect(await automationInventory()).toMatchObject({ status: 'ok', todos: expect.arrayContaining([
                expect.objectContaining({ id: address.taskId, readiness: { ready: true } }),
            ]) });
            expect(await take(released.todo.version)).toMatchObject({ status: 'applied', todo: {
                attemptBinding: { sessionId: 'new-worker' },
            } });
        }, { authentication: 'real' });
    });

    it('lets an editor release a shared Task worker while preserving its Responsible person and explicit Session link', async () => {
        const owner = await signedInAccount('plain');
        const peer = await signedInAccount('plain');
        await makeShareEligibleForTest(owner.id, peer.id);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const author = device(baseUrl, owner);
            const editor = device(baseUrl, peer);
            const created = InternalTaskCreateOutputSchema.parse(await author.run('tasks.internal.create', {
                fields: { title: 'Review the handover', owner: peer.id },
            }));
            if (created.status !== 'applied') throw new Error(JSON.stringify(created));
            const address = { ownerAccountId: owner.id, taskId: created.todo.id };
            const key = `todo.${address.taskId}`;
            const peerWorker = { sessionId: 'peer-worker' };
            const ownerWorker = { sessionId: 'owner-worker' };
            const grant = async (accessLevel: 'edit' | 'view') => {
                const response = await app.inject({ method: 'PUT', url: `/v1/tasks/${owner.id}/${address.taskId}/grants`,
                    headers: owner.headers, payload: { principal: { kind: 'account', accountId: peer.id }, accessLevel } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const read = async () => {
                const result = InternalTaskReadOutputSchema.parse(await author.run('tasks.internal.read', address));
                if (result.status !== 'applied') throw new Error(JSON.stringify(result));
                const { todo } = result;
                if (todo.version === undefined) throw new Error('Stored Task omitted its version');
                return { ...todo, version: todo.version };
            };
            const take = (actor: typeof editor, attempt: typeof peerWorker, expectedVersion: number) =>
                actor.run('tasks.internal.transition', { ...address, expectedVersion, state: 'started', claim: { kind: 'take' } }, attempt);
            const release = (attemptBinding: typeof peerWorker, expectedVersion: number) =>
                editor.run('tasks.internal.transition', { ...address, expectedVersion, state: 'unstarted',
                    claim: { kind: 'release', attemptBinding } });

            // Use the ordinary manual-link writer before sharing the Task. Release only removes the claim.
            await applyTodoSessionLinkV1({ taskId: address.taskId, scope: { serverId: 'home', accountId: owner.id },
                session: { serverId: 'home', accountId: peer.id, ...peerWorker } }, {
                read: () => author.port.read(key),
                compareAndSet: async (value, version) => {
                    const result = await author.port.mutate([{ key, value, version }]);
                    if (!result.success) throw new Error('Fixture link conflicted');
                    return { success: true, version: result.results[0]!.version };
                },
            }, { requireCurrent() {} });
            await grant('edit');
            expect(await take(editor, peerWorker, (await read()).version)).toMatchObject({
                status: 'applied', todo: { owner: peer.id, attemptBinding: peerWorker,
                    assignee: { kind: 'session', sessionId: peerWorker.sessionId } },
            });
            expect(await release(peerWorker, (await read()).version)).toMatchObject({ status: 'applied' });
            const released = await read();
            expect(released).toMatchObject({ state: 'unstarted', owner: peer.id });
            expect(released.claimedAt).toBeUndefined();
            expect(released.attemptBinding).toBeUndefined();
            expect(released.assignee).toBeUndefined();
            const linkedSessionIds = Object.values(released.linkedSessions ?? {}).flatMap(link =>
                link.session === undefined ? [] : [link.session.sessionId]);
            expect(selectTodoStatusSessionsV1(readTodoClaimedSessionIdV1(released), () => linkedSessionIds,
                released.lastReturned !== undefined)).toEqual([peerWorker.sessionId]);

            expect(await take(author, ownerWorker, released.version)).toMatchObject({ status: 'applied' });
            const active = await read();
            const currentVersion = active.version;
            expect(await release(peerWorker, currentVersion)).toEqual({ status: 'refused', reason: 'task_claim_lost' });
            expect(await read()).toEqual(active);

            await grant('view');
            const viewOnly = await read();
            expect(await release(ownerWorker, viewOnly.version)).toEqual({ status: 'refused', reason: 'task_not_found' });
            expect(await read()).toEqual(viewOnly);
            expect(viewOnly.attemptBinding).toEqual(ownerWorker);

            // An editor can also stop a different person's current worker.
            await grant('edit');
            expect(await release(ownerWorker, (await read()).version)).toMatchObject({ status: 'applied' });
            const stopped = await read();
            expect(stopped).toMatchObject({ state: 'unstarted', owner: peer.id });
            expect(stopped.attemptBinding).toBeUndefined();
            expect(stopped.assignee).toBeUndefined();
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('finds the same Tasks after a lost reply, from another device, and only for their owner (%s)', async mode => {
        const owner = await signedInAccount(mode);
        const other = await signedInAccount(mode);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const phone = device(baseUrl, owner);
            const laptop = device(baseUrl, owner);
            const stranger = device(baseUrl, other);
            const rows = () => db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' }, select: { key: true, value: true, version: true } });
            expect(await phone.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });

            phone.state.dropReply = true;
            expect(await phone.save(proposal('a'))).toMatchObject({ status: 'uncertain' });
            const committed = await rows();
            expect(committed).toHaveLength(4);

            const checked = await phone.lookUp(proposal('a'));
            if (checked.status !== 'plan_applied') throw new Error(JSON.stringify(checked));
            const saved = Object.fromEntries((await laptop.port.list('todo.plan-')).map(row => [row.key, row.value]));
            const [build, review] = checked.tasks.map(task => task.taskId);
            expect(saved[`todo.${checked.jobTaskId}`]).toMatchObject({ title: 'Move the project', group: true });
            expect(saved[`todo.${build}`]).toMatchObject({ title: 'Build', parentId: checked.jobTaskId });
            expect(saved[`todo.${review}`]).toMatchObject({ title: 'Review', parentId: checked.jobTaskId, blockedBy: [build], planWorker: { baseFromTaskId: build } });

            const retried = await phone.save(proposal('a'));
            expect(retried).toEqual(checked);
            expect(await laptop.save(proposal('b'))).toEqual({ ...checked,
                tasks: [{ planTaskId: 'b-build', taskId: build }, { planTaskId: 'b-review', taskId: review }] });
            const changed = { ...proposal('a'), tasks: [...proposal('a').tasks, { id: 'a-ship', title: 'Ship' }] };
            expect(await laptop.save(changed)).toEqual({ status: 'refused', reason: 'task_plan_changed', jobTaskId: checked.jobTaskId });
            expect(await rows()).toEqual(committed);

            expect(await stranger.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
        }, { authentication: 'real' });
    });

    it('never makes a deleted job again unasked, and saves it beside when asked', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const saved = await person.save(proposal('a'));
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            expect(await person.remove(saved.jobTaskId!)).toMatchObject({ status: 'deleted' });
            expect(await person.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });
            expect(await person.save(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });

            const copy = await person.save({ ...proposal('a'), copy: true });
            if (copy.status !== 'plan_applied') throw new Error(JSON.stringify(copy));
            expect(copy.jobTaskId).not.toBe(saved.jobTaskId);
            expect((await person.port.read(`todo.${copy.jobTaskId}`)).value).toMatchObject({ title: 'Move the project (2)' });

            // With every row gone the Home shows no trace on reading; the write still knows.
            for (const { taskId } of saved.tasks) expect(await person.remove(taskId)).toMatchObject({ status: 'deleted' });
            expect(await person.lookUp(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
            expect(await person.save(proposal('a'))).toEqual({ status: 'refused', reason: 'task_plan_deleted' });
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('compares and applies a version once, using the reviewed Task rows (%s)', async mode => {
        const owner = await signedInAccount(mode);
        const other = await signedInAccount(mode);
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const person = device(baseUrl, owner);
            const stranger = device(baseUrl, other);
            const control = await person.save({ ...proposal('control'), sessionId: 'control' });
            expect(control).toMatchObject({ status: 'plan_applied' });
            const milestones = [{ id: 'build', title: 'Build phase' }, { id: 'empty', title: 'Empty phase' }];
            const tasks = [
                ...['A', 'B', 'C', 'D', 'E', 'F'].map(id => ({
                    id, title: id, milestoneId: 'build', ...(id > 'B' ? { blockedBy: ['A'] } : {}),
                })),
                ...Array.from({ length: 5 }, (_, i) => ({ id: `retire-${i}`, title: `Retire ${i}` })),
            ];
            const draft = { ...proposal('first'), milestones, tasks };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const ids = new Map(saved.tasks.map(task => [task.planTaskId, task.taskId]));
            const inventory = (await person.port.list('todo.plan-')).map(row => row.value);
            expect(inventory).toEqual(expect.arrayContaining([
                expect.objectContaining({ title: 'Build phase', group: true, parentId: saved.jobTaskId }),
                expect.objectContaining({ title: 'Empty phase', group: true, parentId: saved.jobTaskId }),
            ]));
            const phase = inventory.find(row => (row as { title?: string }).title === 'Build phase') as { id: string };
            expect((await person.port.read(`todo.${ids.get('A')}`)).value).toMatchObject({ parentId: phase.id });
            expect(await person.run('tasks.internal.edit', { taskId: ids.get('C'), fields: { title: 'My title' } })).toMatchObject({ status: 'applied' });
            const next = { ...draft, milestones: [...milestones].reverse(), tasks: [
                ...Array.from({ length: 9 }, (_, i) => ({ id: `new-${i}`, title: `New ${i}` })),
                { id: 'next-B', title: 'B', milestoneId: 'build' },
                { id: 'next-A', title: 'A', milestoneId: 'build' },
                ...['C', 'D', 'E', 'F'].map(id => ({ id: `next-${id}`, title: id, milestoneId: 'build', blockedBy: ['next-B'] })),
            ] };
            const readRows = () => db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
            const compare = await person.lookUp({ ...next, compare: true });
            expect(compare).toMatchObject({
                status: 'refused', reason: 'task_plan_changed', jobTaskId: saved.jobTaskId,
                comparison: {
                    added: next.tasks.slice(0, 9).map(task => task.id),
                    removable: Array.from({ length: 5 }, (_, i) => ids.get(`retire-${i}`)),
                    dependenciesChanged: ['C', 'D', 'E', 'F'].map(id => ids.get(id)),
                },
            });
            const reviewed = (answer: unknown, remove: string[]) => ({
                ...next, revision: { review: (answer as { comparison: { review: string } }).comparison.review, remove },
            });
            const removed = Array.from({ length: 4 }, (_, i) => ids.get(`retire-${i}`)!);
            const started = ids.get('retire-0')!;
            let beforeBatch: Awaited<ReturnType<typeof readRows>> | undefined;
            person.state.beforeBatch = async () => {
                person.state.beforeBatch = undefined;
                expect(await person.run('tasks.internal.transition', { taskId: started, state: 'started' })).toMatchObject({ status: 'applied' });
                beforeBatch = await readRows();
            };
            const stale = await person.save(reviewed(compare, removed));
            expect(stale).toMatchObject({ status: 'refused', reason: 'task_plan_changed', comparison: { underWay: [started] } });
            expect(beforeBatch).toBeDefined();
            expect(await readRows()).toEqual(beforeBatch);
            const selected = [...removed.slice(1), ids.get('retire-4')!];
            person.state.beforeBatch = async () => {
                person.state.beforeBatch = undefined;
                expect(await person.run('tasks.internal.edit', { taskId: ids.get('A'), fields: { title: 'My other title' } })).toMatchObject({ status: 'applied' });
                beforeBatch = await readRows();
            };
            const otherStale = await person.save(reviewed(stale, selected));
            expect(otherStale).toMatchObject({ status: 'refused', reason: 'task_plan_changed', comparison: { underWay: [started] } });
            expect(await readRows()).toEqual(beforeBatch);
            const request = reviewed(otherStale, selected);
            expect(await stranger.lookUp(next)).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
            expect(await stranger.save(request)).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
            expect(await stranger.run('tasks.internal.read', { ownerAccountId: owner.id, taskId: saved.jobTaskId })).toEqual({ status: 'refused', reason: 'task_not_found' });

            person.state.dropReply = true;
            expect(await person.save(request)).toMatchObject({ status: 'uncertain' });
            const committed = await readRows();
            const applied = await person.save(request);
            if (applied.status !== 'plan_applied') throw new Error(JSON.stringify(applied));
            expect(applied.jobTaskId).toBe(saved.jobTaskId);
            expect(applied.tasks).toHaveLength(15);
            for (const id of ['A', 'B', 'C', 'D', 'E', 'F']) {
                expect(applied.tasks).toContainEqual({ planTaskId: `next-${id}`, taskId: ids.get(id) });
            }
            expect(await person.lookUp(next)).toEqual(applied);
            expect(await readRows()).toEqual(committed);
            expect((await person.port.read(`todo.${started}`)).value).toMatchObject({ state: 'started' });
            for (const id of [...removed.slice(1), ids.get('retire-4')!]) {
                expect((await person.port.read(`todo.${id}`)).value).toBeNull();
            }
            const c = await person.port.read(`todo.${ids.get('C')}`);
            expect(c.value).toMatchObject({ title: 'My title', parentId: phase.id, blockedBy: [ids.get('B')] });
        }, { authentication: 'real' });
    });

    const readReview = (answer: Awaited<ReturnType<ReturnType<typeof device>['lookUp']>>) => {
        if (answer.status !== 'refused' || !('comparison' in answer) || !answer.comparison) throw new Error(JSON.stringify(answer));
        return answer.comparison;
    };

    it('grows a taken Work Task into one job and recovers its append from another device', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const url = await app.listen({ port: 0, host: '127.0.0.1' });
            const phone = device(url, owner);
            const desktop = device(url, owner);
            const first = { id: 'session:worker', title: 'Build' };
            const plan = { sessionId: 'lead', source: { kind: 'session_work' as const, id: first.id }, title: 'Release job' };
            const solo = await phone.save({ ...plan, tasks: [first] });
            if (solo.status !== 'plan_applied') throw new Error(JSON.stringify(solo));
            const originalId = solo.tasks[0]!.taskId;
            const edited = await phone.run('tasks.internal.edit', { taskId: originalId,
                fields: { title: 'My build', notes: 'Keep my notes' } });
            if (edited.status !== 'applied' || !('todo' in edited)) throw new Error(JSON.stringify(edited));
            const taken = await phone.run('tasks.internal.transition', { taskId: originalId, expectedVersion: edited.todo.version,
                state: 'started', claim: { kind: 'take' } }, { sessionId: 'worker' });
            expect(taken, JSON.stringify(taken)).toMatchObject({ status: 'applied' });

            const authentication = createPresentUserSessionAccessAuthentication();
            const message = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Keep my Discussion' }] };
            const discussion = await createDiscussion({ actorAccountId: owner.id, authentication, request: buildDiscussionMutationRequestBodyV1({
                kind: 'create', creationLocalId: 'original-work-discussion',
                titleContent: { t: 'plain', v: { v: 1, title: 'Build notes' } },
                anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(originalId, owner.id) } },
                firstMessage: { localId: 'first-comment', content: { t: 'plain', v: message }, authoredContent: message, mentionedAccountIds: [] },
            }) });
            if (!discussion.ok) throw new Error(discussion.error);

            const offer = { ...plan, tasks: [first, { id: 'session:checks', title: 'Checks' }] };
            phone.state.dropReply = true;
            expect(await phone.save(offer)).toMatchObject({ status: 'uncertain' });
            const recovered = await desktop.lookUp(offer);
            if (recovered.status !== 'plan_applied' || !recovered.jobTaskId) throw new Error(JSON.stringify(recovered));
            const jobId = recovered.jobTaskId;
            expect(recovered.tasks[0]?.taskId).toBe(originalId);
            // By the next press the first two helpers have left the mounted Work list.
            const docs = { id: 'session:docs', title: 'Docs' };
            const appended = await desktop.save({ ...offer, source: { ...offer.source, id: docs.id }, tasks: [docs] });
            if (appended.status !== 'plan_applied') throw new Error(JSON.stringify(appended));
            expect(appended.jobTaskId).toBe(jobId);
            const tasks = [...recovered.tasks, ...appended.tasks];
            const latest = { ...offer, tasks: [...offer.tasks, docs] };
            expect(await phone.save(latest)).toEqual({ ...appended, tasks, alreadySaved: latest.tasks.map(task => task.id) });
            expect(await getDiscussion({ discussionId: discussion.value.discussion.id, actorAccountId: owner.id, authentication }))
                .toMatchObject({ ok: true });
            expect((await desktop.port.read(`todo.${originalId}`)).value).toMatchObject({
                title: 'My build', notes: 'Keep my notes', parentId: jobId, state: 'started', attemptBinding: { sessionId: 'worker' },
            });
            expect((await desktop.port.read(`todo.${jobId}`)).value).toMatchObject({ title: 'Release job', group: true });
            expect((await desktop.port.read('todo.index')).value).toMatchObject({
                undoneOrder: [jobId, ...tasks.map(task => task.taskId)],
            });
        }, { authentication: 'real' });
    });

    it('compares and revises a joined job without rewriting its original Task', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const original = await person.run('tasks.internal.create', { fields: { title: 'My Task', notes: 'Keep my notes' } });
            if (original.status !== 'applied' || !('todo' in original)) throw new Error(JSON.stringify(original));
            const joins = original.todo.id;
            const draft = { ...proposal('first'), joins };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const before = await person.port.read(`todo.${joins}`);
            expect(before.value).toMatchObject({ title: 'My Task', parentId: saved.jobTaskId, notes: 'Keep my notes' });

            const phase = { id: 'phase', title: 'Phase' };
            const next = { ...draft, milestones: [phase], tasks: [
                { ...draft.tasks[0]!, milestoneId: phase.id },
                { id: 'similar', title: 'My Task', details: 'Keep my notes', milestoneId: phase.id },
            ] };
            const { review, removable, unchanged } = readReview(await person.lookUp({ ...next, compare: true }));
            const dropped = saved.tasks[1]!.taskId;
            expect(removable).toEqual([dropped]);
            expect(unchanged).toContain(joins);
            expect(await person.save({ ...next, revision: { review, remove: [joins] } })).toMatchObject({
                status: 'refused', reason: 'task_plan_changed',
            });
            const applied = await person.save({ ...next, revision: { review, remove: [dropped] } });
            if (applied.status !== 'plan_applied') throw new Error(JSON.stringify(applied));
            expect(applied.jobTaskId).toBe(saved.jobTaskId);
            expect(applied.tasks[0]).toEqual(saved.tasks[0]);
            expect(applied.tasks[1]!.taskId).not.toBe(joins);
            expect((await person.port.read(`todo.${applied.tasks[1]!.taskId}`)).value).toMatchObject({ parentId: applied.phases![0]!.taskId });
            expect((await person.port.read(`todo.${dropped}`)).value).toBeNull();
            expect(await person.port.read(`todo.${joins}`)).toEqual(before);
            expect(await person.lookUp(next)).toEqual(applied);
        }, { authentication: 'real' });
    });

    it('does not attach a new standalone Task supplied with a revision', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const original = await person.run('tasks.internal.create', { fields: { title: 'Standalone' } });
            if (original.status !== 'applied' || !('todo' in original)) throw new Error(JSON.stringify(original));
            const draft = proposal('first');
            expect(await person.save(draft)).toMatchObject({ status: 'plan_applied' });
            const next = { ...draft, tasks: [draft.tasks[0]!] };
            const { review, removable } = readReview(await person.lookUp({ ...next, compare: true }));
            const before = await person.port.list('todo.');
            expect(await person.save({ ...next, joins: original.todo.id, revision: { review, remove: removable } })).toEqual({
                status: 'refused', reason: 'task_plan_not_saved',
            });
            expect(await person.port.list('todo.')).toEqual(before);
        }, { authentication: 'real' });
    });

    it.each(['unchanged', 'omitted'] as const)('keeps the blocker and worker source of a started Task when its plan condition is %s', async (condition) => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const draft = proposal('first');
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const [a, b] = saved.tasks.map(({ taskId }) => taskId);
            const outside = await person.run('tasks.internal.create', { fields: { title: 'Other group', group: true } });
            if (outside.status !== 'applied' || !('todo' in outside)) throw new Error(JSON.stringify(outside));
            const parentId = outside.todo.id;
            expect(await person.run('tasks.internal.transition', { taskId: a, state: 'completed' })).toMatchObject({ status: 'applied' });
            expect(await person.run('tasks.internal.edit', { taskId: b, fields: { parentId } })).toMatchObject({ status: 'applied' });
            expect(await person.run('tasks.internal.transition', { taskId: b, state: 'started' })).toMatchObject({ status: 'applied' });
            const next = { ...draft, tasks: [
                draft.tasks[0]!, condition === 'unchanged' ? draft.tasks[1]! : { id: 'first-review', title: 'Review' },
                { id: 'release', title: 'Release' },
            ] };
            const review = readReview(await person.lookUp({ ...next, compare: true }));
            expect(await person.save({ ...next, revision: { review: review.review, remove: [] } })).toMatchObject({
                status: 'plan_applied', tasks: expect.arrayContaining([expect.objectContaining({ planTaskId: 'release' })]),
            });
            expect((await person.port.read(`todo.${b}`)).value).toMatchObject({
                parentId, state: 'started', blockedBy: [a], planWorker: { baseFromTaskId: a },
            });
            expect(review).toMatchObject({ added: ['release'], dependenciesChanged: [], moved: [], underWay: [a, b] });
        }, { authentication: 'real' });
    });

    it('refuses the whole revision when it adds a blocker to a started Task', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const person = device(baseUrl, owner);
            const draft = { ...proposal('first'), milestones: [{ id: 'work', title: 'Build phase' }],
                tasks: [{ id: 'build', title: 'Build', milestoneId: 'work' }] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const started = saved.tasks[0]!.taskId;
            expect(await person.run('tasks.internal.transition', { taskId: started, state: 'started' })).toMatchObject({ status: 'applied' });
            const next = { ...draft, milestones: [{ id: 'work', title: 'Delivery phase' }], tasks: [
                { id: 'release', title: 'Release' },
                { ...draft.tasks[0]!, blockedBy: ['release'], baseFromTaskId: 'release' },
            ] };
            const index = await person.port.read('todo.index');
            const value = index.value as { undoneOrder: string[] };
            expect(await person.port.mutate([{ key: 'todo.index', version: index.version,
                value: { ...value, undoneOrder: [...value.undoneOrder].reverse() } }])).toMatchObject({ success: true });
            const before = await person.port.list('todo.');
            const review = readReview(await person.lookUp({ ...next, compare: true }));
            expect(await person.save({ ...next, revision: { review: review.review, remove: [] } })).toEqual({
                status: 'refused', reason: 'task_blocker_added_after_start',
            });

            const reopened = device(baseUrl, owner);
            const after = await reopened.port.list('todo.');
            expect(after).toEqual(before);
            expect(await reopened.lookUp(draft)).toEqual(saved);
            expect(readReview(await reopened.lookUp({ ...next, compare: true }))).toEqual(review);
        }, { authentication: 'real' });
    });

    it('retires a renamed populated phase when all of its children move or are removed', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const draft = { ...proposal('first'), milestones: [{ id: 'phase', title: 'Build phase' }], tasks: [
                { id: 'build', title: 'Build', milestoneId: 'phase' },
                { id: 'drop', title: 'Drop', milestoneId: 'phase' },
            ] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const phase = saved.phases![0]!.taskId;
            const moved = saved.tasks[0]!.taskId;
            const dropped = saved.tasks[1]!.taskId;
            const next = { ...draft, milestones: [{ id: 'phase', title: 'Delivery phase' }], tasks: [draft.tasks[0]!] };
            const review = readReview(await person.lookUp({ ...next, compare: true }));
            expect(review.moved).toEqual([moved]);
            expect(review.removable).toEqual(expect.arrayContaining([phase, dropped]));
            const before = await person.port.list('todo.');
            expect(await person.save({ ...next, revision: { review: review.review, remove: [phase] } })).toEqual({
                status: 'refused', reason: 'task_plan_reference_missing', taskId: dropped, referencedTaskId: phase,
            });
            expect(await person.port.list('todo.')).toEqual(before);

            const applied = await person.save({ ...next, revision: { review: review.review, remove: [phase, dropped] } });
            if (applied.status !== 'plan_applied') throw new Error(JSON.stringify(applied));
            expect(applied.tasks).toEqual([{ planTaskId: 'build', taskId: moved }]);
            expect((await person.port.read(`todo.${moved}`)).value).toMatchObject({ parentId: applied.phases![0]!.taskId });
            expect((await person.port.read(`todo.${phase}`)).value).toBeNull();
            expect((await person.port.read(`todo.${dropped}`)).value).toBeNull();
        }, { authentication: 'real' });
    });

    it('reports an older Home without the batch route as unsupported', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            await withAuthenticatedTestApp(app => { kvRoutes(app); }, async olderHome => {
                const person = device(baseUrl, owner, await olderHome.listen({ port: 0, host: '127.0.0.1' }));
                const draft = proposal('first');
                expect(await person.save(draft)).toMatchObject({ status: 'plan_applied' });
                const next = { ...draft, tasks: [draft.tasks[0]!] };
                const { review, removable } = readReview(await person.lookUp({ ...next, compare: true }));
                const before = await person.port.list('todo.');
                const result = await person.save({ ...next, revision: { review, remove: removable } });
                expect(await person.port.list('todo.')).toEqual(before);
                expect(result).toEqual({ status: 'refused', reason: 'task_resource_unsupported' });
            }, { authentication: 'real' });
        }, { authentication: 'real' });
    });

    it('protects a Discussion created after plan review and keeps explicit deletion available', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const draft = proposal('first');
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const taskId = saved.tasks[1]!.taskId;
            const next = { ...draft, tasks: [draft.tasks[0]!, { id: 'new', title: 'New Task' }] };
            const { review, removable } = readReview(await person.lookUp({ ...next, compare: true }));
            expect(removable).toContain(taskId);
            const authentication = createPresentUserSessionAccessAuthentication();
            const message = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Keep this Discussion' }] };
            const discussion = await createDiscussion({ actorAccountId: owner.id, authentication, request: buildDiscussionMutationRequestBodyV1({
                kind: 'create', creationLocalId: 'plan-discussion',
                titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
                anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } },
                firstMessage: { localId: 'first-comment', content: { t: 'plain', v: message }, authoredContent: message, mentionedAccountIds: [] },
            }) });
            if (!discussion.ok) throw new Error(discussion.error);
            const discussionId = discussion.value.discussion.id;
            const readRows = () => db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
            const before = await readRows();
            expect(await person.save({ ...next, revision: { review, remove: [taskId] } })).toEqual({
                status: 'refused', reason: 'task_has_discussion', taskId,
            });
            expect(await readRows()).toEqual(before);
            const loadDiscussion = () => getDiscussion({ discussionId, actorAccountId: owner.id, authentication });
            expect(await loadDiscussion()).toMatchObject({ ok: true });
            expect(await person.remove(taskId)).toMatchObject({ status: 'deleted' });
            expect(await loadDiscussion()).toEqual({ ok: false, error: 'discussion_not_found' });
        }, { authentication: 'real' });
    });

    it.each(['parent', 'blocker'] as const)('refuses to strand a %s reference outside the reviewed plan', async edge => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const draft = { ...proposal('first'), milestones: [{ id: 'empty', title: 'Empty phase' }] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const referencedTaskId = edge === 'parent' ? saved.phases![0]!.taskId : saved.tasks[1]!.taskId;
            const outside = await person.run('tasks.internal.create', { fields: { title: 'Outside the plan',
                ...(edge === 'parent' ? { parentId: referencedTaskId } : { blockedBy: [referencedTaskId] }) } });
            if (outside.status !== 'applied' || !('todo' in outside)) throw new Error(JSON.stringify(outside));
            const next = { ...draft, milestones: [], tasks: [draft.tasks[0]!, { id: 'new', title: 'New Task' }] };
            const { review } = readReview(await person.lookUp({ ...next, compare: true }));
            const before = await person.port.list('todo.');
            expect(await person.save({ ...next, revision: { review, remove: [referencedTaskId] } })).toEqual({
                status: 'refused', reason: 'task_plan_reference_missing', taskId: outside.todo.id, referencedTaskId,
            });
            expect(await person.port.list('todo.')).toEqual(before);
        }, { authentication: 'real' });
    });

    it.each(['parent', 'blocker'] as const)('refuses a new %s reference to a deleted saved part', async edge => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const draft = { ...proposal('first'), milestones: [{ id: 'empty', title: 'Empty phase' }] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const referencedTaskId = edge === 'parent' ? saved.phases![0]!.taskId : saved.tasks[1]!.taskId;
            expect(await person.remove(referencedTaskId)).toMatchObject({ status: 'deleted' });
            const next = { ...draft, tasks: [...draft.tasks, { id: 'new', title: 'New Task',
                ...(edge === 'parent' ? { milestoneId: 'empty' } : { blockedBy: [draft.tasks[1]!.id] }) }] };
            const { review } = readReview(await person.lookUp({ ...next, compare: true }));
            const before = await person.port.list('todo.');
            expect(await person.save({ ...next, revision: { review, remove: [] } })).toMatchObject({
                status: 'refused', reason: 'task_plan_reference_missing', taskId: expect.any(String), referencedTaskId,
            });
            expect(await person.port.list('todo.')).toEqual(before);
        }, { authentication: 'real' });
    });

    it('reports authored parent moves and never adopts a matching personal parent or dependency edit', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const milestones = ['x', 'y', 'z'].map(id => ({ id, title: id }));
            const tasks = ['a', 'b', 'c'].map(id => ({ id, title: id, milestoneId: 'x' }));
            const draft = { ...proposal('first'), milestones, tasks: [...tasks, { id: 'd', title: 'd', milestoneId: 'x', blockedBy: ['a'] }] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const [a, b, , d] = saved.tasks.map(({ taskId }) => taskId);
            const [, y] = saved.phases!.map(({ taskId }) => taskId);
            expect(await person.run('tasks.internal.edit', { taskId: d, fields: { parentId: y, blockedBy: [b] } })).toMatchObject({ status: 'applied' });
            const matching = { ...draft, tasks: [...tasks, { id: 'd', title: 'd', milestoneId: 'y', blockedBy: ['b'] }] };
            const first = readReview(await person.lookUp({ ...matching, compare: true }));
            expect(await person.save({ ...matching, revision: { review: first.review, remove: [] } })).toMatchObject({ status: 'plan_applied' });
            const next = { ...draft, tasks: [{ ...tasks[0]!, milestoneId: 'z' }, ...tasks.slice(1),
                { id: 'd', title: 'd', milestoneId: 'z', blockedBy: ['c'] }] };
            const second = readReview(await person.lookUp({ ...next, compare: true }));
            expect(second).toMatchObject({ moved: [a], dependenciesChanged: [] });
            expect(await person.save({ ...next, revision: { review: second.review, remove: [] } })).toMatchObject({ status: 'plan_applied' });
            expect((await person.port.read(`todo.${d}`)).value).toMatchObject({ parentId: y, blockedBy: [b] });
        }, { authentication: 'real' });
    });

    it('treats assigning an unphased Task to a formerly unnamed phase as a parent move', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const plan = proposal('first');
            const draft = { ...plan, tasks: [plan.tasks[0]!], milestones: [{ title: 'Phase' }] };
            const saved = await person.save(draft);
            if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
            const taskId = saved.tasks[0]!.taskId;
            const next = { ...draft, milestones: [{ id: 'named', title: 'Phase' }],
                tasks: [{ ...draft.tasks[0]!, milestoneId: 'named' }] };
            const review = readReview(await person.lookUp({ ...next, compare: true }));
            expect(review).toMatchObject({ moved: [taskId] });
            expect(await person.save({ ...next, revision: { review: review.review, remove: [] } })).toMatchObject({ status: 'plan_applied' });
            expect((await person.port.read(`todo.${taskId}`)).value).toMatchObject({ parentId: saved.phases![0]!.taskId });
        }, { authentication: 'real' });
    });

    it('saves and finds 250 Tasks in six phases, in request lines below 8 KB', async () => {
        const owner = await signedInAccount('plain');
        await withAuthenticatedTestApp(app => { kvRoutes(app); taskRoutes(app); }, async app => {
            const person = device(await app.listen({ port: 0, host: '127.0.0.1' }), owner);
            const milestones = Array.from({ length: 6 }, (_, index) => ({ id: String(index), title: `Phase ${index}` }));
            const parsed = PlanOutputV1Schema.parse({ summary: 'Large plan', sections: [], generatedAtMs: 1, runRef: { runId: 'run', callId: 'call', backendId: 'backend' }, milestones, tasks: Array.from({ length: 250 }, (_, index) => ({
                id: String(index), title: `Task ${index}`, milestoneId: milestones[index % milestones.length]!.id,
            })) });
            const plan = { ...proposal('a'), milestones: parsed.milestones, tasks: parsed.tasks };
            const saved = await person.save(plan);
            expect(saved).toMatchObject({ status: 'plan_applied' });
            expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(258);
            expect(await person.lookUp(plan)).toEqual(saved);
            expect(person.state.longestUrl).toBeLessThan(8192);
        }, { authentication: 'real' });
    });
});

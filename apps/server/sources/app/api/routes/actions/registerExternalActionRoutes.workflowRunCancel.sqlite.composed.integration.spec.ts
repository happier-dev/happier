import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, decodeBase64 } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRunCancelResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import type { Fastify as AppFastify } from '@/app/api/types';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import type { ExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

let harness: LightSqliteHarness;
const homeUrl = 'https://home.happier.example';
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-external-workflow-cancel-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
            HAPPIER_PUBLIC_SERVER_URL: homeUrl,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('cancels the signed requester’s own Workflow Run and preserves cross-person and raw storage refusals', async () => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const ownMachine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
    const otherMachine = await db.machine.create({ data: { id: randomUUID(), accountId: otherAccount.id, metadata: '{}' } });
    const createQueuedRun = (accountId: string, machineId: string) => db.automationRun.create({ data: {
        id: randomUUID(), accountId, originKind: 'direct', causeKind: null, state: 'queued',
        scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: '{}', revision: 0,
        assignments: { create: { machineId } },
    } });
    const [ownRun, otherRun] = await Promise.all([
        createQueuedRun(account.id, ownMachine.id), createQueuedRun(otherAccount.id, otherMachine.id),
    ]);
    const token = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(account.id, 'Targetless Workflow cancel'),
        grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: [WORKFLOW_RUN_CANCEL_ACTION_ID_V1] }, targets: null }),
    });
    const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => ({ kind: 'placement_error', code: 'target_required' }));
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerExternalActionRoutes(app, { dispatch });
    registerWorkflowRunStorageRoutes(app);
    await app.ready();
    try {
        const input = { runId: ownRun.id, expectedRevision: ownRun.revision };
        const invokeCancel = (accessToken: string, cancelInput: typeof input & { machineId?: string } = input) =>
            app.inject({ method: 'POST', url: `/v1/actions/${WORKFLOW_RUN_CANCEL_ACTION_ID_V1}`,
                headers: { authorization: `Bearer ${accessToken}` },
                payload: { v: 1, requestId: randomUUID(), input: cancelInput } });
        const wrongMachine = await invokeCancel(token.token, { ...input, machineId: otherMachine.id });
        expect(wrongMachine.statusCode, wrongMachine.body).toBe(200);
        expect(parseExternalActionResponseEnvelopeV1(wrongMachine.json())?.execution)
            .toMatchObject({ ok: false, errorCode: 'run_not_found' });
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: ownRun.id } }))
            .resolves.toMatchObject({ accountId: account.id, state: 'queued', revision: 0 });

        const response = await invokeCancel(token.token);
        expect(response.statusCode, response.body).toBe(200);
        const cancellation = parseExternalActionResponseEnvelopeV1(response.json())?.execution;
        expect(cancellation, response.body).toMatchObject({ ok: true });
        expect(WorkflowRunCancelResultV1Schema.parse(cancellation?.ok ? cancellation.result : undefined))
            .toMatchObject({ intent: 'cancelled', run: {
                id: ownRun.id, ownerAccountId: account.id, machineId: ownMachine.id, state: 'cancelled', revision: 1,
            } });
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: ownRun.id } }))
            .resolves.toMatchObject({ accountId: account.id, state: 'cancelled', revision: 1 });

        const foreignRun = await invokeCancel(token.token, { runId: otherRun.id, expectedRevision: otherRun.revision });
        expect(foreignRun.statusCode, foreignRun.body).toBe(200);
        expect(parseExternalActionResponseEnvelopeV1(foreignRun.json())?.execution)
            .toMatchObject({ ok: false, errorCode: 'run_not_found' });
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: otherRun.id } }))
            .resolves.toMatchObject({ accountId: otherAccount.id, state: 'queued', revision: 0 });
        expect(dispatch).not.toHaveBeenCalled();

        const restricted = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, 'Machine-scoped Workflow cancel'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: [WORKFLOW_RUN_CANCEL_ACTION_ID_V1] },
                targets: { sessions: [], machines: [randomUUID()] } }),
        });
        const scoped = await invokeCancel(restricted.token);
        expect(scoped.statusCode, scoped.body).toBe(403);
        expect(scoped.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission' });

        const rawStorage = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { authorization: `Bearer ${token.token}` }, payload: { operation: 'cancel', ...input } });
        expect(rawStorage.statusCode, rawStorage.body).toBe(403);
        expect(rawStorage.json()).toEqual({ error: 'present_user_required' });
    } finally {
        await app.close();
    }
});

it.each(['plain', 'e2ee'] as const)('applies the %s Account’s Ask choice to a named remote MCP Cancel', async (encryptionMode) => {
    const actionId = WORKFLOW_RUN_CANCEL_ACTION_ID_V1;
    const toolName = getActionSpec(actionId).bindings?.mcpToolName;
    if (!toolName) throw new Error('Cancel is missing its named MCP binding');
    const settings = JSON.stringify({ t: 'plain', v: { actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['mcp'] },
    } } });
    const encryptedAccount = encryptionMode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : null;
    const account = encryptedAccount ?? await db.account.create({ data: { encryptionMode: 'plain', settings } });
    const otherAccount = await db.account.create({ data: { encryptionMode, ...(encryptionMode === 'plain' ? { settings } : {}) } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'answer',
            document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const createRun = async () => {
        const runId = randomUUID();
        const storageMode = encryptionMode === 'e2ee'
            ? { mode: 'e2ee' as const, runDataKey: randomBytes(32), randomBytes }
            : { mode: 'plain' as const };
        const { acceptedEnvelope, displayEnvelope, hasCleanup } = sealWorkflowRunAcceptedEnvelopesV1({
            ...storageMode, accountId: account.id, runId, acceptedSnapshot,
        });
        const run = await db.automationRun.create({ data: {
            id: runId, accountId: account.id, linkedAccountId: account.id, originKind: 'direct', causeKind: null, state: 'queued',
            scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
            workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope,
            workflowHasCleanup: hasCleanup, assignments: { create: { machineId: machine.id } },
        } });
        if (storageMode.mode === 'e2ee') {
            const recipient = await sealResourceRecipientEnvelopeFixture(account.id, 'workflow-run', storageMode.runDataKey);
            await db.workflowRunDataKeyEnvelope.create({ data: {
                runId, recipientAccountId: account.id,
                recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                encryptedDataKey: Uint8Array.from(decodeBase64(recipient.encryptedDataKey)),
            } });
        }
        return run;
    };
    const run = await createRun();
    const signIn = (accountId: string) => auth.createToken(accountId, undefined, {
        signIn: 'new', kind: 'account', authority: 'present_user',
    });
    const [ownerToken, foreignToken] = await Promise.all([signIn(account.id), signIn(otherAccount.id)]);
    let token = ownerToken;
    if (encryptionMode === 'e2ee') {
        const tokenId = randomUUID();
        const assistant = await auth.createApiToken({ accountId: account.id, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, 'Workflow assistant'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                oauth: { resource: `${homeUrl}/mcp`, scope: 'mcp:tools' } }),
        });
        token = assistant.token;
    }
    const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => ({ kind: 'placement_error', code: 'target_required' }));
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerWorkflowRunStorageRoutes(app);
    artifactsRoutes(app);
    registerRemoteMcpRoutes(app, { dispatch });
    await app.ready();
    const call = async (bearer: string, input: { runId: string; expectedRevision: number }) => {
        const response = await app.inject(remoteMcpTestRequest({
            method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${bearer}` },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: input } },
        }));
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json().result;
        return { isError: result.isError === true, payload: JSON.parse(result.content[0].text) };
    };
    const runState = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id }, select: { state: true, revision: true } });
    try {
        const input = { runId: run.id, expectedRevision: 0 };
        expect(await call(foreignToken, input)).toMatchObject({ isError: true, payload: { errorCode: 'run_not_found' } });
        await expect(runState(run.id)).resolves.toEqual({ state: 'queued', revision: 0 });

        const cancelled = await call(token, input);
        expect(cancelled.isError, JSON.stringify(cancelled.payload)).toBe(false);
        expect(WorkflowRunCancelResultV1Schema.parse(cancelled.payload)).toMatchObject({
            intent: 'cancelled', run: { id: run.id, ownerAccountId: account.id, machineId: machine.id, revision: 1 },
        });
        await expect(runState(run.id)).resolves.toEqual({ state: 'cancelled', revision: 1 });
        expect(dispatch).not.toHaveBeenCalled();
        const heldRun = await createRun();
        const askSettings = { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['mcp'] } } } };
        const savedSettings = encryptedAccount
            ? sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'account_settings', material: encryptedAccount.cliEncryption, payload: askSettings, randomBytes,
            })
            : JSON.stringify({ t: 'plain', v: askSettings });
        await db.account.update({ where: { id: account.id }, data: { settings: savedSettings, settingsVersion: { increment: 1 } } });
        const heldInput = { runId: heldRun.id, expectedRevision: 0 };
        const held = await call(token, heldInput);
        if (encryptionMode === 'e2ee') {
            expect.soft(held).toMatchObject({ isError: true, payload: { errorCode: 'e2ee_machine_required',
                message: expect.stringContaining('pick this Action for this connection') } });
            await expect(runState(heldRun.id)).resolves.toEqual({ state: 'queued', revision: 0 });
            expect(dispatch).not.toHaveBeenCalled();
            return;
        }
        expect(held).toMatchObject({ isError: true, payload: { errorCode: 'approval_required',
            details: { artifactId: expect.any(String), status: 'open' } } });
        await expect(runState(heldRun.id)).resolves.toEqual({ state: 'queued', revision: 0 });
        const artifactId = held.payload.details.artifactId;
        const read = await app.inject({
            method: 'GET', url: `/v1/artifacts/${artifactId}`, headers: { authorization: `Bearer ${token}` },
        });
        expect(read.statusCode).toBe(200);
        const stored = ArtifactBodyEnvelopeV1StoredSchema.parse(
            decodePlainArtifactStoredContent(ArtifactHttpReadV1Schema.parse(read.json()).body),
        );
        if (typeof stored.body !== 'string') throw new Error('The saved approval body is missing');
        const approval = StoredApprovalRequestSchema.parse(JSON.parse(stored.body));
        expect(approval).toMatchObject({
            status: 'open', actionId, actionArgs: heldInput, createdBy: { surface: 'mcp' },
            executionOriginV1: { surface: 'mcp', accountId: account.id, actionId },
        });
        expect(approval.executionOriginV1).not.toHaveProperty('runId');
        expect(dispatch).not.toHaveBeenCalled();
    } finally {
        await app.close();
    }
});

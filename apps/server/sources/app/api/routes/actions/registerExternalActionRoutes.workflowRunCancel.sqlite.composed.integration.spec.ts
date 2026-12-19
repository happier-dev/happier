import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { WorkflowRunCancelResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import type { Fastify as AppFastify } from '@/app/api/types';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import type { ExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-external-workflow-cancel-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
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

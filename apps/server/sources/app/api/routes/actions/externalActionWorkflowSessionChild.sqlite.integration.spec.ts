import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { projectSessionStartCopyAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    prepareExternalActionResponseEnvelopeV1, type ExternalActionRequestEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaReads } from '@/testkit/observePrismaReads';
import { auth } from '@/app/auth/auth';
import { ensureOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inTx } from '@/storage/inTx';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerExternalActionRoutes, type RegisterExternalActionRoutesDependencies } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { hasCurrentExternalActionWorkflowOriginInTx, verifyCurrentExternalActionPrincipal,
    verifyCurrentExternalActionPrincipalInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { db } from '@/storage/db';

// Reuse the committed database/auth boundary; this test needs no deployment/socket fixture.
async function startSessionChildServer() {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'workflow-session-child-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SERVER_IDENTITY_ID: `srv_${randomUUID().replaceAll('-', '')}`,
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    try {
        enableSchemaValidation(app); enableErrorHandlers(app); enableAuthentication(app);
        const deliveries: Parameters<NonNullable<RegisterExternalActionRoutesDependencies['dispatch']>>[0][] = [];
        registerExternalActionRoutes(app, { dispatch: async request => {
            deliveries.push(request);
            return { kind: 'response', prepared: prepareExternalActionResponseEnvelopeV1({ v: 1,
                actionId: request.actionId, requestId: request.envelope.requestId,
                execution: { ok: true, result: { status: 'spawned', sessionId: 'away-session' } } }) };
        } });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const createMachine = async (accountId: string) => {
            const keys = installationKeyPairFixture();
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId,
                metadata: encodePlainMachineStoredContent({ host: 'leaf', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/users/worker', happyHomeDir: '/users/worker/.happier' }),
                dataEncryptionKey: Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)), active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                installationId: randomUUID(), installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey) } });
            return { id: machine.id, installationId: machine.installationId!, keys };
        };
        const machine = await createMachine(account.id);
        const currentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({ where: { id: account.id },
            select: automationAccountCurrentnessSelect }));
        if (!currentness) throw new Error('workflow_test_account_currentness_unavailable');
        return { accountId: account.id, token: await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }),
            machines: [machine], createMachine, deliveries,
            currentness, homeId: await getOrCreateServerIdentityId(),
            baseUrl: await app.listen({ host: '127.0.0.1', port: 0 }),
            claim: async (machineId: string) => {
                const result = await claimAutomationRun({ accountId: account.id, machineId, leaseDurationMs: 30_000, scope: 'workflow' });
                if (!result.run) throw new Error('workflow_test_claim_unavailable');
            },
            createForeignAccount: async () => {
                const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
                return { accountId: foreign.id, token: await auth.createToken(foreign.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }) };
            },
            close: async () => { try { await app.close(); } finally { await harness.close(); } } };
    } catch (error) {
        try { await app.close(); } finally { await harness.close(); }
        throw error;
    }
}
let server: Awaited<ReturnType<typeof startSessionChildServer>>;
beforeAll(async () => { server = await startSessionChildServer(); }, 120_000);
afterAll(async () => { if (server) await server.close(); });

it('admits the signed Session child only under its own active admitted Run and preserves attribution', async () => {
    const [publisher] = server.machines;
    const runId: string = randomUUID();
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'leaf',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: publisher.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: publisher.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    await admitWorkflowRun({ accountId: server.accountId, machineId: publisher.id, runId,
        accountCurrentness: server.currentness, origin: { kind: 'direct' },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: server.accountId, runId }, acceptedSnapshot: snapshot })) });
    await server.claim(publisher.id);
    const actionId = 'workflow.definition.create';
    const target = { kind: 'machine' as const, machineId: publisher.id };
    const envelope: ExternalActionRequestEnvelopeV1 = { v: 1, requestId: randomUUID(), target, input: { name: 'Child' } };
    const origin = { runId, requestId: envelope.requestId!, sessionLeaf: { invocationId: 'admitted-leaf',
        caller: { kind: 'session' as const, sessionId: 'leaf-session', starterDepth: 1, turnDepth: 2 },
        authorization: snapshot.authorization, workspaceWrites: 'deny' as const,
        actionRequestAttributionV1: { requestRef: 'retained-input', requester: { serverId: server.homeId, accountId: server.accountId },
            persona: { serverId: server.homeId, sessionId: 'original-session' }, origin: null } } };
    const mint = async (signedOrigin = origin, sentOrigin = signedOrigin,
        requester = { accountId: server.accountId, token: server.token }) => {
        const installationProof = signMachineInstallationProof({ privateKey: publisher.keys.secretKey, payload: {
            version: 1, machineId: publisher.id, installationId: publisher.installationId, accountId: requester.accountId,
            externalActionOrigin: { homeId: server.homeId, actionId, requestId: envelope.requestId!,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: signedOrigin } } });
        return fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, { method: 'POST',
            headers: { Authorization: `Bearer ${requester.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, machineId: publisher.id, envelope, workflowActionOrigin: sentOrigin, installationProof }) });
    };
    const response = await mint();
    expect(response.status, await response.clone().text()).toBe(200);
    const admitted = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
    expect(admitted.binding.workflowActionOrigin).toEqual(origin);
    const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
    const body = { v: 1, ...('admittedMachineRole' in admitted.binding ? { admittedMachineRole: admitted.binding.admittedMachineRole } : {}) };
    const verify = () => fetch(`${server.baseUrl}${path}`, { method: 'POST', body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: admitted.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: admitted.token,
                effectActionId: actionId, target, installationId: publisher.installationId,
                requestId: envelope.requestId!, privateKey: publisher.keys.secretKey, method: 'POST', path, body }) } });
    expect((await verify()).status).toBe(200);
    const forgedCaller = await mint(origin, { ...origin, sessionLeaf: { ...origin.sessionLeaf,
        caller: { ...origin.sessionLeaf.caller, sessionId: 'wrong-session' } } });
    expect(forgedCaller.status, await forgedCaller.clone().text()).toBe(403);
    expect(await forgedCaller.json()).toMatchObject({ error: 'credential_scope_denied' });
    const unadmitted = await mint({ ...origin, runId: 'unadmitted-run' });
    expect(unadmitted.status).toBe(403);
    expect(await unadmitted.json()).toMatchObject({ error: 'credential_scope_denied' });
    const foreign = await mint(origin, origin, await server.createForeignAccount());
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: 'credential_scope_denied' });
    const binding = { ...admitted.binding, accountId: 'foreign-account' };
    expect(await hasCurrentExternalActionWorkflowOriginInTx(db, binding)).toBe(false);
    // Withdrawal governs the next admission. Existing child work reads only its Run.
    await db.account.update({ where: { id: server.accountId }, data: { tokenEpoch: { increment: 1 }, status: 'disabled' } });
    expect((await verify()).status).toBe(200);
    for (let index = 0; index < 3; index++) {
        expect(await verifyCurrentExternalActionPrincipal(admitted.binding)).toMatchObject({ accountId: server.accountId,
            authority: 'account_automation', workflowActionOrigin: origin });
    }
    const observed = observePrismaReads(db, ['automationRun', 'account', 'accountApiToken', 'machine', 'automationTrigger']);
    for (let index = 0; index < 3; index++) {
        expect(await verifyCurrentExternalActionPrincipalInTx(observed.tx, admitted.binding)).not.toBeNull();
    }
    expect(observed.reads).toEqual(Array(3).fill('automationRun.findFirst'));
    // A pause lets the step finish. A stop doesn't.
    await db.automationRun.update({ where: { id: runId }, data: { state: 'pause_requested' } });
    expect((await verify()).status).toBe(200);
    await db.automationRun.update({ where: { id: runId }, data: { state: 'cancelled' } });
    expect(await hasCurrentExternalActionWorkflowOriginInTx(db, admitted.binding)).toBe(false);
    expect((await verify()).status).toBe(401);
});

it.each([
    { publisherKind: 'own', copyProjectFiles: false },
    { publisherKind: 'foreign', copyProjectFiles: false },
    { publisherKind: 'own', copyProjectFiles: true, terminal: false },
    { publisherKind: 'own', copyProjectFiles: true, terminal: true },
    { publisherKind: 'foreign', copyProjectFiles: true },
] as const)('admits a fresh Workflow Session on the requester’s own receiver (lead=$publisherKind, copy=$copyProjectFiles, terminal=$terminal)', async ({ publisherKind, copyProjectFiles, ...signIn }) => {
    const requester = await server.createForeignAccount();
    const otherOwner = await server.createForeignAccount();
    const requesterOwnsPublisher = publisherKind === 'own';
    const [publisher, receiver, foreign] = await Promise.all([
        server.createMachine(requesterOwnsPublisher ? requester.accountId : otherOwner.accountId),
        server.createMachine(requester.accountId), server.createMachine(otherOwner.accountId),
    ]);
    const executionTarget = { serverId: server.homeId, machineId: receiver.id };
    const source = { target: { serverId: server.homeId, machineId: publisher.id }, directory: '/repo' };
    const projectFiles = { kind: 'copy_once' } as const;
    const terminal = 'terminal' in signIn && signIn.terminal;
    let token = terminal ? await auth.createToken(requester.accountId, undefined, {
        signIn: 'new', kind: 'terminal', authority: 'account_automation',
    }) : requester.token;
    if (!requesterOwnsPublisher) {
        await makeShareEligibleForTest(otherOwner.accountId, requester.accountId);
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
            machineId: publisher.id, actorAccountId: otherOwner.accountId, principal: { kind: 'account', accountId: requester.accountId },
            level: 'admin', accessClass: 'full',
        }))).resolves.toMatchObject({ kind: 'saved' });
        const signInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, requester.accountId, publisher.id));
        token = await auth.createToken(requester.accountId, { otherComputer: { v: 1, machineId: publisher.id } }, {
            signIn: { existing: signInId }, kind: 'terminal', authority: 'account_automation',
        });
    }
    const deliveredBefore = server.deliveries.length;
    const currentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
        where: { id: requester.accountId }, select: automationAccountCurrentnessSelect,
    }));
    if (!currentness) throw new Error('workflow_test_account_currentness_unavailable');
    const runId: string = randomUUID();
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: { agentTarget }, blocks: [{ kind: 'step', id: 'leaf',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: publisher.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: publisher.id, directory: '/repo', checkoutRootPath: '/repo' },
                ...(copyProjectFiles ? { projectFiles, sessionPlacement: { kind: 'machine', target: source.target,
                    projectFiles, projectFilesSource: source } } : {}) },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    await admitWorkflowRun({ accountId: requester.accountId, machineId: publisher.id, runId,
        accountCurrentness: currentness, origin: { kind: 'direct' },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: requester.accountId, runId }, acceptedSnapshot: snapshot })) });
    const claim = await claimAutomationRun({ accountId: requester.accountId, machineId: publisher.id, leaseDurationMs: 30_000, scope: 'workflow',
        ...(requesterOwnsPublisher ? {} : { claimRequest: { machineInstallationId: publisher.installationId,
            nonce: randomUUID(), expiresAt: new Date(Date.now() + 30_000) } }) });
    expect(claim.run?.id).toBe(runId);
    const invocationId = randomUUID();
    const parentRecordId = randomUUID();
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: requester.accountId, runId, recordId: invocationId,
            sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'leaf', scope: [] }, blockKind: 'step',
            attempt: '0', logicalInvocationRecordId: invocationId },
    }));
    await db.workflowRunInvocation.create({ data: { id: invocationId, runId, sequence: 1n,
        parentRecordId, memberOrdinal: 0n, lifecycle: copyProjectFiles ? 'admitting' : 'pending', contentEnvelope } });
    const actionId = 'session.spawn_new';
    const target = { kind: 'machine' as const, machineId: receiver.id };
    const requestId = copyProjectFiles ? readWorkflowStepSessionCreationKey(runId, invocationId) : randomUUID();
    const origin = { runId, requestId, sessionStartLeaf: { invocationId } };
    const envelopeFor = (machineId: string, sourceId = publisher.id): ExternalActionRequestEnvelopeV1 => {
        const input: ExternalActionRequestEnvelopeV1['input'] = copyProjectFiles
            ? { directory: { kind: 'managed' }, agentTarget, creationKey: requestId, executionTarget,
                sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles, projectFilesSource: { ...source, target: { ...source.target, machineId: sourceId } } } }
            : { directory: { kind: 'path', path: '/repo/away' }, agentTarget };
        const copyAdmission = copyProjectFiles ? projectSessionStartCopyAdmissionInputV1(actionId, input, requestId) : undefined;
        if (copyProjectFiles && !copyAdmission) throw new Error('Expected the signed Session copy operand');
        return { v: 1, requestId, target: { kind: 'machine', machineId }, input,
            ...(copyAdmission ? { workspaceSyncAdmission: copyAdmission } : {}) };
    };
    const mint = (machineId = receiver.id, signedOrigin: { runId: string; requestId: string; sessionStartLeaf?: { invocationId: string } } = origin, sourceId = publisher.id, changeReceiver = false) => {
        const envelope = envelopeFor(machineId, sourceId);
        const installationProof = signMachineInstallationProof({ privateKey: publisher.keys.secretKey, payload: {
            version: 1, machineId: publisher.id, installationId: publisher.installationId, accountId: requester.accountId,
            externalActionOrigin: { homeId: server.homeId, actionId, requestId: envelope.requestId!,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: signedOrigin } } });
        return fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, { method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, machineId: publisher.id, envelope: changeReceiver ? {
                ...envelope, target: { kind: 'machine', machineId: foreign.id },
            } : envelope, workflowActionOrigin: signedOrigin, installationProof }) });
    };
    const response = await mint();
    if (copyProjectFiles && !requesterOwnsPublisher) {
        expect(response.status, await response.clone().text()).toBe(403);
        return;
    }
    expect(response.status, await response.clone().text()).toBe(200);
    const admitted = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
    expect(admitted.binding).toMatchObject({ accountId: requester.accountId, custodianAccountId: requester.accountId,
        machineId: receiver.id, installationId: receiver.installationId, workflowActionOrigin: origin,
        workflowSessionStartAdmission: { publisherMachineId: publisher.id, requesterOwnsPublisher } });
    if (terminal) expect(admitted.binding).toMatchObject({ authentication: { kind: 'terminal' } });
    if (copyProjectFiles) {
        expect(admitted.binding.workspaceSyncAdmission).toMatchObject({
            source: { machineId: publisher.id, installationId: publisher.installationId,
                actorAccountId: requester.accountId, custodianAccountId: requester.accountId, role: 'manage' },
        });
        const [, wrongSource, wrongReceiver] = await Promise.all([
            expect(mint()).resolves.toHaveProperty('status', 200),
            mint(receiver.id, origin, foreign.id),
            mint(receiver.id, origin, publisher.id, true),
        ]);
        expect(wrongSource.status).toBe(403);
        expect(wrongReceiver.status).toBe(403);
        for (const lifecycle of ['waiting_for_capacity', 'waiting_for_approval'] as const) {
            await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle } });
            expect((await mint()).status, lifecycle).toBe(200);
        }
        await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle: 'completed' } });
        expect((await mint()).status).toBe(403);
        return;
    }
    const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
    const body = { v: 1, ...('admittedMachineRole' in admitted.binding ? { admittedMachineRole: admitted.binding.admittedMachineRole } : {}) };
    const verify = () => fetch(`${server.baseUrl}${path}`, { method: 'POST', body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: admitted.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: admitted.token,
                effectActionId: actionId, target, installationId: receiver.installationId,
                requestId, privateKey: receiver.keys.secretKey, method: 'POST', path, body }) } });
    expect((await verify()).status).toBe(200);
    const relay = (executionAuthorization = admitted) => fetch(`${server.baseUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, machineId: receiver.id, envelope: envelopeFor(receiver.id), executionAuthorization }),
    });
    const relayed = await relay();
    expect(relayed.status, await relayed.clone().text()).toBe(200);
    expect(server.deliveries.slice(deliveredBefore)).toEqual([expect.objectContaining({ actionId, envelope: envelopeFor(receiver.id),
        principal: expect.objectContaining({ accountId: requester.accountId, authority: 'account_automation', workflowActionOrigin: origin }),
        admittedMachine: expect.objectContaining({ machineId: receiver.id, installationId: receiver.installationId }),
        executionAuthorization: admitted })]);
    expect(await (await mint(foreign.id)).json()).toMatchObject({ error: 'invalid_request', code: 'target_unavailable' });
    await db.machine.update({ where: { id: receiver.id }, data: { accessClass: 'restricted' } });
    expect(await (await mint()).json()).toMatchObject({ error: 'invalid_request', code: 'target_unavailable' });
    await db.machine.update({ where: { id: receiver.id }, data: { accessClass: 'full' } });
    expect(await (await mint(receiver.id, { runId, requestId })).json()).toMatchObject({ error: 'credential_scope_denied' });
    expect(await (await mint(receiver.id, { ...origin, sessionStartLeaf: { invocationId: randomUUID() } })).json())
        .toMatchObject({ error: 'credential_scope_denied' });
    await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle: 'completed' } });
    expect(await (await mint()).json()).toMatchObject({ error: 'credential_scope_denied' });
    await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { lifecycle: 'admitting' } });
    await db.automationRun.update({ where: { id: runId }, data: { state: 'cancelled' } });
    expect(await (await mint()).json()).toMatchObject({ error: 'credential_scope_denied' });
    expect((await verify()).status).toBe(401);
    expect(await (await relay()).json()).toMatchObject({ error: 'credential_scope_denied' });
    expect(server.deliveries).toHaveLength(deliveredBefore + 1);
});

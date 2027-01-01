import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationXWingFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { randomBytes, randomUUID } from 'node:crypto';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { afterAll, beforeAll, expect, it, beforeEach, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema, ExternalActionHttpErrorSchema, createExternalActionDaemonDispatchResponse, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MachineSetupApplyInputV1Schema, MachineSetupUpdatesRolloutInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1, MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { db } from '@/storage/db';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { openExternalActionResponseV2, prepareExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { startPlainAccountE2eeInterval } from '@/testkit/plainAccountE2eeInterval.testkit';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { deriveMachineSetupCombinedRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { dispatchOriginalAccountAction } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { requireOwnMachineAccountKeyProof } from '../../../../../../cli/src/daemon/sessionEncryption/ownMachineAccountKeys';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createDockerEngineSetupSteps, createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { auth } from '@/app/auth/auth';
import { DeploymentEnvironmentCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createCliActionDeps } from '../../../../../../cli/src/session/actions/createCliActionDeps';
import { buildWorkflowActionContext } from '../../../../../../cli/src/daemon/workflows/workflowActionContext';
import { startWorkflowSharedMachineServer } from '@/testkit/workflowSharedMachineServer.testkit';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { hasCurrentExternalActionWorkflowOriginInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { inTx } from '@/storage/inTx';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { readCurrentMachineWorkflowOriginInTx } from '@/app/auth/deploymentWorkflowOrigin';
import { encodeExternalActionResolvedTargetV1, encodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { computeEnvironmentSecretLaunchAdmissionDigestV1, MachineConnectorSecretGrantInputV1Schema, type MachineConnectorSecretGrantBodyV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { encodeEnvironmentMachineSecretGrantEnvelope, machineSecretGrantSubjectKey } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createCloudflareConnectorSetupSteps } from '@happier-dev/cli-common/machineSetup';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let server: Awaited<ReturnType<typeof startWorkflowSharedMachineServer>>;
beforeAll(async () => { server = await startWorkflowSharedMachineServer(); }, 120_000);
afterAll(async () => { if (server) await server.close(); });

it.each([
    { intent: 'setup-e2ee', remote: false, denyRemote: false }, { intent: 'setup-plain', remote: false, denyRemote: false },
    { intent: 'setup-e2ee', remote: true, denyRemote: false }, { intent: 'setup-plain', remote: true, denyRemote: false },
    { intent: 'setup-plain', remote: true, denyRemote: true },
    { intent: 'fleet-e2ee', remote: false, denyRemote: false },
] as const)('keeps installed Workflow Setup requester custody through real Home ($intent, remote=$remote, denyRemote=$denyRemote)', async ({ intent, remote, denyRemote }) => {
    const [, receiver] = server.machines;
    const publisher = remote ? server.machines[0] : receiver;
    const fleet = intent === 'fleet-e2ee';
    const parentActionId = fleet ? MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 : MACHINE_SETUP_APPLY_ACTION_ID_V1;
    const actionId = fleet ? MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1 : MACHINE_SETUP_APPLY_ACTION_ID_V1;
    const parentRequestId = randomUUID();
    const runId = deriveMachineSetupCombinedRunIdV1({ actionId: parentActionId, homeId: server.homeId,
        accountId: server.accountId, requestId: parentRequestId });
    const selection = { ref: { pluginId: 'happier.machine.recipes', recipeId: 'docker-engine', revision: '1' }, inputs: {} };
    const steps = createDockerEngineSetupSteps({ distribution: 'ubuntu', daemonUsername: 'happier', enginePresent: false });
    const setupInput = MachineSetupApplyInputV1Schema.parse({ homeId: server.homeId, machineId: receiver.id, targets: [{
        homeId: server.homeId, machineId: receiver.id, desiredRevision: 0,
        recipePlans: intent === 'setup-plain' ? [] : [{ sourceIndex: 0, itemIndex: 0, plan: createMachineSetupEffectPlan({
            basis: { kind: 'setup', machineId: receiver.id, desiredRevision: 0, selection }, steps,
            nativeFacts: steps.map(step => ({ stepId: step.id, status: 'drifted', facts: {} })),
        }) }], sources: [{ kind: 'direct', setup: { items: intent === 'setup-plain' ? [] : [{ kind: 'softwareRecipe', selection }] } }],
    }] });
    const update = { homeId: server.homeId, machineId: receiver.id, scope: 'security' as const,
        plan: createMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: receiver.id, scope: 'security' },
            steps: [], nativeFacts: [] }) };
    const combinedInput = fleet ? MachineSetupUpdatesRolloutInputV1Schema.parse({ homeId: server.homeId,
        machineId: publisher.id, batches: [[update]], failurePolicy: 'fail_stop' }) : remote ? MachineSetupApplyInputV1Schema.parse({ ...setupInput, machineId: publisher.id,
        targets: [{ ...setupInput.targets[0], machineId: publisher.id }, ...setupInput.targets] }) : setupInput;
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: publisher.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: publisher.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const accepted = snapshot;
    const secret = new Uint8Array(32).fill(7);
    const material: { type: 'dataKey'; machineKey: Uint8Array; contentRoot?: Uint8Array } = { type: 'dataKey', machineKey: secret };
    let account: Awaited<ReturnType<typeof startPlainAccountE2eeInterval>> | undefined;
    const mode = intent === 'setup-e2ee' || fleet ? 'e2ee' : 'plain';
    const machineContentBefore = mode === 'e2ee' ? await db.machine.findMany({
        where: { id: { in: server.machines.map(machine => machine.id) } },
        select: { id: true, metadata: true, daemonState: true, dataEncryptionKey: true },
    }) : [];
    try {
        if (mode === 'e2ee') {
            account = await startPlainAccountE2eeInterval(server.accountId, secret);
            material.contentRoot = account.contentRoot;
            for (const machine of machineContentBefore) {
                const key = createMachineDataEncryptionKeyV1({ material, dataKeyPublicKey: account.contentPublicKey,
                    randomBytes: length => new Uint8Array(randomBytes(length)) });
                await db.machine.update({ where: { id: machine.id }, data: {
                    metadata: encodeBase64(await sealSessionDataKeyBundleV0(decodePlainMachineStoredContent(machine.metadata!), key.encryptionKey)),
                    daemonState: machine.daemonState === null ? null
                        : encodeBase64(await sealSessionDataKeyBundleV0(decodePlainMachineStoredContent(machine.daemonState), key.encryptionKey)),
                    dataEncryptionKey: new Uint8Array(key.dataEncryptionKey),
                } });
            }
        }
        let parent: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
        {
            const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: account!.writePolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: { serverIdentityId: server.homeId, accountId: server.accountId,
                    authentication: { kind: 'account', tokenEpoch: server.tokenEpoch }, actionId: parentActionId, requestId: parentRequestId,
                    target: { kind: 'machine', machineId: publisher.id } }, input: combinedInput, material,
                randomBytes: length => new Uint8Array(randomBytes(length)) }) : ExternalActionRequestEnvelopeSchema.parse({
                    v: 1, requestId: parentRequestId, target: { kind: 'machine', machineId: publisher.id }, input: combinedInput });
            if (denyRemote) {
                const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
                const before = await db.machine.findMany({ where: { id: { in: [publisher.id, receiver.id] } },
                    orderBy: { id: 'asc' }, select: { id: true, metadata: true } });
                await db.machine.update({ where: { id: receiver.id }, data: { accountId: foreign.id } });
                try {
                    const refused = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(parentActionId)}`, {
                        method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
                        body: JSON.stringify({ v: 1, machineId: publisher.id, envelope }),
                    });
                    expect(refused.status).toBe(403);
                    expect(await db.automationRun.findUnique({ where: { id: runId } })).toBeNull();
                    expect(await db.machine.findMany({ where: { id: { in: [publisher.id, receiver.id] } },
                        orderBy: { id: 'asc' }, select: { id: true, metadata: true } })).toEqual(before);
                } finally {
                    await db.machine.update({ where: { id: receiver.id }, data: { accountId: server.accountId } });
                }
                return;
            }
            const response = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(parentActionId)}`, {
                method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ v: 1, machineId: publisher.id, envelope }),
            });
            expect(response.status).toBe(200);
            parent = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
        }
        const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, server.accountId);
        if (!accountCurrentness) throw new Error('account_currentness_unavailable');
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(mode === 'e2ee' ? sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'e2ee', runDataKey: secret, randomBytes: length => new Uint8Array(randomBytes(length)),
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: server.accountId, runId }, acceptedSnapshot: accepted,
        }) : sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: server.accountId, runId }, acceptedSnapshot: accepted,
        }));
        await admitWorkflowRun({ accountId: server.accountId, machineId: publisher.id, runId,
            accountCurrentness, origin: { kind: 'direct' }, acceptedEnvelope,
            ...(account ? { recipientKeyEnvelopes: [account.sealRunKey(secret)] } : {}),
        });
        await server.claim(publisher.id);
        if (!remote && !fleet) {
            const unlisted = server.machines[0];
            const requestId = `${runId}/${randomUUID()}/0`;
            // Keeping the envelope target admitted must not broaden the child scope.
            for (const broadenScope of [false, true]) {
                const target = { kind: 'machine' as const, machineId: broadenScope ? receiver.id : unlisted.id };
                const extra = { ...setupInput.targets[0], machineId: unlisted.id };
                const input = MachineSetupApplyInputV1Schema.parse({ ...setupInput, machineId: target.machineId,
                    targets: broadenScope ? [...setupInput.targets, extra] : [extra] });
                const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: account!.writePolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    binding: { serverIdentityId: server.homeId, accountId: server.accountId,
                        authentication: { kind: 'account', tokenEpoch: server.tokenEpoch }, actionId, requestId, target },
                    input, material, randomBytes: length => new Uint8Array(randomBytes(length)) })
                    : ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input });
                const origin = { runId, requestId };
                const denied = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
                    method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ v: 1, machineId: publisher.id, envelope, workflowActionOrigin: origin,
                        executionAuthorization: parent, installationProof: signMachineInstallationProof({ privateKey: publisher.keys.secretKey,
                            payload: { version: 1, accountId: server.accountId, machineId: publisher.id,
                                installationId: publisher.installationId, externalActionOrigin: { homeId: server.homeId, actionId,
                                    requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) }),
                });
                expect(denied.status, `broadenScope=${broadenScope}`).toBe(403);
            }
        }
        const requestId = `${runId}/${randomUUID()}/0`;
        const target = { kind: 'machine' as const, machineId: receiver.id };
        const input = fleet ? update : setupInput;
        const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: account!.writePolicy, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: {
            serverIdentityId: server.homeId, accountId: server.accountId, authentication: { kind: 'account', tokenEpoch: server.tokenEpoch },
            actionId, requestId, target }, input, material, randomBytes: length => new Uint8Array(randomBytes(length)) })
            : ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input });
        const workflowActionOrigin = { runId, requestId };
        const request = { v: 1, machineId: publisher.id, envelope, workflowActionOrigin,
            ...(parent ? { executionAuthorization: parent } : {}),
            installationProof: signMachineInstallationProof({ privateKey: publisher.keys.secretKey, payload: {
                version: 1, accountId: server.accountId, machineId: publisher.id, installationId: publisher.installationId,
                externalActionOrigin: { homeId: server.homeId, actionId, requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: workflowActionOrigin },
            } }) };
        const response = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
            method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(request),
        });
        let refusalCode: string | undefined;
        if (!response.ok) {
            const failure = ExternalActionHttpErrorSchema.safeParse(await response.clone().json());
            refusalCode = failure.success ? 'code' in failure.data ? failure.data.code : failure.data.error : 'unrecognized_http_error';
        }
        expect(response.status, refusalCode).toBe(200);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
        expect(authorization.binding).toMatchObject({ machineId: receiver.id, installationId: receiver.installationId,
            workflowActionOrigin, accountEncryptionMode: mode });
        {
            const operationId = randomUUID();
            const binding = { serverIdentityId: server.homeId, accountId: server.accountId,
                authentication: { kind: 'account' as const, tokenEpoch: server.tokenEpoch }, actionId, requestId, target };
            // Only delivery is replaced; HTTP authentication, placement and mint stay real.
            server.setReceiver(receiver.id, async () => createExternalActionDaemonDispatchResponse(envelope.v === 2
                ? prepareExternalActionResponseV2({ binding, request: envelope, material,
                    randomBytes: length => new Uint8Array(randomBytes(length)), executedMachineId: receiver.id,
                    execution: { ok: true, result: { operationId } } })
                : prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId, execution: { ok: true, result: { operationId } } })));
            const dispatched = await fetch(`${server.baseUrl}/v1/actions/${actionId}`, {
                method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ v: 1, machineId: receiver.id, envelope, executionAuthorization: authorization }),
            });
            expect(dispatched.status).toBe(200);
            const dispatchedResult: unknown = await dispatched.json();
            expect(envelope.v === 2 ? openExternalActionResponseV2({ envelope: dispatchedResult, binding, request: envelope, material })
                : ExternalActionResponseEnvelopeV1Schema.parse(dispatchedResult).execution)
                .toMatchObject({ ok: true, result: { operationId } });
            if (!parent || !('authentication' in parent.binding)) throw new Error('setup_parent_authorization_unavailable');
            const parentAuthentication = parent.binding.authentication;
            const publisherToken = await auth.createToken(server.accountId, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
            let invocationCodec = false;
            let deliveries = 0;
            server.setReceiver(receiver.id, async packet => {
                deliveries++;
                const recipient = { authorization: packet.executionAuthorization,
                    machineId: receiver.id, installationId: receiver.installationId,
                    serverIdentityId: server.homeId, installationXWing: installationXWingFixture(receiver.keys.secretKey) };
                const codec = openManagedControllerActionCodecV1({ ...recipient, includeInvocation: true });
                invocationCodec = codec !== null;
                expect(openExternalActionRequesterAccountContextV1({ ...recipient,
                    purpose: { kind: 'external_action' } })).toBeNull();
                if (!codec) throw new Error('setup_invocation_codec_unavailable');
                if (mode === 'e2ee' && packet.executionAuthorization?.binding.accountId === packet.executionAuthorization?.binding.custodianAccountId) {
                    const { provenRequest } = codec;
                    expect(provenRequest).toBeDefined();
                    if (!provenRequest) throw new Error('setup_account_proof_unavailable');
                    requireOwnMachineAccountKeyProof(dispatchInput.credentials, provenRequest);
                } else {
                    expect(codec.provenRequest).toBeUndefined();
                }
                expect(codec.material.machineKey).not.toEqual(material.machineKey);
                expect(packet.executionAuthorization?.binding).toMatchObject({ authentication: parentAuthentication });
                return createExternalActionDaemonDispatchResponse(packet.envelope.v === 2 ? prepareExternalActionResponseV2({ binding,
                    request: packet.envelope, material: codec.material, randomBytes: length => new Uint8Array(randomBytes(length)),
                    executedMachineId: receiver.id, execution: { ok: true, result: { operationId } } })
                    : prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId,
                        execution: { ok: true, result: { operationId } } }));
            });
            const dispatchInput = { actionId, input, requestId, target,
                credentials: { token: publisherToken, encryption: account ? { ...material, publicKey: account.contentPublicKey } : null }, serverHttpBaseUrl: server.baseUrl,
                serverIdentityId: server.homeId, authority: 'account_automation', installedWorkflow: {
                    machineId: publisher.id, installationId: publisher.installationId, privateKey: publisher.keys.secretKey,
                    context: { executionRunWorkflowRunId: runId, actionRequestId: requestId,
                        actionCaller: { kind: 'workflowRun', runId, authorization: { ...accepted.authorization,
                            externalActionExecutionAuthorization: parent } } },
                } } satisfies Parameters<typeof dispatchOriginalAccountAction>[0];
            const dispatch = (credentials: typeof dispatchInput.credentials) => {
                if (!fleet) return dispatchOriginalAccountAction({ ...dispatchInput, credentials });
                const child = { action: MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1, role: 'update-0-0', input: update };
                return invokeHostReviewedChildV1({
                    parent: { actionId: parentActionId, input: combinedInput },
                    child,
                    context: { ...dispatchInput.installedWorkflow.context, runtimeAccountId: server.accountId,
                        externalActionTarget: parent.binding.target, externalActionExecutionAuthorization: parent },
                    admittedReview: { action: child.action, role: child.role, surface: 'cli' },
                    execute: (_input, context) => dispatchOriginalAccountAction({ ...dispatchInput, credentials,
                        installedWorkflow: { ...dispatchInput.installedWorkflow, context } }),
                });
            };
            const delivered = await dispatch(dispatchInput.credentials);
            expect(delivered, delivered?.ok ? undefined : JSON.stringify({ errorCode: delivered?.errorCode,
                requests: server.readRequestCosts().slice(-8) })).toMatchObject({ ok: true, result: { operationId } });
            expect(invocationCodec).toBe(true);
            const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
            const foreignToken = await auth.createToken(foreign.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
            expect(await dispatch({ ...dispatchInput.credentials, token: foreignToken })).toMatchObject({
                    ok: false, errorCode: 'admission_unavailable',
                });
            expect(deliveries).toBe(1);
        }
    } finally {
        await account?.restore();
        for (const machine of machineContentBefore) {
            await db.machine.update({ where: { id: machine.id }, data: {
                metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: machine.dataEncryptionKey,
            } });
        }
    }
}, 120_000);

it('keeps installed Workflow Setup admission after the selected receiver grant is withdrawn', async () => {
    const [publisher, receiver] = server.machines;
    const accountId = server.guest.accountId;
    for (const machine of [publisher, receiver]) expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
        actorAccountId: server.custodianAccountId, machineId: machine.id,
        principal: { kind: 'account', accountId }, level: 'admin',
    }))).toMatchObject({ kind: 'saved' });
    const actionId = 'machines.setup.apply';
    const parentRequestId = randomUUID();
    const runId = deriveMachineSetupCombinedRunIdV1({ homeId: server.homeId, accountId, requestId: parentRequestId });
    const input = MachineSetupApplyInputV1Schema.parse({ homeId: server.homeId, machineId: publisher.id,
        targets: [publisher, receiver].map(machine => ({ homeId: server.homeId, machineId: machine.id,
            desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: { items: [] } }] })) });
    const parentEnvelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: parentRequestId,
        target: { kind: 'machine', machineId: publisher.id }, input });
    const parentResponse = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
        method: 'POST', headers: { authorization: `Bearer ${server.guest.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, machineId: publisher.id, envelope: parentEnvelope }),
    });
    expect(parentResponse.status).toBe(200);
    const parent = ExternalActionExecutionAuthorizationV1Schema.parse(await parentResponse.json());
    const snapshot = await server.materialize({ version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
        document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] }, publisher.id);
    await admitWorkflowRun({ accountId, machineId: publisher.id, runId, accountCurrentness: server.guest.currentness,
        origin: { kind: 'direct' }, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot,
        })) });
    expect(await server.claimGuestRun(publisher.id)).toMatchObject({ runId });
    expect(await server.revokeGuest(receiver.id)).toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
    const requestId = `${runId}/${randomUUID()}/0`;
    const target = { kind: 'machine' as const, machineId: receiver.id };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target,
        input: { ...input, machineId: receiver.id, targets: [input.targets[1]] } });
    const origin = { runId, requestId };
    const response = await fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
        method: 'POST', headers: { authorization: `Bearer ${await server.guest.signInFor(publisher.id)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, machineId: publisher.id, envelope, workflowActionOrigin: origin,
            executionAuthorization: parent, installationProof: signMachineInstallationProof({ privateKey: publisher.keys.secretKey,
                payload: { version: 1, accountId, machineId: publisher.id, installationId: publisher.installationId,
                    externalActionOrigin: { homeId: server.homeId, actionId, requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) }),
    });
    expect(response.status).toBe(200);
    const child = ExternalActionExecutionAuthorizationV1Schema.parse(await response.json());
    expect(child.binding).toMatchObject({ accountId, custodianAccountId: server.custodianAccountId,
        machineId: receiver.id, deploymentPreparationAdmission: { operation: 'setup', machineTargets: [receiver.id] } });
}, 120_000);

it.each(['cold', 'retained'] as const)('routes the installed Workflow preview Create before mint (%s)', async placement => {
    const [publisher, retainedController] = server.machines;
    const project = await server.createDeploymentProject();
    const template = await db.deploymentEnvironment.create({ data: {
        projectSourceId: project.projectSourceId, createdByAccountId: server.accountId,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
        controllerMachineId: publisher.id, buildMachineId: publisher.id, ...project.environmentContent,
    } });
    const originalRuntime = await db.deploymentTargetLink.create({ data: {
        environmentId: template.id, createdByAccountId: server.accountId, role: 'runtime', state: 'configured',
        sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', ...project.runtimeContent,
        machines: { create: [{ machineId: publisher.id, installationId: publisher.installationId, position: 0, state: 'active' }] },
    } });
    await db.deploymentEnvironment.update({ where: { id: template.id }, data: { runtimeTargetLinkId: originalRuntime.id } });
    if (placement === 'retained') await db.deploymentEnvironment.create({ data: {
        projectSourceId: project.projectSourceId, createdByAccountId: server.accountId,
        protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
        controllerMachineId: retainedController.id, buildMachineId: retainedController.id,
        previewTemplateEnvironmentId: template.id, previewRepositoryId: project.projectSourceId,
        previewPullRequestId: '17', previewTargetLinkId: originalRuntime.id, ...project.environmentContent,
    } });
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/publish-host' };
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: server.homeId,
        projectSourceId: project.projectSourceId, requestKey: randomUUID(), name: 'pr-17', mode: 'apply',
        protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers', preview: {
            templateEnvironmentId: template.id, expectedTemplateRevision: template.revision,
            runtimeTargetLinkId: originalRuntime.id, pullRequestId: '17', headSha: 'a'.repeat(40), provenance: {
                v: 1, templateEnvironmentId: template.id, runtimeTargetLinkId: originalRuntime.id, repository,
                headRepository: { ...repository, repository: 'contributor/publish-host' }, pullRequestId: '17', pullRequestNumber: 17,
                author: { id: 'contributor', login: 'contributor' },
            },
        } });
    const runId = randomUUID();
    const accepted = await materializeWorkflowAcceptedSnapshotFixture({
        effects: { readActionContract: async () => freezeWorkflowActionContractV1(
            actionSpecToActionDefinitionV1(getActionSpec('deployments.environments.create'))) },
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'preview',
            actionId: 'deployments.environments.create', input: Object.fromEntries(Object.entries(input)
                .map(([key, value]) => [key, { kind: 'literal' as const, value }])) }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: publisher.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: publisher.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, server.accountId);
    if (!accountCurrentness) throw new Error('account_currentness_unavailable');
    await admitWorkflowRun({ accountId: server.accountId, machineId: publisher.id, runId, accountCurrentness,
        origin: { kind: 'direct' }, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: server.accountId, runId }, acceptedSnapshot: accepted })) });
    await server.claim(publisher.id);
    const requestId = `${runId}/${randomUUID()}/0`;
    const target = placement === 'retained' ? retainedController : publisher;
    const originalEnvelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId,
        target: { kind: 'machine', machineId: target.id }, input });
    expect(await readCurrentMachineWorkflowOriginInTx(db, { accountId: server.accountId,
        machineId: publisher.id, requestId, target: { kind: 'machine', machineId: target.id },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalEnvelope),
        workflowActionOrigin: { runId, requestId } })).toMatchObject({
        accountId: server.accountId, installationId: target.installationId,
    });
    const deliveries: string[] = [];
    const deliveredBindings: unknown[] = [];
    for (const machine of server.machines) server.setReceiver(machine.id, async packet => {
        deliveries.push(machine.id);
        const binding = packet.executionAuthorization?.binding;
        deliveredBindings.push({ inputMatches: packet.envelope.v === 1
                && sameStrictJsonValue(packet.envelope.input, input, { omitUndefinedObjectMembers: true }),
            accountId: binding?.accountId, machineId: binding?.machineId,
            workflowActionOrigin: binding?.workflowActionOrigin,
            authenticationKind: binding?.authentication.kind });
        // Only daemon delivery is substituted. The real accepted Run, installed
        // publisher proof, requester mint and original envelope reach Home.
        return createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({
            v: 1, actionId: 'deployments.environments.create', requestId,
            execution: { ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied' },
        }));
    });
    const token = publisher.token;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
        serverId: server.homeId, serverIdentityId: server.homeId, serverHttpBaseUrl: server.baseUrl,
        externalActionMachineRequestPrivateKey: publisher.keys.secretKey,
        externalActionMachineInstallationId: publisher.installationId,
        machineActionDirectTargetTransport: { machineId: publisher.id, invoke: async () => {
            throw new Error('Preview Create must dispatch its original Account Action');
        } } });
    const result = await deps.deploymentAction!('deployments.environments.create', input, {
        ...buildWorkflowActionContext({ runId, authorization: accepted.authorization }), actionRequestId: requestId,
    });
    expect(result, JSON.stringify({ code: 'errorCode' in result ? result.errorCode : undefined,
        requests: server.readRequestCosts().slice(-8), deliveredBindings, expectedPublisherMachineId: publisher.id,
        expectedTargetMachineId: target.id, expectedEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalEnvelope) }))
      .toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    expect(deliveries).toEqual([target.id]);
    expect(deliveredBindings).toEqual([{ inputMatches: true, accountId: server.accountId,
        machineId: target.id, workflowActionOrigin: { runId, requestId },
        authenticationKind: 'terminal' }]);
}, 120_000);

it('lets a reviewed Setup child set and remove only its admitted connector grant through real Home', async () => {
    const [, receiver] = server.machines;
    const actionId = 'machines.setup.apply';
    const parentRequestId = randomUUID();
    const runId = deriveMachineSetupCombinedRunIdV1({ homeId: server.homeId, accountId: server.accountId, requestId: parentRequestId });
    const subject = { v: 1 as const, kind: 'connectorToken' as const, machineId: receiver.id, installationId: receiver.installationId,
        provider: { kind: 'builtin' as const, id: 'cloudflareNamed' }, connectorId: randomUUID() };
    const selection = { ref: { pluginId: 'happier.machine.recipes', recipeId: 'cloudflare-connector', revision: '1' }, inputs: {} };
    const steps = createCloudflareConnectorSetupSteps({ tunnelId: randomUUID(), grantRef: machineSecretGrantSubjectKey(subject) });
    const input = MachineSetupApplyInputV1Schema.parse({ homeId: server.homeId, machineId: receiver.id, targets: [{
        homeId: server.homeId, machineId: receiver.id, desiredRevision: 0,
        recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: createMachineSetupEffectPlan({
            basis: { kind: 'setup', machineId: receiver.id, desiredRevision: 0, selection }, steps,
            nativeFacts: steps.map(step => ({ stepId: step.id, status: 'drifted', facts: {} })) }) }],
        sources: [{ kind: 'direct', setup: { items: [{ kind: 'softwareRecipe', selection }] } }] }] });
    const target = { kind: 'machine' as const, machineId: receiver.id };
    const mint = (body: unknown) => fetch(`${server.baseUrl}${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, {
        method: 'POST', headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const parentResponse = await mint({ v: 1, machineId: receiver.id,
        envelope: ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: parentRequestId, target, input }) });
    expect(parentResponse.status).toBe(200);
    const parent = ExternalActionExecutionAuthorizationV1Schema.parse(await parentResponse.json());
    const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, server.accountId);
    if (!accountCurrentness) throw new Error('account_currentness_unavailable');
    const snapshot = await server.materialize({ version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
        document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] }, receiver.id);
    await admitWorkflowRun({ accountId: server.accountId, machineId: receiver.id, runId, accountCurrentness, origin: { kind: 'direct' },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: server.accountId, runId }, acceptedSnapshot: snapshot })) });
    await server.claim(receiver.id);
    const requestId = `${runId}/${randomUUID()}/0`;
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input });
    const origin = { runId, requestId };
    const childResponse = await mint({ v: 1, machineId: receiver.id, envelope, workflowActionOrigin: origin, executionAuthorization: parent,
        installationProof: signMachineInstallationProof({ privateKey: receiver.keys.secretKey, payload: { version: 1,
            accountId: server.accountId, machineId: receiver.id, installationId: receiver.installationId,
            externalActionOrigin: { homeId: server.homeId, actionId, requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) });
    expect(childResponse.status).toBe(200);
    const child = ExternalActionExecutionAuthorizationV1Schema.parse(await childResponse.json());
    expect(child.binding).toMatchObject({ machineId: receiver.id, admittedMachineRole: 'manage', deploymentPreparationAdmission: {
        operation: 'setup', connectorGrants: [{ machineId: receiver.id, grantRef: machineSecretGrantSubjectKey(subject) }] } });
    // The Setup executor signs the grant with its admitted reviewed child annotation.
    const reviewedChild = { actionId, role: 'machines.setup.apply', inputDigest: computeActionInputApprovalDigestV1(actionId, input) };
    const send = async (destination: typeof subject, operation: 'set' | 'remove') => {
        const common = { serverId: server.homeId, hostMachineId: receiver.id, hostInstallationId: receiver.installationId, subject: destination };
        const body: MachineConnectorSecretGrantBodyV1 = operation === 'set'
            ? { ...common, operation, grant: { ...destination, sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({
                issuer: { homeId: server.homeId, accountId: server.accountId }, ciphertext: 'target-installation-ciphertext' }) } } : { ...common, operation };
        const payload = MachineConnectorSecretGrantInputV1Schema.parse({ ...body, proof: signMachineInstallationProof({
            privateKey: receiver.keys.secretKey, payload: { version: 1, accountId: server.accountId, machineId: receiver.id,
                installationId: receiver.installationId,
                deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } } }) });
        const path = `/v1/deployments/machines/${receiver.id}/connector-secret-grant`;
        const response = await fetch(`${server.baseUrl}${path}`, { method: 'POST', body: JSON.stringify(payload), headers: {
            'content-type': 'application/json',
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: child.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: child.token,
                installationId: receiver.installationId, requestId: child.binding.requestId, target, effectActionId: actionId,
                method: 'POST', path, body: payload, reviewedChild, privateKey: receiver.keys.secretKey }),
        } });
        return { status: response.status, body: await response.text() };
    };
    const count = () => db.machineSecretGrant.count({ where: { machineId: receiver.id, environmentId: null } });
    const before = await count();
    // A grant the reviewed Setup did not admit stays refused.
    const unreviewed = await send({ ...subject, connectorId: randomUUID() }, 'set');
    expect(unreviewed.status, unreviewed.body).toBe(401);
    expect(await count()).toBe(before);
    const written = await send(subject, 'set');
    expect(written.status, written.body).toBe(200);
    expect(await count()).toBe(before + 1);
    const removed = await send(subject, 'remove');
    expect(removed.status, removed.body).toBe(200);
    expect(await count()).toBe(before);
}, 120_000);

it.each(['machines.setup.plan', 'machines.setup.apply'] as const)('lets a person’s Workflow on their own computer reach another person’s computer for %s with exactly their own right there', async actionId => {
    const { accountId } = server;
    const [publisher, target] = server.machines;
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    await makeShareEligibleForTest(owner.id, accountId);
    await db.machine.update({ where: { id: target.id }, data: { accountId: owner.id } });
    const share = (level: 'view' | 'admin') => inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
        machineId: target.id, principal: { kind: 'account', accountId }, level }));
    let deliveries = 0;
    server.setReceiver(target.id, async packet => {
        deliveries++;
        return createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({ v: 1, actionId,
            requestId: packet.envelope.requestId!, execution: { ok: true, result: {} } }));
    });
    try {
        const snapshot = await server.materialize({ version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] }, publisher.id);
        const runId = randomUUID();
        const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, accountId);
        if (!accountCurrentness) throw new Error('account_currentness_unavailable');
        await admitWorkflowRun({ accountId, machineId: publisher.id, runId, accountCurrentness, origin: { kind: 'direct' },
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot })) });
        await server.claim(publisher.id);
        const place = { homeId: server.homeId, machineId: target.id };
        const send = async (path: string, token = server.token, sentActionId: ActionId = actionId) => {
            const requestId = `${runId}/${randomUUID()}/0`;
            const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target: { kind: 'machine', machineId: target.id },
                input: sentActionId === 'machines.setup.remove'
                    ? { ...place, sources: [{ kind: 'direct', setup: { items: [] } }], removeItemKeys: [], desiredRevision: 0, removalPlans: [] }
                    : sentActionId === 'machines.setup.plan' ? { ...place, mode: 'check' }
                    : { ...place, targets: [{ ...place, desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: { items: [] } }] }] } });
            const origin = { runId, requestId };
            const response = await fetch(`${server.baseUrl}${path}`, { method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ v: 1, machineId: publisher.id, envelope, workflowActionOrigin: origin,
                    installationProof: signMachineInstallationProof({ privateKey: publisher.keys.secretKey, payload: { version: 1, accountId,
                        machineId: publisher.id, installationId: publisher.installationId, externalActionOrigin: { homeId: server.homeId, actionId: sentActionId,
                            requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) }) });
            const body = await response.json() as { token?: string; code?: string; error?: string;
                failureCause?: { errorCode: string }; execution?: { ok: boolean; errorCode?: string } };
            return body.execution ? body.execution.errorCode ?? 'delivered' : body.token ? 'admitted'
                : body.failureCause?.errorCode ?? body.code ?? body.error;
        };
        const mint = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const both = async () => [await send(mint), await send(`/v1/actions/${actionId}`)];

        expect(await share('admin')).toMatchObject({ kind: 'saved' });
        expect(await both(), 'Can manage').toEqual(['admitted', 'delivered']);
        expect(deliveries).toBe(1);
        // Only Setup's plan and apply reach the other computer this way, whatever else the person may do there by hand.
        const remove = 'machines.setup.remove';
        expect([await send(bindExternalActionExecutionAuthorizationHttpPathV1(remove), server.token, remove),
            await send(`/v1/actions/${remove}`, server.token, remove)], 'another change').toEqual(['credential_scope_denied', 'credential_scope_denied']);
        for (const embedConfig of [undefined, { v: 1 as const, ui: { attachments: false }, newChat: null,
            organization: { folderId: null, tagIds: [] }, style: null }]) {
            const { token } = await auth.createApiToken({ accountId, tokenId: randomUUID(), grant: API_TOKEN_FULL_GRANT_V1,
                label: await preparePlainAccountApiTokenLabel(accountId, 'Setup'), ...(embedConfig ? { embedConfig } : {}) });
            const name = embedConfig ? 'an Embed token' : 'an API token';
            expect(await send(mint, token), name).toBe('credential_scope_denied');
            expect(await send(`/v1/actions/${actionId}`, token), name).toBe('credential_scope_denied');
        }
        // A Run on somebody else's computer still reaches only the person's own computers.
        const requestId = `${runId}/${randomUUID()}/0`;
        const originOf = (targetMachineId: string, publisherInstallationId?: string) => hasCurrentExternalActionWorkflowOriginInTx(db, {
            accountId, machineId: publisher.id, actionId, requestId, requestEnvelopeDigest: 'digest', publisherMachineId: publisher.id,
            workflowActionOrigin: { runId, requestId }, target: { kind: 'machine', machineId: targetMachineId },
            ...(publisherInstallationId ? { publisherInstallationId } : {}) });
        expect(await originOf(target.id)).toBe(true);
        expect(await originOf(target.id, publisher.installationId)).toBe(false);
        // The Run is still going; its next step meets the right the person has left.
        expect(await share('view')).toMatchObject({ kind: 'saved' });
        expect(await both(), 'only Use is left').toEqual(['machine_manage_required', 'machine_manage_required']);
        await db.machineGrant.deleteMany({ where: { machineId: target.id, accountId } });
        expect(await both(), 'a stranger').toEqual(['target_unavailable', 'target_not_local']);
        expect(deliveries).toBe(1);
    } finally {
        await db.machineGrant.deleteMany({ where: { machineId: target.id, accountId } });
        await db.machine.update({ where: { id: target.id }, data: { accountId } });
    }
}, 120_000);

import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    AutomationRunCauseSchema,
    AutomationTriggerIdSchema,
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    decodeBase64,
    deriveAutomationOccurrenceKeyV1,
    encodePlainMachineStoredContent,
    encodeBase64,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol';
import type { RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, SocketRpcWorkflowProjectFilesCopyAdmissionV1Schema, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { freezeAutomationRunInput } from '@/app/automations/automationRunAdmissionService';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '../../testkit/socketHarness';
import { registerSocketRpcHandlers } from './registerSocketRpcHandlers';

describe('scheduled Workflow Project Files Copy-once Home relay', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'workflow-project-files-copy-', initAuth: true,
            initEncrypt: true, initFiles: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture({ foreignReceiver = false, encryptionMode = 'plain', restricted = false, presetDefault, poolWithOmittedChoice = false, manual }: Readonly<{
        foreignReceiver?: boolean; encryptionMode?: 'plain' | 'e2ee'; restricted?: boolean;
        presetDefault?: 'copy_once' | 'none'; poolWithOmittedChoice?: boolean;
        manual?: 'person' | 'unattributed' | 'child';
    }> = {}) {
        const owner = await db.account.create({ data: { encryptionMode } });
        const receiverOwner = foreignReceiver ? await db.account.create({ data: { encryptionMode } }) : owner;
        const makeMachine = (accountId: string, accessClass: 'full' | 'restricted' = 'full') => db.machine.create({ data: {
            accessClass,
            id: randomUUID(), accountId, active: true, lastActiveAt: new Date(), installationId: randomUUID(),
            metadata: encryptionMode === 'e2ee' ? 'encrypted-machine-metadata'
                : encodePlainMachineStoredContent({ host: 'copy', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/owner', happyHomeDir: '/owner/.happier' }),
            dataEncryptionKey: encryptionMode === 'e2ee' ? null : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        const [source, receiver] = await Promise.all([makeMachine(owner.id), makeMachine(receiverOwner.id, restricted ? 'restricted' : 'full')]);
        const homeId = await getOrCreateServerIdentityId();
        const sourceTarget = { serverId: homeId, machineId: source.id };
        const target = { serverId: homeId, machineId: receiver.id };
        const presetId = presetDefault === undefined ? undefined : randomUUID();
        const poolId = poolWithOmittedChoice || manual
            ? (await db.machinePool.create({ data: { id: randomUUID(), accountId: owner.id, name: 'Copy schedule pool' } })).id
            : null;
        const contentRoot = randomBytes(32);
        const recipe = (directory: string) => {
            const definition = {
                executionTarget: { kind: 'session' }, workspace: { directory: '~', sessionPlacement: {
                    ...(poolId ? { kind: 'pool', homeId, poolId,
                        ...(manual ? { projectFiles: { kind: 'copy_once' } } : {}) }
                        : presetId === undefined ? { kind: 'machine', target, projectFiles: { kind: 'copy_once' } }
                        : { kind: 'preset', homeId, presetId }),
                    projectFilesSource: { target: sourceTarget, directory },
                } },
            };
            const workflow = encryptionMode === 'plain' ? { t: 'plain' as const, v: definition }
                : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
                    kind: 'automation_template_payload', material: { type: 'contentRoot', contentRoot },
                    payload: definition, randomBytes,
                }) };
            return serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, triggerEvidence: null, workflow });
        };
        const saved = recipe('/owner/currently-saved');
        const admitted = recipe('/owner/admitted');
        if (saved.kind !== 'available' || admitted.kind !== 'available') throw new Error('Invalid Workflow fixture');
        const now = new Date();
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Scheduled copy', templateCiphertext: saved.serialized, templateVersion: 1,
        } });
        const triggerId = AutomationTriggerIdSchema.parse('schedule');
        const evidence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: now.getTime() };
        const cause = AutomationRunCauseSchema.parse(manual ? { kind: 'manual', invokedAt: now.getTime() } : { kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), occurredAt: now.getTime(),
            evidence: { scheduledFor: evidence.scheduledFor } });
        const frozen = freezeAutomationRunInput({ definition: { ...automation, templateCiphertext: admitted.serialized }, cause,
            assignmentMachineIds: [receiver.id], triggerEvidenceEnvelope: null,
        });
        if (frozen.kind !== 'available') throw new Error('Workflow was not frozen');
        const runId = randomUUID();
        const managed = restricted || presetId !== undefined ? await db.managedMachine.create({ data: {
            homeId, custodianAccountId: owner.id, admittedActionRequestId: runId, enrolledMachineId: receiver.id,
            admittedInput: {}, presetId, machinePoolId: poolId,
            launch: presetDefault === undefined ? {} : storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
                content: { t: 'plain', v: { v: 1, name: 'Cloud', projectFiles: { kind: presetDefault },
                    launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                        schemaVersion: 1, name: 'Cloud', choices: {} } } } }),
            retention: {}, wakeOnAcceptedMessage: false, allocation: 'bound',
        } }) : null;
        if (restricted && managed && receiver.installationId) {
            const recoverySecret = randomBytes(32);
            const delegateSigningSeed = randomBytes(32);
            const arm = { homeId, accountId: owner.id, automationId: automation.id, templateVersion: 1, armingGrantId: randomUUID() };
            const accountMlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url');
            const delegation = await signRestrictedArmingDelegationV1({ accountMlDsa65Pk, recoverySecret, randomBytes,
                scope: { v: 1, ...arm, presetId: randomUUID(), resources: [], capability: 'restrictedEnrollmentAndFirstRun',
                    delegate: { kind: 'home', keyId: randomUUID(),
                        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed), 'base64url') } } });
            if (!delegation) throw new Error('Expected the Account-signed arming delegation');
            const opener = await createXWingDraft11Recipient(randomBytes(32));
            const installationBinding = await signMachineInstallationBindingV2({ delegation, delegateSigningSeed, randomBytes,
                scope: { ...arm, runId, automationRunId: runId, managedId: managed.id, machineId: receiver.id,
                    installationId: receiver.installationId, installationMlDsa65Pk: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
                    installationXWingPk: encodeBase64(opener.publicKey, 'base64url') } });
            if (!installationBinding) throw new Error('Expected the delegated installation binding');
            await db.machine.update({ where: { id: receiver.id }, data: { installationBinding } });
        }
        const run = await db.automationRun.create({ data: {
            id: runId, managedCreationId: managed?.id,
            accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, state: 'claimed', ...encodeAutomationRunCause(cause),
            ...(manual ? { workflowCustodyState: 'pending', causeInvokedByOwner: manual === 'person' ? true : null } : {}),
            ...(manual === 'child' ? { originKind: 'direct', automationId: null, causeKind: null,
                causeOccurredAt: null, workflowAcceptedSnapshotEnvelope: '{}' } : {}),
            scheduledAt: now, dueAt: now, claimedAt: now, claimedByMachineId: receiver.id,
            attempt: 1, leaseExpiresAt: new Date(now.getTime() + 120_000), executionInputEnvelope: manual === 'child' ? null : frozen.executionInputEnvelope,
            ...(presetId === undefined ? {} : { admittedPresetPlacement: { kind: 'hosted', homeId, presetId } }),
            assignments: { create: { machineId: receiver.id, admittedMachineInstallationId: receiver.installationId } },
        } });
        const request = { v: 1, runId: run.id, attempt: run.attempt, operationId: randomUUID() };
        const operand = { source: { ...sourceTarget, source: { kind: 'folder', path: '/owner/admitted' }, materialization: { kind: 'attach' } } };
        const method = `${source.id}:${RPC_METHODS.DAEMON_WORKFLOW_PROJECT_FILES_COPY}`;
        const compatibility = evaluateAccountStoredContentSocketCompatibility(
            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
        const received = vi.fn(async (_event: string, _packet: SocketRpcRequestPayload) => ({ transferred: true }));
        const daemon = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: source.id, verifiedMachineInstallationId: source.installationId, accountStoredContentCompatibility: compatibility,
        }, timeout: () => ({ emitWithAck: received }) });
        let online = true;
        const io = createSocketRoomDiscoveryHarness(async room => online && (room === daemon.id
            || room === `rpc:${owner.id}:${method}`) ? [daemon] : []);
        function caller(installationId: string | null, clientType: 'machine-scoped' | 'user-scoped' = 'machine-scoped',
            managedId = restricted ? managed?.id : undefined) {
            const scope: RestrictedMachineCredentialScopeV1 | undefined = managedId && installationId
                ? { v: 1, homeId, machineId: receiver.id, installationId, managedEnrollment: { managedId, requestId: runId } }
                : undefined;
            const ephemeralRunnerAdmission = scope ? { kind: 'restricted-machine' as const, scope } : undefined;
            const socket = createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                clientType, userId: owner.id, authTokenKind: scope ? 'restricted_machine' : 'account', machineId: receiver.id,
                verifiedMachineInstallationId: installationId, accountStoredContentCompatibility: compatibility, ephemeralRunnerAdmission,
            } });
            registerSocketRpcHandlers({ userId: owner.id, socket: socket as unknown as Socket, io, ephemeralRunnerAdmission });
            return socket;
        }
        const sender = caller(receiver.installationId);
        return { source, receiver, received, operand, request, method, caller, sender, managed, disconnectSource: () => { online = false; },
            async call(changes: Readonly<Record<string, unknown>> = {}, socket = sender) {
                const callback = vi.fn();
                await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, {
                    method, params: operand, requestId: randomUUID(), workflowProjectFilesCopy: request, ...changes,
                }, callback);
                return callback.mock.calls[0]?.[0];
            },
        };
    }

    it('forwards only the exact frozen Plain folder to the source for the claimed receiver installation', async () => {
        const f = await fixture();
        const changed = { source: { ...f.operand.source, source: { kind: 'folder', path: '/owner/currently-saved' } } };
        for (const result of [await f.call({ params: changed }), await f.call({ params: { ...f.operand, path: '/other' } }),
            await f.call({ workflowProjectFilesCopy: { ...f.request, attempt: 2 } }), await f.call({}, f.caller(randomUUID())),
            await f.call({}, f.caller(f.receiver.installationId, 'user-scoped'))]) {
            expect(result).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        }
        expect(f.received).not.toHaveBeenCalled();
        expect(await f.call()).toMatchObject({ ok: true, result: { transferred: true } });
        expect(f.received).toHaveBeenCalledOnce();
        expect(f.received.mock.calls[0]?.[1]).toMatchObject({
            params: f.operand, workflowProjectFilesCopyAdmission: { ...f.request,
                receiverMachineId: f.receiver.id, receiverInstallationId: f.receiver.installationId },
        });
    });

    it('refuses a claimed receiver owned by another person before it forwards any request', async () => {
        const f = await fixture({ foreignReceiver: true });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(f.received).not.toHaveBeenCalled();
    });

    it('forwards a present Account owner’s manual Pool copy for the exact frozen Plain folder', async () => {
        const f = await fixture({ manual: 'person' });
        const unavailable = { ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 };
        const anotherRun = await fixture({ manual: 'person' });
        const wrongFolder = { source: { ...f.operand.source, source: { kind: 'folder', path: '/owner/currently-saved' } } };
        expect(await f.call({ params: wrongFolder })).toMatchObject(unavailable);
        expect(await f.call({ workflowProjectFilesCopy: { ...f.request, attempt: 2 } })).toMatchObject(unavailable);
        expect(await f.call({ workflowProjectFilesCopy: { ...f.request, runId: anotherRun.request.runId } })).toMatchObject(unavailable);
        expect(await f.call({}, f.caller(randomUUID()))).toMatchObject(unavailable);
        expect(f.received).not.toHaveBeenCalled();

        expect(await f.call()).toMatchObject({ ok: true, result: { transferred: true } });
        expect(f.received).toHaveBeenCalledOnce();
        expect(f.received.mock.calls[0]?.[1]).toMatchObject({ params: f.operand, workflowProjectFilesCopyAdmission: f.request });

        await db.automationRun.update({ where: { id: f.request.runId }, data: { leaseExpiresAt: new Date(0) } });
        expect(await f.call()).toMatchObject(unavailable);
        expect(f.received).toHaveBeenCalledOnce();
    });

    it('forwards the opaque E2EE operand for the present Account owner’s manual Pool copy', async () => {
        const f = await fixture({ manual: 'person', encryptionMode: 'e2ee' });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(await f.call({ params: 'opaque-source-installation-sealed-packet' }))
            .toMatchObject({ ok: true, result: { transferred: true } });
        expect(f.received).toHaveBeenCalledOnce();
    });

    it('does not forward a manual claim without a recorded present Account owner', async () => {
        const f = await fixture({ manual: 'unattributed' });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(f.received).not.toHaveBeenCalled();
    });

    it('does not forward a direct child Run without an admitted automation cause', async () => {
        const f = await fixture({ manual: 'child' });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(f.received).not.toHaveBeenCalled();
    });

    it('keeps manual copy within the present Account owner’s Full computers', async () => {
        const foreign = await fixture({ manual: 'person', foreignReceiver: true });
        const restricted = await fixture({ manual: 'person', restricted: true });
        const unavailable = { ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 };
        const restrictedSource = await fixture({ manual: 'person' });
        await db.machine.update({ where: { id: restrictedSource.source.id }, data: { accessClass: 'restricted' } });
        for (const f of [foreign, restricted, restrictedSource]) {
            expect(await f.call()).toMatchObject(unavailable);
            expect(f.received).not.toHaveBeenCalled();
        }
    });

    it('uses the exact Plain receiver preset file choice when the frozen placement inherits it', async () => {
        const noFiles = await fixture({ presetDefault: 'none' });
        expect(await noFiles.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(noFiles.received).not.toHaveBeenCalled();

        const copy = await fixture({ presetDefault: 'copy_once' });
        expect(await copy.call()).toMatchObject({ ok: true, result: { transferred: true } });
        expect(copy.received).toHaveBeenCalledOnce();
    });

    it('does not authorize an omitted Pool choice through the receiver’s own preset', async () => {
        const f = await fixture({ poolWithOmittedChoice: true, presetDefault: 'copy_once' });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        expect(f.received).not.toHaveBeenCalled();
    });

    it('reports the source computer as disconnected while the admitted receiver remains active', async () => {
        const f = await fixture();
        f.disconnectSource();
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1,
            machineAvailabilityDiagnostic: { reason: 'machine_offline' } });
        expect(f.received).not.toHaveBeenCalled();
    });

    it.each([false, true])('forwards opaque E2EE operands for the exact claimed installation with restricted=%s', async restricted => {
        const f = await fixture({ encryptionMode: 'e2ee', restricted });
        expect(await f.call()).toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        const sealed = 'opaque-source-installation-sealed-packet';
        if (restricted) {
            expect(await f.call({ params: sealed }, f.caller(f.receiver.installationId, 'machine-scoped', randomUUID())))
                .toMatchObject({ ok: false, errorCode: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
        }
        expect(f.received).not.toHaveBeenCalled();
        expect(await f.call({ params: sealed })).toMatchObject({ ok: true, result: { transferred: true } });
        expect(f.received).toHaveBeenCalledOnce();
        const forwarded = f.received.mock.calls[0]?.[1];
        expect(forwarded).toMatchObject({ params: sealed, machineAdmission: { encryptionMode: 'e2ee' } });
        expect(SocketRpcWorkflowProjectFilesCopyAdmissionV1Schema.parse(forwarded?.workflowProjectFilesCopyAdmission)).toEqual({
            ...f.request, receiverMachineId: f.receiver.id, receiverInstallationId: f.receiver.installationId,
            ...(f.managed ? { receiverManagedId: f.managed.id } : {}),
        });
    });
});

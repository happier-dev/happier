import { installationXWingSeedFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { decodeBase64, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setMachineAccessGrantInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from './shareEligibility.testkit';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from './accountEncryption';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { materializeWorkflowAcceptedSnapshotFixture } from './workflowAcceptedSnapshot';
import { fetchOtherComputerSignIn } from './otherComputerSignIn.testkit';
import { startWorkflowApprovedOperationServer } from './workflowApprovedOperationServer.testkit';

/** Existing real HTTP/auth/storage fixture, with the grant owned by Machine access. */
export type WorkflowSharedMachineServerInput = Readonly<{
    encryptedGuest?: true;
    /** One computer belongs to another plain Account. */
    splitPlainOwners?: true;
    splitEncryptedOwners?: NonNullable<Parameters<typeof startWorkflowApprovedOperationServer>[0]>['e2ee'];
}>;

export async function startWorkflowSharedMachineServer(input: WorkflowSharedMachineServerInput = {}) {
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true,
        ...(input.splitEncryptedOwners ? { e2ee: input.splitEncryptedOwners, secondMachineOwner: 'e2ee' } : {}),
        ...(input.splitPlainOwners ? { secondMachineOwner: 'plain' } : {}) });
    try {
        const encryptedGuest = input.encryptedGuest ? await createEnrolledE2eeFixtureAccount() : null;
        const guest = encryptedGuest ?? await db.account.create({ data: { encryptionMode: 'plain' } });
        // What an updated computer registers: it keeps a guest's work apart.
        const installationXWingSeeds = new Map<string, Uint8Array>();
        for (const machine of server.machines) {
            await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilitiesRevision: { increment: 1 },
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] } } } });
            installationXWingSeeds.set(machine.id, installationXWingSeedFixture(machine.keys.publicKey));
        }
        const foreign = await server.createForeignAccount();
        const shareMachine = async (machine: (typeof server.machines)[number], accountId: string, level: 'view' | 'admin') => {
            const result = await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: machine.accountId,
                machineId: machine.id, principal: { kind: 'account', accountId }, level }));
            if (result.kind !== 'saved') throw new Error('shared_workflow_fixture_grant_unavailable');
            if (input.splitEncryptedOwners && machine.contentKey) {
                const envelope = await sealResourceRecipientEnvelopeFixture(accountId, 'machine', machine.contentKey);
                const stored = await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { dataEncryptionKey: true } });
                if (!stored.dataEncryptionKey) throw new Error('shared_workflow_fixture_machine_key_unavailable');
                await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: accountId,
                    encryptedDataKey: Uint8Array.from(decodeBase64(envelope.encryptedDataKey)),
                    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(stored.dataEncryptionKey),
                    recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
            }
        };
        for (const ownerId of new Set(server.machines.map(machine => machine.accountId))) {
            await makeShareEligibleForTest(ownerId, guest.id);
        }
        for (const machine of server.machines) {
            await shareMachine(machine, guest.id, input.splitEncryptedOwners ? 'admin' : 'view');
        }
        const currentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
            where: { id: guest.id }, select: automationAccountCurrentnessSelect }));
        const guestToken = await auth.createToken(guest.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        return {
            ...server,
            custodianAccountId: server.accountId,
            installationXWingSeeds,
            guest: { accountId: guest.id, currentness,
                /** What an encrypted guest's own device holds. */
                encryption: encryptedGuest?.cliEncryption ?? null,
                /** The guest's own App sign-in. */
                token: guestToken,
                /** What the guest's work on that shared Machine signs in with, made by this Home. */
                signInFor: (machineId: string) => fetchOtherComputerSignIn(server.baseUrl, guestToken, machineId) },
            foreign,
            materialize: (definition: WorkflowDefinitionV1, machineId: string) => materializeWorkflowAcceptedSnapshotFixture({
                definition,
                context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            }),
            claimGuestRun: async (machineId: string) => {
                const machine = server.machines.find(item => item.id === machineId);
                if (!machine) throw new Error('unknown_shared_workflow_machine');
                const result = await claimAutomationRun({ accountId: guest.id, machineId, scope: 'workflow',
                    leaseDurationMs: 30_000, recipeFeaturePolicy: { workflowsEnabled: true },
                    claimRequest: { machineInstallationId: machine.installationId, nonce: randomUUID(),
                        expiresAt: new Date(Date.now() + 60_000) } });
                if (!result.run) throw new Error('shared_workflow_fixture_claim_unavailable');
                return { runId: result.run.id, attempt: result.run.attempt, revision: result.run.revision };
            },
            /** A computer's owner shares it with one more person. */
            shareMachine: async (machineId: string, accountId: string, level: 'view' | 'admin') => {
                const machine = server.machines.find(item => item.id === machineId);
                if (!machine) throw new Error('unknown_shared_workflow_machine');
                await makeShareEligibleForTest(machine.accountId, accountId);
                await shareMachine(machine, accountId, level);
            },
            /** The computer's owner shares one of their Sessions there with the guest. */
            shareSession: async (machineId: string, accessLevel: 'view' | 'edit') => {
                const machine = server.machines.find(item => item.id === machineId);
                if (!machine) throw new Error('unknown_shared_workflow_machine');
                const { id: sessionId } = await db.session.create({ data: { accountId: server.accountId, tag: randomUUID(),
                    encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }), agentState: null } });
                await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: { homeId: server.homeId,
                    accountId: server.accountId, sessionId, machineId, installationId: machine.installationId } } });
                await db.accessKey.create({ data: { accountId: server.accountId, machineId, sessionId, data: 'opaque' } });
                await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, accountId: guest.id, accessLevel,
                    createdByAccountId: server.accountId } });
                return sessionId;
            },
            /** A whole daemon announces this once its own parts are up; a test that assembles only some of them says it here. */
            announceMessageDelivery: async (machineId: string) => {
                await db.machine.update({ where: { id: machineId }, data: { operationProtocolCapabilitiesRevision: { increment: 1 },
                    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                        requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2, 3] },
                        sessionMessageReply: { protocolVersions: [1] } } } });
            },
            countSessionMessages: (sessionId: string) => db.sessionPendingMessage.count({ where: { sessionId } }),
            revokeGuest: (machineId: string) => inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: server.accountId, machineId, principal: { kind: 'account', accountId: guest.id },
            })),
            readEffects: async () => ({
                runs: await db.automationRun.findMany({ select: { id: true, accountId: true, state: true, errorCode: true } }),
                sessions: await db.session.findMany({ select: { id: true, accountId: true } }),
                keyRecipients: await db.workflowRunDataKeyEnvelope.findMany({ select: { runId: true, recipientAccountId: true } }),
            }),
        };
    } catch (error) {
        await server.close();
        throw error;
    }
}

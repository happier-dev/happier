import { randomUUID } from 'node:crypto';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setMachineAccessGrantInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from './shareEligibility.testkit';
import { createEnrolledE2eeFixtureAccount } from './accountEncryption';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { materializeWorkflowAcceptedSnapshotFixture } from './workflowAcceptedSnapshot';
import { fetchOtherComputerSignIn } from './otherComputerSignIn.testkit';
import { startWorkflowApprovedOperationServer } from './workflowApprovedOperationServer.testkit';

/** Existing real HTTP/auth/storage fixture, with the grant owned by Machine access. */
export async function startWorkflowSharedMachineServer(input: Readonly<{ encryptedGuest?: true }> = {}) {
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true });
    try {
        const encryptedGuest = input.encryptedGuest ? await createEnrolledE2eeFixtureAccount() : null;
        const guest = encryptedGuest ?? await db.account.create({ data: { encryptionMode: 'plain' } });
        // What an updated computer registers: it keeps a guest's work apart, and has the key an encrypted guest's start is sealed to.
        const installationXWingSeeds = new Map<string, Uint8Array>();
        for (const machine of server.machines) {
            await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilitiesRevision: { increment: 1 },
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] } } } });
            if (!encryptedGuest) continue;
            const seed = crypto.getRandomValues(new Uint8Array(32));
            const { publicKey } = await createXWingDraft11Recipient(seed);
            installationXWingSeeds.set(machine.id, seed);
            await db.machine.update({ where: { id: machine.id }, data: { installationXWingPublicKey: Uint8Array.from(publicKey) } });
        }
        const foreign = await server.createForeignAccount();
        await makeShareEligibleForTest(server.accountId, guest.id);
        for (const machine of server.machines) {
            const result = await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: server.accountId,
                machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'view' }));
            if (result.kind !== 'saved') throw new Error('shared_workflow_fixture_grant_unavailable');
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

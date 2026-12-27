import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { logger } from '@/utils/logging/log';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { verifyProviderBrokerActionRouteGrantSignatureV3 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { createTeamDirectActionMaterialFixture } from './directActionMaterial.testkit';
import { openTeamCredentialActionBroker, admitTeamCredentialActionBrokerRequest } from './actionBrokerAdmission';
import { updateTeamCredentialResourceInTx } from './resourceUpdate';

describe('finite Team Action single-use Home admission', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'finite-action-replay-', initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('consumes a real admitted grant once across concurrent carriers without rechecking withdrawn membership', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered' });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const keys = nacl.sign.keyPair();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        // Socket.IO is the genuine network boundary; use the real presence classifier.
        const readCurrentPresence = async () => {
            const presence = async (accountId: string, machineId: string) => await getMachineDaemonPresenceInventory({
                accountId, machineIds: [machineId], io: { in: () => ({ fetchSockets: async () => [
                    { data: { clientType: 'machine-scoped', userId: accountId, machineId } },
                ] }) },
            });
            return { initiatorPresence: await presence(shared.recipient.id, shared.machine.id),
                brokerPresence: await presence(shared.custodian.id, broker.id) };
        };
        const openInput = { actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey };
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const unavailable = await openTeamCredentialActionBroker({ ...openInput, readCurrentPresence: async () => ({
                ...await readCurrentPresence(), initiatorPresence: { state: 'partial', machineIds: new Set<string>() },
            }) });
            expect(unavailable).toEqual({ ok: false, reasonCode: 'broker_unavailable' });
            expect(warn).toHaveBeenCalledWith({ module: 'provider-broker-admission', operation: 'action_open',
                reasonCode: 'broker_unavailable', refusalReason: 'initiator_presence_unavailable' });
        } finally { warn.mockRestore(); }
        let resourceReads = 0;
        let fullAdmissions = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'TeamCredentialResource' && request.action === 'findUnique') {
                resourceReads++;
                if (selectsField(request, 'team')) fullAdmissions++;
            }
        } });
        const opened = await openTeamCredentialActionBroker(openInput).finally(stop);
        expect(resourceReads).toBe(2);
        expect(fullAdmissions).toBe(2);
        expect(opened).toMatchObject({ ok: true });
        if (!opened.ok) throw new Error('Positive admission failed');
        const admitInput = { authenticatedBrokerAccountId: shared.custodian.id,
            request: { v: 3, authority: opened.authority },
            verifyAuthority: (authority: typeof opened.authority) => verifyProviderBrokerActionRouteGrantSignatureV3({ authority,
                signingCapability: { keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null },
                nowMs: Date.now() }) };
        expect(await admitTeamCredentialActionBrokerRequest({ ...admitInput, authenticatedBrokerAccountId: shared.recipient.id }))
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        // Withdrawal takes effect at the next open; the admitted job can still finish.
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { memberGrants: { deleteMany: {} } } });
        const results = await Promise.all([admitTeamCredentialActionBrokerRequest(admitInput), admitTeamCredentialActionBrokerRequest(admitInput)]);
        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results.find(result => !result.ok)).toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await admitTeamCredentialActionBrokerRequest(admitInput)).toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await openTeamCredentialActionBroker({ ...openInput, grantId: crypto.randomUUID() })).toMatchObject({ ok: false });
    });

    it('checks requester and purpose before probing and refuses a source disconnected during the probe', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered' });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: shared.custodian.id, name: 'Action broker Pool',
            members: { create: [{ machineId: broker.id, priorityTier: 0, enabled: true }] },
        } });
        const updateResource = (patch: Parameters<typeof updateTeamCredentialResourceInTx>[1]['patch']) =>
            inTx(tx => updateTeamCredentialResourceInTx(tx, { actorAccountId: shared.custodian.id,
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] }, patch }));
        const placed = await updateResource({ resourceId: shared.resource.id, expectedRevision: shared.resource.revision,
            brokerPlacement: { kind: 'machine_pool', poolId: pool.id } });
        if (!placed.ok) throw new Error(`Fixture Pool placement refused: ${placed.error}`);

        const readCurrentPresence = vi.fn(async () => ({
            initiatorPresence: { state: 'known' as const, machineIds: new Set([shared.machine.id]) },
            brokerPresence: { state: 'known' as const, machineIds: new Set([broker.id]) },
        }));
        const readPoolSourceEligibility = vi.fn(async () => ({
            eligibleMachineIds: new Set<string>(),
            reasons: new Map([[broker.id, 'connected_service_credential_reconnect_required']]),
        }));
        const openInput = { actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, readPoolSourceEligibility, nowMs: Date.now(), grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: nacl.sign.keyPair().secretKey } };
        expect(await openTeamCredentialActionBroker(openInput))
            .toEqual({ ok: false, reasonCode: 'connected_service_credential_reconnect_required' });
        expect(readPoolSourceEligibility).toHaveBeenCalledOnce();
        readPoolSourceEligibility.mockClear();
        readCurrentPresence.mockClear();

        const ungranted = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: shared.team.id, accountId: ungranted.id, role: 'member' } });
        expect.soft(await openTeamCredentialActionBroker({ ...openInput, actorAccountId: ungranted.id }))
            .toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect.soft(readCurrentPresence).not.toHaveBeenCalled();
        expect.soft(readPoolSourceEligibility).not.toHaveBeenCalled();

        const undeclaredPurpose = { ...shared.consumer, purpose: { ...shared.consumer.purpose, purpose: 'undeclared-purpose' } };
        expect.soft(await openTeamCredentialActionBroker({ ...openInput, request: {
            ...openInput.request, consumer: undeclaredPurpose,
        } })).toEqual({ ok: false, reasonCode: 'purpose_not_declared' });
        expect.soft(readCurrentPresence).not.toHaveBeenCalled();
        expect.soft(readPoolSourceEligibility).not.toHaveBeenCalled();

        const result = await openTeamCredentialActionBroker({ ...openInput,
            readPoolSourceEligibility: async () => {
                expect(await shared.disconnectPrimary()).toEqual({ status: 'deleted' });
                return { eligibleMachineIds: new Set([broker.id]), reasons: new Map() };
            },
        });
        expect(result).toEqual({ ok: false, reasonCode: 'resource_unavailable' });
    });

    it('admits brokered Team credential open for an already-admitted active deployment after requester Team withdrawal while refusing new opens and cross-Team resources', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered' });
        if (!shared.broker) throw new Error('Missing fixture broker');
        const broker = shared.broker;
        const keys = nacl.sign.keyPair();
        const signingKey = { keyId: 'test-home', secretKey: keys.secretKey };
        const readCurrentPresence = async () => {
            const presence = async (accountId: string, machineId: string) => await getMachineDaemonPresenceInventory({
                accountId, machineIds: [machineId], io: { in: () => ({ fetchSockets: async () => [
                    { data: { clientType: 'machine-scoped', userId: accountId, machineId } },
                ] }) },
            });
            return { initiatorPresence: await presence(shared.recipient.id, shared.machine.id),
                brokerPresence: await presence(shared.custodian.id, broker.id) };
        };
        const teamSource = await db.projectSource.create({ data: {
            name: 'Team deploy source',
            owner: { kind: 'team', teamId: shared.team.id },
            createdByAccountId: shared.custodian.id,
            audience: [],
            attachments: [],
        } });
        const createEnvArtifact = async (accountId: string) => {
            const id = crypto.randomUUID();
            await db.artifact.create({ data: { id, accountId, header: new Uint8Array([1]), body: new Uint8Array([1]),
                dataEncryptionKey: new Uint8Array([1]) } });
            return id;
        };
        const teamEnv = await db.deploymentEnvironment.create({ data: {
            projectSourceId: teamSource.id,
            createdByAccountId: shared.recipient.id,
            controllerMachineId: shared.machine.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            contentArtifactId: await createEnvArtifact(shared.recipient.id),
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        } });
        const selectedResourceRow = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: shared.resource.id } });
        const unselectedResource = await db.teamCredentialResource.create({ data: {
            teamId: shared.team.id,
            custodianAccountId: shared.custodian.id,
            displayName: 'Unselected same-Team same-service credential',
            sourceBindingJson: selectedResourceRow.sourceBindingJson,
            disclosureCeiling: selectedResourceRow.disclosureCeiling,
            sessionUsePolicy: selectedResourceRow.sessionUsePolicy,
            brokerMachineId: selectedResourceRow.brokerMachineId,
            allMembersDeliveryMode: 'brokered',
            enabled: true,
        } });
        const otherTeam = await db.team.create({ data: { name: 'Other team' } });
        const otherSource = await db.projectSource.create({ data: {
            name: 'Other team source',
            owner: { kind: 'team', teamId: otherTeam.id },
            createdByAccountId: shared.custodian.id,
            audience: [],
            attachments: [],
        } });
        const otherEnv = await db.deploymentEnvironment.create({ data: {
            projectSourceId: otherSource.id,
            createdByAccountId: shared.custodian.id,
            controllerMachineId: shared.machine.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            contentArtifactId: await createEnvArtifact(shared.custodian.id),
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        } });
        const deploymentId = crypto.randomUUID();
        const baseOpen = { actorAccountId: shared.recipient.id, rootActionId: shared.consumer.actionId,
            initiatorInstallation: { accountId: shared.recipient.id, installationId: shared.input.actionAdmission.installationId },
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
            request: { v: 3 as const, resourceId: shared.resource.id, initiatorMachineId: shared.machine.id,
                consumer: shared.consumer, inputDigest: computeActionInputApprovalDigestV1(shared.consumer.actionId, {}) },
            readCurrentPresence, nowMs: Date.now(), signingKey };
        // Before Team withdrawal, a current Team member WITHOUT a grant to this resource MUST be refused even with an active acceptedDeployment.
        const ungrantedMember = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: shared.team.id, accountId: ungrantedMember.id, role: 'member' } });
        expect(await openTeamCredentialActionBroker({ ...baseOpen, actorAccountId: ungrantedMember.id,
            grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Before Team withdrawal, the admitted deployment opens and consumes its exact selected credential.
        const initialOpen = await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } });
        expect(initialOpen).toMatchObject({ ok: true });
        if (!initialOpen.ok) throw new Error('Initial deployment open failed');
        expect(await admitTeamCredentialActionBrokerRequest({
            authenticatedBrokerAccountId: shared.custodian.id,
            request: { v: 3, authority: initialOpen.authority },
            verifyAuthority: authority => verifyProviderBrokerActionRouteGrantSignatureV3({ authority,
                signingCapability: { keyId: signingKey.keyId, publicKey: Buffer.from(keys.publicKey).toString('base64url'), expiresAt: null },
                nowMs: Date.now() }),
        })).toEqual({ ok: true });
        // Remove the recipient from the Team after deployment admission.
        await db.teamMembership.deleteMany({ where: { teamId: shared.team.id, accountId: shared.recipient.id } });
        // Ordinary new open without an active admitted deployment is refused.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID() }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Cross-Team admitted deployment cannot borrow this Team's credential.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: otherEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Same-Team, same-service, enabled & brokered, effective custodian — but unselected resourceId — MUST be refused.
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            request: { ...baseOpen.request, resourceId: unselectedResource.id },
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // Same-Team active admitted deployment can finish using its exact admitted brokered Team credential.
        const admitted = await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } });
        expect(admitted).toMatchObject({ ok: true });
        // Disabling the resource itself still stops further broker opens.
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { enabled: false } });
        expect(await openTeamCredentialActionBroker({ ...baseOpen, grantId: crypto.randomUUID(),
            acceptedDeployment: { deploymentId, environmentId: teamEnv.id } }))
            .toMatchObject({ ok: false });
    });
});

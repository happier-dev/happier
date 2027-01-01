import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Server } from 'socket.io';
import { createServer } from 'node:http';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { createExternalActionDaemonDispatchResponseV1, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { auth, type ExternalActionExecutionAuthorizationMintInput } from './auth';
import { projectExternalActionMachineAdmissionRefusalCause, resolveExternalActionExecutionMachineAdmissionInTx } from './externalActionExecutionAuthorization';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

describe('external Action mint availability classification', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-action-availability-', initAuth: true });
    }, 120_000);
    afterEach(async () => {
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });
    afterAll(async () => { await harness.close(); });

    async function fixture() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'availability', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
            active: true, lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const envelope = { v: 1 as const, requestId: crypto.randomUUID(),
            target: { kind: 'machine' as const, machineId: machine.id }, input: {} };
        const input = { accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
            machineId: machine.id, actionId: 'settings.list', requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
            authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } } satisfies ExternalActionExecutionAuthorizationMintInput;
        return { account, machine, envelope, input };
    }

    it('classifies missing and uninstalled Machines as target unavailable while retaining valid minting', async () => {
        const { machine, input } = await fixture();
        expect(await auth.mintExternalActionExecutionAuthorization(input)).toMatchObject({ binding: { machineId: machine.id } });
        await db.machine.update({ where: { id: machine.id }, data: { installationId: null } });
        await expect(auth.mintExternalActionExecutionAuthorization(input)).rejects.toMatchObject({ code: 'target_unavailable' });
        await db.machine.delete({ where: { id: machine.id } });
        await expect(auth.mintExternalActionExecutionAuthorization(input)).rejects.toMatchObject({ code: 'target_unavailable' });
    });

    it('retains the malformed contributed Action envelope cause at Machine admission', async () => {
        const { account, machine, envelope } = await fixture();
        const admission = await resolveExternalActionExecutionMachineAdmissionInTx(db, {
            actorAccountId: account.id, machineId: machine.id, actionId: 'action.invoke',
            carrier: 'select', envelope,
        });
        expect(admission).toMatchObject({ kind: 'denied', code: 'invalid_envelope',
            failureCause: { phase: 'external_action.envelope_admission', errorClass: expect.stringMatching(/^\$?ZodError$/) } });
    });

    it.each([
        ['session.stop', 'custodian_only'],
        ['session.archive', 'unsupported_operation'],
        ['session.unarchive', 'unsupported_operation'],
    ] as const)(
        'requires requester-owned custody for installed %s on Full and Restricted Machines', async (actionId, code) => {
            const { account: custodian, machine, envelope } = await fixture();
            const { account: requester, machine: requesterMachine, envelope: ownEnvelope } = await fixture();
            const session = await db.session.create({ data: { accountId: requester.id,
                tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'lifecycle-turn', callerPermissionMode: 'default', requestId: envelope.requestId });
            const request = { actorAccountId: requester.id, machineId: machine.id, actionId, envelope,
                carrier: 'select' as const, sessionActionOrigin: origin,
                sessionActionSource: { machineId: machine.id, installationId: machine.installationId! } };

            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view',
            }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
            for (const accessClass of ['full', 'restricted'] as const) {
                await db.machine.update({ where: { id: machine.id }, data: { accessClass } });
                const admission = await resolveExternalActionExecutionMachineAdmissionInTx(db, request);
                expect(admission, accessClass).toEqual({ kind: 'denied', code });
                if (admission.kind === 'denied') {
                    expect(projectExternalActionMachineAdmissionRefusalCause(admission))
                        .toMatchObject({ phase: 'execution_authorization', errorCode: code });
                }
            }

            const ownRequest = { actorAccountId: requester.id, machineId: requesterMachine.id, actionId,
                envelope: ownEnvelope, carrier: 'select' as const };
            const admitted = { kind: 'admitted', custodianAccountId: requester.id };
            expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, ownRequest)).toMatchObject(admitted);
            expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, { ...ownRequest,
                sessionActionOrigin: { ...origin, requestId: ownEnvelope.requestId },
                sessionActionSource: { machineId: requesterMachine.id, installationId: requesterMachine.installationId! },
            })).toMatchObject(admitted);
        },
    );

    it.each([
        'machines.storage.summary.get', 'machines.storage.category.list',
        'machines.storage.path.capacity.get', 'machines.storage.size.refresh',
        'machines.vitals.history.get',
    ] as const)('selects a signed cross-Machine resource carrier without bypassing access (%s)', async actionId => {
        const { account: custodian, machine, envelope: baseEnvelope } = await fixture();
        const { account: requester, machine: source } = await fixture();
        const envelope = actionId === 'machines.vitals.history.get' ? {
            ...baseEnvelope,
            input: { machineId: machine.id, range: '1h' },
        } : baseEnvelope;
        const session = await db.session.create({ data: { accountId: requester.id,
            tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: envelope.requestId,
            caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'resource-turn', callerPermissionMode: 'default' });
        const request = { actorAccountId: requester.id, machineId: machine.id, actionId, envelope,
            carrier: 'select' as const, sessionActionOrigin: origin,
            sessionActionSource: { machineId: source.id, installationId: source.installationId! } };
        const method = getActionSpec(actionId).bindings!.rpcMethod!;
        const required = resolveMachineRpcRoutePolicy(method).sharedMachineAccess;
        expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, request)).toMatchObject({ kind: 'denied' });
        for (const level of ['view', 'admin'] as const) {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: machine.id,
                principal: { kind: 'account', accountId: requester.id }, level,
            }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
            const result = await resolveExternalActionExecutionMachineAdmissionInTx(db, request);
            const admitted = level === 'admin' || level === 'view' && required === 'use';
            expect(result).toMatchObject({ kind: admitted ? 'admitted' : 'denied' });
        }
    });

    it('uses one current Machine row for installation admission and dispatch capability', async () => {
        const { account, machine, envelope, input } = await fixture();
        const admission = await resolveExternalActionExecutionMachineAdmissionInTx(db, {
            actorAccountId: account.id, machineId: machine.id, actionId: 'settings.list',
            carrier: 'home_relay', envelope,
        });
        if (admission.kind !== 'admitted') throw new Error(admission.code);
        const { kind: _kind, ...admittedMachine } = admission;
        const executionAuthorization = await auth.mintExternalActionExecutionAuthorization(
            { ...input, admittedMachineRole: admittedMachine.role }, { managedMachineAdmission: admittedMachine },
        );
        const io = new Server(createServer());
        const forward = vi.fn(async () => ({ ok: true as const, result: createExternalActionDaemonDispatchResponseV1(
            prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: 'settings.list',
                requestId: envelope.requestId, execution: { ok: true, result: {} } }),
        ) }));
        const dispatch = createExternalActionDaemonDispatcher({ io, forwardRpc: forward });
        const delegate = db.machine;
        const originalFindUnique = delegate.findUnique;
        const findMachine = vi.spyOn(delegate, 'findUnique').mockImplementation(originalFindUnique.bind(delegate));
        const request = { actionId: 'settings.list' as const, envelope, executionAuthorization,
            principal: { accountId: account.id, authority: 'present_user' as const,
                authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } },
            admittedMachine,
        };
        try {
            const result = await dispatch(request);
            expect(result).toMatchObject({ kind: 'response' });
            expect(forward).toHaveBeenCalledOnce();
            // The second read used to repeat the first row lookup for a separate field projection.
            expect(findMachine.mock.calls.filter(([query]) => query.where.id === machine.id)).toHaveLength(1);
            await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilitiesRevision: 0 } });
            expect(await dispatch(request)).toMatchObject({ kind: 'placement_error', code: 'encrypted_action_unsupported' });
            // A daemon that never published capabilities and is not connected is unreachable, not outdated.
            await db.machine.update({ where: { id: machine.id }, data: {
                operationProtocolCapabilitiesRevision: null, active: false } });
            expect(await dispatch(request)).toMatchObject({ kind: 'placement_error', code: 'target_unavailable' });
            // A connected daemon may still be publishing its first capabilities.
            await db.machine.update({ where: { id: machine.id }, data: { active: true } });
            expect(await dispatch(request)).toMatchObject({
                kind: 'placement_error',
                code: 'target_unavailable',
                machineAvailabilityDiagnostic: { reason: 'machine_operation_capability_unconfirmed', remedy: 'reconnect_machine' },
            });
            await db.machine.update({ where: { id: machine.id }, data: {
                installationId: crypto.randomUUID(), operationProtocolCapabilitiesRevision: 1,
            } });
            expect(await dispatch(request)).toMatchObject({ kind: 'placement_error', code: 'target_not_local' });
            expect(forward).toHaveBeenCalledOnce();
        } finally {
            findMachine.mockRestore();
            delegate.findUnique = originalFindUnique;
            await new Promise<void>(resolve => { io.close(() => resolve()); });
        }
    });

    it('classifies a lost original Session target as target unavailable', async () => {
        const { account, machine, input } = await fixture();
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const key = await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id,
            sessionId: session.id, data: 'opaque-key' } });
        const sessionInput = { ...input, actionId: 'session.mode.set', target: { kind: 'session' as const, sessionId: session.id } };
        expect(await auth.mintExternalActionExecutionAuthorization(sessionInput)).toMatchObject({ binding: { target: sessionInput.target } });
        await db.accessKey.delete({ where: { id: key.id } });
        await expect(auth.mintExternalActionExecutionAuthorization(sessionInput)).rejects.toMatchObject({ code: 'target_unavailable' });
    });

    it('classifies a non-current Session source as target unavailable without weakening credential checks', async () => {
        const { account, machine, input } = await fixture();
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'opaque-key' } });
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 1, turnDepth: 2 },
            sourceTurnId: 'availability-turn', callerPermissionMode: 'default', requestId: input.requestId,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        const sourced = { ...input, sessionActionOrigin: origin,
            sessionActionSource: { machineId: machine.id, installationId: machine.installationId! } };
        // Publisher discovery is a socket transport boundary; mint and SQLite stay real.
        let publisher: string | null = machine.id;
        const context = { resolveCurrentSessionMachine: async () => publisher };
        expect(await auth.mintExternalActionExecutionAuthorization(sourced, context)).toMatchObject({ binding: { sessionActionOrigin: origin } });
        publisher = null;
        await expect(auth.mintExternalActionExecutionAuthorization(sourced, context)).rejects.toMatchObject({ code: 'target_unavailable' });
        await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(auth.mintExternalActionExecutionAuthorization(sourced, context)).rejects.toMatchObject({ code: 'invalid_token' });
    });

    it('retains credential admission across publisher discovery and refuses the next mint after withdrawal', async () => {
        const { account, machine, input } = await fixture();
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'opaque-key' } });
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 1, turnDepth: 2 },
            sourceTurnId: 'admission-once-turn', callerPermissionMode: 'default', requestId: input.requestId,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        const sourced = { ...input, sessionActionOrigin: origin,
            sessionActionSource: { machineId: machine.id, installationId: machine.installationId! } };
        // Publisher discovery is the socket boundary. Withdraw the real credential
        // after mint admitted it; auth and all database decisions remain real.
        const admitted = await auth.mintExternalActionExecutionAuthorization(sourced, {
            resolveCurrentSessionMachine: async () => {
                await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
                return machine.id;
            },
        });
        expect(admitted.binding).toMatchObject({ accountId: account.id, sessionActionOrigin: origin });
        await expect(auth.mintExternalActionExecutionAuthorization(sourced, {
            resolveCurrentSessionMachine: async () => machine.id,
        })).rejects.toMatchObject({ code: 'invalid_token' });
    });

    it('delivers a freshly admitted Session-origin request after source and credential withdrawal at mint completion', async () => {
        const { account, machine, envelope } = await fixture();
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'opaque-key' } });
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 1, turnDepth: 2 },
            sourceTurnId: 'delivery-admission-once-turn', callerPermissionMode: 'default', requestId: envelope.requestId,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        const io = new Server(createServer());
        let publisher: string | null = machine.id;
        const dispatch = createExternalActionDaemonDispatcher({ io,
            resolveSessionMachine: async () => publisher,
            mintExecutionAuthorization: async (input, context) => {
                const admitted = await auth.mintExternalActionExecutionAuthorization(input, context);
                publisher = null;
                // Interleave real credential withdrawal after the canonical mint;
                // the only substituted effect is the daemon network transport.
                await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
                return admitted;
            },
            forwardRpc: async params => {
                const response = createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: 'settings.list', requestId: envelope.requestId,
                    execution: { ok: true, result: { delivered: true } },
                }));
                // The socket transport is the network boundary. Delivery spends the exact
                // admitted receiver (043e2e19af4); it never re-reads withdrawn access.
                expect(params.admittedMachineTarget).toMatchObject({ machineId: machine.id,
                    installationId: machine.installationId, custodianAccountId: account.id });
                return { ok: true, result: response };
            },
        });
        const request = { actionId: 'settings.list', envelope,
            principal: { accountId: account.id, authority: 'present_user' as const,
                authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch }, sessionActionOrigin: origin },
            sessionActionSource: { machineId: machine.id, installationId: machine.installationId! } };
        try {
            expect(await dispatch(request)).toMatchObject({ kind: 'response' });
            expect(await dispatch(request)).toMatchObject({ kind: 'placement_error', code: 'invalid_token' });
        } finally { await new Promise<void>(resolve => { io.close(() => resolve()); }); }
    });

    it('preserves retryable daemon placement when an installation disappears between admission and mint', async () => {
        const { account, machine, envelope } = await fixture();
        const io = new Server(createServer());
        const dispatch = createExternalActionDaemonDispatcher({ io,
            mintExecutionAuthorization: async (input, context) => {
                // Reproduce the concurrent database change at the existing mint seam;
                // no authorization result or internal classification is substituted.
                await db.machine.update({ where: { id: machine.id }, data: { installationId: null } });
                return auth.mintExternalActionExecutionAuthorization(input, context);
            } });
        try {
            expect(await dispatch({ actionId: 'settings.list', envelope, principal: { accountId: account.id,
                authority: 'present_user', authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } } }))
                .toMatchObject({ kind: 'placement_error', code: 'target_unavailable' });
            expect(await db.machine.findUnique({ where: { id: machine.id }, select: { installationId: true } }))
                .toEqual({ installationId: null });
        } finally { await new Promise<void>(resolve => { io.close(() => resolve()); }); }
    });

    it('records the refusing mint branch privately while the public code and allow decision stay unchanged', async () => {
        const { machine, input } = await fixture();
        const refusal = async (mint: Promise<unknown>) => {
            const error = await mint.then(() => null, (caught: unknown) => caught);
            const fields = error as { code?: unknown; details?: unknown; failureCause?: unknown } | null;
            // The route projects details/failureCause publicly only when defined; the phase stays private.
            return { code: fields?.code, phase: readActionOutputDiagnostic(error)?.phase,
                details: fields?.details, failureCause: fields?.failureCause };
        };
        expect(await auth.mintExternalActionExecutionAuthorization(input)).toMatchObject({ binding: { machineId: machine.id } });
        expect(await refusal(auth.mintExternalActionExecutionAuthorization({ ...input, deploymentChildRoot: true })))
            .toEqual({ code: 'credential_scope_denied', phase: 'external_action.mint.deployment_child_root_supplied',
                details: undefined, failureCause: undefined });
        // Home alone binds a root's reviewed child plan; a caller cannot name its own children.
        expect(await refusal(auth.mintExternalActionExecutionAuthorization({ ...input,
            deploymentReviewedChildPlan: [{ role: 'deployment.reference', action: 'deployments.environments.get', access: 'read' }] })))
            .toEqual({ code: 'credential_scope_denied', phase: 'external_action.mint.deployment_reviewed_child_plan_supplied',
                details: undefined, failureCause: undefined });
        expect(await refusal(auth.mintExternalActionExecutionAuthorization({ ...input, managedAcquireDelegation: {} as never })))
            .toMatchObject({ code: 'credential_scope_denied', phase: 'external_action.mint.managed_acquire_delegation_supplied' });
        await db.machine.update({ where: { id: machine.id }, data: { installationId: null } });
        expect(await refusal(auth.mintExternalActionExecutionAuthorization(input)))
            .toMatchObject({ code: 'target_unavailable', phase: 'external_action.mint.machine_installation' });
    });
});

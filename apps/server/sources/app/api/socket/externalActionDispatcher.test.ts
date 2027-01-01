import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from "node:crypto";
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } from '@happier-dev/protocol/machines/machineAccessV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { symbols, type DestinationStream } from 'pino';
import { Server } from 'socket.io';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";

import {
    computeExternalActionRequestEnvelopeDigestV1,
    createExternalActionDaemonDispatchResponse,
    createExternalActionDaemonDispatchResponseV1,
    createExternalActionResultTooLargeExecutionV1,
    ExternalActionDaemonDispatchRequestSchema,
    ExternalActionExecutionAuthorizationV1Schema,
    prepareExternalActionResponseEnvelopeV1,
    prepareExternalActionResponseV2,
    sealExternalActionRequestV2,
    type ExternalActionRequestEnvelopeV1,
} from "@happier-dev/protocol/actions";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { RPC_ERROR_CODES } from "@happier-dev/protocol/rpc/errors";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { auth } from "@/app/auth/auth";
import {
    readSessionPublisherAuthorityProjection,
    SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY,
} from "@/app/presence/sessionPublisherPresence";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { logger } from '@/utils/logging/log';
import { TransactionAcquisitionUnavailableError, TransactionConflictExhaustedError } from '@/storage/inTx';

import {
    EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
    createExternalActionDaemonDispatcher as createProductionExternalActionDaemonDispatcher,
    resolveCurrentSessionPublisherFromServer,
    type ExternalActionForwardRpcCall,
} from "./externalActionDispatcher";

function createExternalActionDaemonDispatcher(
    params: Parameters<typeof createProductionExternalActionDaemonDispatcher>[0],
) {
    return createProductionExternalActionDaemonDispatcher({
        ...params,
        getServerIdentityId: async () => "server-1",
        mintExecutionAuthorization: async (binding) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: "test-authorization",
            binding: { ...binding, custodianAccountId: binding.accountId, installationId: 'installation-1' } }),
    });
}

const principal = {
    accountId: "account-1",
    principalId: "principal-1",
    credentialId: "credential-1",
    authority: "account_automation" as const,
    grant: API_TOKEN_FULL_GRANT_V1,
};

const protectedMaterial = {
    type: "dataKey" as const,
    machineKey: new Uint8Array(32).fill(9),
};

const protectedRandomBytes = (length: number) => new Uint8Array(length).fill(2);

function response(actionId: string, envelope: ExternalActionRequestEnvelopeV1) {
    return {
        v: 1 as const,
        actionId,
        ...(envelope.requestId ? { requestId: envelope.requestId } : {}),
        execution: { ok: true as const, result: { accepted: true } },
    };
}

function relayResponse(actionId: string, envelope: ExternalActionRequestEnvelopeV1) {
    return createExternalActionDaemonDispatchResponseV1(
        prepareExternalActionResponseEnvelopeV1(response(actionId, envelope)),
    );
}

function relayedPreparedResponse(value: unknown) {
    return createExternalActionDaemonDispatchResponseV1(
        prepareExternalActionResponseEnvelopeV1(value),
    );
}

function dispatchedResponse(value: unknown) {
    return {
        kind: "response" as const,
        prepared: prepareExternalActionResponseEnvelopeV1(value),
    };
}

describe("createExternalActionDaemonDispatcher", () => {
    let harness: LightSqliteHarness | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'external-action-dispatch-', initAuth: true, initEncrypt: true });
        await db.account.create({ data: { id: principal.accountId, ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
    }, 180_000);
    afterAll(async () => await harness?.close());
    afterEach(() => vi.restoreAllMocks());

    it('returns a known daemon authorization refusal with its cause before an Action settlement', async () => {
        const cause = { phase: 'session.rpc.authorization.closed', errorClass: 'Error',
            errorCode: 'RPC_FORBIDDEN', httpStatus: null } as const;
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { error: 'private-refusal-prose',
                errorCode: 'RPC_FORBIDDEN', failureCause: cause } }),
        });
        await expect(dispatch({ actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2, requestId: 'request-known-refusal',
                target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'private-envelope' } },
        })).resolves.toEqual({ kind: 'placement_error', code: 'credential_scope_denied',
            credentialScopeDiagnostic: { admissionStage: 'daemon_rpc', errorCode: 'RPC_FORBIDDEN', failureCause: cause } });
    });

    it.each(['machine_share_sync_pending', 'machine_owner_share_required'] as const)('returns the daemon share refusal %s before effects', async errorCode => {
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { error: 'private-refusal-prose',
                errorCode, effectAttempted: false } }),
        });
        await expect(dispatch({ actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2, requestId: 'request-share-pending',
                target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'private-envelope' } },
        })).resolves.toEqual({ kind: 'placement_error', code: errorCode });
    });

    it.each([1, 2] as const)('names a computer that waits for its person to confirm the encryption change (request v%i)', async v => {
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { error: 'RPC encryption material is unavailable',
                errorCode: 'account_mode_downgrade_unverified', effectAttempted: false } }),
        });
        await expect(dispatch({ actionId: 'browser.diagnostics.snapshot', principal,
            envelope: v === 2 ? { v, requestId: 'request-unconfirmed', target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'private-envelope' } }
                : { v, requestId: 'request-unconfirmed', target: { kind: 'machine', machineId: 'machine-1' }, input: {} },
        })).resolves.toEqual({ kind: 'placement_error', code: 'account_mode_downgrade_unverified' });
    });

    const encryptionSetupRequired = new AccountRecipientKeyUnavailableError('encryption_setup_required');
    it.each([
        { code: RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED },
        { code: PAIRING_CONTENT_RELINK_REQUIRED },
        { code: encryptionSetupRequired.code, reason: encryptionSetupRequired.reason },
    ])('settles an encrypted New Session request if the computer refused before starting it ($code)', async ({ code, reason }) => {
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { error: code, errorCode: code, effectAttempted: false,
                ...(reason === undefined ? {} : { details: { reason } }) } }),
        });
        const result = await dispatch({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, principal,
            envelope: { v: 2, requestId: 'request-machine-key-unconfirmed',
                target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'private-envelope' } },
        });
        expect(result).toMatchObject({ kind: 'placement_error', code });
        if (reason !== undefined) {
            expect(ActionFailureCauseV1Schema.parse('failureCause' in result ? result.failureCause : undefined))
                .toMatchObject({ errorCode: code, nativeErrorReason: reason });
        }
    });

    it('does not copy unvalidated daemon refusal details into the credential scope response', async () => {
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { error: 'private-refusal-prose',
                errorCode: 'RPC_FORBIDDEN', failureCause: { phase: 'private prose', errorCode: 'private-input' } } }),
        });
        const result = await dispatch({ actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2, requestId: 'request-redacted-refusal',
                target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'private-envelope' } },
        });
        expect(result).toEqual({ kind: 'placement_error', code: 'credential_scope_denied',
            credentialScopeDiagnostic: { admissionStage: 'daemon_rpc', errorCode: 'RPC_FORBIDDEN' } });
        expect(JSON.stringify(result)).not.toContain('private-');
    });

    function capturePhaseRecords() {
        const records: Record<string, unknown>[] = [];
        // Capture the real logger's output boundary, retaining its serialization.
        const stream = (logger as unknown as { [symbols.streamSym]: DestinationStream })[symbols.streamSym];
        vi.spyOn(stream, 'write').mockImplementation((message) => {
            records.push(JSON.parse(message));
        });
        return records;
    }

    it.each(['machine_resolution', 'daemon_forward'] as const)(
        'witnesses %s without disclosing thrown content or changing placement failure', async (phase) => {
            const records = capturePhaseRecords();
            const error = new TypeError('private-input-marker private-account-marker private-envelope-marker');
            error.name = 'private-error-name-marker';
            const dispatch = createExternalActionDaemonDispatcher({
                io: {} as never,
                resolveMachine: async () => {
                    if (phase === 'machine_resolution') throw error;
                    return 'available';
                },
                forwardRpc: async () => { throw error; },
            });

            await expect(dispatch({ actionId: 'browser.diagnostics.snapshot', principal,
                envelope: { v: 2, requestId: 'request-phase-witness',
                    target: { kind: 'machine', machineId: 'machine-1' },
                    payload: { t: 'encrypted', c: 'private-envelope-marker' } },
            })).resolves.toEqual({ kind: 'placement_error', code: 'target_unavailable' });
            const witnesses = records.filter((record) => record.msg === '[external-action-phase]');
            expect(witnesses).toMatchObject([{ phase, machineId: 'machine-1', errorClass: 'TypeError',
                requestId: 'request-phase-witness', refusalBranch: 'phase_exception',
                message: 'Unexpected phase failure (details redacted)' }]);
            expect(JSON.stringify(witnesses)).not.toContain('private-');
        },
    );

    it.each([
        ['database_connection_unavailable', new TransactionAcquisitionUnavailableError(new Error('private-db'))],
        ['database_transaction_conflict_exhausted', new TransactionConflictExhaustedError(new Error('private-db'))],
    ] as const)('projects exhausted database dispatch failure as %s', async (code, error) => {
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => { throw error; },
            forwardRpc: vi.fn(),
        });

        await expect(dispatch({
            actionId: 'browser.diagnostics.snapshot',
            principal,
            envelope: { v: 1, requestId: 'request-db-failure',
                target: { kind: 'machine', machineId: 'machine-1' }, input: {} },
        })).resolves.toEqual({ kind: 'placement_error', code });
    });

    it('witnesses an unresolved Session placement with its caller request id', async () => {
        const records = capturePhaseRecords();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveSessionMachine: async () => null,
            resolveMachine: async () => 'available',
            forwardRpc: vi.fn(),
        });

        await expect(dispatch({
            actionId: 'session.stop',
            principal,
            envelope: { v: 1, requestId: 'request-session-unresolved',
                target: { kind: 'session', sessionId: 'session-1' }, input: {} },
        })).resolves.toEqual({ kind: 'placement_error', code: 'target_unavailable' });
        expect(records.filter((record) => record.msg === '[external-action-phase]')).toMatchObject([{
            requestId: 'request-session-unresolved',
            refusalBranch: 'session_machine_unresolved',
        }]);
    });

    it.each([
        ['not_owned', 'target_not_local', 'machine_not_owned'],
        ['unavailable', 'target_unavailable', 'machine_unavailable'],
        ['external_action_update_required', 'encrypted_action_unsupported', 'machine_external_action_update_required'],
        ['session_input_update_required', 'session_input_target_update_required', 'machine_session_input_update_required'],
    ] as const)('witnesses the %s Machine availability refusal', async (availability, code, refusalBranch) => {
        const records = capturePhaseRecords();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => availability,
            forwardRpc: vi.fn(),
        });

        await expect(dispatch({
            actionId: availability === 'session_input_update_required' ? 'session.message.send' : 'session.spawn_new',
            principal,
            envelope: { v: 1, requestId: `request-${availability}`,
                target: { kind: 'machine', machineId: 'machine-1' }, input: {} },
        })).resolves.toEqual({ kind: 'placement_error', code });
        expect(records.filter((record) => record.msg === '[external-action-phase]')).toMatchObject([{
            requestId: `request-${availability}`,
            refusalBranch,
            availability,
        }]);
    });

    it.each([
        ['daemon_forward_not_ok', async () => ({ ok: false as const, error: 'private-transport-marker' })],
        ['daemon_response_unparsable', async () => ({ ok: true as const, result: { private: 'response-marker' } })],
    ] as const)('witnesses %s without logging transport material', async (refusalBranch, forwardRpc) => {
        const records = capturePhaseRecords();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc,
        });

        await expect(dispatch({
            actionId: 'session.spawn_new',
            principal,
            envelope: { v: 1, requestId: `request-${refusalBranch}`,
                target: { kind: 'machine', machineId: 'machine-1' }, input: {} },
        })).resolves.toEqual({ kind: 'placement_error', code: 'target_unavailable' });
        const witnesses = records.filter((record) => record.msg === '[external-action-phase]');
        expect(witnesses).toMatchObject([{ requestId: `request-${refusalBranch}`, refusalBranch }]);
        expect(JSON.stringify(witnesses)).not.toContain('private-');
    });

    it('logs the Action and recognized relay code without transport prose', async () => {
        const records = capturePhaseRecords();
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: false, errorCode: 'RPC_FORBIDDEN', error: 'private-transport-marker' }),
        });
        await dispatch({ actionId: 'session.spawn_new', principal,
            envelope: { v: 1, requestId: 'request-relay-code',
                target: { kind: 'machine', machineId: 'machine-1' }, input: {} } });
        const witnesses = records.filter(record => record.msg === '[external-action-phase]');
        expect(witnesses).toMatchObject([{ actionId: 'session.spawn_new', relayCode: 'RPC_FORBIDDEN',
            refusalBranch: 'daemon_forward_not_ok' }]);
        expect(JSON.stringify(witnesses)).not.toContain('private-transport-marker');
    });

    it('preserves a correlated target admission refusal phase from the daemon', async () => {
        const refusal = { kind: 'invalid_request' as const, errorCode: 'target_not_local' as const,
            requestId: 'request-target-admission', phase: 'target_installation' as const };
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: refusal }),
        });
        const request = { actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2 as const, requestId: refusal.requestId,
                target: { kind: 'machine' as const, machineId: 'machine-1' },
                payload: { t: 'encrypted' as const, c: 'private-envelope-marker' } } };
        await expect(dispatch(request)).resolves.toEqual(refusal);
        await expect(dispatch({ ...request, envelope: { ...request.envelope, requestId: 'different-request' } }))
            .resolves.toEqual({ kind: 'submitted_unknown', cause: { reason: 'daemon_response_invalid' } });
    });

    it.each(['disconnected', 'shutting down'] as const)('names the selected computer for a Session start when it is %s', async (state) => {
        const requestId = 'offline-session-start';
        const machineId = 'machine-1';
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => state === 'disconnected'
                ? { ok: false, error: 'Machine offline', machineAvailabilityDiagnostic: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC }
                : { ok: true, result: { kind: 'invalid_request', errorCode: 'target_unavailable', requestId,
                    machineAvailabilityDiagnostic: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } },
        });
        await expect(dispatch({
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            principal,
            envelope: { v: 1, requestId, target: { kind: 'machine', machineId }, input: {} },
        })).resolves.toEqual({
            kind: 'placement_error',
            code: 'target_unavailable',
            machineAvailabilityDiagnostic: { ...MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC, machineId },
        });
    });

    it('witnesses only a correlated daemon encrypted-envelope rejection without exposing its envelope', async () => {
        const records = capturePhaseRecords();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { kind: 'invalid_request',
                errorCode: 'invalid_encrypted_envelope', requestId: 'request-daemon-admission' } }),
        });
        const request = { actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2 as const, requestId: 'request-daemon-admission',
                target: { kind: 'machine' as const, machineId: 'machine-1' },
                payload: { t: 'encrypted' as const, c: 'private-envelope-marker' } } };
        await expect(dispatch(request)).resolves.toEqual({ kind: 'invalid_request',
            errorCode: 'invalid_encrypted_envelope', requestId: 'request-daemon-admission' });
        const witnesses = records.filter((record) => record.msg === '[external-action-phase]');
        expect(witnesses).toMatchObject([{ phase: 'daemon_envelope_admission', machineId: 'machine-1',
            errorClass: 'DaemonAdmissionError', message: 'invalid_encrypted_envelope',
            refusalBranch: 'daemon_envelope_rejected', requestId: 'request-daemon-admission' }]);
        expect(JSON.stringify(witnesses)).not.toContain('private-');
        records.length = 0;
        await expect(dispatch({ ...request, envelope: { ...request.envelope, requestId: 'different-request' } }))
            .resolves.toEqual({ kind: 'submitted_unknown', cause: { reason: 'daemon_response_invalid' } });
        expect(records.filter((record) => record.msg === '[external-action-phase]')).toEqual([]);

        // A diagnostic destination failure must not replace the daemon's public refusal.
        const stream = (logger as unknown as { [symbols.streamSym]: DestinationStream })[symbols.streamSym];
        vi.spyOn(stream, 'write').mockImplementation(() => { throw new Error('private-log-sink-marker'); });
        await expect(dispatch(request)).resolves.toEqual({ kind: 'invalid_request',
            errorCode: 'invalid_encrypted_envelope', requestId: 'request-daemon-admission' });
    });

    it('passes the daemon envelope refusal reason through unchanged and witnesses only that closed reason', async () => {
        const records = capturePhaseRecords();
        const failureCause = { phase: 'external_action.envelope_admission', errorClass: 'Error',
            errorCode: 'invalid_encrypted_envelope', httpStatus: null, nativeErrorReason: 'authorization_envelope_digest' };
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: { kind: 'invalid_request',
                errorCode: 'invalid_encrypted_envelope', requestId: 'request-daemon-reason', failureCause } }),
        });
        const request = { actionId: 'browser.diagnostics.snapshot', principal,
            envelope: { v: 2 as const, requestId: 'request-daemon-reason',
                target: { kind: 'machine' as const, machineId: 'machine-1' },
                payload: { t: 'encrypted' as const, c: 'private-envelope-marker' } } };
        await expect(dispatch(request)).resolves.toEqual({ kind: 'invalid_request',
            errorCode: 'invalid_encrypted_envelope', requestId: 'request-daemon-reason', failureCause });
        const witnesses = records.filter((record) => record.msg === '[external-action-phase]');
        expect(witnesses).toMatchObject([{ refusalBranch: 'daemon_envelope_rejected',
            relayCode: 'authorization_envelope_digest' }]);
        expect(JSON.stringify(witnesses)).not.toContain('private-');
    });

    it("returns operation-scoped update required before sending an authorized invocation to an old daemon", async () => {
        const forwardRpc = vi.fn();
        const resolveMachine = vi.fn(async (input: Readonly<{
            accountId: string;
            machineId: string;
            requiredExternalActionExecutionAuthorization?: true;
        }>) => input.requiredExternalActionExecutionAuthorization === true
            ? "external_action_update_required" as const
            : "available" as const);
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "action.spec.get",
            principal,
            envelope: {
                v: 1,
                requestId: "request-old-daemon",
                target: { kind: "machine", machineId: "machine-1" },
                input: { actionId: "action.spec.get" },
            },
        })).resolves.toEqual({
            kind: "placement_error",
            code: "encrypted_action_unsupported",
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'action.spec.get',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
        }));
        expect(forwardRpc).not.toHaveBeenCalled();
    });

    it('rejects a raw response to a protected request as transport ambiguity', async () => {
        const dispatch = createExternalActionDaemonDispatcher({
            io: new Server(),
            resolveMachine: async () => 'available',
            forwardRpc: async () => ({ ok: true, result: relayResponse('action.spec.get', { v: 1, requestId: 'request-1', input: {} }) }),
        });
        await expect(dispatch({ actionId: 'action.spec.get', principal,
            envelope: { v: 2, requestId: 'request-1', target: { kind: 'machine', machineId: 'machine-1' },
                payload: { t: 'encrypted', c: 'AAAA' } },
        })).resolves.toEqual({ kind: 'submitted_unknown', cause: { reason: 'daemon_response_invalid' } });
    });
    it("forwards the opaque envelope with server-stamped provenance and exact machine placement", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            requestId: "request-1",
            target: { kind: "machine", machineId: "machine-1" },
            input: {
                directory: "/workspace",
                callerSuppliedAuthority: "present_user",
            },
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: relayResponse("session.spawn_new", envelope),
        }));
        const resolveMachine = vi.fn(async () => "available" as const);
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "session.spawn_new",
            envelope,
            principal,
        })).resolves.toEqual(dispatchedResponse(response("session.spawn_new", envelope)));

        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            targetUserId: "account-1",
            method: `machine-1:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
            timeoutMs: null,
            callParams: expect.objectContaining({
                actionId: "session.spawn_new",
                envelope,
                principal,
                executionAuthorization: {
                    v: 1,
                    token: "test-authorization",
                    binding: expect.objectContaining({
                        serverIdentityId: "server-1",
                        machineId: "machine-1",
                        actionId: "session.spawn_new",
                        requestId: "request-1",
                    }),
                },
                placement: {
                    machineId: "machine-1",
                    target: { kind: "machine", machineId: "machine-1" },
                },
            }),
        }));
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'session.spawn_new',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
        }));
    });

    it("rejects targeted Session input before relay when the exact Machine lacks targeted admission", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            requestId: "request-targeted",
            target: { kind: "machine", machineId: "machine-1" },
            input: {
                sessionId: "session-1",
                message: "Continue the attached Run",
                recipient: { kind: "execution_run", runId: "run-1" },
            },
        };
        const forwardRpc = vi.fn();
        const resolveMachine = vi.fn(async (input: Readonly<{
            accountId: string;
            machineId: string;
            requiredSessionInputAdmissionProtocolVersion?: 2;
        }>) => input.requiredSessionInputAdmissionProtocolVersion === 2
            ? "session_input_update_required" as const
            : "available" as const);
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "placement_error",
            code: "session_input_target_update_required",
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'session.message.send',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
            requiredSessionInputAdmissionProtocolVersion: 2,
        }));
        expect(forwardRpc).not.toHaveBeenCalled();
    });

    it("requires Session input admission v2 before relaying an opaque V2 Session send", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "request-encrypted-session-send",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque-ciphertext" },
        };
        const forwardRpc = vi.fn();
        const resolveMachine = vi.fn(async (input: Readonly<{
            accountId: string;
            machineId: string;
            requiredSessionInputAdmissionProtocolVersion?: 2;
        }>) => input.requiredSessionInputAdmissionProtocolVersion === 2
            ? "session_input_update_required" as const
            : "available" as const);
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "placement_error",
            code: "session_input_target_update_required",
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'session.message.send',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
            requiredSessionInputAdmissionProtocolVersion: 2,
        }));
        expect(forwardRpc).not.toHaveBeenCalled();
    });

    it("relays an opaque V2 Session send when both daemon capabilities are current", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "request-current-encrypted-session-send",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque-ciphertext" },
        };
        const resolveMachine = vi.fn(async () => "available" as const);
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                kind: "invalid_request" as const,
                errorCode: "invalid_action" as const,
                requestId: envelope.requestId,
            },
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "invalid_request",
            errorCode: "invalid_action",
            requestId: envelope.requestId,
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'session.message.send',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
            requiredSessionInputAdmissionProtocolVersion: 2,
        }));
        expect(forwardRpc).toHaveBeenCalledTimes(1);
    });

    it("retains plaintext V1 main-send compatibility without requiring targeted admission", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(),
            accountId: account.id,
            installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: "v1-send", platform: "linux" }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            active: true,
            lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        await db.accessKey.create({ data: {
            accountId: account.id, machineId: machine.id, sessionId: session.id, data: "opaque-key",
        } });
        const credential = await auth.createApiToken({
            accountId: account.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "V1 main-send"),
            grant: API_TOKEN_FULL_GRANT_V1,
        });
        const authenticated = await auth.verifyPat(credential.token);
        if (!authenticated.ok) throw new Error("Fixture credential could not be verified");

        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            requestId: "request-v1-main-send",
            target: { kind: "machine", machineId: machine.id },
            input: { sessionId: session.id, message: "Continue" },
        };
        const forwardRpc = vi.fn<ExternalActionForwardRpcCall>(async () => ({
            ok: true,
            result: relayResponse("session.message.send", envelope),
        }));
        const dispatch = createProductionExternalActionDaemonDispatcher({ io: {} as never, forwardRpc });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal: {
                accountId: authenticated.accountId,
                principalId: authenticated.principalId,
                credentialId: authenticated.credentialId,
                grant: authenticated.grant,
                authority: authenticated.authority,
            },
        })).resolves.toEqual(dispatchedResponse(response("session.message.send", envelope)));
        expect(forwardRpc).toHaveBeenCalledTimes(1);
    });

    it("does not require Session input admission v2 for another opaque V2 Action", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "request-encrypted-spec-get",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque-ciphertext" },
        };
        const resolveMachine = vi.fn(async () => "available" as const);
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                kind: "invalid_request" as const,
                errorCode: "invalid_action" as const,
                requestId: envelope.requestId,
            },
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "action.spec.get",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "invalid_request",
            errorCode: "invalid_action",
            requestId: envelope.requestId,
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'action.spec.get',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
        }));
        expect(forwardRpc).toHaveBeenCalledTimes(1);
    });

    it("relays an opaque V2 Session send when the exact Machine publishes both required capabilities", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "request-encrypted-session-send-current",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque-ciphertext" },
        };
        const resolveMachine = vi.fn(async () => "available" as const);
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                kind: "invalid_request" as const,
                errorCode: "invalid_action" as const,
                requestId: envelope.requestId,
            },
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine,
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "invalid_request",
            errorCode: "invalid_action",
            requestId: envelope.requestId,
        });
        expect(resolveMachine).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'session.message.send',
            accountId: "account-1",
            callerAuthority: principal.authority,
            machineId: "machine-1",
            requiredExternalActionExecutionAuthorization: true,
            requiredSessionInputAdmissionProtocolVersion: 2,
        }));
        expect(forwardRpc).toHaveBeenCalledTimes(1);
    });

    it("preserves a daemon admission failure outside the admitted Action response", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "machine", machineId: "machine-1" },
            input: {},
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                kind: "invalid_request" as const,
                errorCode: "invalid_action" as const,
            },
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "daemon.newly-introduced-action",
            envelope,
            principal,
        })).resolves.toEqual({
            kind: "invalid_request",
            errorCode: "invalid_action",
        });
    });

    it("rejects a protected daemon admission failure correlated to another request", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "protected-request",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque" },
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                kind: "invalid_request" as const,
                errorCode: "target_not_local" as const,
                requestId: "different-request",
            },
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope,
            principal,
        })).resolves.toEqual({ kind: "submitted_unknown", cause: { reason: 'daemon_response_invalid' } });
    });

    it("preserves the daemon's canonical prepared Action failure through the relay", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "machine", machineId: "machine-1" },
            input: {
                action: { pluginId: "acme.notes", localId: "save-note" },
                input: { title: "Quarterly notes" },
            },
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: relayedPreparedResponse({
                v: 1,
                actionId: "action.invoke",
                execution: {
                    ok: false,
                    errorCode: "target_declined",
                    error: "Target rejected this request",
                    details: { reason: "policy" },
                },
            }),
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "action.invoke",
            envelope,
            principal,
        })).resolves.toEqual(dispatchedResponse({
            v: 1,
            actionId: "action.invoke",
            execution: {
                ok: false,
                errorCode: "target_declined",
                error: "Target rejected this request",
                details: { reason: "policy" },
            },
        }));
    });

    it("keeps the relay carrier usable after a typed oversized execution response", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "machine", machineId: "machine-1" },
            input: {},
        };
        const forwardRpc = vi.fn<ExternalActionForwardRpcCall>()
            .mockResolvedValueOnce({
                ok: true as const,
                result: relayedPreparedResponse({
                    v: 1,
                    actionId: "session.spawn_new",
                    execution: createExternalActionResultTooLargeExecutionV1(),
                }),
            })
            .mockResolvedValueOnce({
                ok: true as const,
                result: relayResponse("session.spawn_new", envelope),
            });
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc,
            resolveMachine: async () => "available",
        });
        const request = {
            actionId: "session.spawn_new",
            envelope,
            principal,
        } as const;

        await expect(dispatch(request)).resolves.toMatchObject({
            kind: "response",
            prepared: {
                response: {
                    execution: {
                        ok: false,
                        errorCode: "result_too_large",
                        details: { executionCompleted: true },
                    },
                },
            },
        });
        await expect(dispatch(request)).resolves.toEqual(
            dispatchedResponse(response("session.spawn_new", envelope)),
        );
        expect(forwardRpc).toHaveBeenCalledTimes(2);
    });

    it("fails closed without forwarding a foreign machine target", async () => {
        const forwardRpc = vi.fn();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "not_owned",
        });

        await expect(dispatch({
            actionId: "session.spawn_new",
            envelope: {
                v: 1,
                target: { kind: "machine", machineId: "foreign-machine" },
                input: {},
            },
            principal,
        })).resolves.toEqual({ kind: "placement_error", code: "target_not_local" });
        expect(forwardRpc).not.toHaveBeenCalled();
    });

    it("uses the canonical Session-owner resolver to relay action.invoke without opening nested plugin input", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "session", sessionId: "session-1" },
            input: {
                action: { pluginId: "acme.external", localId: "inspect" },
                input: { sessionId: "nested-plugin-payload" },
            },
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: relayResponse("action.invoke", envelope),
        }));
        const resolveSessionMachine = vi.fn(async () => "machine-2");
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
            resolveSessionMachine,
        });

        const result = await dispatch({
            actionId: "action.invoke",
            envelope,
            principal,
        });
        expect(result).toEqual(dispatchedResponse(response("action.invoke", envelope)));

        expect(resolveSessionMachine).toHaveBeenCalledWith({
            accountId: "account-1",
            sessionId: "session-1",
        });
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `machine-2:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
            callParams: expect.objectContaining({
                envelope,
                placement: {
                    machineId: "machine-2",
                    target: { kind: "machine", machineId: "machine-2" },
                },
            }),
        }));
    });

    it("derives a runtime-effect Session target from the current publisher rather than a machine default", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "session", sessionId: "session-1" },
            input: {},
        };
        const currentProjection = {
            v: 1,
            accountId: "account-1",
            machineId: "machine-2",
            sessionId: "session-1",
            committedFenceMs: 42,
            publisherGeneration: "1",
        };
        const io = {
            in: vi.fn((room: string) => ({
                fetchSockets: async () => {
                    expect(room).toBe("session:session-1:account-1");
                    return [{ data: { sessionPublisherAuthority: currentProjection } }];
                },
            })),
        };
        const resolveProjectedCurrentPublisher = vi.fn(async () => ({
            accountId: currentProjection.accountId,
            machineId: currentProjection.machineId,
            sessionId: currentProjection.sessionId,
            committedFence: new Date(currentProjection.committedFenceMs),
        }));
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: relayResponse("session.stop", envelope),
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: io as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
            sessionPublisherPresence: { resolveProjectedCurrentPublisher },
        });

        const result = await dispatch({
            actionId: "session.stop",
            envelope,
            principal,
        });
        expect(result).toEqual(dispatchedResponse(response("session.stop", envelope)));

        expect(resolveProjectedCurrentPublisher).toHaveBeenCalledWith({
            expectedAccountId: "account-1",
            expectedSessionId: "session-1",
            projection: currentProjection,
        });
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `machine-2:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        }));
    });

    it("resolves a runtime effect hosted by a publisher outside the Account-wide room", async () => {
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            target: { kind: "session", sessionId: "session-1" },
            input: {},
        };
        // A restricted Runner joins the per-account Session room but is
        // deliberately excluded from `user:<accountId>`.
        const runnerProjection = {
            v: 1,
            accountId: "account-1",
            machineId: "runner-machine",
            sessionId: "session-1",
            committedFenceMs: 7,
            publisherGeneration: "1",
        };
        const rooms: string[] = [];
        const io = {
            in: vi.fn((room: string) => ({
                fetchSockets: async () => {
                    rooms.push(room);
                    return room === "session:session-1:account-1"
                        ? [{ data: { sessionPublisherAuthority: runnerProjection } }]
                        : [];
                },
            })),
        };
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: relayResponse("session.stop", envelope),
        }));
        const dispatch = createExternalActionDaemonDispatcher({
            io: io as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
            sessionPublisherPresence: { resolveProjectedCurrentPublisher: async () => ({
                accountId: runnerProjection.accountId,
                machineId: runnerProjection.machineId,
                sessionId: runnerProjection.sessionId,
                committedFence: new Date(runnerProjection.committedFenceMs),
            }) },
        });

        const result = await dispatch({
            actionId: "session.stop",
            envelope,
            principal,
        });
        expect(result).toEqual(dispatchedResponse(response("session.stop", envelope)));
        expect(rooms).toEqual(["session:session-1:account-1"]);
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `runner-machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        }));
    });

    it.each([
        { actionId: 'session.handoff', recap: true, method: EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 },
        { actionId: 'machines.services.logs.read', recap: false, method: RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW },
    ] as const)('relays a $actionId continuation to $method', async ({ actionId, recap, method }) => {
        const handoff = { sessionId: 'session-1', sourceMachineId: 'machine-1', targetMachineId: 'machine-2', recap: true as const };
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1, requestId: 'continued-action', target: { kind: 'machine', machineId: 'machine-1' },
            ...(recap ? { handoffAdmission: handoff } : {}),
            input: {},
        };
        const actor = { accountId: principal.accountId, authority: 'present_user' as const,
            authentication: { kind: 'account' as const, tokenEpoch: 0 } };
        const machine = { machineId: 'machine-1', installationId: 'installation-1',
            custodianAccountId: actor.accountId, actorAccountId: actor.accountId, encryptionMode: 'e2ee' as const, role: 'manage' as const };
        const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'test-authorization',
            binding: { accountId: actor.accountId, custodianAccountId: machine.custodianAccountId,
                accountEncryptionMode: 'e2ee', authentication: actor.authentication,
                machineId: machine.machineId, installationId: machine.installationId, serverIdentityId: 'server-1',
                actionId, target: envelope.target, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(recap ? { handoffAdmission: { ...handoff,
                    sourceInstallationId: machine.installationId, targetInstallationId: 'installation-2' } } : {}),
            },
        });
        const forwardRpc = vi.fn<ExternalActionForwardRpcCall>(async () => ({ ok: true, result: relayResponse(actionId, envelope) }));
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc, resolveMachine: async () => 'available' });
        const returnTo = { socketId: 'app-socket', requestId: 'app-request' };
        await expect(dispatch({ actionId, envelope, principal: actor, executionAuthorization, admittedMachine: machine }, {
            continuation: { returnTo, cancellation: { targetRequestId: 'daemon-request', signal: new AbortController().signal,
                onTargetSelected: () => {} } },
        })).resolves.toEqual(dispatchedResponse(response(actionId, envelope)));
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `machine-1:${method}`, continuationReturn: returnTo,
        }));
    });

    it("forwards request cancellation only after the exact target socket is selected", async () => {
        const records = capturePhaseRecords();
        const controller = new AbortController();
        const emit = vi.fn();
        const io = {
            to: vi.fn(() => ({ emit })),
        };
        const forwardRpc = vi.fn(async (params: Readonly<{
            cancellation?: Readonly<{
                targetRequestId: string;
                signal: AbortSignal;
                onTargetSelected: (target: Readonly<{ id: string }>) => void;
            }>;
        }>) => {
            if (!params.cancellation) throw new Error("expected cancellation");
            params.cancellation.onTargetSelected({ id: "machine-socket" });
            controller.abort();
            return { ok: false as const, error: "cancelled" };
        });
        const dispatch = createExternalActionDaemonDispatcher({
            io: io as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "session.message.send",
            envelope: {
                v: 1,
                requestId: 'request-aborted',
                target: { kind: "machine", machineId: "machine-1" },
                input: {},
            },
            principal,
        }, { signal: controller.signal })).resolves.toEqual({
            kind: "placement_error",
            code: "target_unavailable",
        });

        expect(io.to).toHaveBeenCalledWith("machine-socket");
        expect(emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, {
            requestId: expect.any(String),
        });
        expect(records.filter((record) => record.msg === '[external-action-phase]')).toMatchObject([{
            requestId: 'request-aborted',
            refusalBranch: 'aborted',
        }]);
    });

    it('leaves a submitted Session birth running when the HTTP request closes', async () => {
        const connection = new AbortController();
        const emit = vi.fn();
        const dispatch = createExternalActionDaemonDispatcher({
            io: { to: () => ({ emit }) } as never,
            resolveMachine: async () => 'available',
            forwardRpc: async ({ cancellation, onSubmittedUnknown }) => {
                cancellation?.onTargetSelected({ id: 'machine-socket' } as never);
                connection.abort();
                onSubmittedUnknown?.();
                return { ok: false, error: 'HTTP caller disconnected' };
            },
        });

        await expect(dispatch({ actionId: 'session.spawn_new', principal,
            envelope: { v: 1, requestId: 'birth-caller-disconnected',
                target: { kind: 'machine', machineId: 'machine-1' }, input: {} },
        }, { signal: connection.signal })).resolves.toEqual({
            kind: 'submitted_unknown', cause: { reason: 'daemon_acknowledgement_lost' },
        });
        expect(emit).not.toHaveBeenCalled();
    });

    it.each([false, true])('checks Account transport again before observing Session birth after rotation (%s)', async (rotateAfterSubmission) => {
        const envelope = {
            v: 2 as const,
            requestId: 'protected-birth-recovery',
            target: { kind: 'machine' as const, machineId: 'machine-1' },
            payload: { t: 'encrypted' as const, c: 'predecessor-ciphertext' },
        };
        const forwardRpc = vi.fn<ExternalActionForwardRpcCall>(async ({ callParams, cancellation, onSubmittedUnknown }) => {
            if (ExternalActionDaemonDispatchRequestSchema.parse(callParams).observeSessionBirth) {
                return { ok: false, error: 'Session birth is pending', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN };
            }
            cancellation?.onTargetSelected({ id: 'original-daemon' } as never);
            if (rotateAfterSubmission) {
                await db.account.update({ where: { id: principal.accountId }, data: { accountScopedWriteV2At: new Date() } });
            }
            onSubmittedUnknown?.();
            return { ok: false, error: 'Original daemon disconnected', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN };
        });
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc, resolveMachine: async () => 'available' });
        try {
            await expect(dispatch({ actionId: 'session.spawn_new', envelope, principal },
                { signal: new AbortController().signal })).resolves.toEqual({
                kind: 'submitted_unknown', cause: { reason: 'daemon_acknowledgement_lost' },
            });
            expect(forwardRpc).toHaveBeenCalledTimes(rotateAfterSubmission ? 1 : 2);
        } finally {
            if (rotateAfterSubmission) {
                await db.account.update({ where: { id: principal.accountId }, data: { accountScopedWriteV2At: null } });
            }
        }
    });

    it("preserves the daemon's authenticated V2 cancellation outcome after submission", async () => {
        const controller = new AbortController();
        const binding = {
            serverIdentityId: "srv_server-1",
            accountId: "account-1",
            credentialId: "00000000-0000-4000-8000-000000000001",
            actionId: "action.spec.get",
            requestId: "protected-cancellation",
            target: { kind: "machine" as const, machineId: "machine-1" },
        };
        const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding,
            input: { actionId: "session.message.send" },
            material: protectedMaterial,
            randomBytes: protectedRandomBytes,
        });
        const prepared = prepareExternalActionResponseV2({
            binding,
            request: envelope,
            executedMachineId: "machine-1",
            execution: {
                ok: false,
                errorCode: "cancelled",
                error: "cancelled",
                details: { outcomeUnknown: false },
            },
            material: protectedMaterial,
            randomBytes: protectedRandomBytes,
        });
        const emit = vi.fn();
        const io = { to: vi.fn(() => ({ emit })) };
        const forwardRpc = vi.fn(async (params: Readonly<{
            cancellation?: Readonly<{
                onTargetSelected: (target: Readonly<{ id: string }>) => void;
            }>;
        }>) => {
            if (!params.cancellation) throw new Error("expected cancellation");
            params.cancellation.onTargetSelected({ id: "machine-socket" });
            controller.abort();
            return {
                ok: true as const,
                result: createExternalActionDaemonDispatchResponse(prepared),
            };
        });
        const dispatch = createExternalActionDaemonDispatcher({
            io: io as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "action.spec.get",
            envelope,
            principal,
        }, { signal: controller.signal })).resolves.toEqual({
            kind: "response",
            prepared,
        });
        expect(emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, {
            requestId: expect.any(String),
        });
    });

    it.each([
        ['the frame of its request', null, true],
        ['another frame than its request', new Date(), false],
    ] as const)('delivers a reply that was on its way when the Account switched its write rule, in %s', async (_label, replyRule, delivered) => {
        const binding = { serverIdentityId: 'srv_server-1', accountId: 'account-1', credentialId: '00000000-0000-4000-8000-000000000001',
            actionId: 'action.spec.get', requestId: 'reply-over-switch', target: { kind: 'machine' as const, machineId: 'machine-1' } };
        const seal = (accountScopedWriteV2At: number | null) => sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }), binding, input: { actionId: 'session.message.send' },
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: protectedRandomBytes,
            material: { ...protectedMaterial, contentRoot: new Uint8Array(32).fill(3) } });
        const envelope = seal(null);
        const prepared = prepareExternalActionResponseV2({ binding, request: replyRule ? seal(replyRule.getTime()) : envelope, executedMachineId: 'machine-1',
            execution: { ok: true, result: {} }, material: { ...protectedMaterial, contentRoot: new Uint8Array(32).fill(3) }, randomBytes: protectedRandomBytes });
        // The computer confirms its key while it works on the request.
        const forwardRpc = vi.fn<ExternalActionForwardRpcCall>(async () => {
            await db.account.update({ where: { id: principal.accountId }, data: { accountScopedWriteV2At: new Date() } });
            return { ok: true, result: createExternalActionDaemonDispatchResponse(prepared) };
        });
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc, resolveMachine: async () => 'available' });
        try {
            await expect(dispatch({ actionId: 'action.spec.get', envelope, principal })).resolves.toEqual(delivered
                ? { kind: 'response', prepared } : { kind: 'submitted_unknown', cause: { reason: 'daemon_response_invalid' } });
            // A new request in the older frame is still refused.
            await expect(dispatch({ actionId: 'action.spec.get', envelope, principal })).resolves.toMatchObject({ kind: 'invalid_request' });
            expect(forwardRpc).toHaveBeenCalledOnce();
        } finally { await db.account.update({ where: { id: principal.accountId }, data: { accountScopedWriteV2At: null } }); }
    });

    it("preserves post-submission response loss as transport ambiguity", async () => {
        const envelope = {
            v: 2 as const,
            requestId: "protected-submitted-unknown",
            target: { kind: "machine" as const, machineId: "machine-1" },
            payload: { t: "encrypted" as const, c: "opaque" },
        };
        const forwardRpc = vi.fn(async (params: Readonly<{
            onSubmittedUnknown?: () => void;
        }>) => {
            params.onSubmittedUnknown?.();
            return { ok: false as const, error: "acknowledgement lost" };
        });
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "action.spec.get",
            envelope,
            principal,
        })).resolves.toEqual({ kind: "submitted_unknown", cause: { reason: 'daemon_acknowledgement_lost' } });
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            onSubmittedUnknown: expect.any(Function),
        }));
    });

    it("returns target_required when the server has no exact target", async () => {
        const records = capturePhaseRecords();
        const forwardRpc = vi.fn();
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        await expect(dispatch({
            actionId: "session.spawn_new",
            envelope: { v: 1, requestId: 'request-target-required', input: {} },
            principal,
        })).resolves.toEqual({ kind: "placement_error", code: "target_required" });
        expect(forwardRpc).not.toHaveBeenCalled();
        expect(records.filter((record) => record.msg === '[external-action-phase]')).toMatchObject([{
            requestId: 'request-target-required',
            refusalBranch: 'target_required',
        }]);
    });

    it("strips server-internal Link-grant admission fields so machineAdmission satisfies strict SocketRpcMachineAdmissionContextV1Schema", async () => {
        const { SocketRpcMachineAdmissionContextV1Schema } = await import('@happier-dev/protocol/machines/machineAccessV1');
        const envelope: ExternalActionRequestEnvelopeV1 = {
            v: 1,
            requestId: "link-guest-strict-admission",
            target: { kind: "machine", machineId: "owner-host" },
            input: { action: { pluginId: "happier.database", localId: "statement/run" }, input: {} },
        };
        let forwardedMachineAdmission: unknown;
        const forwardRpc = vi.fn(async (params: Readonly<{ machineAdmission?: unknown }>) => {
            forwardedMachineAdmission = params.machineAdmission;
            return { ok: true as const, result: relayResponse("action.invoke", envelope) };
        });
        const dispatch = createExternalActionDaemonDispatcher({
            io: {} as never,
            forwardRpc: forwardRpc as never,
            resolveMachine: async () => "available",
        });

        const outcome = await dispatch({
            actionId: "action.invoke",
            envelope,
            principal,
            admittedMachine: {
                actorAccountId: principal.accountId,
                custodianAccountId: "owner-account",
                machineId: "owner-host",
                installationId: "inst-owner",
                role: "use",
                encryptionMode: "plain",
                selectedInstallationPublicKey: new Uint8Array(32).fill(7),
                deploymentReadCarrierLinkGrant: true,
            } as never,
        });
        expect(outcome.kind).toBe("response");

        const parsed = SocketRpcMachineAdmissionContextV1Schema.safeParse(forwardedMachineAdmission);
        expect(parsed.success, parsed.success ? undefined : JSON.stringify(parsed.error.issues)).toBe(true);
        expect(forwardedMachineAdmission).not.toHaveProperty("selectedInstallationPublicKey");
        expect(forwardedMachineAdmission).not.toHaveProperty("deploymentReadCarrierLinkGrant");
    });

    it("deduplicates identical publisher projections and resolves distinct ones concurrently in resolveCurrentSessionPublisherFromServer", async () => {
        const makeProjection = (machineId: string, gen: string) => ({
            v: 1,
            accountId: "account-1",
            machineId,
            sessionId: "session-1",
            committedFenceMs: 1000,
            publisherGeneration: gen,
        });
        const sockets = [
            { data: { sessionPublisherAuthority: makeProjection("machine-stale-1", "1") } },
            { data: { sessionPublisherAuthority: makeProjection("machine-stale-1", "1") } }, // duplicate
            { data: { sessionPublisherAuthority: makeProjection("machine-stale-2", "2") } },
            { data: { sessionPublisherAuthority: makeProjection("machine-current", "3") } },
            { data: { sessionPublisherAuthority: makeProjection("machine-current", "3") } }, // duplicate
        ];
        const io = {
            in: () => ({
                fetchSockets: async () => sockets,
            }),
        } as unknown as Server;

        let inFlight = 0;
        let peakInFlight = 0;
        let totalCalls = 0;
        let waiting = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });

        const resolved = await resolveCurrentSessionPublisherFromServer({
            io,
            accountId: "account-1",
            sessionId: "session-1",
            presence: {
                async resolveProjectedCurrentPublisher({ projection: candidate }) {
                    const projection = readSessionPublisherAuthorityProjection({
                        [SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY]: candidate,
                    });
                    if (!projection) throw new Error("Expected a valid publisher projection");
                    totalCalls += 1;
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    waiting += 1;
                    if (waiting >= 3) release();
                    await Promise.race([gate, new Promise<void>(resolve => setTimeout(resolve, 40))]);
                    inFlight -= 1;
                    if (projection.machineId === "machine-current") {
                        return {
                            accountId: "account-1",
                            machineId: "machine-current",
                            sessionId: "session-1",
                            committedFence: new Date(projection.committedFenceMs),
                        };
                    }
                    return null;
                },
            },
        });

        expect(resolved?.machineId).toBe("machine-current");
        // BEFORE: 5 serial calls (peakInFlight === 1, totalCalls === 5).
        // AFTER: 3 distinct projections resolved in 1 concurrent wave (peakInFlight === 3, totalCalls === 3).
        expect(totalCalls).toBe(3);
        expect(peakInFlight).toBe(3);
    });
});

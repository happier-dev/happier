import { describe, expect, it } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import {
  authorizeMachineRpcRequest,
  readMachineRpcAdmissionCurrentOrThrow,
  type MachineRpcAdmissionBoundary,
  type MachineRpcAdmissionVerificationFailure,
} from './machineRpcAuthorization';

describe('Machine admission Home refusal translation', () => {
  it('retains the typed Home refusal through the reader and downstream RPC admission', async () => {
    const home = 'https://machine-admission.example.test';
    const context = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const method = `machine:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`;
    const input = { context, method, privateKey: tweetnacl.sign.keyPair().secretKey,
      daemonToken: 'daemon-token', serverHttpBaseUrl: home };
    const refusal = projectExternalActionHttpError('present_user_required');
    let response: { status: number; body: unknown } = { status: refusal.statusCode, body: refusal.payload };
    const app = fastify();
    app.post('/v1/machines/machine/admission/verify', async (request, reply) => {
      expect(request.headers.authorization).toBe('Bearer daemon-token');
      return reply.code(response.status).send(response.body);
    });
    // Only the Home HTTP transport is replaced; signing, parsing and both
    // admission adapters execute their real deterministic implementations.
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    try {
      let observed: MachineRpcAdmissionVerificationFailure | undefined;
      expect(await readMachineRpcAdmissionCurrentOrThrow(input, failure => { observed = failure; })).toBeNull();
      expect(observed).toMatchObject({ stage: 'response_status', status: 403,
        actionFailure: { ok: false, errorCode: 'present_user_required', error: 'present_user_required' } });

      const boundary: MachineRpcAdmissionBoundary = { machineId: context.machineId,
        resolveInstallationId: () => context.installationId,
        resolveCustodianAccountId: async () => context.custodianAccountId,
        resolveHomeServerIdentityId: async () => 'home',
        verifyMachineAdmission: verification => readMachineRpcAdmissionCurrentOrThrow({ ...input, ...verification }, verification.onFailure),
      };
      const request = { method, params: {}, machineAdmission: context, callerAuthority: 'account_automation' as const };
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false,
        errorCode: 'present_user_required', error: 'present_user_required',
        failureCause: { errorCode: 'present_user_required' } });

      response = { status: 403, body: { error: 'forbidden' } };
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false,
        admissionPredicate: 'machine_currentness' });

      response = { status: 409, body: { ok: false, errorCode: 'requester_account_material_unavailable',
        error: 'requester_account_material_unavailable', effectAttempted: false } };
      expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false,
        errorCode: 'requester_account_material_unavailable' });

      response = { status: 200, body: { v: 1, ok: true } };
      const admitted = await authorizeMachineRpcRequest(request, boundary);
      expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true });
    } finally {
      restoreHttp();
      await app.close();
    }
  });
});

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionRequestEnvelope,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1, createActionExecutor, wrapApiTokenEncryptionAccessV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { executeExternalAction } from './executeExternalAction';
import { createCliProjectAdmission } from '@/session/actions/cliActionDeps/projectAdmission';

describe('PAT custody for machines.services.* and projects.services.pin', () => {
  const serverIdentityId = 'srv_services_pat';
  const serverHttpBaseUrl = 'https://home.services.test';
  const machineId = 'machine-services-1';
  const target = { kind: 'machine', machineId } as const;
  const credentialId = '00000000-0000-4000-8000-000000000001';
  const principal = {
    accountId: 'requester-account',
    principalId: 'principal-services-1',
    credentialId,
    grant: API_TOKEN_FULL_GRANT_V1,
    authority: 'account_automation' as const,
  };
  const installationIdentity = tweetnacl.sign.keyPair();
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(17) };
  const publicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey);
  const wrappingSecret = new Uint8Array(32).fill(19);
  const access = wrapApiTokenEncryptionAccessV1({
    context: { serverIdentityId, accountId: principal.accountId, tokenId: credentialId, contentPublicKey: publicKey },
    wrappingSecret,
    contentPrivateKey: material.machineKey,
    randomBytes: length => new Uint8Array(length).fill(5),
  });

  const cases = [
    ['machines.services.watch', { serverId: serverIdentityId, machineId, candidateId: 'cand-1', expectedRevision: 'rev-1', lifecyclePurpose: 'development' }],
    ['machines.services.unwatch', { serverId: serverIdentityId, machineId, watchId: 'watch-1', expectedRevision: 'rev-1' }],
    ['machines.services.control', { serverId: serverIdentityId, machineId, serviceId: 'svc-1', expectedGeneration: 'gen-1', operation: 'restart' }],
    ['machines.services.logs.read', { serverId: serverIdentityId, machineId, serviceId: 'svc-1' }],
    ['projects.services.pin', { serverId: serverIdentityId, environmentId: 'env-1', pinned: true }],
  ] as const;

  const makeAdmission = () => createCliProjectAdmission(
    {
      serverId: serverIdentityId,
      serverIdentityId,
      serverHttpBaseUrl,
      credentials: undefined,
    },
    {
      projectHomeId: serverIdentityId,
      actionHomeId: serverIdentityId,
      executionRunActionFailure: (code, message, details) => ({
        ok: false,
        errorCode: code,
        error: message ?? code,
        ...(details === undefined ? {} : { details }),
      }),
    },
  );

  const makeAuthorization = (actionId: string, envelope: ExternalActionRequestEnvelope, mode: 'plain' | 'e2ee') => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: `root-${actionId}-${mode}`,
      binding: {
        accountId: principal.accountId,
        principalId: principal.principalId,
        custodianAccountId: principal.accountId,
        credentialId,
        grant: API_TOKEN_FULL_GRANT_V1,
        serverIdentityId,
        machineId,
        installationId: 'machine-installation-1',
        accountEncryptionMode: mode,
        actionId,
        requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target,
      },
    });
    Object.defineProperty(authorization, 'requesterHttpProjection', {
      enumerable: false,
      value: {
        accountId: principal.accountId,
        serverId: serverIdentityId,
        serverIdentityId,
        serverHttpBaseUrl,
        accountEncryptionMode: mode,
        isCurrent: async () => true,
        createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
      },
    });
    return Object.freeze(authorization);
  };

  it.each(cases.flatMap(([actionId, input]) => (['plain', 'e2ee'] as const).map(mode => [actionId, input, mode] as const)))(
    'opens requesterAccountProjection and passes projectAccountAdmission for %s (%s)',
    async (actionId, input, mode) => {
      const requestId = `req-${actionId}-${mode}`;
      const envelope: ExternalActionRequestEnvelope = mode === 'e2ee'
        ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { serverIdentityId, accountId: principal.accountId, credentialId, actionId, requestId, target },
            input,
            material,
            apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
            randomBytes: length => new Uint8Array(length).fill(7),
          })
        : { v: 1, requestId, target, input };

      const network = vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (mode === 'e2ee' && request.url?.endsWith('/v1/auth/api-tokens/encryption-access')) {
          return { status: 200, data: { v: 1, accountId: principal.accountId, tokenId: credentialId, encryptionAccess: access } };
        }
        throw new Error(`Unexpected network call: ${request.url}`);
      });

      const executor = createActionExecutor({});
      let admissionResult: Awaited<ReturnType<ReturnType<typeof makeAdmission>['projectAccountAdmission']>> | undefined;
      let sawProjection = false;
      const executed = vi.spyOn(executor, 'execute').mockImplementation(async (_id, _in, context?: ActionExecutorContext) => {
        sawProjection = context?.externalActionExecutionAuthorization?.requesterAccountProjection !== undefined;
        admissionResult = await makeAdmission().projectAccountAdmission(serverIdentityId, context);
        return { ok: true, result: { ok: true } };
      });

      try {
        const result = await executeExternalAction({
          currentServerId: serverIdentityId,
          verifyExecutionAuthorization: async () => true,
          externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
          resolveEncryption: async () => ({ serverIdentityId, material }),
          resolveTarget: async () => target,
          executor,
          actionId,
          envelope,
          principal,
          currentMachineId: machineId,
          currentInstallationId: 'machine-installation-1',
          executionAuthorization: makeAuthorization(actionId, envelope, mode),
        });
        expect(result.kind).toBe('response');
        expect(executed).toHaveBeenCalledTimes(1);
        expect(sawProjection).toBe(true);
        expect(admissionResult).toBeNull();
      } finally {
        executed.mockRestore();
        network.mockRestore();
      }
    },
  );

  it.each(cases)(
    'fails closed with project_requester_authority_unavailable for no-content E2EE PAT on %s',
    async (actionId, input) => {
      const requestId = `req-no-content-${actionId}`;
      const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: { serverIdentityId, accountId: principal.accountId, credentialId, actionId, requestId, target },
        input,
        material,
        randomBytes: length => new Uint8Array(length).fill(9),
      });

      const network = vi.spyOn(axios, 'request').mockImplementation(async request => {
        throw new Error(`No-content PAT must not fetch ${request.url}`);
      });

      const executor = createActionExecutor({});
      let admissionResult: Awaited<ReturnType<ReturnType<typeof makeAdmission>['projectAccountAdmission']>> | undefined;
      let sawProjection = true;
      const executed = vi.spyOn(executor, 'execute').mockImplementation(async (_id, _in, context?: ActionExecutorContext) => {
        sawProjection = context?.externalActionExecutionAuthorization?.requesterAccountProjection !== undefined;
        admissionResult = await makeAdmission().projectAccountAdmission(serverIdentityId, context);
        return admissionResult ?? { ok: true, result: { ok: true } };
      });

      try {
        const result = await executeExternalAction({
          currentServerId: serverIdentityId,
          verifyExecutionAuthorization: async () => true,
          externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
          resolveEncryption: async () => ({ serverIdentityId, material }),
          resolveTarget: async () => target,
          executor,
          actionId,
          envelope,
          principal,
          currentMachineId: machineId,
          currentInstallationId: 'machine-installation-1',
          executionAuthorization: makeAuthorization(actionId, envelope, 'e2ee'),
        });
        expect(result.kind).toBe('response');
        expect(executed).toHaveBeenCalledTimes(1);
        expect(sawProjection).toBe(false);
        expect(admissionResult).toMatchObject({
          ok: false,
          errorCode: 'project_requester_authority_unavailable',
          failureCause: {
            phase: 'project.requester_admission',
            errorCode: 'project_requester_authority_unavailable',
            nativeErrorReason: 'signed_root_projection',
          },
        });
        expect(network).not.toHaveBeenCalled();
      } finally {
        executed.mockRestore();
        network.mockRestore();
      }
    },
  );

  it.each(['plain', 'e2ee'] as const)(
    'exposes resolveMachineContentEncryptionContext on PAT requesterAccountProjection (%s)',
    async mode => {
      const [actionId, input] = cases[0]!;
      const requestId = `req-telemetry-machine-${mode}`;
      const envelope: ExternalActionRequestEnvelope = mode === 'e2ee'
        ? sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { serverIdentityId, accountId: principal.accountId, credentialId, actionId, requestId, target },
            input,
            material,
            apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
            randomBytes: length => new Uint8Array(length).fill(9),
          })
        : { v: 1, requestId, target, input };

      const network = vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (mode === 'e2ee' && request.url?.endsWith('/v1/auth/api-tokens/encryption-access')) {
          return { status: 200, data: { v: 1, accountId: principal.accountId, tokenId: credentialId, encryptionAccess: access } };
        }
        throw new Error(`Unexpected network call: ${request.url}`);
      });

      const executor = createActionExecutor({});
      let resolvedEncryptionMode: string | undefined;
      let capturedProjection: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>['requesterAccountProjection'] | undefined;
      const executed = vi.spyOn(executor, 'execute').mockImplementation(async (_id, _in, context?: ActionExecutorContext) => {
        capturedProjection = context?.externalActionExecutionAuthorization?.requesterAccountProjection;
        const machineContext = await capturedProjection?.resolveMachineContentEncryptionContext?.({
          id: machineId,
          kind: 'persistent',
          installationId: 'machine-installation-1',
          storageMode: mode,
          dataEncryptionKey: null,
        });
        resolvedEncryptionMode = machineContext?.encryptionMode;
        return { ok: true, result: { ok: true } };
      });

      try {
        const result = await executeExternalAction({
          currentServerId: serverIdentityId,
          verifyExecutionAuthorization: async () => true,
          externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
          resolveEncryption: async () => ({ serverIdentityId, material }),
          resolveTarget: async () => target,
          executor,
          actionId,
          envelope,
          principal,
          currentMachineId: machineId,
          currentInstallationId: 'machine-installation-1',
          executionAuthorization: makeAuthorization(actionId, envelope, mode),
        });
        expect(result.kind).toBe('response');
        expect(executed).toHaveBeenCalledTimes(1);
        expect(typeof capturedProjection?.resolveMachineContentEncryptionContext).toBe('function');
        expect(resolvedEncryptionMode).toBe(mode === 'plain' ? 'plain' : 'e2ee');
        // After the invocation settles and disposes the PAT key, machine key resolution fails closed.
        await expect(capturedProjection?.resolveMachineContentEncryptionContext?.({
          id: machineId,
          kind: 'persistent',
          installationId: 'machine-installation-1',
          storageMode: mode,
          dataEncryptionKey: null,
        })).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
      } finally {
        executed.mockRestore();
        network.mockRestore();
      }
    },
  );
});

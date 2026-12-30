import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionRequestEnvelope,
  type ExternalActionTargetV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1, createActionExecutor, wrapApiTokenEncryptionAccessV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { executeExternalAction } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';
import { createCliProjectAdmission } from '@/session/actions/cliActionDeps/projectAdmission';
import { projectInstalledCredentialsForCall, readRequesterActionCredentialRefusal } from '../sessionEncryption/requesterAccountActionProjection';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

describe('External Action PAT custody', () => {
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
  const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey;
  const publicKey = encodeBase64(contentPublicKey);
  // A full token proves its call by sealing it with the keys this computer's own sign-in holds.
  const resolveOwnEncryption = async () => ({ serverIdentityId,
    ...projectInstalledAccountEncryption({ token: 'installed', encryption: { ...material, publicKey: contentPublicKey } })!,
    resolveAuthenticatedOwnAccountId: async () => principal.accountId });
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

  const makeAuthorization = (actionId: string, envelope: ExternalActionRequestEnvelope, mode: 'plain' | 'e2ee',
    authorizedTarget: ExternalActionTargetV1 = target, custodianAccountId = principal.accountId) => {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: `root-${actionId}-${mode}`,
      binding: {
        accountId: principal.accountId,
        principalId: principal.principalId,
        custodianAccountId,
        credentialId,
        grant: API_TOKEN_FULL_GRANT_V1,
        serverIdentityId,
        machineId,
        installationId: 'machine-installation-1',
        accountEncryptionMode: mode,
        actionId,
        requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target: authorizedTarget,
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

  it('withholds PAT Account content when the attached Review’s Session custodian is another Account', async () => {
    const actionId = REVIEW_START_ACTION_ID_V1;
    const sessionId = 'c123456789012345678901234';
    const sessionTarget = { kind: 'session', sessionId } as const;
    const input = {
      sessionId, cwd: '/repo', scope: 'repository', instructions: 'Review this.',
      reviewers: [{ kind: 'model', launch: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        executionTarget: { serverId: serverIdentityId, machineId }, directory: { kind: 'path', path: '/repo' },
      } }],
    };
    const contentReads: string[] = [];
    const home = vi.spyOn(axios, 'request').mockImplementation(async request => {
      if (request.url?.endsWith('/v1/auth/api-tokens/encryption-access')) {
        contentReads.push(String(request.headers?.['x-test-root']));
        // The Home is allowed to throttle a valid credential read. The typed
        // result also stops this fixture before any Review can be written.
        return { status: 429, data: { error: 'rate_limited' } };
      }
      throw new Error(`Unexpected Home request: ${request.url}`);
    });

    const invoke = async (custodianAccountId: string) => {
      const requestId = `attached-review-${custodianAccountId}`;
      const binding = { serverIdentityId, accountId: principal.accountId, credentialId, actionId, requestId, target: sessionTarget };
      const envelope = sealExternalActionRequestV2({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding, input, material,
        apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
        randomBytes: tweetnacl.randomBytes,
      });
      const actionExecutor = createActionExecutor({});
      let installedContentRefusal: string | undefined;
      const response = await executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId, envelope, principal,
        currentServerId: serverIdentityId, currentMachineId: machineId, currentSessionId: sessionId,
        currentAccountId: custodianAccountId, currentInstallationId: 'machine-installation-1',
        executionAuthorization: makeAuthorization(actionId, envelope, 'e2ee', sessionTarget, custodianAccountId),
        verifyExecutionAuthorization: async () => true,
        externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        resolveEncryption: async () => ({ serverIdentityId, material }),
        resolveTarget: async () => sessionTarget,
        executor: { ...actionExecutor, async execute(id, data, context) {
          const credentials = projectInstalledCredentialsForCall(
            { token: 'fixture-installed', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
            context?.externalActionExecutionAuthorization,
          );
          if (credentials.encryption === null) installedContentRefusal = credentials.encryptionUnavailable?.errorCode;
          return await actionExecutor.execute(id, data, context);
        } },
      });
      if (response.kind !== 'response') throw new Error(`Unexpected Review dispatch result: ${response.kind}`);
      return {
        outcome: openExternalActionResponseV2({ envelope: response.prepared.response, request: envelope, binding, material }),
        installedContentRefusal,
      };
    };

    try {
      const foreign = await invoke('another-account');
      expect(foreign).toMatchObject({
        installedContentRefusal: 'client_required',
        outcome: { ok: false },
      });
      expect(contentReads).toEqual([]);
      const sameAccount = await invoke(principal.accountId);
      expect({ sameAccount, contentReads }).toMatchObject({
        sameAccount: { outcome: { ok: false, errorCode: 'rate_limited' } },
        contentReads: ['signed'],
      });
    } finally {
      home.mockRestore();
    }
  });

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
          receivingCustody: testAccountActionCustody,
          currentServerId: serverIdentityId,
          verifyExecutionAuthorization: async () => true,
          externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
          resolveEncryption: resolveOwnEncryption,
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
    'gives a no-content E2EE PAT nothing on another Account’s Machine, and refuses it unproven on its own, for %s',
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
        const run = (custodianAccountId?: string) => executeExternalAction({
          receivingCustody: testAccountActionCustody,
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
          executionAuthorization: makeAuthorization(actionId, envelope, 'e2ee', target, custodianAccountId),
        });
        const result = await run('machine-owner');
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
        const unproven = await run();
        if (unproven.kind !== 'response') throw new Error(`Unexpected dispatch result: ${unproven.kind}`);
        expect(openExternalActionResponseV2({ envelope: unproven.prepared.response, request: envelope, material,
          binding: { serverIdentityId, accountId: principal.accountId, credentialId, actionId, requestId, target } }))
          .toMatchObject({ ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } });
        expect(executed).toHaveBeenCalledTimes(1);
        expect(network).not.toHaveBeenCalled();
      } finally {
        executed.mockRestore();
        network.mockRestore();
      }
    },
  );

  it.each([
    { actionId: 'approval.request.list', input: { status: 'open' } },
    { actionId: 'discussion.attachment.read', input: { discussionId: 'discussion-1', messageId: 'message-1',
      blobId: '33333333-3333-4333-8333-333333333333' } },
    { actionId: 'action.invoke', input: { action: { pluginId: 'happier.database', localId: 'rows/read' }, input: { operation: 'rows.read' } } },
  ])('drops content access an older client sent for $actionId when another Account owns the Machine', async ({ actionId, input }) => {
    const machineMaterial = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(54) };
    const home = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200,
      data: { v: 1, accountId: principal.accountId, tokenId: credentialId, encryptionAccess: access } });
    const reads = vi.fn(async () => ({ ok: true as const, result: {} }));
    const invoke = async (custodianAccountId: string) => {
      const binding = { serverIdentityId, accountId: principal.accountId, credentialId, actionId,
        requestId: `content-access-${custodianAccountId}`, target };
      const envelope = sealExternalActionRequestV2({ writePolicy: 'invocation',
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material: machineMaterial,
        apiTokenContentAccess: { contentPublicKey: publicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
        randomBytes: tweetnacl.randomBytes,
      });
      const result = await executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId, envelope, principal, currentServerId: serverIdentityId, currentMachineId: machineId,
        currentInstallationId: 'machine-installation-1',
        executionAuthorization: makeAuthorization(actionId, envelope, 'e2ee', target, custodianAccountId),
        verifyExecutionAuthorization: async () => true,
        externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
        resolveEncryption: async () => ({ serverIdentityId,
          ...projectInstalledAccountEncryption({ token: 'installed', encryption: { ...machineMaterial,
            publicKey: tweetnacl.box.keyPair.fromSecretKey(machineMaterial.machineKey).publicKey } })!,
          resolveAuthenticatedOwnAccountId: async () => custodianAccountId }),
        resolveTarget: async () => target,
        // The same two owners the credentialed CLI executor asks before it dispatches an Action.
        executor: { execute: async (id, data, context) => {
          const credentials = projectInstalledCredentialsForCall(
            { token: 'fixture-installed', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) } },
            context?.externalActionExecutionAuthorization);
          return readRequesterActionCredentialRefusal(credentials, id, data) ?? await reads();
        } },
      });
      if (result.kind !== 'response') throw new Error(`Unexpected dispatch result: ${JSON.stringify(result)}`);
      return openExternalActionResponseV2({ envelope: result.prepared.response, request: envelope, binding, material: machineMaterial });
    };
    try {
      expect(await invoke('machine-owner')).toMatchObject({ ok: false, errorCode: 'client_required',
        details: { requiredFact: 'api_token_encryption_access' } });
      expect(home).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
      await invoke(principal.accountId);
      // On its own Account's Machine the proven call opens content without a copy of the key from Home.
      expect(home).not.toHaveBeenCalled();
      expect(reads).toHaveBeenCalledTimes(1);
    } finally { home.mockRestore(); }
  });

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
          managedMachineRef: null,
          metadata: null, metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0,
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
          receivingCustody: testAccountActionCustody,
          currentServerId: serverIdentityId,
          verifyExecutionAuthorization: async () => true,
          externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
          resolveEncryption: resolveOwnEncryption,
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
          managedMachineRef: null,
          metadata: null, metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0,
        })).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
      } finally {
        executed.mockRestore();
        network.mockRestore();
      }
    },
  );
});

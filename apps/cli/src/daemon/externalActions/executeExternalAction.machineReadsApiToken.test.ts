import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { MachineGuardPolicyV1Schema } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerDaemonMachineGuardRpcHandlers } from '@/rpc/handlers/daemonMachineGuard';
import { registerDaemonProcessesRpcHandlers } from '@/rpc/handlers/daemonProcesses';
import type { GuardViewRequester } from '@/daemon/guard/view/guardWatch';
import type { ProcessRequester } from '@/daemon/processes/view/projectMachineProcesses';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

function createJwt(sub: string): string {
  return `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
}

function createFakeGuardView() {
  return {
    policy: MachineGuardPolicyV1Schema.parse({}),
    policyRevision: 1,
    state: {
      v: 1 as const,
      capabilities: {
        memoryPressure: { status: 'available' as const },
        ceiling: { status: 'available' as const },
        keepAwake: { modes: ['off' as const, 'on' as const] },
      },
      keepAwakeHolding: false,
    },
    ladder: {
      steps: [],
      excluded: [],
      summary: {
        candidatesBytes: 0,
        inUseBytes: 0,
        workingBytes: 0,
        workingSessions: 0,
        notHappiersBytes: 0,
        leftAloneSessions: 0,
      },
    },
    othersWorkCount: 0,
    idle: [],
    leftBehind: { count: 0, footprintBytes: 0 },
    keepAwake: { holding: false, workingSessions: 0 },
    recentActivity: [],
    recentActivityOthers: 0,
  };
}

function createFakeProcessesAnswer(machineId: string) {
  return {
    v: 1 as const,
    machineId,
    capturedAtMs: 1_700_000_000_000,
    state: 'live' as const,
    platform: 'linux' as const,
    evidenceModel: 'fenced' as const,
    owners: [],
    leftBehind: [],
    totals: {
      happier: { memoryBytes: 128_000_000, cpuPercent: 1.5, processCount: 0 },
      leftBehind: { memoryBytes: 0, cpuPercent: 0, processCount: 0 },
    },
  };
}

describe('SDK / API-token machine reads (machines.guard.get & machines.processes.list)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupHost(params: Readonly<{
    homeId: string;
    machineId: string;
    installationId: string;
    custodianAccountId: string;
    serverHttpBaseUrl: string;
    environmentReadable?: boolean;
  }>) {
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(41));
    const credentials = { token: createJwt(params.custodianAccountId), encryption: null };
    const handlers = new Map<string, RpcHandler<any, any>>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    const rpcTarget = {
      serverId: params.homeId,
      machineId: params.machineId,
      installationId: params.installationId,
      custodianAccountId: params.custodianAccountId,
    };

    const guardRequesters: GuardViewRequester[] = [];
    const processRequesters: Array<{ accountId: string; isCustodian: boolean; envReadable: boolean }> = [];

    registerDaemonMachineGuardRpcHandlers(registrar, {
      target: () => rpcTarget,
      guard: {
        readView: async (requester) => {
          guardRequesters.push(requester);
          return createFakeGuardView();
        },
        watch: async () => ({ changed: false }),
        watchWarnings: async () => ({ changed: false }),
      },
      activity: {
        list: async () => ({ v: 1, entries: [], hiddenOtherUsersCount: 0 }),
        read: async () => null,
        append: async () => { throw new Error('unused'); },
        markUndone: async () => { throw new Error('unused'); },
        revision: () => '0',
        subscribe: () => () => {},
      } as never,
      keepRunning: async () => ({ status: 'not_pending' }),
    });

    registerDaemonProcessesRpcHandlers(registrar, {
      target: () => rpcTarget,
      view: {
        list: async (_input: unknown, requester: ProcessRequester) => {
          const envReadable = await requester.canReadEnvironment?.({
            serverId: params.homeId,
            environmentId: 'private-environment',
          }) ?? false;
          processRequesters.push({
            accountId: requester.accountId,
            isCustodian: requester.accountId === requester.custodianAccountId,
            envReadable,
          });
          return createFakeProcessesAnswer(params.machineId);
        },
        get: async () => ({ row: null }),
        check: async () => ({ v: 1, checkedAtMs: 1, items: [] }),
        watch: async () => ({ changed: false }),
        dispose: () => {},
      } as never,
    });

    const executor = createCliActionExecutor({
      credentials,
      token: credentials.token,
      mode: 'plain',
      ctx: null,
      sessionId: 'cli-global',
      serverId: params.homeId,
      serverIdentityId: params.homeId,
      serverHttpBaseUrl: params.serverHttpBaseUrl,
      externalActionMachineInstallationId: params.installationId,
      externalActionMachineRequestPrivateKey: installation.secretKey,
      machineActionDirectTargetTransport: {
        machineId: params.machineId,
        invoke: async (method, request, options) => {
          const handler = handlers.get(method);
          if (!handler) throw new Error(`Missing handler for ${method}`);
          const rpcContext: RpcHandlerContext = {
            signal: options?.signal ?? new AbortController().signal,
            ...(options?.localActionContext ? { localActionContext: options.localActionContext } : {}),
            ...(options?.rpcContext ?? {}),
          };
          return await handler(request, rpcContext);
        },
      },
    });

    const http = vi.spyOn(axios, 'request').mockImplementation(async (request) => {
      if (request.url === `${params.serverHttpBaseUrl}/v1/deployments/environments/access`) {
        expect(Object.keys(request.headers ?? {}).some((name) => name.toLowerCase() === 'authorization')).toBe(false);
        const token = request.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const signature = request.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        expect(typeof token).toBe('string');
        expect(typeof signature).toBe('string');
        expect(verifyExternalActionMachineRequestV1({
          authorizationToken: String(token),
          effectActionId: 'machines.processes.list',
          target: { kind: 'machine', machineId: params.machineId },
          installationId: params.installationId,
          requestId: 'api-token-processes-list',
          method: 'POST',
          path: '/v1/deployments/environments/access',
          body: request.data,
          publicKey: installation.publicKey,
          signature: String(signature),
        })).toBe(true);
        return {
          status: 200,
          data: {
            ok: true,
            items: params.environmentReadable
              ? [{ environmentId: 'private-environment', read: true, deploy: false }]
              : [],
          },
        };
      }
      throw new Error(`Unexpected axios.request: ${request.method} ${request.url}`);
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
      throw new Error('Unexpected requester Account content read');
    });

    return {
      installation,
      credentials,
      executor,
      guardRequesters,
      processRequesters,
      http,
      get,
    };
  }

  it.each(['plain', 'e2ee'] as const)(
    'admits API-token machines.guard.get and machines.processes.list for custodian and shared-machine guest ($0)',
    async (accountEncryptionMode) => {
      const homeId = 'srv_api_token_machine_reads';
      const machineId = 'machine-api-token';
      const installationId = 'inst-api-token';
      const serverHttpBaseUrl = 'https://api-token-reads.test';
      const target = { kind: 'machine' as const, machineId };
      const host = setupHost({
        homeId,
        machineId,
        installationId,
        custodianAccountId: 'owner',
        serverHttpBaseUrl,
        environmentReadable: true,
      });

      const invokeApiToken = async (args: Readonly<{
        actionId: 'machines.guard.get' | 'machines.processes.list';
        accountId: string;
        role: 'use' | 'manage';
        requestId: string;
      }>) => {
        // Both ends hold the caller's own Account key: a full token on the computer of the same encrypted Account.
        const installed = projectInstalledAccountEncryption({ token: createJwt(args.accountId),
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(43) } })!;
        const { material } = installed;
        const credentialId = args.accountId === 'owner'
          ? '00000000-0000-4000-8000-000000000001'
          : '00000000-0000-4000-8000-000000000002';
        const encryptionBinding = {
          serverIdentityId: homeId,
          accountId: args.accountId,
          credentialId,
          actionId: args.actionId,
          requestId: args.requestId,
          target,
        };
        const input = { machineId };
        const envelope = ExternalActionRequestEnvelopeSchema.parse(
          accountEncryptionMode === 'e2ee'
            ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: encryptionBinding,
                material,
                input,
                randomBytes: tweetnacl.randomBytes,
              })
            : { v: 1, requestId: args.requestId, target, input },
        );
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1,
          token: `home-api-token-${args.accountId}`,
          binding: {
            ...encryptionBinding,
            principalId: `principal-${args.accountId}`,
            grant: API_TOKEN_FULL_GRANT_V1,
            custodianAccountId: 'owner',
            accountEncryptionMode,
            admittedMachineRole: args.role,
            machineId,
            installationId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          },
        });

        const response = await executeExternalAction({
          receivingCustody: testAccountActionCustody,
          actionId: args.actionId,
          envelope,
          principal: {
            accountId: args.accountId,
            principalId: `principal-${args.accountId}`,
            credentialId,
            authority: 'account_automation',
            grant: API_TOKEN_FULL_GRANT_V1,
          },
          currentServerHttpBaseUrl: serverHttpBaseUrl,
          currentMachineId: machineId,
          currentAccountId: 'owner',
          currentServerId: homeId,
          currentInstallationId: installationId,
          executionAuthorization: authorization,
          externalActionMachineRequestPrivateKey: host.installation.secretKey,
          machineAdmission: {
            machineId,
            installationId,
            actorAccountId: args.accountId,
            custodianAccountId: 'owner',
            role: args.role,
            encryptionMode: accountEncryptionMode,
          },
          verifyExecutionAuthorization: async () => true,
          isInstallationCurrent: () => true,
          resolveEncryption: accountEncryptionMode === 'e2ee'
            ? async () => ({ serverIdentityId: homeId, material: installed.material,
                accountContentEncryption: installed.accountContentEncryption })
            : undefined,
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials: host.credentials }),
          executor: host.executor,
          prepareRequesterAccountContext: () => {
            throw new Error('API-token machine read must not request full Account sign-in');
          },
        });
        expect(response, JSON.stringify(response)).toMatchObject({ kind: 'response' });
        if (response.kind !== 'response') throw new Error('Expected response');
        return envelope.v === 2
          ? openExternalActionResponseV2({ envelope: response.response, request: envelope, binding: encryptionBinding, material })
          : 'execution' in response.response
            ? response.response.execution
            : null;
      };

      const ownerGuard = await invokeApiToken({
        actionId: 'machines.guard.get',
        accountId: 'owner',
        role: 'manage',
        requestId: 'api-token-guard-owner',
      });
      expect(ownerGuard, JSON.stringify(ownerGuard)).toMatchObject({ ok: true, result: { policyRevision: 1 } });

      const memberGuard = await invokeApiToken({
        actionId: 'machines.guard.get',
        accountId: 'member',
        role: 'use',
        requestId: 'api-token-guard-member',
      });
      expect(memberGuard, JSON.stringify(memberGuard)).toMatchObject({ ok: true, result: { policyRevision: 1 } });

      expect(host.guardRequesters).toEqual([
        { serverId: homeId, accountId: 'owner', machineId, installationId, isCustodian: true },
        { serverId: homeId, accountId: 'member', machineId, installationId, isCustodian: false },
      ]);

      const ownerProcesses = await invokeApiToken({
        actionId: 'machines.processes.list',
        accountId: 'owner',
        role: 'manage',
        requestId: 'api-token-processes-list',
      });
      expect(ownerProcesses, JSON.stringify(ownerProcesses)).toMatchObject({ ok: true, result: { state: 'live' } });

      const memberProcesses = await invokeApiToken({
        actionId: 'machines.processes.list',
        accountId: 'member',
        role: 'use',
        requestId: 'api-token-processes-list',
      });
      expect(memberProcesses, JSON.stringify(memberProcesses)).toMatchObject({ ok: true, result: { state: 'live' } });

      expect(host.processRequesters).toEqual([
        { accountId: 'owner', isCustodian: true, envReadable: true },
        { accountId: 'member', isCustodian: false, envReadable: true },
      ]);
      expect(host.http).toHaveBeenCalledTimes(2);
      expect(host.get).not.toHaveBeenCalled();
    },
  );

  it('still refuses cross-person mismatch, unverified API tokens, and unretained spoofed roots', async () => {
    const homeId = 'srv_api_token_machine_reads_refuse';
    const machineId = 'machine-api-token-refuse';
    const installationId = 'inst-api-token-refuse';
    const serverHttpBaseUrl = 'https://api-token-refuse.test';
    const target = { kind: 'machine' as const, machineId };
    const host = setupHost({
      homeId,
      machineId,
      installationId,
      custodianAccountId: 'owner',
      serverHttpBaseUrl,
    });

    for (const actionId of ['machines.guard.get', 'machines.processes.list'] as const) {
      const requestId = `refuse-${actionId}`;
      const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input: { machineId } });
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'home-api-token-foreign',
        binding: {
          serverIdentityId: homeId,
          accountId: 'foreign-account',
          principalId: 'foreign-principal',
          credentialId: 'foreign-cred',
          grant: API_TOKEN_FULL_GRANT_V1,
          custodianAccountId: 'owner',
          accountEncryptionMode: 'plain',
          admittedMachineRole: 'use',
          machineId,
          installationId,
          actionId,
          requestId,
          target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        },
      });

      // 1) Cross-person machineAdmission mismatch fails closed at ingress.
      const mismatched = await executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId,
        envelope,
        principal: {
          accountId: 'foreign-account',
          principalId: 'foreign-principal',
          credentialId: 'foreign-cred',
          authority: 'account_automation',
          grant: API_TOKEN_FULL_GRANT_V1,
        },
        currentServerHttpBaseUrl: serverHttpBaseUrl,
        currentMachineId: machineId,
        currentAccountId: 'owner',
        currentServerId: homeId,
        currentInstallationId: installationId,
        executionAuthorization: authorization,
        externalActionMachineRequestPrivateKey: host.installation.secretKey,
        machineAdmission: {
          machineId,
          installationId,
          actorAccountId: 'other-account',
          custodianAccountId: 'owner',
          role: 'use',
          encryptionMode: 'plain',
        },
        verifyExecutionAuthorization: async () => true,
        isInstallationCurrent: () => true,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: host.credentials }),
        executor: host.executor,
      });
      expect(mismatched).toMatchObject({
        kind: 'response',
        response: { execution: { ok: false } },
      });

      // 2) Unauthorized / revoked API token (verifyExecutionAuthorization = false) fails closed.
      const unverified = await executeExternalAction({
        receivingCustody: testAccountActionCustody,
        actionId,
        envelope,
        principal: {
          accountId: 'foreign-account',
          principalId: 'foreign-principal',
          credentialId: 'foreign-cred',
          authority: 'account_automation',
          grant: API_TOKEN_FULL_GRANT_V1,
        },
        currentServerHttpBaseUrl: serverHttpBaseUrl,
        currentMachineId: machineId,
        currentAccountId: 'owner',
        currentServerId: homeId,
        currentInstallationId: installationId,
        executionAuthorization: authorization,
        externalActionMachineRequestPrivateKey: host.installation.secretKey,
        machineAdmission: {
          machineId,
          installationId,
          actorAccountId: 'foreign-account',
          custodianAccountId: 'owner',
          role: 'use',
          encryptionMode: 'plain',
        },
        verifyExecutionAuthorization: async () => false,
        isInstallationCurrent: () => true,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: host.credentials }),
        executor: host.executor,
      });
      expect(unverified).toMatchObject({
        kind: 'response',
        response: { execution: { ok: false, errorCode: 'not_authenticated' } },
      });

      // 3) Unretained/spoofed authorization directly passed to executor is refused with project_requester_authority_unavailable.
      const spoofed = await host.executor.execute(actionId, { machineId }, {
        surface: 'api',
        externalActionExecutionAuthorization: authorization,
        externalActionTarget: target,
      });
      expect(spoofed).toMatchObject({
        ok: false,
        errorCode: 'project_requester_authority_unavailable',
      });
    }

    expect(host.guardRequesters).toEqual([]);
    expect(host.processRequesters).toEqual([]);
  });
});

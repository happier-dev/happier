import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import nacl from 'tweetnacl';
import { ActionsSettingsV1Schema, createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openMachineOwnerShareStatementV1, updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { createCliActionInventoryDeps } from '@/session/actions/cliActionDeps/createCliActionInventoryDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { listBuiltInHappierTools } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createChangeTitleToolHandler } from '@/agent/tools/happierTools/createChangeTitleToolHandler';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile, getServerProfile, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readStoredCredentials, readStoredCredentialsForServerId, updateSettings, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { resolveActionCliCredentialTarget } from '@/cli/actions/actionServerTarget';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { consumeDeferredCliApprovalResult } from '@/session/actions/approvals/deferredResult';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';

let app: FastifyInstance | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { restore?.(); restore = undefined; await app?.close(); app = undefined; });

describe('Machine access headless Action transport', () => {
  it.each([
    { originProfileId: 'receiver-profile', savedDescriptor: true, targetHome: 'srv_machine_access', expected: 'unsupported_operation' },
    { originProfileId: 'creator-profile', savedDescriptor: true, targetHome: 'srv_machine_access', expected: 'unsupported_operation' },
    { originProfileId: 'receiver-profile', savedDescriptor: false, targetHome: 'srv_machine_access', expected: 'unsupported_operation' },
    { originProfileId: 'receiver-profile', savedDescriptor: true, targetHome: 'srv_other_home', expected: 'server_target_mismatch' },
  ])('replays approved key preparation for $originProfileId, descriptor=$savedDescriptor, target=$targetHome',
    async ({ originProfileId, savedDescriptor, targetHome, expected }) => {
      await withTempDir('machine-access-approval-home-', async home => {
        const scope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        try {
          scope.patch({ HAPPIER_HOME_DIR: home });
          reloadConfiguration();
          const serverId = 'receiver-profile';
          const serverIdentityId = 'srv_machine_access';
          const serverHttpBaseUrl = 'https://machine-access.test';
          if (savedDescriptor) await seedTestServerProfile({ id: serverId, homeId: serverIdentityId, serverUrl: serverHttpBaseUrl });
          const machineId = 'owner-machine';
          const actionId = 'machines.access.prepareKeys';
          const token = 'fixture-token';
          const credentials = { token, encryption: null };
          let request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
            createdBy: { surface: 'system' }, requestedSurface: 'cli', actionId,
            actionArgs: { serverId: targetHome, machineId: 'shared-machine' }, summary: 'Prepare secure machine access',
            decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
              serverId: originProfileId, serverIdentityId, accountId: 'owner', machineId, actionId, requestId: 'key-ask' } });
          app = fastify();
          let censusReads = 0;
          app.get('/v1/machines/shared-machine/data-key-envelopes', async (_, reply) => {
            censusReads++;
            return reply.code(501).send();
          });
          await app.ready();
          restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
          const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            ...createAccountServerActionDeps({ token, credentials, serverId, serverIdentityId, serverHttpBaseUrl }),
            approvalsGet: async () => structuredClone(request),
            approvalsUpdate: async ({ request: next, expectedStatus }) => {
              const transition = decideApprovalRequestTransition(request, next, { expectedStatus });
              if (transition.ok) request = ApprovalRequestV2Schema.parse(next);
              return transition;
            },
            isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({ accountId: 'owner', machineId, serverId,
              resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
              resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
              isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }),
            }),
          });
          const replay = await executor.replayApprovedApprovalRequest({ artifactId: 'approval', callerAuthority: 'present_user' });
          expect(request, JSON.stringify(replay)).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: expected } });
          expect(censusReads).toBe(expected === 'unsupported_operation' ? 1 : 0);
        } finally { scope.restore(); reloadConfiguration(); }
      });
    });

  it('dispatches CLI machines.list for the owner beside key-pending Machines with withheld metadata', async () => {
    await withTempDir('machine-inventory-dispatch-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const previousExitCode = process.exitCode;
      let restoreStdout: (() => void) | undefined;
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        const serverId = 'inventory-dispatch-home';
        const homeId = 'srv_inventory_dispatch';
        const origin = 'https://inventory-dispatch.example.test';
        await seedTestServerProfile({ id: serverId, homeId, serverUrl: origin });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob', session: 'fixture-inventory-owner' })).toString('base64url')}.signature`;
        const secret = new Uint8Array(32).fill(9);
        const credentials = { token, encryption: { type: 'legacy' as const, secret } };
        const codec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret });
        const access = { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' };
        const own = MachinePublishedRowV1Schema.parse({ id: 'own-machine', managedMachineRef: null,
          metadata: codec.encodeStored(MachinePublishedMetadataV1Schema.parse({ host: 'own-computer', platform: 'linux',
            happyCliVersion: 'test', homeDir: '/home/bob', happyHomeDir: '/home/bob/.happier' })),
          metadataVersion: 1, daemonState: null, daemonStateVersion: 0, storageMode: 'e2ee', access,
          active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null });
        const pending = MachinePublishedRowV1Schema.parse({ ...own, id: 'shared-key-pending', metadata: null,
          access: { ...access, custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', accessState: 'key_pending' } });
        app = fastify();
        let inventoryReads = 0;
        app.get('/v1/machines', async request => {
          expect(request.headers.authorization).toBe(`Bearer ${token}`);
          inventoryReads++;
          return [pending, own];
        });
        await app.ready();
        restore = installAxiosFastifyAdapter({ app, origin });
        let output = '';
        // HTTP, stored credentials and stdout are the boundaries; CLI binding,
        // credentialed dispatch, inventory parsing and content opening stay real.
        const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...rest: unknown[]) => {
          output += String(chunk);
          // Both write overloads end with an optional completion callback.
          rest.find((value): value is () => void => typeof value === 'function')?.();
          return true;
        });
        restoreStdout = () => stdout.mockRestore();
        await handleActionsCommand(['invoke', 'machines.list', '--server-id', serverId,
          '--input-json', JSON.stringify({ serverId: homeId }), '--request-id', 'net-inventory-dispatch', '--json'], {
          readCredentialsFn: async () => credentials,
          readCredentialsForServerIdFn: async requested => requested === serverId ? credentials : null,
        });
        expect(JSON.parse(output), output).toMatchObject({ ok: true, data: { items: [
          { serverId: homeId, machineId: pending.id, access: { accessState: 'key_pending' } },
          { serverId: homeId, machineId: own.id, label: 'own-computer', access: { role: 'manage', accessState: 'ready' } },
        ] } });
        expect(inventoryReads).toBe(1);
      } finally {
        restoreStdout?.(); process.exitCode = previousExitCode;
        scope.restore(); reloadConfiguration();
      }
    });
  });
  it('keeps class-aware guest access readable when Home adds a projection field', async () => {
    const origin = 'http://access.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
    const custodian = { accountId: 'owner', displayName: 'Owner' };
    const legacyAccess = { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready' };
    // Redacted R43 signed Home response, with the original access fields and values.
    const scopedAccess = { ...legacyAccess, effectiveAccessClass: 'full', sessionStart: 'scoped' };
    const response = { machineId: 'shared-machine', custodian, canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [] };
    let includeNewProjection = false;
    app = fastify();
    app.get('/v1/machines/shared-machine/access', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      if (Object.keys(request.query as object).length === 0) return { ...response, access: legacyAccess };
      expect(request.query).toEqual({ includeAccessClass: '1' });
      return { ...response, custodian: includeNewProjection ? { ...custodian, futureDisplayField: true } : custodian, access: scopedAccess };
    });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token, serverId: 'home', serverHttpBaseUrl: origin }),
    });
    const target = { serverId: 'home', machineId: 'shared-machine' };
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'guest' } as const;

    expect(await executor.execute('machines.access.grants.list', target, context))
      .toEqual({ ok: true, result: { ...response, access: legacyAccess } });
    const classAwareTarget = { ...target, includeAccessClass: true as const };
    const expected = { ok: true, result: { ...response, access: scopedAccess } };
    expect(await executor.execute('machines.access.grants.list', classAwareTarget, context)).toEqual(expected);
    includeNewProjection = true;
    expect(await executor.execute('machines.access.grants.list', classAwareTarget, context)).toEqual(expected);
  });

  it.each(['alice', 'bob'])('executes the presence setup dependency for owner/Manage requester %s', async accountId => {
    app = fastify();
    const transitions = { v: 1, revision: 2, offline: null, online: { revision: 2, occurredAt: 1000 } };
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    app.get('/v1/machines/machine/presence', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.query).toEqual({});
      return { kind: 'present', machineId: 'machine', transitions };
    });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    const executor = createActionExecutor({
      ...createAccountServerActionDeps({ token, serverId: 'home', serverHttpBaseUrl: 'http://access.test' }),
    } as unknown as ActionExecutorDeps);
    expect(await executor.execute('machines.presence.read', { serverId: 'home', machineId: 'machine' }, {
      surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: accountId,
    })).toEqual({ ok: true, result: { kind: 'present', machineId: 'machine', transitions } });
  });

  it.each(['https', 'local-dial-alias'] as const)('admits a portable Home target after preparing a restored profile without a saved descriptor (%s)', async basis => {
    await withTempDir('requester-machine-access-home-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        const serverUrl = basis === 'https' ? 'https://access.test' : 'http://happier-agent-qa-l12-c.localhost:3019';
        const dialUrl = basis === 'https' ? serverUrl : 'http://127.0.0.1:49933';
        const profile = await addServerProfile({ name: 'restored-profile', serverUrl, webappUrl: serverUrl,
          ...(dialUrl !== serverUrl ? { localServerUrl: dialUrl } : {}), use: true });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', session: 'fixture-restored-account' })).toString('base64url')}.signature`;
        await writeCredentialsTokenOnlyForServerId(profile.id, { token });
        reloadConfiguration();
        expect(await resolveServerProfileHomeIdentityId(profile.id)).toBeNull();
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
          expect(String(input)).toBe(`${dialUrl}/v1/features/authenticated`);
          expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
          return Response.json({ features: {},
          capabilities: { serverIdentity: { serverIdentityId: 'srv_requester_home' } },
          homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_requester_home', canonicalServerUrl: serverUrl,
            revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
        }));
        const prepared = await resolveActionCliCredentialTarget({ requestedServerId: null, deps: {
          readCredentialsFn: readStoredCredentials, readCredentialsForServerIdFn: readStoredCredentialsForServerId,
          getServerProfileFn: getServerProfile,
        } });
        expect(prepared.serverIdentityId).toBe('srv_requester_home');
        expect(await resolveServerProfileHomeIdentityId(profile.id)).toBe('srv_requester_home');
        app = fastify();
        let reads = 0;
        app.get('/v1/machines/machine/access', async request => {
          expect(request.headers.authorization).toBe(`Bearer ${token}`);
          reads++;
          return { machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
            access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [] };
        });
        await app.ready();
        restore = installAxiosFastifyAdapter({ app, origin: dialUrl });
        const executor = createCliActionExecutorFromCredentials({ credentials: prepared.credentials!,
          serverId: profile.id, serverIdentityId: prepared.serverIdentityId, serverApiUrl: dialUrl,
          pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
        });
        for (const serverId of [profile.id, 'srv_requester_home']) {
          const result = await executor.execute('machines.access.grants.list', { serverId: 'srv_requester_home', machineId: 'machine' },
            { surface: 'cli', authority: 'present_user', serverId });
          expect(result, JSON.stringify(result))
            .toMatchObject({ ok: true, result: { machineId: 'machine', canManage: false, access: { role: 'use', accessState: 'ready' } } });
        }
        expect(reads).toBe(2);
        expect(await executor.execute('machines.access.grants.list', { serverId: 'srv_other_home', machineId: 'machine' },
          { surface: 'cli', authority: 'present_user', serverId: profile.id }))
          .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
          [profile.id]: { ...settings.servers![profile.id], homeConnectionDescriptor: undefined, homeConnectionDescriptorAuthority: undefined },
        } }));
        expect(await executor.execute('machines.access.grants.list', { serverId: 'srv_requester_home', machineId: 'machine' },
          { surface: 'cli', authority: 'present_user', serverId: profile.id }))
          .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        expect(reads).toBe(2);
      } finally { vi.unstubAllGlobals(); scope.restore(); reloadConfiguration(); }
    });
  });
  it('returns qualified accessible inventory through the incumbent captured-endpoint owner', async () => {
    app = fastify();
    app.get('/v1/machines', async request => {
      expect(request.headers.authorization).toBe('Bearer test-token');
      return [
        { id: 'local', metadata: JSON.stringify({ host: 'coordinator' }), active: true, revokedAt: null, replacedByMachineId: null },
        { id: 'remote', metadata: JSON.stringify({ host: 'remote-builder' }), active: true, revokedAt: null, replacedByMachineId: null },
        { id: 'shared', metadata: null, active: false, revokedAt: null, replacedByMachineId: null,
          access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'e2ee', accessState: 'key_pending' } },
      ];
    });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    const deps = createCliActionInventoryDeps({ token: 'test-token', sessionId: '', mode: 'plain', ctx: null });
    // These read Actions consume only inventory dependencies; all inventory and
    // option projection logic stays real beneath the HTTP boundary.
    const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    expect(await runWithServerHttpBaseUrl('http://access.test', () => executor.execute('machines.list', { serverId: 'home' }, context)))
      .toMatchObject({ ok: true, result: { items: [
        { serverId: 'home', machineId: 'local', label: 'coordinator', active: true },
        { serverId: 'home', machineId: 'remote', label: 'remote-builder', active: true },
        { serverId: 'home', machineId: 'shared', active: false, access: { accessState: 'key_pending' } },
      ] } });
    expect(await runWithServerHttpBaseUrl('http://access.test', () => executor.execute('action.options.resolve', {
      actionId: 'session.spawn_new', fieldPath: 'executionTarget.machineId',
      executionTarget: { serverId: 'home' },
    }, context))).toMatchObject({ ok: true, result: { options: [
      { value: 'local', label: 'coordinator' }, { value: 'remote', label: 'remote-builder' },
      { value: 'shared', label: 'shared' },
    ] } });
    expect(await runWithServerHttpBaseUrl('http://access.test', () => deps.machinesList({ serverId: 'home', refresh: true }, context)))
      .toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ serverId: 'home', machineId: 'shared', active: false, access: expect.objectContaining({ accessState: 'key_pending' }) }),
      ]) });
  });
  it('preserves the Home present-user refusal in the CLI grant JSON', async () => {
    app = fastify();
    app.put('/v1/machines/machine/access', async (_, reply) => reply.code(403).send({ error: 'present_user_required' }));
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'test-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' }),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'machines.access.grant.set': ['cli'] },
      }),
    });
    const stdout = captureStdoutJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await handleActionsCommand(['invoke', 'machines.access.grant.set', '--input-json', JSON.stringify({
        serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view',
      }), '--json'], {
        readCredentialsFn: async () => ({ token: 'test-token', encryption: null }),
        createExecutorFn: () => ({
          execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, surface: 'cli', authority: 'present_user', serverId: 'home' }),
          resolveSessionTarget: async () => { throw new Error('Unexpected Session resolution for a Machine grant'); },
        }),
      });
      expect(stdout.json()).toMatchObject({ ok: false, error: { code: 'present_user_required' } });
    } finally { stdout.restore(); process.exitCode = previousExitCode; }
  });
  it('asks once from a paired terminal without a daemon and leaves the share when the app approves', async () => {
    await withTempDir('machine-leave-cli-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const previousExitCode = process.exitCode;
      const stdout = captureStdoutJsonOutput();
      const serverId = 'leave-machine-home';
      const serverIdentityId = 'srv_leave_machine_home';
      const endpoint = 'https://leave-machine.test';
      const accountId = 'recipient';
      const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
      const terminalCredentials = { token: `header.${payload}.paired-terminal`, encryption: null, credentialProvenance: 'stored_session' as const };
      const appCredentials = { token: `header.${payload}.app-sign-in`, encryption: null };
      const grants = new Set([accountId, 'another-recipient']);
      let approvalCreates = 0;
      let deletes = 0;
      let restoreFetch: (() => void) | undefined;
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        await seedTestServerProfile({ id: serverId, homeId: serverIdentityId, serverUrl: endpoint });
        app = fastify();
        const features = registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId });
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
        restoreFetch = () => fetch.mockRestore();
        app.addHook('onRequest', async request => {
          if (request.method === 'POST' && request.url === '/v1/artifacts') approvalCreates++;
        });
        const artifacts = registerPlainArtifactRoutes(app, accountId);
        app.delete('/v1/machines/shared-machine/access', async (request, reply) => {
          deletes++;
          if (request.headers.authorization !== `Bearer ${appCredentials.token}`) {
            return reply.code(403).send({ error: 'present_user_required' });
          }
          expect(request.body).toEqual({});
          grants.delete(accountId);
          return { kind: 'left', effectiveAccess: 'none' };
        });
        await app.ready();
        restore = installAxiosFastifyAdapter({ app, origin: endpoint });
        await handleActionsCommand(['invoke', 'machines.access.leave', '--server-id', serverId,
          '--input-json', JSON.stringify({ serverId: serverIdentityId, machineId: 'shared-machine' }), '--json'], {
          readCredentialsFn: async () => terminalCredentials,
          readCredentialsForServerIdFn: async requested => requested === serverId ? terminalCredentials : null,
        });

        const output = stdout.json();
        expect(output, JSON.stringify({ output, deletes, approvalCreates })).toMatchObject({
          ok: true, data: { kind: 'approval_request_created', artifactId: expect.any(String) },
        });
        const artifactId = (output as { data: { artifactId: string } }).data.artifactId;
        expect(approvalCreates).toBe(1);
        expect(artifacts.read(artifactId)).toBeDefined();
        expect(deletes).toBe(0);
        expect(grants.has(accountId)).toBe(true);

        const appAccountPort = createAccountServerActionDeps({
          credentials: appCredentials, token: appCredentials.token, serverId, serverIdentityId, serverHttpBaseUrl: endpoint,
        });
        const { executor: appExecutor } = createCliActionExecutorHarness({
          credentials: appCredentials, token: appCredentials.token, serverId, serverIdentityId, serverHttpBaseUrl: endpoint,
          sessionId: 'cli-global', mode: 'plain', ctx: null,
        }, {
          machineAccessAction: appAccountPort.machineAccessAction,
          isApprovalExecutionOriginCurrent: async ({ origin }) => origin.accountId === accountId && origin.serverIdentityId === serverIdentityId,
        });
        const decided = await appExecutor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
          surface: 'ui', authority: 'present_user', serverId, serverIdentityId, runtimeAccountId: accountId,
        });
        expect(decided, JSON.stringify({ decided, deletes })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(deletes).toBe(1);
        expect([...grants]).toEqual(['another-recipient']);
      } finally {
        restoreFetch?.(); stdout.restore(); process.exitCode = previousExitCode;
        scope.restore(); reloadConfiguration();
      }
    });
  });

  it('keeps a removal request open when the Home refuses the terminal that approved it', async () => {
    let requests = 0;
    app = fastify();
    app.delete('/v1/machines/machine/access', async (_, reply) => { requests++; return reply.code(403).send({ error: 'present_user_required' }); });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    const save = (request: unknown) => { stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))); };
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createAccountServerActionDeps({ token: 'test-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' }),
      actionAutomations: createEmptyActionAutomationPort('alice'),
      isApprovalExecutionOriginCurrent: async () => true,
      admitOpenApprovalDecision: () => ({ kind: 'local' }),
      approvalsCreate: async ({ request }) => { save(request); return { artifactId: 'approval' }; },
      approvalsGet: async () => stored ?? null,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored!, request, { expectedStatus });
        if (!transition.ok) return transition;
        save(request);
        return { ok: true };
      },
    });
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
      serverIdentityId: 'srv_home', runtimeAccountId: 'alice', actionRequestId: 'remove-share' } as const;
    expect(await executor.execute('machines.access.grant.remove',
      { serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' } }, context))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const asked = stored;
    expect(await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, context))
      .toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
    expect(requests).toBe(1);
    expect({ ...stored, updatedAtMs: asked?.updatedAtMs }).toEqual(asked);
  });
  it('returns a pending Machine grant from CLI --yes without sending a decision', async () => {
    const actionId = 'machines.access.grant.set';
    const artifactId = 'machine-grant-approval';
    const input = { serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view' };
    const claims = { sub: 'owner', tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } };
    const token = 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';
    const receipt = ApprovalRequestGetResultV1Schema.parse({
      artifactId, canAllow: false,
      queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore',
        boundedBy: artifactId, hydratedTranscripts: false },
      request: { v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: input,
        summary: 'Grant Machine access', approval: { flow: 'deferred', result: 'required' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
          serverId: 'home', actionId, requestId: 'machine-grant-request' } },
    });
    const socket = await createRequesterCurrentnessSocketHarness();
    const stdout = captureStdoutJsonOutput();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previousExitCode = process.exitCode;
    const executeApproval = vi.fn<Parameters<typeof consumeDeferredCliApprovalResult>[1]['execute']>(async requested => {
      if (requested === 'approval.request.get') return { ok: true, result: receipt };
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    });
    try {
      await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), '--yes', '--json'], {
        readCredentialsFn: async () => ({ token, encryption: null }),
        createExecutorFn: ({ onApprovalRequested }) => ({
          execute: async (requested, args, context) => {
            // The daemon returns the pending receipt. CLI flag handling, approval consumption and output are real.
            expect(requested).toBe(actionId);
            expect(args).toEqual(input);
            return consumeDeferredCliApprovalResult({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId } },
              { onApprovalRequested, token, serverHttpBaseUrl: socket.serverUrl, execute: executeApproval, context });
          },
          resolveSessionTarget: async () => { throw new Error('Unexpected Session resolution for a Machine grant'); },
        }),
      });
      expect(stdout.json()).toMatchObject({ ok: true, data: { kind: 'approval_request_created', artifactId, actionId } });
      expect(executeApproval).toHaveBeenCalledWith('approval.request.get', { artifactId }, expect.anything());
      expect(executeApproval).not.toHaveBeenCalledWith('approval.request.decide', expect.anything(), expect.anything());
    } finally {
      stdout.restore(); stderr.mockRestore(); process.exitCode = previousExitCode;
      await socket.close();
    }
  });
  it('executes grant/set/remove and self leave through the declared qualified route', async () => {
    app = fastify();
    const principal = { kind: 'account', accountId: 'bob' } as const;
    const grant = { machineId: 'machine', principal, level: 'view' } as const;
    let saved = false;
    app.get('/v1/machines/machine/access', async request => {
      expect(request.query).toEqual({});
      return { machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
        access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] };
    });
    app.put('/v1/machines/machine/access', async request => {
      expect(request.headers.authorization).toBe('Bearer test-token');
      expect(request.body).toEqual({ principal, level: 'view' });
      saved = true;
      return { kind: 'saved', grant, readiness: 'ready', canPrepareKeys: false };
    });
    app.delete('/v1/machines/machine/access', async request => {
      if (Object.keys(request.body as object).length === 0) return { kind: 'left', effectiveAccess: 'none' };
      expect(request.body).toEqual({ principal });
      saved = false;
      return { kind: 'removed', effectiveAccess: 'use' };
    });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"machines.access.grants.list": Object.keys(ActionSurfaceSchema.shape), "machines.access.grant.set": Object.keys(ActionSurfaceSchema.shape), "machines.access.grant.remove": Object.keys(ActionSurfaceSchema.shape), "machines.access.leave": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...createAccountServerActionDeps({ token: 'test-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' }),

    } as unknown as ActionExecutorDeps);
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    const target = { serverId: 'home', machineId: 'machine' };
    expect(await executor.execute('machines.access.grants.list', target, context))
      .toMatchObject({ ok: true, result: { machineId: 'machine', canManage: true, access: { accessState: 'ready' } } });
    for (const surface of ['agent', 'mcp'] as const) {
      const tools = listBuiltInHappierTools({ surface, actionsSettings: null, isActionEnabled: () => true });
      const direct = tools.find(tool => tool.actionId === 'machines.access.grant.set');
      const toolName = direct?.name ?? 'action_execute';
      expect(tools.some(tool => tool.name === toolName)).toBe(true);
      const bridge = createActionToolExecutorBridge({ executor, surface, actionsSettings: null });
      expect(await dispatchBuiltInHappierTool({ toolName, surface, sessionId: '', actionsSettings: null,
        args: direct ? { ...target, principal, level: 'view' } : { actionId: 'machines.access.grant.set', input: { ...target, principal, level: 'view' } },
        deps: { executeActionByToolName: bridge.executeActionByToolName,
          changeTitle: createChangeTitleToolHandler({ executor, surface }) },
      })).toEqual({ ok: true, result: { kind: 'saved', grant, readiness: 'ready', canPrepareKeys: false } });
      expect(saved).toBe(true);
    }
    expect(await executor.execute('machines.access.grant.set', { ...target, principal, level: 'view' }, context))
      .toEqual({ ok: true, result: { kind: 'saved', grant, readiness: 'ready', canPrepareKeys: false } });
    expect(saved).toBe(true);
    expect(await executor.execute('machines.access.grant.remove', { ...target, principal }, context))
      .toEqual({ ok: true, result: { kind: 'removed', effectiveAccess: 'use' } });
    expect(saved).toBe(false);
    expect(await executor.execute('machines.access.leave', target, context))
      .toEqual({ ok: true, result: { kind: 'left', effectiveAccess: 'none' } });
    expect(await executor.execute('machines.access.grant.set', { ...target, serverId: 'foreign', principal, level: 'view' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(saved).toBe(false);
  });
  it('writes and removes a direct share through the owner metadata socket', async () => {
    const socket = await createRequesterCurrentnessSocketHarness();
    try {
      const accountId = 'alice';
      const machineId = 'machine';
      const installationId = 'installation';
      const serverIdentityId = 'srv_machine_share';
      const principal = { kind: 'account', accountId: 'bob' } as const;
      const secret = new Uint8Array(32).fill(11);
      const token = 'header.' + Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url') + '.signature';
      const codec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret });
      let metadataVersion = 1;
      let metadataWriteAvailable = true;
      let metadata = codec.encodeStored({
        host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier',
      });
      const row = () => ({ id: machineId, installationId, storageMode: 'e2ee', metadata, metadataVersion,
        daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null, keyBasis: { dataEncryptionKey: null, metadataVersion, daemonStateVersion: 0 },
        access: { custodian: { accountId, displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } });
      socket.server.on('connection', connection => {
        connection.on('machine-update-metadata', (input, ack) => {
          expect(input).toMatchObject({ machineId, expectedVersion: metadataVersion, expectedDataEncryptionKey: null });
          if (!metadataWriteAvailable) { ack({ result: 'error' }); return; }
          metadata = input.metadata;
          ack({ result: 'success', version: ++metadataVersion, metadata });
        });
      });
      app = fastify();
      const state: string[] = [];
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
      app.get('/v1/machines/machine', async () => ({ machine: row() }));
      app.put('/v1/machines/machine/access', async request => {
        const { level } = request.body as { level: string };
        state.push(level);
        return { kind: 'saved', grant: { machineId, principal, level }, readiness: 'ready', canPrepareKeys: false };
      });
      app.delete('/v1/machines/machine/access', async () => {
        state.push('removed');
        return { kind: 'removed', effectiveAccess: 'none' };
      });
      await app.ready();
      const serverHttpBaseUrl = 'http://owner-access.test';
      restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
      const deps = createAccountServerActionDeps({ token, credentials: { token, encryption: { type: 'legacy', secret } },
        serverId: 'home', serverIdentityId, serverHttpBaseUrl });
      const target = { serverId: 'home', machineId };
      const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
      const read = async () => {
        const opened = MachinePublishedMetadataV1Schema.parse(codec.decodeStored(metadata));
        return openMachineOwnerShareStatementV1(opened.ownerShareStatement, { homeId: serverIdentityId, accountId, machineId, installationId },
          deriveAccountContentRootV2(secret));
      };
      for (const [level, role] of [['admin', 'manage'], ['view', 'use']] as const) {
        expect(await deps.machineAccessAction!({ actionId: 'machines.access.grant.set', input: { ...target, principal, level }, context })).toMatchObject({ kind: 'saved' });
        expect((await read())?.[role]?.accountIds).toEqual(['bob']);
      }
      metadataWriteAvailable = false;
      expect(await deps.machineAccessAction!({ actionId: 'machines.access.grant.set', input: { ...target, principal, level: 'admin' }, context }))
        .toMatchObject({ ok: false, errorCode: 'machine_owner_share_write_incomplete',
          error: 'Sharing is incomplete. Retry the same operation.', effectAttempted: true });
      expect((await read())?.use?.accountIds).toEqual(['bob']);
      metadataWriteAvailable = true;
      // Without the owner's keys the computer keeps the older share, so the answer can't be "saved".
      const keyless = createAccountServerActionDeps({ token, credentials: { token, encryption: null },
        serverId: 'home', serverIdentityId, serverHttpBaseUrl });
      expect(await keyless.machineAccessAction!({ actionId: 'machines.access.grant.set', input: { ...target, principal, level: 'admin' }, context }))
        .toMatchObject({ ok: false, errorCode: 'machine_owner_share_write_incomplete', effectAttempted: true });
      expect(await deps.machineAccessAction!({ actionId: 'machines.access.grant.remove', input: { ...target, principal }, context })).toMatchObject({ kind: 'removed' });
      expect(await read()).toBeNull();
      expect(state).toEqual(['admin', 'view', 'admin', 'admin', 'removed']);
    } finally { await socket.close(); }
  });

  it("lets somebody who manages the computer share it through the computer's own check", async () => {
    const socket = await createRequesterCurrentnessSocketHarness();
    try {
      const identity = { homeId: 'srv_manager_share', accountId: 'alice', machineId: 'machine', installationId: 'installation' };
      const principal = { kind: 'account', accountId: 'bob' } as const;
      const manager = nacl.box.keyPair();
      const dataKey = nacl.randomBytes(32);
      const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes });
      const callerKey = encodeBase64(envelope);
      const jwt = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
      const contentRoot = nacl.randomBytes(32);
      const base = { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' };
      const stored = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored(base);
      let metadata: Record<string, unknown> = base;
      let metadataVersion = 1;
      const port: MachineMetadataFieldPortV1 = {
        read: async () => ({ status: 'ready', metadata, metadataVersion }),
        compareAndSwap: async input => { metadata = input.metadata; return { status: 'applied', metadata, metadataVersion: ++metadataVersion }; },
      };
      const read = () => openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot);
      await updateMachineOwnerShareStatementV1({ port, identity, contentRoot, randomBytes: nacl.randomBytes,
        change: { principal: { kind: 'account', accountId: 'mona' }, role: 'manage' } });
      const own = { principal: { kind: 'account', accountId: 'mona' }, level: 'admin' };
      let grants: { principal: { kind: string; accountId: string }; level: string }[] = [own];
      const custodian = { accountId: identity.accountId, displayName: 'Alice' };
      const access = { custodian, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' };
      const listed = () => ({ machineId: identity.machineId, custodian, access, canManage: true, ownDirectGrant: true, ownAccessSources: [],
        grants: grants.map(grant => ({ machineId: identity.machineId, ...grant, display: { name: 'Bob' }, readiness: 'key_pending',
          audience: [], removal: { losesAccessAccountIds: [] } })) });
      let delivered = 0;
      const { registerDaemonMachineOwnerShareRpcHandlers } = await import('@/rpc/handlers/daemonMachineOwnerShare');
      const computer = new RpcHandlerManager({ scopePrefix: identity.machineId, localMachineId: identity.machineId,
        encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey', logger: () => {},
        authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: identity.machineId,
          resolveInstallationId: () => identity.installationId, resolveCustodianAccountId: async () => identity.accountId,
          resolveHomeServerIdentityId: async () => identity.homeId, verifyMachineAdmission: async () => true,
          readOwnerShareCustody: () => ({ installed: { token: jwt(identity.accountId) }, read: async () => ({
            accountId: identity.accountId, contentRoot, statement: metadata.ownerShareStatement, metadataVersion }) }),
        }, source === 'authenticated_home_socket' ? source : undefined) });
      registerDaemonMachineOwnerShareRpcHandlers(computer, { machineId: identity.machineId, randomBytes: nacl.randomBytes,
        readOwner: async () => ({ identity, contentRoot }), captureMetadataPort: () => port,
        readGrants: async () => listed(), deliverKeys: async () => { delivered++; } });
      let online = true;
      socket.server.on('connection', connection => {
        connection.on(SOCKET_RPC_EVENTS.CALL, async (request, ack) => {
          if (!online) { ack({ ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' }); return; }
          ack({ ok: true, result: await computer.handleRequest({ ...request, machineAdmission: { ...identityStamp, metadataVersion } },
            undefined, 'authenticated_home_socket') });
        });
      });
      const identityStamp = { machineId: identity.machineId, installationId: identity.installationId, custodianAccountId: identity.accountId,
        actorAccountId: 'mona', role: 'manage' as const, encryptionMode: 'e2ee' as const };
      app = fastify();
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
      app.get('/v1/machines/machine', async () => ({ machine: { id: identity.machineId, installationId: identity.installationId, storageMode: 'e2ee',
        metadata: stored, metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: callerKey,
        keyBasis: { dataEncryptionKey: callerKey, metadataVersion: 1, daemonStateVersion: 0 }, active: true, activeAt: Date.now(),
        revokedAt: null, replacedByMachineId: null, access } }));
      app.get('/v1/machines/machine/access', async () => listed());
      app.put('/v1/machines/machine/access', async request => {
        const { level } = request.body as { level: string };
        grants = [own, { principal, level }];
        return { kind: 'saved', grant: { machineId: identity.machineId, principal, level }, readiness: 'key_pending', canPrepareKeys: false };
      });
      app.delete('/v1/machines/machine/access', async () => { grants = [own]; return { kind: 'removed', effectiveAccess: 'none' }; });
      await app.ready();
      const serverHttpBaseUrl = 'http://manager-access.test';
      restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
      const token = jwt('mona');
      const deps = createAccountServerActionDeps({ token,
        credentials: { token, encryption: { type: 'dataKey', publicKey: manager.publicKey, machineKey: manager.secretKey } },
        serverId: 'home', serverIdentityId: identity.homeId, serverHttpBaseUrl });
      const target = { serverId: 'home', machineId: identity.machineId };
      const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
      const set = (level: 'view' | 'admin') => deps.machineAccessAction!({ actionId: 'machines.access.grant.set', input: { ...target, principal, level }, context });
      expect(await set('view')).toMatchObject({ kind: 'saved' });
      expect((await read())?.use?.accountIds).toEqual(['bob']);
      expect((await read())?.manage?.accountIds).toEqual(['mona']);
      expect(delivered).toBe(1);
      online = false;
      expect(await set('admin')).toMatchObject({ ok: false, errorCode: 'machine_owner_share_write_incomplete', effectAttempted: true });
      expect((await read())?.use?.accountIds).toEqual(['bob']);
      online = true;
      expect(await set('admin')).toMatchObject({ kind: 'saved' });
      expect((await read())?.manage?.accountIds).toEqual(expect.arrayContaining(['mona', 'bob']));
      expect(await deps.machineAccessAction!({ actionId: 'machines.access.grant.remove', input: { ...target, principal }, context })).toMatchObject({ kind: 'removed' });
      expect((await read())?.manage?.accountIds).toEqual(['mona']);
      // Without this Account's keys nobody can ask the computer, so the answer can't be "saved".
      const keyless = createAccountServerActionDeps({ token, credentials: { token, encryption: null },
        serverId: 'home', serverIdentityId: identity.homeId, serverHttpBaseUrl });
      expect(await keyless.machineAccessAction!({ actionId: 'machines.access.grant.set', input: { ...target, principal, level: 'view' }, context }))
        .toMatchObject({ ok: false, errorCode: 'machine_owner_share_write_incomplete', effectAttempted: true });
      expect((await read())?.use ?? null).toBeNull();
    } finally { await socket.close(); }
  });

  it('keeps a foreign Manage grant committed without delivering the Machine owner key', async () => {
    app = fastify();
    const principal = { kind: 'account', accountId: 'bob' } as const;
    const grant = { machineId: 'machine', principal, level: 'view' } as const;
    const manager = nacl.box.keyPair();
    const dataKey = nacl.randomBytes(32);
    const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes });
    const callerDataEncryptionKey = encodeBase64(envelope);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'manager' })).toString('base64url')}.signature`;
    const content = { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored({
      host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier',
    }), metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    let permissionWrites = 0;
    let censusReads = 0;
    app.put('/v1/machines/machine/access', async request => {
      expect(request.body).toEqual({ principal, level: 'view' });
      permissionWrites++;
      return { kind: 'saved', grant, readiness: 'key_pending', canPrepareKeys: true };
    });
    app.get('/v1/machines/machine/data-key-envelopes', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.query).toEqual({ state: 'action_required' });
      censusReads++;
      // Another holder may have repaired the pending member since the grant response.
      return { machineId: 'machine', custodianAccountId: 'alice', encryptionMode: 'e2ee',
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(envelope), callerDataEncryptionKey, nextCursor: null,
        content, recipients: [] };
    });
    app.get('/v1/machines/machine', async () => ({ machine: { id: 'machine', ...content, dataEncryptionKey: callerDataEncryptionKey,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } }));
    app.get('/v1/machines/machine/access', async () => ({ malformed: true }));
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"machines.access.prepareKeys": Object.keys(ActionSurfaceSchema.shape), "machines.access.grant.set": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createAccountServerActionDeps({ token,
      credentials: { token, encryption: { type: 'dataKey', publicKey: manager.publicKey, machineKey: manager.secretKey } },
      serverId: 'home', serverHttpBaseUrl: 'http://access.test' }),
    } as unknown as ActionExecutorDeps);
    const target = { serverId: 'home', machineId: 'machine' };
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home' } as const;
    expect(await executor.execute('machines.access.prepareKeys', target, context))
      .toEqual({ ok: true, result: { kind: 'pending_holder' } });
    expect(permissionWrites).toBe(0);
    expect(await executor.execute('machines.access.grant.set', { ...target, principal, level: 'view' }, context))
      .toMatchObject({ ok: false, errorCode: 'machine_owner_share_write_incomplete' });
    expect(permissionWrites).toBe(1);
    expect(censusReads).toBe(1);
  });
});

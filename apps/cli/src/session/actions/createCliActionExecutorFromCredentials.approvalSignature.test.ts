import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationHttpPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { accountSettingsParse } from '@happier-dev/protocol';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import type { StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';

it.each(['same key', 'changed key'] as const)('replays a PAT Session-target approval with %s and preserves its signed principal', async scenario => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-pat-approval-signature-' }, async () => {
    const app = Fastify();
    const home = 'http://pat-signature.test';
    const accountId = 'signature-owner';
    const homeId = 'srv_signature-home';
    const serverId = configuration.activeServerId;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(8));
    const currentKeys = scenario === 'same key' ? keys : installationKeyPairFixture(new Uint8Array(32).fill(9));
    const target = { kind: 'session', sessionId: 'source-session' } as const;
    const actionInput = { v: 1, teamId: 'team-1', membershipId: 'membership-1' };
    const effectRequest = bindHomeDomainActionHttpRequestV1('teams.members.remove', actionInput);
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId });
    expect(features.capabilities.serverIdentity.serverIdentityId).toBe(homeId);
    registerPlainArtifactRoutes(app, accountId);
    const artifactUpdateHeaders: Array<Readonly<{ url: string; headers: Readonly<Record<string, string | string[] | undefined>> }>> = [];
    app.addHook('onRequest', async request => {
      if (request.method === 'POST' && /^\/v1\/artifacts\/(?!read$)[^/]+$/u.test(request.url)) {
        artifactUpdateHeaders.push({ url: request.url, headers: request.headers });
      }
    });
    let machineReads = 0;
    app.get('/v1/machines/source-machine', async () => {
      machineReads++;
      return { machine: { id: 'source-machine', kind: 'persistent', active: true, managedMachineRef: null, installationId: 'source-installation',
        installationPublicKey: Buffer.from(currentKeys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(currentKeys.publicKey).toString('base64url'), revokedAt: null, replacedByMachineId: null } };
    });
    let effects = 0;
    let effectHeaders: Readonly<Record<string, string | string[] | undefined>> | undefined;
    let effectSignatureValid = false;
    app.route({ method: effectRequest.method, url: effectRequest.path, handler: async request => {
      expect(request.body).toEqual(effectRequest.body);
      effectHeaders = request.headers;
      const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      effectSignatureValid = typeof signature === 'string' && verifyExternalActionMachineRequestV1({ authorizationToken: 'signed-invocation',
        effectActionId: 'teams.members.remove', target, installationId: 'source-installation', requestId: 'signed-proposal',
        method: request.method, path: request.url, body: request.body, signature, publicKey: keys.publicKey });
      effects++;
      return { status: 'removed', membershipId: 'membership-1' };
    } });
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    try {
      await runWithServerHttpBaseUrl(home, async () => {
        const store = createCliApprovalsArtifactStore({ credentials, serverId, serverHttpBaseUrl: home,
          getAccountEncryptionMode: async () => 'plain' });
        const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['teams.members.remove'] },
          // Naming the Action answers its approval question; the token's own Ask first still asks.
          actionPolicy: { 'teams.members.remove': { approvalRequiredSurfaces: ['api'] } },
          targets: null, approve: false, origins: [], models: null,
          permissionModes: null, create: null });
        const authorization = { v: 1 as const, token: 'signed-invocation', binding: { serverIdentityId: homeId,
          accountId, principalId: accountId, accountEncryptionMode: 'plain' as const,
          credentialId: '00000000-0000-4000-8000-000000000001',
          machineId: 'source-machine', custodianAccountId: accountId, installationId: 'source-installation',
          actionId: 'teams.members.remove' as const, requestId: 'signed-proposal', requestEnvelopeDigest: 'a'.repeat(43), target, grant } };
        // HTTP is the substituted boundary. Both proposal creation and the CLI
        // decision retain the real Artifact, provenance and signature owners.
        const producer = createActionExecutor({ ...createAccountServerActionDeps({ token: credentials.token, serverId,
          serverHttpBaseUrl: home, isCredentialCurrent: async () => true }),
          actionAutomations: createActionAutomationHttpPortV1({ accountId, request: async (path, request) => {
            const response = await app.inject({ method: request.method, url: path, payload: JSON.stringify(request.body),
              headers: { 'content-type': 'application/json' } });
            expect(response.statusCode).toBe(200);
            return response.json();
          } }),
          approvalsCreate: store.approvalsCreate, readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['teams.members.remove']: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }) });
        const created = await producer.execute('teams.members.remove', actionInput, {
          surface: 'api', authority: 'account_automation', serverId, serverIdentityId: homeId,
          defaultSessionMachineId: 'source-machine',
          runtimeAccountId: accountId, actionCaller: { kind: 'host' }, actionRequestId: 'signed-proposal',
          externalActionCredential: { accountId, principalId: accountId, credentialId: authorization.binding.credentialId, grant },
          externalActionTarget: target, externalActionExecutionAuthorization: authorization,
          signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
            authorizationToken: authorization.token, actionId, input, target, privateKey: keys.secretKey }),
        });
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        if (!created.ok || !created.result || typeof created.result !== 'object' || !('artifactId' in created.result)
          || typeof created.result.artifactId !== 'string') throw new Error('approval_artifact_required');
        const artifactId = created.result.artifactId;
        const proposal = await store.approvalsGet({ artifactId, serverId });
        expect(proposal).toMatchObject({ v: 2, executionOriginV1: { accountId, serverIdentityId: homeId,
          machineId: 'source-machine', target, actionId: 'teams.members.remove', caller: { kind: 'host' },
          externalActionExecutionAuthorization: { token: authorization.token } } });
        expect(proposal?.v === 2 && proposal.executionOriginV1.externalActionInputSignature).toBeTruthy();
        const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverIdentityId: homeId,
          serverApiUrl: home, readCredentials: async () => credentials,
          externalActionMachineRequestPrivateKey: currentKeys.secretKey, externalActionMachineInstallationId: 'source-installation',
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) });
        const requestId = 'c5a4921b-2e93-48a5-b597-0182968b9829';
        const trace = vi.spyOn(logger, 'debug').mockImplementation(() => {});
        let phases: unknown[] = [];
        const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'cli', authority: 'present_user', actionRequestId: requestId }).finally(() => {
            phases = trace.mock.calls.filter(([message]) => message === '[ActionApproval] origin phase');
            trace.mockRestore();
          });
        expect(phases).toEqual(expect.arrayContaining([
          ['[ActionApproval] origin phase', expect.objectContaining({ requestId, phase: 'approval.cli.credentialed_factory', status: 'completed' })],
          ['[ActionApproval] origin phase', expect.objectContaining({ requestId, phase: 'approval.cli.execute', status: 'completed' })],
        ]));
        expect(machineReads).toBe(1);
        const retained = await store.approvalsGet({ artifactId, serverId });
        if (scenario === 'same key') {
          expect(effectHeaders?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('signed-invocation');
          expect(effectSignatureValid).toBe(true);
          expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
          expect(effects).toBe(1);
          const settlementUpdates = artifactUpdateHeaders
            .filter(entry => entry.url === `/v1/artifacts/${artifactId}`)
            .slice(1);
          expect(settlementUpdates.length).toBeGreaterThanOrEqual(2);
          for (const update of settlementUpdates) {
            expect(update.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('signed-invocation');
            expect(update.headers.authorization).toBeUndefined();
          }
          expect(retained).toMatchObject({ status: 'executed', execution: { ok: true,
            result: { status: 'removed', membershipId: 'membership-1' } } });
          return;
        }
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'failed', execution: {
          ok: false, errorCode: 'approval_stale', effectAttempted: false, details: { reason: 'credential_changed' },
        } } });
        expect(effects).toBe(0);
        expect(retained).toMatchObject({ status: 'failed', execution: {
          ok: false, errorCode: 'approval_stale', effectAttempted: false, details: { reason: 'credential_changed' },
        } });
      });
    } finally { restore(); await app.close(); }
  });
});

it.each([
  ['machines.access.grant.set', (serverId: string, foreignAccountId: string) => ({
    serverId, machineId: 'source-machine', principal: { kind: 'account', accountId: foreignAccountId }, level: 'view',
  })],
  ['providers.probe', () => ({ connectionId: 'provider', machineId: 'source-machine' })],
  ['secrets.delete', () => ({ secretId: 'saved-secret', expectedUpdatedAt: 7 })],
] as const)('records same-Account CLI consent for a PAT %s and refuses foreign Accounts', async (actionId, createInput) => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-pat-machine-grant-cli-consent-' }, async () => {
    const app = Fastify();
    const home = 'http://pat-machine-grant.test';
    const accountId = 'machine-grant-owner';
    const foreignAccountId = 'foreign-account';
    const homeId = 'srv_machine-grant-home';
    const serverId = configuration.activeServerId;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(11));
    const target = { kind: 'machine', machineId: 'source-machine' } as const;
    const actionInput = createInput(serverId, foreignAccountId);
    const tokenFor = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const ownerCredentials = { token: tokenFor(accountId), encryption: null, credentialProvenance: 'stored_session' as const };
    const foreignCredentials = { token: tokenFor(foreignAccountId), encryption: null, credentialProvenance: 'stored_session' as const };
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId });
    registerPlainArtifactRoutes(app, accountId);
    const artifactUpdateHeaders: Array<Readonly<{ url: string; headers: Readonly<Record<string, string | string[] | undefined>> }>> = [];
    app.addHook('onRequest', async request => {
      if (request.method === 'POST' && /^\/v1\/artifacts\/(?!read$)[^/]+$/u.test(request.url)) {
        artifactUpdateHeaders.push({ url: request.url, headers: request.headers });
      }
    });
    app.get('/v1/machines/source-machine', async () => ({
      machine: { id: 'source-machine', kind: 'persistent', active: false, managedMachineRef: null,
        installationId: 'source-installation', installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
        revokedAt: null, replacedByMachineId: null },
    }));
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    try {
      await runWithServerHttpBaseUrl(home, async () => {
        const store = createCliApprovalsArtifactStore({ credentials: ownerCredentials, serverId, serverHttpBaseUrl: home,
          getAccountEncryptionMode: async () => 'plain' });
        const grantFor = (targets: Readonly<{ sessions: string[]; machines: string[] }> | null) => ApiTokenGrantV1Schema.parse({ v: 1,
          actions: { families: [], ids: [actionId] }, actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } }, targets, approve: false, origins: [], models: null,
          permissionModes: null, create: null });
        // Deleting an Account's Secret reaches past any one Machine, so only a token without a target limit may ask for it.
        const accountWide = actionId === 'secrets.delete';
        const grant = grantFor(accountWide ? null : { sessions: [], machines: ['source-machine'] });
        const propose = async (requestId: string, grant: ReturnType<typeof grantFor>) => {
          const authorization = { v: 1 as const, token: `signed-pat-${requestId}`, binding: { serverIdentityId: homeId,
            accountId, principalId: accountId, accountEncryptionMode: 'plain' as const,
            credentialId: '00000000-0000-4000-8000-000000000002',
            machineId: 'source-machine', custodianAccountId: accountId, installationId: 'source-installation',
            actionId, requestId, requestEnvelopeDigest: 'b'.repeat(43), target, grant } };
          const producer = createActionExecutor({ ...createAccountServerActionDeps({ token: ownerCredentials.token, serverId,
            serverHttpBaseUrl: home, isCredentialCurrent: async () => true }),
            actionAutomations: createActionAutomationHttpPortV1({ accountId, request: async (path, request) => {
              const response = await app.inject({ method: request.method, url: path, payload: JSON.stringify(request.body),
                headers: { 'content-type': 'application/json' } });
              expect(response.statusCode).toBe(200);
              return response.json();
            } }),
            approvalsCreate: store.approvalsCreate, readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
              actions: { [actionId]: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }) });
          return await producer.execute(actionId, actionInput, {
            surface: 'api', authority: 'account_automation', serverId, serverIdentityId: homeId,
            defaultSessionMachineId: 'source-machine', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
            actionRequestId: requestId,
            externalActionCredential: { accountId, principalId: accountId, credentialId: authorization.binding.credentialId, grant },
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
              authorizationToken: authorization.token, actionId, input, target, privateKey: keys.secretKey }),
          });
        };
        const makeRequest = async (requestId: string) => {
          const created = await propose(requestId, grant);
          expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
          if (!created.ok || !created.result || typeof created.result !== 'object' || !('artifactId' in created.result)
            || typeof created.result.artifactId !== 'string') throw new Error('approval_artifact_required');
          return created.result.artifactId;
        };
        if (accountWide) expect(await propose('machine-limited', grantFor({ sessions: [], machines: ['source-machine'] })))
          .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });

        // Standalone owner CLI executor has no daemon machine signing keys.
        const cliExecutor = createCliActionExecutorFromCredentials({ credentials: ownerCredentials, serverId, serverIdentityId: homeId,
          serverApiUrl: home, readCredentials: async () => ownerCredentials,
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) });

        const approveArtifactId = await makeRequest('sdk-grant-approve');
        const decided = await cliExecutor.execute('approval.request.decide', { artifactId: approveArtifactId, decision: 'approve' },
          { surface: 'cli', authority: 'present_user' });
        const afterApprove = await store.approvalsGet({ artifactId: approveArtifactId, serverId });
        const approveUpdates = artifactUpdateHeaders.filter(entry => entry.url === `/v1/artifacts/${approveArtifactId}`);
        expect(approveUpdates.length, JSON.stringify(decided)).toBeGreaterThanOrEqual(1);
        expect(approveUpdates[0]?.headers.authorization).toBe(`Bearer ${ownerCredentials.token}`);
        expect(approveUpdates[0]?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
        expect(afterApprove, JSON.stringify(decided)).toMatchObject({ decision: { kind: 'approve' } });
        expect(afterApprove?.status).not.toBe('open');

        const rejectArtifactId = await makeRequest('http-grant-reject');
        const rejected = await cliExecutor.execute('approval.request.decide', { artifactId: rejectArtifactId, decision: 'reject' },
          { surface: 'cli', authority: 'present_user' });
        expect(rejected, JSON.stringify(rejected)).toMatchObject({ ok: true, result: { status: 'rejected' } });
        expect(await store.approvalsGet({ artifactId: rejectArtifactId, serverId })).toMatchObject({ status: 'rejected' });

        // Foreign Account must still fail closed with typed credential_scope_denied.
        const foreignArtifactId = await makeRequest('foreign-approve');
        const foreignCli = createCliActionExecutorFromCredentials({ credentials: foreignCredentials, serverId, serverIdentityId: homeId,
          serverApiUrl: home, readCredentials: async () => foreignCredentials,
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }) });
        const foreignDecided = await foreignCli.execute('approval.request.decide', { artifactId: foreignArtifactId, decision: 'approve' },
          { surface: 'cli', authority: 'present_user' });
        expect(foreignDecided, JSON.stringify(foreignDecided)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(await store.approvalsGet({ artifactId: foreignArtifactId, serverId })).toMatchObject({ status: 'open' });
      });
    } finally { restore(); await app.close(); }
  });
});

it('limits PAT approval_stale incumbent-store fallback to pre-claim credential_changed and keeps post-claim settlement on the PAT carrier', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-pat-approval-stale-carrier-' }, async () => {
    const app = Fastify();
    const home = 'http://pat-stale-carrier.test';
    const accountId = 'stale-carrier-owner';
    const homeId = 'srv_stale-carrier-home';
    const serverId = configuration.activeServerId;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(13));
    const target = { kind: 'machine', machineId: 'source-machine' } as const;
    const ownerCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId });
    registerPlainArtifactRoutes(app, accountId);
    const artifactUpdateHeaders: Array<Readonly<{ url: string; headers: Readonly<Record<string, string | string[] | undefined>> }>> = [];
    app.addHook('onRequest', async request => {
      if (request.method === 'POST' && /^\/v1\/artifacts\/(?!read$)[^/]+$/u.test(request.url)) {
        artifactUpdateHeaders.push({ url: request.url, headers: request.headers });
      }
    });
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    try {
      await runWithServerHttpBaseUrl(home, async () => {
        const store = createCliApprovalsArtifactStore({ credentials: ownerCredentials, serverId, serverHttpBaseUrl: home,
          getAccountEncryptionMode: async () => 'plain' });
        const actionId = 'providers.probe' as const;
        const actionInput = { connectionId: 'provider', machineId: 'source-machine' };
        const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: [actionId] },
          actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } },
          targets: { sessions: [], machines: ['source-machine'] }, approve: false, origins: [], models: null,
          permissionModes: null, create: null });
        const harness = createCliActionExecutorHarness({
          token: ownerCredentials.token, sessionId: 'cli-global',
          mode: 'plain', ctx: null,
          credentials: ownerCredentials, serverId, serverIdentityId: homeId, serverHttpBaseUrl: home,
          externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'source-installation',
          resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
        }, { approvalsCreate: store.approvalsCreate, approvalsUpdate: store.approvalsUpdate });

        const makeArtifact = async (requestId: string, status: 'approved' | 'executing') => {
          const authorization = { v: 1 as const, token: `signed-pat-${requestId}`, binding: { serverIdentityId: homeId,
            accountId, principalId: accountId, accountEncryptionMode: 'plain' as const,
            credentialId: '00000000-0000-4000-8000-000000000003',
            machineId: 'source-machine', custodianAccountId: accountId, installationId: 'source-installation',
            actionId, requestId, requestEnvelopeDigest: 'c'.repeat(43), target, grant } };
          const producer = createActionExecutor({ ...createAccountServerActionDeps({ token: ownerCredentials.token, serverId,
            serverHttpBaseUrl: home, isCredentialCurrent: async () => true }),
            actionAutomations: createActionAutomationHttpPortV1({ accountId, request: async (path, request) => {
              const response = await app.inject({ method: request.method, url: path, payload: JSON.stringify(request.body),
                headers: { 'content-type': 'application/json' } });
              expect(response.statusCode).toBe(200);
              return response.json();
            } }),
            approvalsCreate: store.approvalsCreate, readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
              actions: { [actionId]: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }) });
          const created = await producer.execute(actionId, actionInput, {
            surface: 'api', authority: 'account_automation', serverId, serverIdentityId: homeId,
            defaultSessionMachineId: 'source-machine', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
            actionRequestId: requestId,
            externalActionCredential: { accountId, principalId: accountId, credentialId: authorization.binding.credentialId, grant },
            externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            signExternalActionApprovalInput: ({ actionId: id, input, target: signedTarget, authorization: auth }) => signExternalActionApprovalInputV1({
              authorizationToken: auth.token, actionId: id, input, target: signedTarget, privateKey: keys.secretKey }),
          });
          expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
          if (!created.ok || !created.result || typeof created.result !== 'object' || !('artifactId' in created.result)
            || typeof created.result.artifactId !== 'string') throw new Error('approval_artifact_required');
          const artifactId = created.result.artifactId;
          const stored = await store.approvalsGet({ artifactId, serverId });
          if (!stored || stored.v !== 2) throw new Error('stored_approval_required');
          const decision = { kind: 'approve' as const, authority: 'present_user' as const,
            decidingAccountId: accountId, decidedAtMs: stored.updatedAtMs + 1 };
          const approvedRequest = { ...stored, status: 'approved' as const, updatedAtMs: stored.updatedAtMs + 1, decision,
            ...(stored.automaticChecks ? { automaticChecks: { ...stored.automaticChecks, phase: 'passed' as const, humanDecision: decision } } : {}) };
          const approvedWrite = await store.approvalsUpdate({ artifactId, serverId, expectedStatus: 'open', request: approvedRequest });
          expect(approvedWrite, JSON.stringify(approvedWrite)).toMatchObject({ ok: true });
          let baseRequest: StoredApprovalRequestV2 = approvedRequest;
          if (status === 'executing') {
            const executingRequest = { ...approvedRequest, status: 'executing' as const, updatedAtMs: approvedRequest.updatedAtMs + 1 };
            const executingWrite = await store.approvalsUpdate({ artifactId, serverId, expectedStatus: 'approved', request: executingRequest });
            expect(executingWrite, JSON.stringify(executingWrite)).toMatchObject({ ok: true });
            baseRequest = executingRequest;
          }
          artifactUpdateHeaders.length = 0;
          return { artifactId, baseRequest, authorization };
        };

        // 1. Pre-claim approved -> failed approval_stale (credential_changed, effectAttempted: false)
        //    uses the owning-Account incumbent store so a revoked PAT can still settle.
        const preClaim = await makeArtifact('pre-claim-stale', 'approved');
        const preClaimExecution = {
          executedAtMs: preClaim.baseRequest.updatedAtMs + 1, ok: false as const, errorCode: 'approval_stale',
          error: 'approval_stale', effectAttempted: false as const, details: { reason: 'credential_changed' },
        };
        const preClaimWrite = await harness.deps.approvalsUpdate!({
          artifactId: preClaim.artifactId, serverId, expectedStatus: 'approved',
          context: { surface: 'api', authority: 'account_automation', externalActionExecutionAuthorization: preClaim.authorization },
          request: { ...settleApprovalRequestReplayInputs(preClaim.baseRequest, preClaimExecution),
            status: 'failed', updatedAtMs: preClaim.baseRequest.updatedAtMs + 1, execution: preClaimExecution },
        });
        expect(preClaimWrite, JSON.stringify(preClaimWrite)).toMatchObject({ ok: true });
        const preClaimUpdates = artifactUpdateHeaders.filter(entry => entry.url === `/v1/artifacts/${preClaim.artifactId}`);
        expect(preClaimUpdates).toHaveLength(1);
        expect(preClaimUpdates[0]?.headers.authorization).toBe(`Bearer ${ownerCredentials.token}`);
        expect(preClaimUpdates[0]?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();

        // 2. Post-claim executing -> failed approval_stale (even with effectAttempted: false
        //    and credential_changed) MUST still sign through the PAT carrier and NEVER borrow
        //    the installed daemon Account bearer.
        const postClaim = await makeArtifact('post-claim-stale', 'executing');
        const postClaimExecution = {
          executedAtMs: postClaim.baseRequest.updatedAtMs + 1, ok: false as const, errorCode: 'approval_stale',
          error: 'approval_stale', effectAttempted: false as const, details: { reason: 'credential_changed' },
        };
        const postClaimWrite = await harness.deps.approvalsUpdate!({
          artifactId: postClaim.artifactId, serverId, expectedStatus: 'executing',
          context: { surface: 'api', authority: 'account_automation', externalActionExecutionAuthorization: postClaim.authorization },
          request: { ...settleApprovalRequestReplayInputs(postClaim.baseRequest, postClaimExecution),
            status: 'failed', updatedAtMs: postClaim.baseRequest.updatedAtMs + 1, execution: postClaimExecution },
        });
        expect(postClaimWrite, JSON.stringify(postClaimWrite)).toMatchObject({ ok: true });
        const postClaimUpdates = artifactUpdateHeaders.filter(entry => entry.url === `/v1/artifacts/${postClaim.artifactId}`);
        expect(postClaimUpdates.length).toBeGreaterThanOrEqual(1);
        for (const update of postClaimUpdates) {
          expect(update.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(postClaim.authorization.token);
          expect(update.headers.authorization).toBeUndefined();
        }

        // 3. Pre-claim approved -> failed approval_stale without reason: 'credential_changed'
        //    MUST also stay on the PAT carrier.
        const nonRevocationPreClaim = await makeArtifact('pre-claim-other-stale', 'approved');
        const nonRevocationExecution = {
          executedAtMs: nonRevocationPreClaim.baseRequest.updatedAtMs + 1, ok: false as const, errorCode: 'approval_stale',
          error: 'approval_stale', effectAttempted: false as const, details: { reason: 'binding_mismatch' },
        };
        const nonRevocationWrite = await harness.deps.approvalsUpdate!({
          artifactId: nonRevocationPreClaim.artifactId, serverId, expectedStatus: 'approved',
          context: { surface: 'api', authority: 'account_automation',
            externalActionExecutionAuthorization: nonRevocationPreClaim.authorization },
          request: { ...settleApprovalRequestReplayInputs(nonRevocationPreClaim.baseRequest, nonRevocationExecution),
            status: 'failed', updatedAtMs: nonRevocationPreClaim.baseRequest.updatedAtMs + 1, execution: nonRevocationExecution },
        });
        expect(nonRevocationWrite, JSON.stringify(nonRevocationWrite)).toMatchObject({ ok: true });
        const nonRevocationUpdates = artifactUpdateHeaders.filter(entry => entry.url === `/v1/artifacts/${nonRevocationPreClaim.artifactId}`);
        expect(nonRevocationUpdates.length).toBeGreaterThanOrEqual(1);
        for (const update of nonRevocationUpdates) {
          expect(update.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(nonRevocationPreClaim.authorization.token);
          expect(update.headers.authorization).toBeUndefined();
        }
      });
    } finally { restore(); await app.close(); }
  });
});

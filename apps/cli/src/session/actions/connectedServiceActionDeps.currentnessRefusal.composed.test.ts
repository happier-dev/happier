import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import Fastify from 'fastify';
import { accountSettingsParse, createActionExecutor } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { StoredCredentials } from '@/persistence';
import { createCliConnectedServiceAction } from './connectedServiceActionDeps';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerActionHttpBodyBoundary } from './widgetApproval.testkit';

// This admits its own plugin list in the process-wide controller, which then hides the built-in services.
// It has its own file so no other case runs after it in the same process.
function directKeyAccount(subject: string) {
  const token = `header.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;
  const credentials: StoredCredentials = { token, encryption: null };
  return { token, credentials, operationContext: (home: string, isCurrent: () => Promise<boolean> = async () => true) =>
    createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home, isCurrent,
      snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } }) };
}

describe('connected-service Action refusals from an unconfirmed Account', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetActiveAccountSettingsSnapshotForTests(); });

  it.each([
    {
      status: 403,
      body: { error: 'credential_scope_denied', failureCause: {
        phase: 'execution_authorization', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
      } },
      failure: { errorCode: 'credential_scope_denied', effectAttempted: false, failureCause: {
        phase: 'execution_authorization', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
      } },
    },
    {
      status: 503,
      body: { error: 'unavailable' },
      failure: { errorCode: 'action_failed', failureCause: {
        errorCode: 'account_encryption_currentness_unavailable', httpStatus: 503,
      } },
    },
  ])('keeps the signed currentness HTTP $status result without writing credentials', async ({ status, body, failure }) => {
    const { credentials, operationContext } = directKeyAccount('currentness-refusal-requester');
    const actionId = 'connectedServices.configuration.replace';
    const service = { pluginId: 'acme.configurable-account', localId: 'work' };
    const modeId = 'manual';
    const input = { service, modeId, expectedRevision: null,
      values: {}, secretValues: { clientSecret: 'fixture-secret' } };
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, coldStart: true, plugins: [{
      manifest: createPluginManifestV2Fixture({ id: service.pluginId, contributes: { connectedAccountDescriptors: [{
        id: service.localId, title: 'Configurable Account',
        authentication: { defaultModeId: modeId, modes: [{
          id: modeId, kind: 'manual', outcomeReconciliation: 'none',
          fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
          configuration: { scope: 'service', changeBehavior: 'refresh', fields: [
            { id: 'clientSecret', title: 'Client secret', schema: { type: 'string' }, secret: true },
          ] },
        }] },
      }] } }),
      includeAvailability: true,
      files: { './daemon.mjs': `export function activate() {
        throw new Error('Currentness refusal uses the descriptor without running the provider');
      }` },
    }] });
    onTestFinished(() => runtime.dispose());
    const descriptor = [...runtime.registry.contributes.connectedAccountDescriptorsById.values()].find(candidate =>
      candidate.pluginId === service.pluginId && candidate.definition.id === service.localId);
    expect(descriptor?.definition.authentication.defaultModeId,
      runtime.registry.pluginDiagnosticsByPluginId[service.pluginId]?.map(diagnostic => diagnostic.message).join('\n')).toBe(modeId);
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const target = { kind: 'machine' as const, machineId: 'executor-machine' };
    const installationId = 'executor-installation';
    const serverIdentityId = 'srv_currentness_home';
    const envelope = { v: 1 as const, requestId: 'currentness-refusal-save', target, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'currentness-fixture-proof', binding: {
      accountId: 'currentness-refusal-requester', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId,
      machineId: target.machineId, custodianAccountId: 'executor-owner', installationId, actionId,
      requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      accountEncryptionMode: 'plain',
    } });
    const server = Fastify();
    registerActionHttpBodyBoundary(server);
    const writes: string[] = [];
    server.addHook('onRequest', async request => {
      const framedRead = request.method === 'POST'
        && request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1;
      if (!framedRead && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) writes.push(request.url);
    });
    let signedCurrentnessReads = 0;
    const path = '/v1/account/encryption/currentness';
    server.get(path, async (request, reply) => {
      expect(request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1]).toBe(EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1);
      expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId, target,
        installationId, requestId: envelope.requestId, method: 'GET', path, publicKey: keys.publicKey,
        signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
      signedCurrentnessReads += 1;
      return reply.code(status).send(body);
    });
    const home = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const connectedServiceAction = createCliConnectedServiceAction({ serverId: 'home', credentials,
        operationContext: operationContext(home),
        resolveHeaders(context, effectActionId, request) {
          const resolved = resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request,
            daemonToken: credentials.token, serverIdentityId, installationId, privateKey: keys.secretKey });
          return resolved.ok ? resolved.headers : null;
        },
        callMachineAction: async () => { throw new Error('Service configuration has no Machine'); } });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction,
        actionAutomations: createEmptyActionAutomationPort(authorization.binding.accountId) });
      const result = await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, actionRequestId: envelope.requestId,
        runtimeAccountId: authorization.binding.accountId, serverId: 'home', serverIdentityId,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target });
      expect(signedCurrentnessReads, result.ok ? 'currentness bypassed' : result.errorCode).toBe(1);
      expect(writes).toEqual([]);
      expect(result).toMatchObject({ ok: false, ...failure });
    } finally { await server.close(); }
  });
});

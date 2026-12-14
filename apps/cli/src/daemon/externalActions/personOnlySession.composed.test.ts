import { describe, expect, it, onTestFinished, vi } from 'vitest';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema, projectExternalActionContributedActionEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker }
  from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

describe('Session contributed Action person-only admission', () => {
  it('refuses a person-only Action with distinct requester and receiving Machine Accounts', async () => {
    const member = { token: `header.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`, encryption: null };
    const installed = { token: `header.${Buffer.from(JSON.stringify({ sub: 'machine-owner' })).toString('base64url')}.signature`, encryption: null };
    const home = 'https://person-only-session.example.test';
    const sessionId = 'bot-session';
    const machineId = 'machine-local';
    const installationId = 'bot-installation';
    const keys = tweetnacl.sign.keyPair();
    const target = { kind: 'machine' as const, machineId };
    const fields = buildSessionMetadataEnvelopeCreateFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials: member, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: createTestMetadata({ machineId, permissionMode: 'yolo' }), agentState: null,
    });
    const app = fastify();
    app.get(`/v2/sessions/${sessionId}`, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${member.token}`);
      return { session: createSessionRecordFixture({ id: sessionId, share: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
        encryptionMode: 'plain', metadataLayoutVersion: fields.metadataLayoutVersion,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata }) };
    });
    // Home is the network boundary. The real Session ingress below produces
    // the origin, and the real issuer signs and validates this exact envelope.
    app.post(bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke'), async request => {
      expect(request.headers.authorization).toBe(`Bearer ${member.token}`);
      const minted = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
      expect(minted.sessionActionOrigin).toMatchObject({ caller: { kind: 'session', sessionId } });
      const contributed = projectExternalActionContributedActionEnvelopeV1({ actionId: 'action.invoke', envelope: minted.envelope });
      if (!contributed) throw new Error('Expected the contributed Action in the Session envelope');
      return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: minted.envelope.requestId, binding: {
        serverIdentityId: 'server-external', accountId: 'alice', custodianAccountId: 'machine-owner',
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
        machineId, installationId, actionId: 'action.invoke', requestId: minted.envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(minted.envelope), target,
        contributedActionId: formatQualifiedPluginActionId(contributed),
        sessionActionOrigin: minted.sessionActionOrigin, sessionActionSource: minted.sessionActionSource,
      } });
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    try {
      for (const personOnly of [false, true]) {
        const effect = vi.fn();
        const runtime = createExternalActionRuntime('global', 'acme.external', effect, undefined, undefined, undefined, undefined,
          'safe', undefined, personOnly ? { surfaces: ['ui', 'cli', 'plugin', 'agent'], placementBindings: [], personOnly: true } : { surfaces: ['agent'] });
        onTestFinished(() => runtime.dispose());
        const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'ephemeral',
          durableRevision: runtime.durableRevision ?? -1, release: async () => {} };
        const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease });
        const list = createDaemonExternalActionContributedDefinitionLister({ tryAcquireRuntimeRegistryLease: () => lease });
        // The originating Session host signs for alice; the receiving daemon
        // retains its own installed Account credential at the contributed port.
        const executor = createCliActionExecutor({ token: member.token, credentials: member, sessionId, mode: 'plain', ctx: null,
          pluginActionExecutionOwner: 'current_process',
          serverId: 'server-external', serverIdentityId: 'server-external', serverHttpBaseUrl: home,
          externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installationId,
          actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            'action.invoke': ['agent'], 'action.spec.get': ['agent'],
          } }) },
          invokeContributedAction: request => invoke(request, installed),
          listContributedActionDefinitions: list,
        });
        const execute = createDaemonSessionAccountActionExecutor({ serverId: 'server-external', serverHttpBaseUrl: home,
          token: member.token, credentials: member, machineId, readAccountEncryptionMode: async () => 'plain',
          createExecutor: () => executor,
          prepareExternalActionAuthorization: async ({ operation, sessionActionOrigin, isCallerCurrent }) => {
            const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
              actionId: operation.actionId, input: operation.input, requestId: operation.requestId,
              target, machineId, sourceMachineId: machineId, accountId: 'alice', accountEncryptionMode: 'plain',
              tokenEpochHint: 0, token: member.token, serverId: 'server-external', serverIdentityId: 'server-external',
              serverHttpBaseUrl: home, installationId, privateKey: keys.secretKey, sessionActionOrigin, isCurrent: isCallerCurrent,
            });
            if ('ok' in prepared) throw new Error(`Session issuer fixture refused ${prepared.requiredFact}`);
            return { ...prepared, target, originalActionEnvelope: prepared.envelope };
          },
        });
        const result = await runWithServerHttpBaseUrl(home, () => execute({
          kind: 'action.execute', surface: 'agent', actionId: 'action.invoke', requestId: `person-only-${personOnly}`,
          input: { action: { pluginId: 'acme.external', localId: 'inspect' }, input: {} },
          witness: { turnId: 'bot-turn', inputId: 'bot-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
            callerPermissionMode: 'yolo', agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
        }, { sessionId, isCurrent: async () => true }));
        expect(result, result.ok ? undefined : JSON.stringify({ errorCode: result.errorCode, details: result.details })).toMatchObject(personOnly
          ? { ok: false, errorCode: 'present_user_required' }
          : { ok: true, result: { surface: 'agent' } });
        expect(effect).toHaveBeenCalledTimes(personOnly ? 0 : 1);
        if (!personOnly) expect(effect).toHaveBeenCalledWith(expect.objectContaining({
          requesterAccount: { accountId: 'alice' }, session: { id: sessionId },
        }));
      }
    } finally {
      restoreHttp();
      await app.close();
    }
  });
});

import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { Buffer } from 'node:buffer';

import fastify from 'fastify';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { API_TOKEN_FULL_GRANT_V1, ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 } from '@happier-dev/protocol';

const protocolSerializerSpy = vi.hoisted(() => vi.fn());

vi.mock('@happier-dev/protocol/actions', async (importOriginal) => {
  const protocol = await importOriginal<typeof import('@happier-dev/protocol/actions')>();
  return {
    ...protocol,
    serializeExternalActionResponseEnvelopeV1: (value: unknown) => {
      protocolSerializerSpy(value);
      return protocol.serializeExternalActionResponseEnvelopeV1(value);
    },
  };
});

import {
  EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  measureExternalActionResponseEnvelopeUtf8BytesV1,
  type ActionExecuteResult,
  createActionExecutor,
  ExternalActionRequestEnvelopeSchema,
} from '@happier-dev/protocol/actions';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createUnavailableActionTransportDeps, createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';

import { handleActionsCommand } from '@/cli/commands/actions';
import {
  createPluginInvocationActionsService,
} from '@/plugins/runtime/invocation/services/actions';
import {
  createPluginActionCallerMaterializationFixture,
} from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import type { DaemonPatVerifier } from '../auth/daemonPatVerifier';
import type { ExternalActionExecutor, ResolveExternalActionTarget } from './executeExternalAction';
import { registerDaemonExternalActionRoute } from './registerDaemonExternalActionRoute';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { prepareRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const PAT = `hap_v1_2c67deea-5ae7-4706-9ad6-b5b992df1cba_${'A'.repeat(43)}`;

const SESSION_SPAWN_PENDING_RESULT = {
  type: 'pending',
  retryWithSameCreationKey: true,
  outcome: 'accepted',
} as const;

type CanonicalActionExecutor = Pick<
  ReturnType<typeof import('@happier-dev/protocol/actions').createActionExecutor>,
  'execute'
>;

function verifier(): DaemonPatVerifier {
  return vi.fn(async () => ({
    ok: true as const,
    accountId: 'account-1',
    principalId: 'principal-1',
    credentialId: 'credential-1',
    grant: API_TOKEN_FULL_GRANT_V1,
    expiresAt: null,
    parentTokenId: null,
    authority: 'account_automation' as const,
  }));
}

function executor(result: ActionExecuteResult = { ok: true, result: SESSION_SPAWN_PENDING_RESULT }): ExternalActionExecutor {
  return { execute: vi.fn(async () => result) };
}

function resolveTarget(): ResolveExternalActionTarget {
  return vi.fn(async ({ target, currentMachineId }) => target ?? {
    kind: 'machine' as const,
    machineId: currentMachineId,
  });
}

function createDeepExternalActionResult(depth = 12_000): unknown {
  let result: unknown = 'leaf';
  for (let index = 0; index < depth; index += 1) {
    result = { value: result };
  }
  return result;
}

function createSessionStatusResult(title: string) {
  return SessionStatusActionResultV1Schema.parse({ session: { id: 'session-1', createdAt: 0, updatedAt: 0,
    active: false, activeAt: 0, encryption: null, title } });
}

function createExactLimitMultibyteResponseResult() {
  const emptyResponse = {
    v: 1,
    actionId: 'session.status.get',
    requestId: 'response-limit',
    execution: { ok: true, result: createSessionStatusResult('a') },
  } as const;
  const fixedBytes = measureExternalActionResponseEnvelopeUtf8BytesV1(emptyResponse) - 1;
  const multibyteMarker = 'é';
  const markerBytes = Buffer.byteLength(multibyteMarker, 'utf8');
  return createSessionStatusResult('a'.repeat(
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - fixedBytes - markerBytes,
  ) + multibyteMarker);
}

function externalActionJsonPayloadWithByteLength(byteLength: number): string {
  const prefix = '{"v":1,"input":{"blob":"';
  const suffix = '"}}';
  const multiByteCharacter = 'é';
  const paddingLength = byteLength - Buffer.byteLength(`${prefix}${multiByteCharacter}${suffix}`, 'utf8');
  if (paddingLength < 0) throw new Error('Requested payload is too small');

  const payload = `${prefix}${'x'.repeat(paddingLength)}${multiByteCharacter}${suffix}`;
  if (Buffer.byteLength(payload, 'utf8') !== byteLength) {
    throw new Error('External Action payload did not reach the requested byte length');
  }
  return payload;
}

async function createApp(overrides: Partial<Parameters<typeof registerDaemonExternalActionRoute>[1]> = {}) {
  const app = fastify({ bodyLimit: 8 * 1024 * 1024 });
  registerDaemonExternalActionRoute(app, {
    receivingCustody: testAccountActionCustody,
    currentMachineId: 'machine-local',
    currentServerId: 'server-local',
    verifyPat: verifier(),
    executor: executor(),
    resolveTarget: resolveTarget(),
    ...overrides,
  });
  await app.ready();
  return app;
}

describe('registerDaemonExternalActionRoute', () => {
  it('forwards only the verified caller’s currentness read to its Home', async () => {
    const body = { mode: 'e2ee', version: 3, accountScopedWriteV2At: 123,
      signingKeyFingerprint: null, contentKeyFingerprint: 'retained', updatedAt: 123 };
    const readAccountCurrentness = vi.fn(async () => ({ statusCode: 200, body }));
    const app = await createApp({ readAccountCurrentness });
    try {
      const url = '/v1/account/encryption/currentness';
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect(readAccountCurrentness).not.toHaveBeenCalled();
      const response = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${PAT}` } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(body);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(readAccountCurrentness).toHaveBeenCalledWith(PAT, expect.any(AbortSignal));
    } finally { await app.close(); }
  });

  it('retains the Home target-unavailable diagnostic and typed cause before dispatch', async () => {
    const requestId = 'direct-unavailable-mint';
    const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } as const;
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error' as const,
      errorCode: 'target_unavailable', httpStatus: 409 };
    const app = await createApp({ mintExecutionAuthorization: async () => ({
      ok: false, code: 'target_unavailable', requestId, diagnostic, failureCause,
    }) });
    try {
      const response = await app.inject({ method: 'POST', url: '/v1/actions/session.title.set',
        headers: { authorization: `Bearer ${PAT}` }, payload: { v: 1, requestId,
          target: { kind: 'machine', machineId: 'machine-local' }, input: { sessionId: 'session-1', title: 'Private title' } } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'target_unavailable', requestId, diagnostic, failureCause });
    } finally { await app.close(); }
  });

  it.each([
    ['invalid_token', 401, undefined],
    ['credential_scope_denied', 403, undefined],
    ['credential_scope_denied', 403, { requiredFact: 'verification_purpose' }],
  ] as const)('keeps admitted target %s refusals separate from requester authentication (%i, %j)', async (code, status, details) => {
    const actionId = 'session.title.set';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(25));
    const target = { kind: 'machine' as const, machineId: 'machine-local' };
    const envelope = { v: 1 as const, requestId: `direct-target-${code}`, target,
      input: { sessionId: 'session-1', title: 'Private title' } };
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: { v: 1, token: 'home-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'account-1',
      principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1,
      actionId, requestId: envelope.requestId, target, machineId: target.machineId, installationId: 'installation-1',
      accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } }, credentials: { token: 'private-requester-token' }, purpose: { kind: 'external_action' },
      ...installationRecipientFixture(installation), randomBytes: tweetnacl.randomBytes });
    const actionExecutor = createActionExecutor(createUnavailableActionTransportDeps());
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error' as const,
      errorCode: code, httpStatus: status };
    let minted = false;
    // Home HTTP is the substituted boundary; signed verification, requester
    // preparation, phase classification and direct daemon projection remain real.
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status, data: { error: code } });
    const app = await createApp({ executor: actionExecutor,
      mintExecutionAuthorization: async () => minted ? { ok: true, authorization } : {
        ok: false, code, requestId: envelope.requestId, failureCause, ...(details === undefined ? {} : { details }),
      },
      externalActionMachineRequestPrivateKey: installation.secretKey,
      resolveInstallationId: () => 'installation-1', verifyExecutionAuthorization: async () => true,
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
        purpose: { kind: 'external_action' }, machineId: target.machineId, installationId: 'installation-1',
        installationPrivateKey: installation.secretKey, serverId: 'server-local', serverIdentityId: 'srv_home',
        serverHttpBaseUrl: 'https://profile-home.test', createExecutor: () => actionExecutor,
        isCurrent: () => verifyExternalActionExecutionAuthorizationCurrent({ authorization: request.authorization,
          effectActionId: actionId, target, privateKey: installation.secretKey, installationId: 'installation-1',
          serverHttpBaseUrl: 'https://profile-home.test' }),
      }),
    });
    try {
      const dispatch = () => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
        headers: { authorization: `Bearer ${PAT}` }, payload: envelope });
      const ownRefusal = await dispatch();
      expect(ownRefusal.statusCode).toBe(status);
      expect(ownRefusal.json()).toEqual({ error: code,
        ...(code === 'credential_scope_denied' ? { requestId: envelope.requestId } : {}),
        failureCause, ...(details === undefined ? {} : { details }),
      });
      expect(post).not.toHaveBeenCalled();
      minted = true;
      const targetRefusal = await dispatch();
      expect(targetRefusal.statusCode).toBe(400);
      expect(targetRefusal.json()).toEqual({ error: 'invalid_request', code, requestId: envelope.requestId,
        failureCause: { phase: 'home.authorization.signed_request', errorClass: 'HttpStatusError', errorCode: 'action_forbidden', httpStatus: status } });
      expect(post).toHaveBeenCalled();
      expect(targetRefusal.body).not.toMatch(/private-requester-token|Private title|home-proof/);
    } finally { post.mockRestore(); await app.close(); }
  });

  it('returns the requester profile refusal cause through direct HTTP before opening or executing', async () => {
    const actionId = 'session.title.set';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(24));
    const target = { kind: 'machine' as const, machineId: 'machine-local' };
    const envelope = { v: 1 as const, requestId: 'direct-profile-refusal', target,
      input: { sessionId: 'session-1', title: 'Private title' } };
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: { v: 1, token: 'home-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'account-1',
      principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1,
      actionId, requestId: envelope.requestId, target, machineId: target.machineId, installationId: 'installation-1',
      accountEncryptionMode: 'plain', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } }, credentials: { token: 'private-requester-token' }, purpose: { kind: 'external_action' },
      ...installationRecipientFixture(installation), randomBytes: tweetnacl.randomBytes });
    const actionExecutor = createActionExecutor(createUnavailableActionTransportDeps());
    // Only the HTTP transport is substituted; requester admission and phase projection remain real.
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { id: null } });
    const app = await createApp({ executor: actionExecutor,
      mintExecutionAuthorization: async () => ({ ok: true, authorization }),
      externalActionMachineRequestPrivateKey: installation.secretKey,
      resolveInstallationId: () => 'installation-1', verifyExecutionAuthorization: async () => true,
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
        purpose: { kind: 'external_action' }, machineId: target.machineId, installationId: 'installation-1',
        installationPrivateKey: installation.secretKey, serverId: 'server-local', serverIdentityId: 'srv_home',
        serverHttpBaseUrl: 'https://profile-home.test', isCurrent: async () => true, createExecutor: () => actionExecutor }),
    });
    try {
      const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
        headers: { authorization: `Bearer ${PAT}` }, payload: envelope });
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'internal_error', requestId: envelope.requestId,
        failureCause: { phase: 'requester.profile', errorClass: '$ZodError', errorCode: null, httpStatus: null } });
      expect(response.body).not.toMatch(/private-requester-token|Private title|issues/);
    } finally { get.mockRestore(); await app.close(); }
  });

  it('rechecks minted installation authority before a daemon-hosted Action reaches launch', async () => {
    const target = { kind: 'machine' as const, machineId: 'machine-local' };
    const envelope = { v: 1 as const, requestId: 'http-installation-current', target,
      input: { creationKey: 'own-start', agentTarget: { kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, directory: { kind: 'managed' as const } } };
    const authorization = { v: 1 as const, token: 'minted-home-authority', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
      principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1,
      machineId: target.machineId, installationId: 'installation-1', actionId: 'session.spawn_new',
      accountEncryptionMode: 'plain' as const,
      requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } };
    const sessionSpawnNew = vi.fn(async () => SESSION_SPAWN_PENDING_RESULT);
    let current = false;
    const app = await createApp({
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionSpawnNew,
        actionAutomations: createEmptyActionAutomationPort('account-1') }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'daemon-token', encryption: null } }),
      mintExecutionAuthorization: async () => ({ ok: true, authorization }),
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey,
      resolveInstallationId: () => 'installation-1',
      verifyExecutionAuthorization: async () => current,
    });
    try {
      const dispatch = () => app.inject({ method: 'POST', url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` }, payload: envelope });
      const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      expect((await dispatch()).json()).toMatchObject({ execution: { ok: false, errorCode: 'not_authenticated' } });
      expect(sessionSpawnNew).not.toHaveBeenCalled();
      // The refusing branch is recorded once in the local log; the public result above is unchanged.
      expect(log.mock.calls.filter(([, data]) => (data as { phase?: string } | undefined)?.phase
        === 'external_action.execution_authorization.current')).toHaveLength(1);
      log.mockRestore();
      current = true;
      expect((await dispatch()).json()).toMatchObject({ execution: { ok: true, result: SESSION_SPAWN_PENDING_RESULT } });
      expect(sessionSpawnNew).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('returns a strict correlated outer failure for protected placement before opening', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.message.send',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 2,
          requestId: 'direct-protected-placement',
          payload: { t: 'encrypted', c: 'opaque' },
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'invalid_request',
        code: 'target_required',
        requestId: 'direct-protected-placement',
      });
    } finally {
      await app.close();
    }
  });

  it('sends the ingress owner\'s prepared response without serializing it again', async () => {
    protocolSerializerSpy.mockClear();
    const app = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` },
        payload: { v: 1, input: {} },
      });

      expect(response.statusCode).toBe(200);
      expect(protocolSerializerSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('accepts only a verified PAT, stamps its provenance through the canonical executor, and sends a finite no-store response', async () => {
    const verifyPat = verifier();
    const execute = vi.fn(async () => ({ ok: true as const, result: SESSION_SPAWN_PENDING_RESULT }));
    const target = resolveTarget();
    const app = await createApp({
      verifyPat,
      executor: { execute },
      resolveTarget: target,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 1,
          requestId: 'request-1',
          input: { directory: '/workspace', prompt: 'hello' },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(Number(response.headers['content-length'])).toBe(Buffer.byteLength(response.body, 'utf8'));
      expect(response.json()).toEqual({
        v: 1,
        actionId: 'session.spawn_new',
        requestId: 'request-1',
        execution: { ok: true, result: SESSION_SPAWN_PENDING_RESULT },
      });
      expect(verifyPat).toHaveBeenCalledWith(PAT, expect.any(AbortSignal));
      expect(verifyPat).toHaveBeenCalledTimes(1);
      expect(target).toHaveBeenCalledWith(expect.objectContaining({
        actionId: 'session.spawn_new',
        currentMachineId: 'machine-local',
      }));
      expect(execute).toHaveBeenCalledWith(
        'session.spawn_new',
        { directory: '/workspace', prompt: 'hello' },
        expect.objectContaining({
          surface: 'api',
          authority: 'account_automation',
          actionCaller: { kind: 'host' },
          serverId: 'server-local',
          actionRequestId: 'request-1',
          externalActionCredential: {
            accountId: 'account-1',
            principalId: 'principal-1',
            credentialId: 'credential-1',
            parentTokenId: null,
            grant: API_TOKEN_FULL_GRANT_V1,
          },
        }),
      );
    } finally {
      await app.close();
    }
  });

  it('routes the CLI, plugin ActionsService, and HTTP ingress through one injected canonical executor', async () => {
    const result = { v: 1 as const, ok: true as const, hits: [] };
    const execute = vi.fn<CanonicalActionExecutor['execute']>(async () => ({
      ok: true,
      result,
    }));
    const canonicalExecutor = {
      execute,
      resolveSessionTarget: vi.fn(),
    };
    const actionInput = {
      machineId: 'machine-local',
      query: {
        v: 1 as const,
        query: 'executor convergence',
        scope: { type: 'global' as const },
        mode: 'hints' as const,
      },
    };

    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((
      _chunk: unknown,
      ...args: unknown[]
    ) => {
      const callback = args.find((value): value is () => void => typeof value === 'function');
      callback?.();
      return true;
    }) as typeof process.stdout.write);
    try {
      await handleActionsCommand([
        'invoke',
        'memory.search',
        '--input-json',
        JSON.stringify(actionInput),
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: PAT,
          encryption: null,
          credentialProvenance: 'api_token',
        }),
        createExecutorFn: () => canonicalExecutor,
      });
    } finally {
      stdout.mockRestore();
    }

    const materialization = createPluginActionCallerMaterializationFixture('acme.convergence');
    const pluginActions = createPluginInvocationActionsService({
      seed: {
        plugin: { id: 'acme.convergence', version: '1.0.0' },
        resolveCurrentPluginMaterializationRef: materialization.resolveCurrentPluginMaterializationRef,
        occurrenceId: 'generation-1',
        surface: 'background',
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
      },
      actionExecutor: canonicalExecutor,
      invokeContributedAction: vi.fn(),
    });
    await pluginActions.execute('memory.search', actionInput);

    const app = await createApp({ executor: canonicalExecutor });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/memory.search',
        headers: { authorization: `Bearer ${PAT}` },
        payload: { v: 1, input: actionInput },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        actionId: 'memory.search',
        execution: { ok: true, result },
      });
    } finally {
      await app.close();
    }

    expect(execute).toHaveBeenCalledTimes(3);
    expect(execute.mock.calls.map(([actionId, input, context]) => ({
      actionId,
      input,
      surface: context?.surface,
      authority: context?.authority,
      caller: context?.actionCaller,
    }))).toEqual([
      {
        actionId: 'memory.search',
        input: actionInput,
        surface: 'cli',
        authority: undefined,
        caller: undefined,
      },
      {
        actionId: 'memory.search',
        input: actionInput,
        surface: 'plugin',
        authority: 'account_automation',
        caller: expect.objectContaining({ kind: 'plugin', pluginId: 'acme.convergence' }),
      },
      {
        actionId: 'memory.search',
        input: actionInput,
        surface: 'api',
        authority: 'account_automation',
        caller: { kind: 'host' },
      },
    ]);
  });

  it('returns typed invalid_action_output rather than a recursive JSON response failure', async () => {
    const usableResult = {
      ok: true as const,
      sessionId: 'session-1',
      active: false,
      updatedAt: null,
      pendingCount: 0,
      pendingPermissionRequestCount: 0,
      pendingUserActionRequestCount: 0,
    };
    const execute = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, result: createDeepExternalActionResult() })
      .mockResolvedValueOnce({ ok: true as const, result: usableResult });
    const app = await createApp({ executor: { execute } });
    try {
      const deepResponse = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.activity.get',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 1,
          target: { kind: 'session', sessionId: 'session-1' },
          input: { sessionId: 'session-1' },
        },
      });

      expect(deepResponse.statusCode).toBe(200);
      expect(deepResponse.json()).toMatchObject({
        v: 1,
        actionId: 'session.activity.get',
        execution: {
          ok: false,
          errorCode: 'invalid_action_output',
          error: 'invalid_action_output',
        },
      });

      const nextResponse = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.activity.get',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 1,
          target: { kind: 'session', sessionId: 'session-1' },
          input: { sessionId: 'session-1' },
        },
      });
      expect(nextResponse.statusCode).toBe(200);
      expect(nextResponse.json()).toMatchObject({
        execution: { ok: true, result: usableResult },
      });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('serializes exact response bytes, projects one extra byte, and stays usable through the Fastify adapter', async () => {
    const exactLimitResult = createExactLimitMultibyteResponseResult();
    if (!('session' in exactLimitResult)) throw new Error('Missing Session status fixture');
    const followUpResult = createSessionStatusResult('usable');
    const execute = vi.fn<ExternalActionExecutor['execute']>()
      .mockResolvedValueOnce({ ok: true, result: exactLimitResult })
      .mockResolvedValueOnce({ ok: true, result: createSessionStatusResult(`${exactLimitResult.session.title}a`) })
      .mockResolvedValueOnce({ ok: true, result: followUpResult });
    const app = await createApp({ executor: { execute } });
    const request = {
      method: 'POST' as const,
      url: '/v1/actions/session.status.get',
      headers: { authorization: `Bearer ${PAT}` },
      payload: {
        v: 1,
        requestId: 'response-limit',
        target: { kind: 'session', sessionId: 'session-1' },
        input: { sessionId: 'session-1' },
      },
    };
    try {
      const exact = await app.inject(request);
      expect(exact.statusCode).toBe(200);
      expect(exact.headers['cache-control']).toBe('no-store');
      expect(Number(exact.headers['content-length'])).toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
      expect(Buffer.byteLength(exact.body, 'utf8')).toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
      expect(exact.json()).toMatchObject({
        execution: { ok: true, result: exactLimitResult },
      });

      const oversized = await app.inject(request);
      expect(oversized.statusCode).toBe(200);
      expect(oversized.json()).toMatchObject({
        execution: {
          ok: false,
          errorCode: 'result_too_large',
          details: {
            executionCompleted: true,
            maxSerializedBytes: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
          },
        },
      });

      const followUp = await app.inject(request);
      expect(followUp.statusCode).toBe(200);
      expect(followUp.json()).toMatchObject({
        execution: { ok: true, result: followUpResult },
      });
      expect(execute).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });

  it('rejects missing and invalid PAT credentials before the JSON parser or Action executor', async () => {
    const verifyPat = vi.fn<DaemonPatVerifier>(async () => ({
      ok: false as const,
      code: 'invalid_token' as const,
    }));
    const execute = vi.fn();
    const parse = vi.fn();
    const app = fastify({ bodyLimit: 8 * 1024 * 1024 });
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
      parse();
      done(null, { received: body });
    });
    registerDaemonExternalActionRoute(app, {
      receivingCustody: testAccountActionCustody,
      currentMachineId: 'machine-local',
      currentServerId: 'server-local',
      verifyPat,
      executor: { execute },
      resolveTarget: resolveTarget(),
    });
    await app.ready();

    try {
      for (const headers of [
        {},
        { authorization: 'Bearer not-a-valid-token' },
        { authorization: `Bearer hap_v1_${'x'.repeat(2_000)}` },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/v1/actions/session.spawn_new',
          headers: {
            ...headers,
            'content-type': 'application/json',
          },
          payload: '{not-json',
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: 'invalid_token' });
      }

      expect(verifyPat).not.toHaveBeenCalled();
      expect(parse).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('redacts PAT verification outages through the bounded authentication error', async () => {
    const app = await createApp({
      verifyPat: vi.fn(async () => {
        throw new Error('private verifier diagnostic');
      }),
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.message.send',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 2,
          requestId: 'verification-outage',
          target: { kind: 'machine', machineId: 'machine-local' },
          payload: { t: 'encrypted', c: 'opaque' },
        },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: 'auth_unavailable' });
      expect(response.body).not.toContain('diagnostic');
    } finally {
      await app.close();
    }
  });

  it('does not accept the daemon control token or disclose bearer failures', async () => {
    const verifyPat = verifier();
    const app = await createApp({ verifyPat });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { 'x-happier-daemon-token': 'internal-control-token' },
        payload: { v: 1, input: {} },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'invalid_token' });
      expect(verifyPat).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects malformed caller-owned envelope fields before executing an Action', async () => {
    const execute = vi.fn();
    const app = await createApp({ executor: { execute } });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` },
        payload: { v: 1, input: {}, authority: 'present_user' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'invalid_envelope' });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects a custom-parser non-finite input before daemon-local execution', async () => {
    const execute = vi.fn();
    const app = fastify({ bodyLimit: 8 * 1024 * 1024 });
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, _body, done) => {
      done(null, { v: 1, input: Number.NaN });
    });
    registerDaemonExternalActionRoute(app, {
      receivingCustody: testAccountActionCustody,
      currentMachineId: 'machine-local',
      currentServerId: 'server-local',
      verifyPat: verifier(),
      executor: { execute },
      resolveTarget: resolveTarget(),
    });
    await app.ready();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` },
        payload: '{}',
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'invalid_envelope' });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    ['malformed JSON', '{"v":', 'application/json'],
    ['empty JSON', '', 'application/json'],
    ['unsupported media type', '{"v":1,"input":{}}', 'application/x-happier-external-action'],
  ])('maps %s parser failures to invalid_envelope without executing an Action', async (_label, payload, contentType) => {
    const execute = vi.fn();
    const app = await createApp({ executor: { execute } });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: {
          authorization: `Bearer ${PAT}`,
          'content-type': contentType,
        },
        payload,
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'invalid_envelope' });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('projects an invalid action id through the same typed HTTP error contract', async () => {
    const execute = vi.fn();
    const app = await createApp({ executor: { execute } });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/not-a-public-action',
        headers: { authorization: `Bearer ${PAT}` },
        payload: { v: 1, input: {} },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.json()).toEqual({ error: 'invalid_request', code: 'invalid_action' });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('enforces the shared byte ceiling with a typed non-CORS no-store response', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { accepted: true } }));
    const app = await createApp({ executor: { execute } });
    try {
      expect(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES).toBe(33_554_432);
      const exactLimitPayload = externalActionJsonPayloadWithByteLength(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES);
      const exactLimitResponse = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: {
          authorization: `Bearer ${PAT}`,
          'content-type': 'application/json',
        },
        payload: exactLimitPayload,
      });
      expect(exactLimitResponse.statusCode).toBe(200);
      expect(exactLimitResponse.headers['cache-control']).toBe('no-store');
      expect(exactLimitResponse.headers['access-control-allow-origin']).toBeUndefined();
      expect(execute).toHaveBeenCalledOnce();

      execute.mockClear();
      const oneByteOverLimitPayload = externalActionJsonPayloadWithByteLength(
        EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES + 1,
      );
      const oneByteOverLimitResponse = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: {
          authorization: `Bearer ${PAT}`,
          'content-type': 'application/json',
        },
        payload: oneByteOverLimitPayload,
      });
      expect(oneByteOverLimitResponse.statusCode).toBe(413);
      expect(oneByteOverLimitResponse.headers['cache-control']).toBe('no-store');
      expect(oneByteOverLimitResponse.headers['access-control-allow-origin']).toBeUndefined();
      expect(oneByteOverLimitResponse.json()).toEqual({
        error: 'invalid_request',
        code: 'request_too_large',
      });
      expect(execute).not.toHaveBeenCalled();

      const postRejectionResponse = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: {
          authorization: `Bearer ${PAT}`,
          'content-type': 'application/json',
        },
        payload: { v: 1, input: { executor: 'still-usable' } },
      });
      expect(postRejectionResponse.statusCode).toBe(200);
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it('keeps preflight unhandled and accepts a body larger than the private control-server limit', async () => {
    const app = await createApp();
    try {
      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/v1/actions/session.spawn_new',
        headers: {
          origin: 'https://example.test',
          'access-control-request-method': 'POST',
        },
      });
      expect(preflight.statusCode).toBe(404);
      expect(Object.keys(preflight.headers).filter((header) => header.startsWith('access-control-'))).toEqual([]);

      const encryptionPreflight = await app.inject({
        method: 'OPTIONS',
        url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1,
        headers: { origin: 'https://example.test', 'access-control-request-method': 'POST' },
      });
      expect(encryptionPreflight.statusCode).toBe(404);
      expect(Object.keys(encryptionPreflight.headers).filter((header) => header.startsWith('access-control-'))).toEqual([]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${PAT}` },
        payload: {
          v: 1,
          input: { blob: 'x'.repeat((8 * 1024 * 1024) + 1) },
        },
      });
      expect(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES).toBeGreaterThan(8 * 1024 * 1024);
      expect(response.statusCode).toBe(200);
      expect(Object.keys(response.headers).filter((header) => header.startsWith('access-control-'))).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

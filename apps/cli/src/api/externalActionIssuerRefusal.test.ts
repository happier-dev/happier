import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExternalActionHttpError, projectExternalActionMachineReachDeniedV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import axios from '@/api/client/credentialAxios';
import nacl from 'tweetnacl';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { createCliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { mintExternalActionExecutionAuthorization } from './externalActionAuthorizationHttp';
import { projectSessionActionIssuerRefusal } from './externalActionIssuerRefusal';

describe('installed Workflow Action admission', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['managed Machine', 'Session RPC'] as const)('preserves a Home refusal before %s dispatch', async surface => {
    const requestId = 'installed-step';
    const home = 'https://workflow-home.invalid';
    const currentness = createAccountEncryptionCurrentnessFixture();
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'workflow-owner' })).toString('base64url')}.fixture`;
    const credentials = { token, encryption: null };
    const privateKey = nacl.sign.keyPair().secretKey;
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', actionRequestId: requestId, executionRunWorkflowRunId: 'workflow-run',
      operationAcceptance: { operationId: 'installed-step-operation', actionId: 'machines.managed.retention.update', accept() {} },
      actionCaller: { kind: 'workflowRun', runId: 'workflow-run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
      agentStartContext: { caller: { kind: 'originless', runId: 'workflow-run', runDepth: 0 },
        baseline: { machineId: 'machine', directory: '/repo' }, ledSubtreeSessionIds: [], workDepthLimit: 4,
        roles: {}, callerPermissionCeiling: 'default' },
    };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: currentness });
    const mint = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403,
      data: projectExternalActionMachineReachDeniedV1({ rule: { kind: 'own_machine' } }, requestId) });
    const effect = vi.fn(async () => { throw new Error('Unexpected effect'); });
    const managed = createDaemonManagedMachineActionAdapter({ credentials, machineId: 'machine', serverId: 'home', serverBaseUrl: home,
      installationIdentity: { installationId: 'installation', privateKey }, acquireRuntimeRegistryLease: effect,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_workflow_home' }),
    });
    const transport = createCliSessionActionTransport({ token, credentials, sessionId: 'origin', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_workflow_home', serverHttpBaseUrl: home,
      externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: privateKey,
      sessionActionRpcTransport: effect,
    }, { callMachineAction: effect, normalizeStringValue: () => null, readCurrentSessionMetadata: effect,
      readServerFeaturesSnapshot: effect, resolveCurrentSessionValue: effect, resolveServerRequestHeaders: () => null,
      withProjectHome: effect });
    const run = surface === 'managed Machine'
      ? managed({ actionId: 'machines.managed.retention.update', input: { homeId: 'srv_workflow_home', managedId: 'managed',
        expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true }, context })
      : transport.callSessionActionRpc({ ok: true, mode: 'plain', ctx: null, sessionId: 'worker',
        rawSession: createSessionRecordFixture({ id: 'worker' }), accountEncryptionCurrentness: currentness,
      }, 'session.message.send', { sessionId: 'worker', text: 'Pending input' }, context);
    const result = await run.catch(error => parseActionExecuteFailure(error) ?? error);

    expect(mint).toHaveBeenCalledOnce();
    expect(effect).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, errorCode: 'machine_reach_denied', details: { rule: { kind: 'own_machine' } },
      requestId });
  });
});

describe('Session Action mint HTTP refusal', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const authoredCause = {
    phase: 'machine.admission', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null,
  } satisfies ActionFailureCauseV1;

  it('keeps the phase, public code and status of a code-only Machine refusal on a Session output read', async () => {
    const requestId = 'sample-output-read';
    const { statusCode, payload } = projectExternalActionHttpError('target_unavailable', requestId);
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: statusCode, data: payload });

    const result = await mintExternalActionExecutionAuthorization({
      actionId: 'projects.execution.output.read', machineId: 'shared-machine',
      serverHttpBaseUrl: 'https://home.invalid', pat: 'test-credential',
      envelope: { v: 1, requestId, target: { kind: 'machine', machineId: 'shared-machine' }, input: {} },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'sample-session', starterDepth: 0, turnDepth: 1 },
        sourceTurnId: 'sample-turn', requestId, callerPermissionMode: null },
    });

    if (result.ok) throw new Error('Expected Home to refuse the mint');
    expect(projectSessionActionIssuerRefusal({ ...result, phase: 'mint', requiredFact: 'home_minted_authorization' }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', requestId, failureCause: {
        phase: 'session.authorization.mint', errorClass: 'HttpStatusError', errorCode: 'target_unavailable', httpStatus: statusCode,
      } });
  });

  it('passes Home’s Machine reach refusal and its rule through without Account reconnect advice', async () => {
    const requestId = 'sample-reach-refusal';
    vi.spyOn(axios, 'post').mockResolvedValueOnce({
      status: 403, data: projectExternalActionMachineReachDeniedV1({ rule: { kind: 'own_machine' } }, requestId),
    });

    const result = await mintExternalActionExecutionAuthorization({
      actionId: 'session.spawn_new', machineId: 'other-machine',
      serverHttpBaseUrl: 'https://home.invalid', pat: 'test-credential',
      envelope: { v: 1, requestId, target: { kind: 'machine', machineId: 'other-machine' }, input: {} },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'sample-session', starterDepth: 0, turnDepth: 1 },
        sourceTurnId: 'sample-turn', requestId, callerPermissionMode: null },
    });

    if (result.ok) throw new Error('Expected Home to refuse the mint');
    expect(projectSessionActionIssuerRefusal({ ...result, phase: 'mint', requiredFact: 'home_minted_authorization' })).toEqual({
      ok: false, errorCode: 'machine_reach_denied', error: 'machine_reach_denied', requestId,
      details: { rule: { kind: 'own_machine' } },
      failureCause: { phase: 'session.authorization.mint', errorClass: 'HttpStatusError', errorCode: 'machine_reach_denied', httpStatus: 403 },
    });
  });

  it.each([
    { given: 'a code-only denial', code: 'credential_scope_denied', supplied: undefined, expected: {
      phase: 'session.authorization.mint', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403,
    } },
    { given: 'an authored cause', code: 'machine_manage_required', supplied: authoredCause, expected: authoredCause },
  ])('retains the Home refusal for $given', async ({ code, supplied, expected }) => {
    const requestId = 'sample-mint-refusal';
    vi.spyOn(axios, 'post').mockResolvedValueOnce({
      status: 403,
      data: { error: 'credential_scope_denied', requestId, ...(supplied === undefined ? {} : { failureCause: supplied }) },
    });

    const result = await mintExternalActionExecutionAuthorization({
      actionId: 'computer.target.get', machineId: 'sample-machine',
      serverHttpBaseUrl: 'https://home.invalid', pat: 'test-credential',
      envelope: { v: 1, requestId, target: { kind: 'machine', machineId: 'sample-machine' }, input: {} },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'sample-session', starterDepth: 0, turnDepth: 1 },
        sourceTurnId: 'sample-turn', requestId, callerPermissionMode: null },
    });

    expect(result).toMatchObject({ ok: false, code, requestId, failureCause: expected });
    if (result.ok) throw new Error('Expected Home to refuse the mint');
    expect(projectSessionActionIssuerRefusal({ ...result, phase: 'mint', requiredFact: 'home_minted_authorization' }))
      .toMatchObject({ ok: false, errorCode: code, requestId, failureCause: expected });
  });
});

describe('Session Action issuer refusal projection', () => {
  it('preserves the Machine owner target failure without inventing an authorization failure', () => {
    const result = projectSessionActionIssuerRefusal({
      ok: false, phase: 'mint', requiredFact: 'home_minted_authorization', code: 'target_unavailable',
    });

    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      failureCause: { phase: 'session.authorization.mint', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null } });
    expect(result.details).toBeUndefined();
  });

  it('retains the Machine owner diagnostic for an unavailable target', () => {
    const details = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
    const result = projectSessionActionIssuerRefusal({
      ok: false, phase: 'mint', requiredFact: 'home_minted_authorization', code: 'target_unavailable', details,
    });

    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', details });
  });

  it('carries Home’s access removal cause without Account reconnect advice', () => {
    const failureCause = { phase: 'session.authorization.mint', errorClass: 'HttpStatusError',
      errorCode: 'access_removed', httpStatus: 403 } as const;
    const result = projectSessionActionIssuerRefusal({
      ok: false, phase: 'mint', requiredFact: 'home_minted_authorization',
      code: 'credential_scope_denied', requestId: 'mint-request', failureCause,
    });
    expect(result).toEqual({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
      requestId: 'mint-request', failureCause, details: { reason: 'access_removed' } });
  });

  it('keeps an absent issuer decision classified as forbidden', () => {
    expect(projectSessionActionIssuerRefusal({
      ok: false, phase: 'mint', requiredFact: 'home_minted_authorization',
    })).toMatchObject({ ok: false, errorCode: 'action_forbidden',
      details: { reason: 'external_authorization_refused', requiredFact: 'home_minted_authorization' } });
  });
});


it('retains HTTP refusal cause and correlation through the Session issuer projection', () => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } as const;
  for (const code of ['target_not_local', 'credential_scope_denied', 'invalid_token']) {
    expect(projectSessionActionIssuerRefusal({ ok: false, phase: 'mint', requiredFact: 'home_minted_authorization',
      code, requestId: 'mint-request', failureCause, ...(code === 'target_not_local' ? { details: { phase: 'target_installation' } } : {}) }))
      .toMatchObject({ ok: false, errorCode: code, requestId: 'mint-request', failureCause,
        ...(code === 'target_not_local' ? { details: { phase: 'target_installation' } } : {}) });
  }
});

it('says that telemetry is not set up, not to reconnect, when the Environment has no collector', () => {
  const failureCause = { phase: 'deployment.telemetry.collector', errorClass: 'Error', errorCode: 'telemetry_not_set_up', httpStatus: null } as const;
  const details = { reason: 'telemetry_not_set_up', requiredFact: 'telemetryMachineId',
    remedy: 'Choose a Machine to keep this Environment’s telemetry.', actionIds: ['deployments.environments.telemetry.set'] };
  expect(projectSessionActionIssuerRefusal({ ok: false, phase: 'mint', requiredFact: 'home_minted_authorization',
    code: 'credential_scope_denied', requestId: 'mint-request', details, failureCause }))
    .toEqual({ ok: false, errorCode: 'telemetry_not_set_up', error: 'telemetry_not_set_up', requestId: 'mint-request', details, failureCause });
});

it('names Manage on the Machine, not a reconnect, when Home refused the Machine admission for it', () => {
  // Home's Machine admission owner refused a Use grantee an Action that needs Manage.
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } as const;
  const result = projectSessionActionIssuerRefusal({ ok: false, phase: 'mint', requiredFact: 'home_minted_authorization',
    code: 'credential_scope_denied', requestId: 'mint-request', failureCause });

  expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', requestId: 'mint-request', failureCause,
    details: { reason: 'machine_manage_required', requiredFact: 'machine_manage_role', remedy: 'request_machine_manage_access' } });
});

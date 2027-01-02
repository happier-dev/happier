import { expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { deriveAdmittedDetachedReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { requesterActionContext, type RequesterAccountActionTransportContext } from '../sessionEncryption/requesterAccountActionContext';
import { canUseLocalRuntimeAccount, canUseLocalRuntimeReviewAccount, canSaveOwnTokenReview, isRequesterLaunchAdmissionCurrent,
  readAdmittedActionRequesterAccountId } from './requesterWorkAttribution';

it('retains independent API credential and caller scope alongside original own Account custody', async () => {
  const binding = {
    accountId: 'owner', custodianAccountId: 'owner',
    serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: 'action.invoke',
    requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
  } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-root',
    binding: { ...binding, authentication: { kind: 'account', tokenEpoch: 1 } } });
  const credential = { accountId: 'owner', principalId: 'owner', credentialId: '00000000-0000-4000-8000-000000000001',
    grant: ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['execution.run.start'] }, targets: { sessions: [], machines: ['machine'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null }),
  };
  const context = { externalActionExecutionAuthorization: authorization, runtimeAccountId: 'owner' };
  const workflowAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-workflow',
    binding: { ...binding, authentication: { kind: 'account', tokenEpoch: 1 },
      workflowActionOrigin: { runId: 'workflow', requestId: 'request' } } });
  const workflowContext = { ...context, externalActionExecutionAuthorization: workflowAuthorization };
  for (const canUseAccount of [canUseLocalRuntimeAccount, canUseLocalRuntimeReviewAccount]) {
    expect(await canUseAccount(context, 'owner', 'home')).toBe(true);
    expect(await canUseAccount({ ...context, externalActionCredential: credential }, 'owner', 'home')).toBe(false);
    expect(await canUseAccount({ ...context, callerInputAuthorization:
      ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-caller', binding: { ...binding, ...credential } }),
    }, 'owner', 'home')).toBe(false);
    expect(await canUseAccount(workflowContext, 'owner', 'home')).toBe(true);
    expect(await canUseAccount({ ...workflowContext, externalActionCredential: credential }, 'owner', 'home')).toBe(false);
  }
});

it('denies borrowing the runtime Account for another Account’s attributed work', async () => {
  const context = { runtimeAccountId: 'local-account', requesterWorkAttributionV1: {
    serverId: 'home', accountId: 'foreign-account', machineId: 'machine', installationId: 'installation',
  } };
  expect(await canUseLocalRuntimeAccount(context, 'local-account', 'home')).toBe(false);
  expect(await canUseLocalRuntimeAccount({ runtimeAccountId: 'foreign-account' }, 'local-account', 'home')).toBe(false);
  expect(await canUseLocalRuntimeAccount({ runtimeAccountId: 'local-account' }, 'local-account', 'home')).toBe(true);
});

it('preserves transient Home failures instead of interpreting them as a rejected launch principal', async () => {
  await expect(isRequesterLaunchAdmissionCurrent({ verifyRequesterMachineAdmissionCurrent: async () => {
    throw Object.assign(new Error('Home unavailable'), { response: { status: 503 } });
  } })).rejects.toMatchObject({ code: 'project_requester_home_unavailable', retryable: true });
});

it('retains refused launch admission for revoked access, authentication failure and unknown errors', async () => {
  expect(await isRequesterLaunchAdmissionCurrent({ verifyRequesterMachineAdmissionCurrent: async () => false })).toBe(false);
  for (const error of [Object.assign(new Error('Forbidden'), { response: { status: 403 } }),
    new Error('Unexpected admission failure'), Object.assign(new Error('Cancelled'), { name: 'AbortError' })]) {
    expect(await isRequesterLaunchAdmissionCurrent({ verifyRequesterMachineAdmissionCurrent: async () => { throw error; } })).toBe(false);
  }
  expect(await isRequesterLaunchAdmissionCurrent({})).toBe(true);
});

it('allows a guest-owned claimed Workflow coordinator to use its own Review account on a shared Machine while refusing cross-person and revoked callers', async () => {
  const runId = '00000000-0000-4000-8000-0000000000a1';
  let current = true;
  const machineAdmission = {
    actorAccountId: 'guest', custodianAccountId: 'custodian',
    machineId: 'machine', installationId: 'installation',
    role: 'manage' as const, encryptionMode: 'plain' as const,
  };
  const workflowContext = {
    executionRunWorkflowRunId: runId,
    actionCaller: {
      kind: 'workflowRun' as const,
      runId,
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const },
    },
    requesterWorkAttributionV1: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' },
    runtimeAccountId: 'guest',
    machineAdmission,
    verifyMachineAdmissionCurrent: async () => current,
  };
  // Guest's own Workflow coordinator executor holds guest credentials (localAccountId === 'guest').
  expect(await canUseLocalRuntimeReviewAccount(workflowContext, 'guest', 'home')).toBe(true);
  // Custodian's executor (localAccountId === 'custodian') must NEVER lend its Review account to a guest Workflow.
  expect(await canUseLocalRuntimeReviewAccount(workflowContext, 'custodian', 'home')).toBe(false);
  // Third party on guest's executor must fail closed.
  expect(await canUseLocalRuntimeReviewAccount({
    ...workflowContext,
    machineAdmission: { ...machineAdmission, actorAccountId: 'third-party' },
  }, 'guest', 'home')).toBe(false);
  // The same Run may carry the guest's own Session start; it stays the guest's and nobody else's.
  const guestStart = (accountId: string) => ({ allowNativeAccountCredentials: false,
    attribution: { ...workflowContext.requesterWorkAttributionV1, accountId } }) as unknown as NonNullable<
      Parameters<typeof canUseLocalRuntimeReviewAccount>[0]>['requesterSessionBootstrap'];
  expect(await canUseLocalRuntimeReviewAccount({ ...workflowContext, requesterSessionBootstrap: guestStart('guest') }, 'guest', 'home')).toBe(true);
  expect(await canUseLocalRuntimeReviewAccount({ ...workflowContext, requesterSessionBootstrap: guestStart('guest') }, 'custodian', 'home')).toBe(false);
  expect(await canUseLocalRuntimeReviewAccount({ ...workflowContext, requesterSessionBootstrap: guestStart('other') }, 'guest', 'home')).toBe(false);
  // Mismatched Workflow Run id fails closed.
  expect(await canUseLocalRuntimeReviewAccount({
    ...workflowContext,
    actionCaller: { ...workflowContext.actionCaller, runId: '00000000-0000-4000-8000-0000000000b2' },
  }, 'guest', 'home')).toBe(false);
  // Restricted API token cannot borrow native own-Account Review custody.
  const credential = { accountId: 'guest', principalId: 'guest', credentialId: '00000000-0000-4000-8000-000000000001',
    grant: ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['review.prepare_round'] }, targets: { sessions: [], machines: ['machine'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null }),
  };
  expect(await canUseLocalRuntimeReviewAccount({ ...workflowContext, externalActionCredential: credential }, 'guest', 'home')).toBe(false);
  // Revoked Machine admission fails closed.
  current = false;
  expect(await canUseLocalRuntimeReviewAccount(workflowContext, 'guest', 'home')).toBe(false);
});

it('allows an admitted own-Account Workflow approval replay bootstrap to use local runtime Account while failing closed for guests, non-Workflows, API tokens, and revoked admissions', async () => {
  const runId = '00000000-0000-4000-8000-0000000000c3';
  let current = true;
  const machineAdmission = {
    actorAccountId: 'owner', custodianAccountId: 'owner',
    machineId: 'machine', installationId: 'installation',
    role: 'manage' as const, encryptionMode: 'e2ee' as const,
  };
  const attribution = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
  const ownBootstrap = {
    allowNativeAccountCredentials: true,
    attribution,
  } as unknown as NonNullable<Parameters<typeof canUseLocalRuntimeAccount>[0]>['requesterSessionBootstrap'];
  const workflowReplayContext = {
    executionRunWorkflowRunId: runId,
    runtimeAccountId: 'owner',
    requesterWorkAttributionV1: attribution,
    machineAdmission,
    requesterSessionBootstrap: ownBootstrap,
    verifyMachineAdmissionCurrent: async () => current,
  };
  expect(await canUseLocalRuntimeAccount(workflowReplayContext, 'owner', 'home')).toBe(true);
  // Guest bootstrap (allowNativeAccountCredentials: false) fails closed.
  expect(await canUseLocalRuntimeAccount({
    ...workflowReplayContext,
    requesterSessionBootstrap: { allowNativeAccountCredentials: false, attribution } as unknown as typeof ownBootstrap,
  }, 'owner', 'home')).toBe(false);
  // Cross-Account guest Machine admission fails closed even if bootstrap flags were forged.
  expect(await canUseLocalRuntimeAccount({
    ...workflowReplayContext,
    runtimeAccountId: 'guest',
    machineAdmission: { ...machineAdmission, actorAccountId: 'guest' },
  }, 'owner', 'home')).toBe(false);
  // Cross-Account attribution on bootstrap fails closed.
  expect(await canUseLocalRuntimeAccount({
    ...workflowReplayContext,
    requesterSessionBootstrap: { allowNativeAccountCredentials: true, attribution: { ...attribution, accountId: 'other' } } as unknown as typeof ownBootstrap,
  }, 'owner', 'home')).toBe(false);
  // Non-Workflow requesterSessionBootstrap (no executionRunWorkflowRunId) still fails closed.
  const { executionRunWorkflowRunId: _removed, ...nonWorkflowContext } = workflowReplayContext;
  expect(await canUseLocalRuntimeAccount(nonWorkflowContext, 'owner', 'home')).toBe(false);
  // Restricted API token cannot borrow local runtime Account alongside a Workflow bootstrap.
  const credential = { accountId: 'owner', principalId: 'owner', credentialId: '00000000-0000-4000-8000-000000000001',
    grant: ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['execution.run.start'] }, targets: { sessions: [], machines: ['machine'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null }),
  };
  expect(await canUseLocalRuntimeAccount({ ...workflowReplayContext, externalActionCredential: credential }, 'owner', 'home')).toBe(false);
  // Revoked Machine admission fails closed.
  current = false;
  expect(await canUseLocalRuntimeAccount(workflowReplayContext, 'owner', 'home')).toBe(false);
});

it('lets a token’s own admitted Review start save only the Review that this start created', async () => {
  const token = { accountId: 'owner', principalId: 'owner', credentialId: '00000000-0000-4000-8000-000000000001', grant: API_TOKEN_FULL_GRANT_V1 };
  const binding = { ...token, custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine',
    installationId: 'installation', actionId: 'review.start', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'session', sessionId: 'session' }, accountEncryptionMode: 'plain', admittedMachineRole: 'manage' } as const;
  const root = (changes: Readonly<Record<string, unknown>> = {}) => ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'verified-home-token', binding: { ...binding, ...changes } });
  const owner = { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session', authority: 'sessionOwner' } } as const;
  const reviewId = deriveAdmittedDetachedReviewIdV1(binding);
  const save = (context: Parameters<typeof canSaveOwnTokenReview>[0], accountId = 'owner', id: unknown = reviewId, roundOrdinal = 1) =>
    canSaveOwnTokenReview(context, accountId, 'home', { reviewId: id, roundOrdinal });

  expect(await save({ ...owner, callerInputAuthorization: root() })).toBe(true);
  expect(await save({ externalActionExecutionAuthorization: root(), externalActionCredential: token, runtimeAccountId: 'owner' })).toBe(true);
  // Everything else a token may do with a Review keeps the general refusal.
  expect(await canUseLocalRuntimeReviewAccount({ ...owner, callerInputAuthorization: root() }, 'owner', 'home')).toBe(false);

  const refused: ReadonlyArray<readonly [string, Promise<boolean>]> = [
    ['an existing Review', save({ ...owner, callerInputAuthorization: root() }, 'owner', 'existing-review')],
    ['a repeat after the person started another round', save({ ...owner, callerInputAuthorization: root() }, 'owner', reviewId, 2)],
    ['no Review', save({ ...owner, callerInputAuthorization: root() }, 'owner', null)],
    ['a start of something else', save({ ...owner, callerInputAuthorization: root({ actionId: 'execution.run.start' }) })],
    ['another Account’s token', save({ ...owner, callerInputAuthorization: root({ accountId: 'other', custodianAccountId: 'other' }) }, 'owner',
      deriveAdmittedDetachedReviewIdV1({ ...binding, accountId: 'other' }))],
    ['another person’s computer', save({ ...owner, callerInputAuthorization: root({ custodianAccountId: 'custodian' }) })],
    ['a Session that isn’t the token owner’s', save({ callerInputAuthorization: root(),
      rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session' } })],
    ['a start an Agent’s Session caused', save({ ...owner, callerInputAuthorization: root({
      sessionActionSource: { machineId: 'machine', installationId: 'installation' },
      sessionActionOrigin: { v: 1, sourceTurnId: 'turn', requestId: 'request', callerPermissionMode: 'default',
        caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } } }) })],
    ['a second, different token', save({ externalActionExecutionAuthorization: root(),
      externalActionCredential: { ...token, credentialId: '00000000-0000-4000-8000-000000000002' } })],
    ['a second, different request', save({ externalActionExecutionAuthorization: root(), callerInputAuthorization: root({ requestId: 'other' }) })],
    ['no signed request', save({ externalActionCredential: token })],
    ['a person’s sign-in', save({ callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'person', binding: {
      ...Object.fromEntries(Object.entries(binding).filter(([key]) => !['principalId', 'credentialId', 'grant'].includes(key))),
      authentication: { kind: 'account', tokenEpoch: 1 } } }) })],
    ['a withdrawn Machine admission', save({ callerInputAuthorization: root(), verifyMachineAdmissionCurrent: async () => false,
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
        role: 'manage', encryptionMode: 'plain' } })],
  ];
  for (const [name, decision] of refused) expect(await decision, name).toBe(false);
});

it('lets only the owner’s own Session step publish comments with the local Account', async () => {
  const binding = { accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 1 },
    serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: 'action.invoke',
    contributedActionId: formatQualifiedPluginActionId({ pluginId: 'example.forge', localId: 'reply-native' }), requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' }, accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
    sessionActionSource: { machineId: 'machine', installationId: 'installation' },
    sessionPluginChild: { pluginId: 'example.forge', contributionLocalId: 'reply', occurrenceId: 'occurrence' } } as const;
  const turnOf = (accountId: string | null) => ({ v: 1, sourceTurnId: 'turn', requestId: 'request', callerPermissionMode: 'default',
    caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    actionRequestAttributionV1: { requestRef: 'input', requester: accountId === null ? null : { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId: 'session' }, origin: null } });
  const step = (changes: Readonly<Record<string, unknown>> = {}) => ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'signed-step', binding: { ...binding, sessionActionOrigin: turnOf('owner'), ...changes } });
  const admittedAs = (authorization: ReturnType<typeof step>, admitted = authorization) => {
    const projection = { accountId: 'owner', serverId: 'home', accountEncryptionMode: 'plain' as const, isCurrent: async () => true };
    Object.defineProperty(projection, requesterActionContext, { value: { authorization: admitted } as RequesterAccountActionTransportContext });
    // The Home request view of a step is a copy that keeps the admitted carrier.
    return Object.defineProperty({ ...authorization }, 'requesterAccountProjection', { value: projection });
  };
  const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
    role: 'manage' as const, encryptionMode: 'plain' as const };
  const contextOf = (authorization: ReturnType<typeof step>) => ({ externalActionExecutionAuthorization: authorization,
    runtimeAccountId: 'owner', machineAdmission, verifyMachineAdmissionCurrent: async () => true });
  const claim = (context: Parameters<typeof canUseLocalRuntimeReviewAccount>[0], id = 'reviews.comments.claimPublicationDispatch') =>
    canUseLocalRuntimeReviewAccount(context, 'owner', 'home', { id, input: {} });
  const own = contextOf(admittedAs(step()));
  expect(await claim(own)).toBe(true);

  const { sessionPluginChild: _child, ...withoutStep } = binding;
  const foreign = { ...machineAdmission, custodianAccountId: 'custodian' };
  const refused: ReadonlyArray<readonly [string, Promise<boolean>]> = [
    ['another comment Action', claim(own, 'reviews.comments.transition')],
    ['a guest’s turn', claim(contextOf(admittedAs(step({ sessionActionOrigin: turnOf('guest') }))))],
    ['a turn nobody sent', claim(contextOf(admittedAs(step({ sessionActionOrigin: turnOf(null) }))))],
    ['an API token', claim({ ...own, externalActionCredential: { accountId: 'owner', principalId: 'owner',
      credentialId: '00000000-0000-4000-8000-000000000001', grant: API_TOKEN_FULL_GRANT_V1 } })],
    ['another person’s computer', claim({ ...contextOf(admittedAs(step({ custodianAccountId: 'custodian' }))), machineAdmission: foreign })],
    ['a guest’s own step on this computer', claim({ ...contextOf(admittedAs(step({ accountId: 'guest' }))),
      machineAdmission: { ...machineAdmission, actorAccountId: 'guest' } })],
    ['a withdrawn Machine admission', claim({ ...own, verifyMachineAdmissionCurrent: async () => false })],
    ['a Session request that is no plugin step', claim(contextOf(admittedAs(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
      token: 'signed-step', binding: { ...withoutStep, sessionActionOrigin: turnOf('owner') } }))))],
    ['a step without its admission', claim(contextOf(step()))],
    ['the admission of another step', claim(contextOf(admittedAs(step(), step({ requestEnvelopeDigest: 'b'.repeat(43) }))))],
  ];
  for (const [name, decision] of refused) expect(await decision, name).toBe(false);
});

type AdmittedContext = NonNullable<Parameters<typeof readAdmittedActionRequesterAccountId>[0]>;
const carried = { serverId: 'home', accountId: 'account-b', machineId: 'machine', installationId: 'installation' };
const admission = { actorAccountId: 'account-b', custodianAccountId: 'account-a', machineId: 'machine',
  installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-root', binding: {
  accountId: 'account-b', custodianAccountId: 'account-a', serverIdentityId: 'home', machineId: 'machine',
  installationId: 'installation', actionId: 'action.invoke', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
  target: { kind: 'machine', machineId: 'machine' }, accountEncryptionMode: 'plain', admittedMachineRole: 'use',
  authentication: { kind: 'account', tokenEpoch: 1 } } });

it.each([
  ['a Machine admission', { machineAdmission: admission }, 'account-b'],
  ['a signed caller authorization', { callerInputAuthorization: signed }, 'account-b'],
  ['a signed Action authorization', { externalActionExecutionAuthorization: signed }, 'account-b'],
  ['a requester bootstrap', { requesterSessionBootstrap: { attribution: carried } }, 'account-b'],
  ['an inherited attribution', { requesterWorkAttributionV1: carried }, 'account-b'],
  ['a Workflow requester', { admittedHostWorkflowRequester: admission }, 'account-b'],
  ['a local sign-in', { authenticatedLocalRootCustody: { ...carried, serverIdentityId: 'home' } }, 'account-b'],
  ['a saved health check', { admittedSavedHealthCheck: { accountId: 'account-b' } }, 'account-b'],
  ['an API credential', { externalActionCredential: { accountId: 'account-b' } }, undefined],
  ['a Session origin', { sessionActionOrigin: { sessionId: 'session' } }, undefined],
  ['a Session receipt', { rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session' } }, undefined],
])('reads the requester from %s instead of the installed Account', (_kind, authority, expected) => {
  const context = { runtimeAccountId: 'account-a', serverId: 'home', ...authority } as unknown as AdmittedContext;
  expect(readAdmittedActionRequesterAccountId(context)).toBe(expected);
});

it('reads the installed Account when a call carries no other authority', () => {
  expect(readAdmittedActionRequesterAccountId({ runtimeAccountId: 'account-a' })).toBe('account-a');
  expect(readAdmittedActionRequesterAccountId({})).toBeUndefined();
});

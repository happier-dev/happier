import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../actions/actionSpecs.js';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import { projectApprovalRequestForPublicRead } from '../actions/actionApprovalPresentation.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { ApprovalRequestV1Schema, ApprovalRequestV2Schema, resolveApprovalRequestAppExecutionPlacement } from './approvalRequestV1.js';
import { TargetActionApprovalRequestV1Schema } from './targetActionApprovalRequestV1.js';
import { resolveApprovalExecutor } from './resolveApprovalExecutor.js';
import { buildApprovalExecutionOriginV1 } from '../actions/executor/approvalOrigins.js';

const surfaces = ['ui', 'voice', 'plugin', 'agent', 'mcp', 'cli', 'rpc', 'api'] as const;
const cases = [
  { actionId: 'launch_profiles.delete', input: { id: 'profile', expectedRevision: 1 }, expected: { kind: 'app', placement: 'account' } },
  { actionId: 'ui.find', input: { op: 'set', query: 'reviewed query' }, expected: { kind: 'app', placement: 'client' } },
  { actionId: 'paths.list_recent', input: { machineId: 'machine', limit: 10 }, expected: { kind: 'daemon', machineId: 'machine' } },
  { actionId: 'session.stop', input: { sessionId: 'session' }, expected: { kind: 'daemon', machineId: 'machine', sessionId: 'session' } },
  { actionId: 'mcp.servers.signIn.start', input: { serverId: 'oauth-server' }, expected: { kind: 'live_invocation' } },
  { actionId: 'teams.credentials.externalKeys.create', input: {
    resourceId: 'resource', teamMembershipId: 'membership', keyId: '123e4567-e89b-42d3-a456-426614174000',
    label: { content: { t: 'plain', v: 'Reviewed key' }, recipients: [] },
  }, expected: { kind: 'app', placement: 'account' } },
] as const;

function requestFor(actionId: Parameters<typeof getActionSpec>[0], input: unknown, surface: typeof surfaces[number] = 'cli') {
  return ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'system' }, requestedSurface: surface, actionId,
    actionArgs: getActionSpec(actionId).inputSchema.parse(input), summary: 'Reviewed effect',
    approval: { flow: 'deferred', result: 'required' },
    executionOriginV1: { v: 1, authority: 'account_automation', surface, caller: { kind: 'host' },
      serverId: 'home', accountId: 'account', machineId: 'machine', sessionId: 'session',
      ...(surface === 'api' ? { principalId: 'principal', credentialId: 'credential' } : {}),
      actionId, requestId: 'request' } });
}

describe('resolveApprovalExecutor', () => {
  it('routes an unsigned CLI Session start to the App only with a person and the exact computer', () => {
    const actionId = 'session.spawn_new';
    const target = { kind: 'machine', machineId: 'machine' } as const;
    const draft = requestFor(actionId, { executionTarget: { serverId: 'home', machineId: 'machine' } });
    const origin = { ...draft.executionOriginV1, authority: 'present_user', sessionId: undefined, serverIdentityId: 'home', target } as const;
    const request = ApprovalRequestV2Schema.parse({ ...draft, deciderRequirement: 'person', executionOriginV1: origin,
      preview: { requesterCredentialDisclosure: { disposition: 'ordinary_requester', accountId: 'account', machineId: 'machine' } } });
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'machine' });
    expect(resolveApprovalExecutor({ ...request, deciderRequirement: undefined })).toMatchObject({ kind: 'daemon' });
    expect(resolveApprovalExecutor({ ...request, executionOriginV1: { ...origin, surface: 'mcp' } })).toMatchObject({ kind: 'daemon' });
    expect(resolveApprovalExecutor({ ...request, executionOriginV1: { ...origin, machineId: 'wrong-machine' } })).toMatchObject({ kind: 'daemon' });
  });

  it('lets the deciding app bring the requester\'s own Provider connection to the computer their terminal named', () => {
    const actionId = 'providers.connections.enabled.set';
    const request = requestFor(actionId, { action: 'setEnabled', scope: 'machine', enabled: true, connectionId: 'pc_mine', machineId: 'friend' });
    const origin = { ...request.executionOriginV1, authority: 'present_user', sessionId: undefined, serverIdentityId: 'home',
      machineId: 'friend', target: { kind: 'machine', machineId: 'friend' } } as const;
    const terminal = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: origin });
    expect(resolveApprovalExecutor(terminal)).toEqual({ kind: 'app', placement: 'machine' });
    // The same when that computer received the signed request and asked; one the person owns runs it itself.
    const signedFor = (custodianAccountId: string) => ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...origin, authority: 'account_automation',
      externalActionInputSignature: 'a'.repeat(4_412), externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: 'home', machineId: 'friend',
        custodianAccountId, installationId: 'installation', actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
        target: origin.target } } } });
    expect(resolveApprovalExecutor(signedFor('friend-account'))).toEqual({ kind: 'app', placement: 'machine' });
    expect(resolveApprovalExecutor(signedFor('account'))).toMatchObject({ kind: 'daemon', machineId: 'friend' });
    // A Session and an API token keep the Machine that admitted them.
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...origin,
      caller: { kind: 'session', sessionId: 'requester', starterDepth: 0, turnDepth: 0 } } }))).toMatchObject({ kind: 'daemon', machineId: 'friend' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...request, requestedSurface: 'api', executionOriginV1: { ...origin,
      surface: 'api', principalId: 'principal', credentialId: 'credential' } }))).toMatchObject({ kind: 'daemon', machineId: 'friend' });
  });

  it('lets the deciding app start a Workflow that nobody signed for the computer its Session runs on', () => {
    const actionId = 'workflow.run.start';
    const request = requestFor(actionId, { runId: '44444444-4444-4444-8444-444444444444', source: { kind: 'saved', definitionId: '33333333-3333-4333-8333-333333333333',
      revision: { headerVersion: 1, bodyVersion: 1 } } }, 'agent');
    const target = { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work' } } as const;
    const signed = ApprovalRequestV2Schema.parse({ ...request, preview: { summary: 'Start workflow' }, executionOriginV1: { ...request.executionOriginV1,
      caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 }, serverIdentityId: 'home', target } });
    const disclosed = ApprovalRequestV2Schema.parse({ ...signed, preview: { summary: 'Start workflow',
      requesterCredentialDisclosure: { custodian: { accountId: 'owner' }, effectiveAccessClass: 'full' } } });
    for (const read of [disclosed, projectApprovalRequestForPublicRead(disclosed)]) {
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(read))).toEqual({ kind: 'app', placement: 'machine' });
    }
    // A public read of a signed start names no signature, and still belongs to its computer.
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(signed))))
      .toMatchObject({ kind: 'daemon', machineId: 'machine' });
  });

  it('lets the deciding app deliver an unsigned host MCP permission answer while Session requests keep their executor', () => {
    const actionId = 'session.permission.respond';
    const request = requestFor(actionId, { sessionId: 'target', requestId: 'permission-1', turnId: 'turn-1', decision: 'deny' }, 'mcp');
    const origin = { ...request.executionOriginV1, serverIdentityId: 'home', sessionId: 'target',
      target: { kind: 'machine', machineId: 'machine' } } as const;
    const host = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: origin });
    const session = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...origin, caller: {
      kind: 'session', sessionId: 'requester', starterDepth: 0, turnDepth: 0,
    } } });
    expect(resolveApprovalExecutor(host)).toEqual({ kind: 'app', placement: 'session' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(host))))
      .toEqual({ kind: 'app', placement: 'session' });
    expect(resolveApprovalExecutor(session)).toEqual({ kind: 'daemon', machineId: 'machine', sessionId: 'target' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(session))))
      .toEqual({ kind: 'daemon', machineId: 'machine', sessionId: 'target' });
  });

  it.each(['plugin', 'any'] as const)('returns a reviewed %s contributed Action trigger to its admitted Machine', selector => {
    const machineId = 'ticket-host';
    const actionId = 'workflow.trigger.add';
    const input = {
      workflow: 'builtin:review-and-converge',
      project: { machineId, directory: '/workspace/tickets' },
      trigger: {
        kind: 'action', phase: 'after', enabled: true,
        actionIds: ['fixture.tickets/actions/review-ticket'],
        ...(selector === 'plugin' ? { subject: { kind: 'plugin', serverId: 'home',
          pluginId: 'fixture.tickets', subjectKindId: 'ticket', identity: { ticketId: 'ticket-1' } } } : {}),
      },
    };
    const request = requestFor(actionId, input);
    const retained = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      authority: 'present_user', machineId, target: { kind: 'machine', machineId } } });

    expect(resolveApprovalExecutor(retained)).toEqual({ kind: 'daemon', machineId });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(retained))))
      .toEqual({ kind: 'daemon', machineId });
  });

  it.each(['cli', 'mcp'] as const)('replays an original %s Home Session read without promoting its contextual Machine to daemon custody', surface => {
    const actionId = 'session.status.get';
    const input = { sessionId: 'session', live: false };
    const context = { surface, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
      serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'account',
      actionRequestId: 'request', defaultSessionMachineId: 'unenrolled-cli-machine' };
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: 'session', context });
    const request = ApprovalRequestV2Schema.parse({ ...requestFor(actionId, input, surface), executionOriginV1: origin });
    expect(request.executionOriginV1.machineId).toBeUndefined();
    expect(request.executionOriginV1.target).toBeUndefined();
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'session' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(request))))
      .toEqual({ kind: 'app', placement: 'session' });

    const target = { kind: 'machine' as const, machineId: 'captured-machine' };
    const exactOrigin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: 'session',
      context: { ...context, defaultSessionMachineId: target.machineId, externalActionTarget: target } });
    const exact = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: exactOrigin });
    const signedOrigin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: 'session',
      context: { ...context, defaultSessionMachineId: target.machineId, externalActionTarget: target, signExternalActionApprovalInput: () => 'a'.repeat(4_412),
        externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
          accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
          serverIdentityId: 'stable-home', machineId: target.machineId, custodianAccountId: 'host',
          installationId: 'installation', actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target,
        } } } });
    const signed = ApprovalRequestV2Schema.parse({ ...request, requestedSurface: signedOrigin?.surface,
      executionOriginV1: signedOrigin });
    const session = ApprovalRequestV2Schema.parse({ ...exact, requestedSurface: 'agent', executionOriginV1: { ...exact.executionOriginV1,
      surface: 'agent', caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } } });
    for (const retained of [exact, signed, session]) {
      expect(resolveApprovalExecutor(retained)).toEqual({ kind: 'daemon', machineId: target.machineId, sessionId: 'session' });
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(retained))))
        .toEqual({ kind: 'daemon', machineId: target.machineId, sessionId: 'session' });
    }
  });

  it.each([
    { caller: { kind: 'host' }, placement: 'account' },
    { caller: { kind: 'session', sessionId: 'source', starterDepth: 0, turnDepth: 0 }, placement: 'client' },
    { caller: { kind: 'workflowRun', runId: 'run', authorization: {
      principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }, placement: 'client' },
  ] as const)('keeps public-link approval placement with its $caller.kind caller', ({ caller, placement }) => {
    const request = requestFor('artifact.public_link.create', { artifactId: 'artifact', audience: 'anonymous' });
    const approval = ApprovalRequestV2Schema.parse({ ...request,
      executionOriginV1: { ...request.executionOriginV1, caller } });
    expect(resolveApprovalExecutor(approval)).toEqual({ kind: 'app', placement });
    expect(resolveApprovalRequestAppExecutionPlacement(approval)).toBe(placement);
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(approval))))
      .toEqual({ kind: 'app', placement });
  });

  it.each(['cli', 'mcp', 'ui'] as const)('keeps the original Account Stop Ask distinct from signed Machine custody after %s public projection', surface => {
    const actionId = 'localServices.actions.stopManaged';
    const input = { requestId: 'stop-service', action: 'stop_managed',
      target: { kind: 'managed_service', managedServiceId: 'service', machineId: 'machine' } };
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const context = { surface, authority: 'account_automation' as const, actionCaller: { kind: 'host' as const },
      serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'account',
      actionRequestId: 'request', externalActionTarget: target, defaultSessionMachineId: 'machine' };
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context });
    const unsigned = ApprovalRequestV2Schema.parse({ ...requestFor(actionId, input, surface), executionOriginV1: origin });
    expect(resolveApprovalExecutor(unsigned)).toEqual({ kind: 'app', placement: 'machine' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(unsigned))))
      .toEqual({ kind: 'app', placement: 'machine' });
    const signedOrigin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null,
      context: { ...context, signExternalActionApprovalInput: () => 'a'.repeat(4_412),
        externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
          accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
          serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'host',
          installationId: 'installation', actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target,
        } } } });
    const signed = ApprovalRequestV2Schema.parse({ ...unsigned, requestedSurface: signedOrigin?.surface, executionOriginV1: signedOrigin });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'daemon', machineId: 'machine' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(signed))))
      .toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it.each(['cli', 'mcp', 'ui'] as const)('keeps a proposed conflict answer from %s with the person, not with the computer that asked', surface => {
    const actionId = 'workspace.sync.conflict.resolve';
    const input = { strategy: 'use_source', controllerMachineId: 'controller', hubWorkspaceRefId: 'alpha', path: 'README.md',
      source: { workspaceRefId: 'alpha', expected: { kind: 'missing' } }, targets: [{ workspaceRefId: 'beta', expected: { kind: 'missing' } }],
      relationshipIds: ['link'] };
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context: { surface,
      authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'stable-home',
      runtimeAccountId: 'account', actionRequestId: 'request', defaultSessionMachineId: 'asking-computer' } });
    const asked = ApprovalRequestV2Schema.parse({ ...requestFor(actionId, input, surface), executionOriginV1: origin });
    expect(resolveApprovalExecutor(asked)).toEqual({ kind: 'app', placement: 'machine' });
  });

  it('replays a person\'s UI Ask on the app when no originating Machine exists', () => {
    const request = requestFor('session.stop', { sessionId: 'session' }, 'ui');
    const { machineId: _machineId, ...origin } = request.executionOriginV1;
    const uiRequest = ApprovalRequestV2Schema.parse({ ...request,
      executionOriginV1: { ...origin, authority: 'present_user' } });
    expect(resolveApprovalExecutor(uiRequest)).toEqual({ kind: 'app', placement: 'session' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...uiRequest,
      executionOriginV1: { ...uiRequest.executionOriginV1, authority: 'account_automation' } })))
      .toEqual({ kind: 'unavailable', reason: 'missing_machine' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...uiRequest,
      executionOriginV1: { ...uiRequest.executionOriginV1, machineId: 'captured',
        target: { kind: 'machine', machineId: 'captured' } } })))
      .toEqual({ kind: 'daemon', machineId: 'captured', sessionId: 'session' });
  });

  it('routes deferred live-only authentication results to the captured Machine', () => {
    const request = requestFor('connectedServices.authentication.beginConnect', {
      machineId: 'machine', service: { pluginId: 'example.accounts', localId: 'service' }, modeId: 'manual',
    });
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it('keeps unprepared provider Link and prepared content replay on the retained controller', () => {
    const actionId = 'deployments.targets.link';
    const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'link',
      targetId: 'runtime', role: 'runtime', targetKind: 'platform', machines: [],
      source: { kind: 'plugin', contribution: { pluginId: 'example.deploy', localId: 'platform' } },
      provider: { credentialPrincipal: { kind: 'account', accountId: 'account',
        purpose: { consumer: { pluginId: 'example.deploy', localId: 'platform' }, purpose: 'manage' },
        target: { kind: 'account', account: { service: { pluginId: 'example.deploy', localId: 'service' }, accountId: 'credential' } } },
        providerIdentity: { providerAccountId: 'native-account', providerResourceId: 'native-resource', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } };
    const request = requestFor(actionId, input);
    const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...request.executionOriginV1, machineId: 'retained-controller',
      target: { kind: 'machine', machineId: 'retained-controller' },
    } });
    expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'retained-controller' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted))))
      .toEqual({ kind: 'daemon', machineId: 'retained-controller' });
    const { provider: _provider, ...prepared } = input;
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...targeted, actionArgs: {
      ...prepared, contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1,
    } }))).toEqual({ kind: 'daemon', machineId: 'retained-controller' });
  });

  it.each([
    { actionId: 'deployments.environments.create' as const, executor: { kind: 'app', placement: 'account' } as const },
    { actionId: 'deployments.targets.link' as const, executor: { kind: 'daemon', machineId: 'machine' } as const },
  ])('returns $actionId with a reviewed Machine retention edit to its captured executor', ({ actionId, executor }) => {
      const content = { contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 };
      const machines = [{ machineId: 'guest', installationId: 'guest-installation' }];
      const input = actionId === 'deployments.environments.create'
        ? { serverId: 'home', projectSourceId: 'source', requestKey: 'enable', protection: 'nonProduction',
          purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'machine', ...content,
          firstTargetLink: { machines, ...content } }
        : { serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'link',
          targetId: 'own-server', role: 'runtime', machines, ...content };
      const request = requestFor(actionId, input);
      const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
        ...request.executionOriginV1, target: { kind: 'machine', machineId: 'machine' },
      } });
      expect(resolveApprovalExecutor(targeted)).toEqual(executor);
      const reviewed = ApprovalRequestV2Schema.parse({ ...targeted, preview: { hostReviewedChildren: { children: [{
        action: 'machines.managed.retention.update', role: 'target-retention:guest', input: {
          homeId: 'home', managedId: 'allocation', expectedIntentRevision: 4,
          retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        },
      }] } } });
      expect(resolveApprovalExecutor(reviewed)).toEqual({ kind: 'daemon', machineId: 'machine' });
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(reviewed))))
        .toEqual({ kind: 'daemon', machineId: 'machine' });
      const accountChildren = ApprovalRequestV2Schema.parse({ ...targeted, preview: { hostReviewedChildren: { children: [{
        action: 'machines.managed.list', role: 'allocations', input: { homeId: 'home' },
      }] } } });
      expect(resolveApprovalExecutor(accountChildren)).toEqual(executor);
    });

  it.each([true, false])('routes retained plugin publication by background custody (background=%s)', background => {
    const input = { discussionId: 'discussion', localId: 'publication',
      content: { v: 1, parts: [{ t: 'text', text: 'Reviewed publication' }] } };
    const origin = buildApprovalExecutionOriginV1({ actionId: 'discussion.post', input, targetSessionId: null,
      context: { surface: 'plugin', authority: 'account_automation', serverId: 'home', serverIdentityId: 'stable-home',
        runtimeAccountId: 'account', actionRequestId: 'background-publication', actionCaller: {
          kind: 'plugin', pluginId: 'example.channels', contributionLocalId: 'ingress',
          sourceCustody: { kind: 'development', registeredRootId: 'root' },
          ...(background ? { originSurface: 'background' as const } : {}),
          materialization: { pluginId: 'example.channels', machineId: 'origin-machine', materializationId: 'materialization' },
        } } });
    expect(origin?.target).toEqual(background ? { kind: 'machine', machineId: 'origin-machine' } : undefined);
    const request = ApprovalRequestV2Schema.parse({ ...requestFor('discussion.post', input, 'plugin'),
      executionOriginV1: origin, approval: { flow: 'blocking', result: 'required' } });
    const expected = background ? { kind: 'live_invocation', daemonMachineId: 'origin-machine' } : { kind: 'live_invocation' };
    expect(resolveApprovalExecutor(request)).toEqual(expected);
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(request))))
      .toEqual(expected);
  });

  it.each(surfaces)('returns a retained bootstrap retry to its captured Machine across %s approval replay', surface => {
    const request = requestFor('machines.managed.bootstrap.retry', {
      homeId: 'home', managedId: 'retained-running-guest', expectedIntentRevision: 1,
    }, surface);
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...request.executionOriginV1, machineId: 'retained-controller', target: { kind: 'machine', machineId: 'retained-controller' },
    } });
    expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'retained-controller' });
    // Public approval reads omit private authorization. Location must still
    // lead to the captured controller, where ordinary admission owns replay.
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted))))
      .toEqual({ kind: 'daemon', machineId: 'retained-controller' });
  });

  it.each(['cli', 'ui'] as const)('retains an admitted preset Archive host through deferred %s approval and public reads', surface => {
    const actionId = 'machines.presets.archive';
    const input = { homeId: 'home', id: 'preset', expectedRevision: 3 };
    const context = { surface, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
      serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'account',
      actionRequestId: 'request', defaultSessionMachineId: 'original-host' };
    const preview = { hostReviewedChildren: { children: [
      { action: { pluginId: 'happier.machine.lima', localId: 'prepare-inspect' }, role: 'preparationInspect' },
      { action: { pluginId: 'happier.machine.lima', localId: 'prepare-destroy' }, role: 'preparationDestroy' },
    ] } };
    // Metadata has no children; Account-target cloud cleanup has the same
    // qualified roles as native cleanup, but selects no Machine target.
    const cloudPreview = { hostReviewedChildren: { children: preview.hostReviewedChildren.children.map(child => ({
      ...child, action: { ...child.action, pluginId: 'compute.example' },
    })) } };
    for (const entry of [
      { target: undefined, preview: undefined },
      { target: undefined, preview: cloudPreview },
      { target: { kind: 'machine' as const, machineId: 'original-host' }, preview },
    ]) {
      const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null,
        context: { ...context, ...(entry.target ? { externalActionTarget: entry.target } : {}) } });
      const request = ApprovalRequestV2Schema.parse({ ...requestFor(actionId, input, surface),
        executionOriginV1: origin, ...(entry.preview ? { preview: entry.preview } : {}) });
      expect(request.executionOriginV1.target).toEqual(entry.target);
      const expected = entry.target ? { kind: 'daemon', machineId: entry.target.machineId } : { kind: 'app', placement: 'account' };
      expect(resolveApprovalExecutor(request)).toEqual(expected);
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(request))))
        .toEqual(expected);
    }
    const prepareId = 'machines.presets.prepare';
    const prepareInput = { ...input, machineId: 'original-host' };
    const prepareOrigin = buildApprovalExecutionOriginV1({ actionId: prepareId, input: prepareInput, targetSessionId: null, context });
    const prepare = ApprovalRequestV2Schema.parse({ ...requestFor(prepareId, prepareInput, surface), executionOriginV1: prepareOrigin });
    expect(resolveApprovalExecutor(prepare)).toEqual({ kind: 'daemon', machineId: 'original-host' });
  });

  it.each(['cli', 'ui'] as const)('returns immediate and deferred retained controls to their controller across %s approval replay', surface => {
    for (const actionId of ['machines.managed.delete', 'machines.managed.power.set'] as const) {
      const request = requestFor(actionId, {
        homeId: 'home', managedId: 'lima-leaf', when: 'now', expectedRevision: 0,
        ...(actionId === 'machines.managed.delete' ? { intent: 'delete', reviewedDependencies: true } : { intent: 'stop' }),
      }, surface);
      // An ambient Machine does not turn a controllerless Account proposal native.
      expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
      const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
        ...request.executionOriginV1, machineId: 'retained-controller',
        target: { kind: 'machine', machineId: 'retained-controller' },
      } });
      expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'retained-controller' });
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted))))
        .toEqual({ kind: 'daemon', machineId: 'retained-controller' });
      const deferred = ApprovalRequestV2Schema.parse({ ...targeted,
        actionArgs: { homeId: 'home', managedId: 'lima-leaf', when: 'after-idle',
          ...(actionId === 'machines.managed.delete' ? { intent: 'delete', reviewedDependencies: true } : { intent: 'stop' }) },
      });
      expect(resolveApprovalExecutor(deferred)).toEqual({ kind: 'daemon', machineId: 'retained-controller' });
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(deferred))))
        .toEqual({ kind: 'daemon', machineId: 'retained-controller' });
    }
  });

  it.each(['machines.managed.inspect', 'machines.managed.bootstrap.retry', 'machines.managed.acquire'] as const)('returns native %s approval to its controller after public projection', actionId => {
    const input = actionId === 'machines.managed.inspect'
      ? { homeId: 'home', managedId: 'guest' }
      : actionId === 'machines.managed.bootstrap.retry' ? { homeId: 'home', managedId: 'guest', expectedIntentRevision: 1 }
      : { enrollmentIdentity: { kind: 'existingUser', role: 'personal' },
          selection: { kind: 'one-off', homeId: 'home', controller: { machineId: 'controller', installationId: 'installation' },
            launch: { provider: { pluginId: 'compute.example', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } };
    const request = requestFor(actionId, input);
    if (actionId !== 'machines.managed.acquire') expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...request.executionOriginV1, machineId: 'controller', target: { kind: 'machine', machineId: 'controller' },
    } });
    expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'controller' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted))))
      .toEqual({ kind: 'daemon', machineId: 'controller' });
  });

  it.each(surfaces)('routes placement and private custody independently of the %s surface', surface => {
    for (const row of cases) {
      const expected = row.expected.kind === 'live_invocation' && (surface === 'agent' || surface === 'rpc' || surface === 'api')
        ? { ...row.expected, daemonMachineId: 'machine' } : row.expected;
      expect(resolveApprovalExecutor(requestFor(row.actionId, row.input, surface)), row.actionId).toEqual(expected);
    }
  });

  it.each(['ui', 'voice', 'cli', 'plugin'] as const)('resumes a blocking %s host closure at its original invocation', surface => {
    for (const row of cases.slice(0, 4)) {
      const request = requestFor(row.actionId, row.input, surface);
      expect(resolveApprovalExecutor({ ...request, approval: { flow: 'blocking', result: 'required' } })).toEqual({ kind: 'live_invocation' });
    }
  });

  it.each(['plugin', 'voice'] as const)('keeps an unsigned %s private result in its originating app without a daemon destination', surface => {
    const request = requestFor('mcp.servers.signIn.start', { serverId: 'oauth-server' }, surface);
    const origin = surface === 'plugin' ? { ...request.executionOriginV1, caller: {
      kind: 'plugin' as const, pluginId: 'example.oauth', contributionLocalId: 'settings',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'root' },
    } } : request.executionOriginV1;
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: origin })))
      .toEqual({ kind: 'live_invocation' });
  });

  it.each(['cli', 'mcp'] as const)('delivers a signed %s live result to its captured daemon invocation', surface => {
    const request = requestFor('mcp.servers.signIn.start', { serverId: 'oauth-server' }, surface === 'mcp' ? 'agent' : surface);
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const caller = { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      // Session MCP ingress is retained as the admitted Agent origin.
      ...(surface === 'mcp' ? { surface: 'agent', caller, callerPermissionMode: null,
        sessionInputSource: { sourceSessionId: 'session', sourceTurnId: 'turn', via: 'action' } } : {}),
      serverIdentityId: 'stable-home', target, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'account',
        installationId: 'installation', actionId: request.actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target,
        ...(surface === 'mcp' ? { sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn',
          callerPermissionMode: null, requestId: 'request' },
          sessionActionSource: { machineId: 'machine', installationId: 'installation' } } : {}),
      } } } });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'live_invocation', daemonMachineId: 'machine' });
  });

  it('classifies the D26B agent confidential browser request as a live invocation', () => {
    const actionId = 'browser.automation.secret.fill';
    const request = requestFor(actionId, { serverId: 'home', sessionId: 'session', machineId: 'machine',
      browserSessionId: 'browser-session', viewId: 'view', tabId: 'tab', frameId: 'frame', documentId: 'document',
      navigationGeneration: 1, origin: 'https://example.test',
      field: { fieldId: 'password', focusId: 'focus', locator: '#password' }, purpose: 'Sign in' }, 'agent');
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'live_invocation', daemonMachineId: 'machine' });
  });

  it('does not turn a signed Account request into a daemon effect', () => {
    const request = requestFor('launch_profiles.delete', { id: 'profile', expectedRevision: 1 }, 'cli');
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      serverIdentityId: 'stable-home', target, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'account',
        installationId: 'installation', actionId: request.actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target,
      } } } });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'app', placement: 'account' });
  });

  it('returns reviewed ingress preparation to its controller across private and public approval reads', () => {
    const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 21,
      contentArtifactId: 'original-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      patch: { ingress: { kind: 'cloudflareTunnel' } } };
    const request = requestFor('deployments.environments.update', input);
    // A controllerless Account proposal can still prepare using its own custody.
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...request.executionOriginV1, machineId: 'controller', target: { kind: 'machine', machineId: 'controller' },
    } });
    // The public read omits private signing ports. Placement must still return
    // the reviewed preparation to the installation that can rebuild them.
    expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'controller' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted))))
      .toEqual({ kind: 'daemon', machineId: 'controller' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...targeted,
      actionArgs: { ...input, patch: { buildMachineId: 'future-builder' } },
    }))).toEqual({ kind: 'daemon', machineId: 'controller' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse({ ...targeted,
      actionArgs: { ...input, patch: { deployerMode: 'managers' } },
    }))).toEqual({ kind: 'app', placement: 'account' });
  });

  it('replays a signed Agent Run Now on the original executor, apart from the requesting Session host', () => {
    const actionId = WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID;
    const input = { automationId: 'automation', idempotencyKey: 'occurrence' };
    const request = requestFor(actionId, input, 'agent');
    const caller = { kind: 'session' as const, sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'machine' as const, machineId: 'original-executor' };
    const origin = {
      ...request.executionOriginV1, caller, target, machineId: target.machineId,
      serverIdentityId: 'stable-home', requesterSessionMachineId: 'session-host', callerPermissionMode: null,
      sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'turn', via: 'action' },
    };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...origin, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'stable-home', machineId: target.machineId, custodianAccountId: 'account',
        installationId: 'executor-installation', actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target,
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' },
        sessionActionSource: { machineId: 'session-host', installationId: 'source-installation' },
      } },
    } });
    const check = ApprovalRequestV2Schema.parse({ ...signed, actionArgs: { ...input, checkTriggerId: 'schedule' },
      preview: { requesterAppHostedCheckNow: true },
    });
    expect(resolveApprovalExecutor(check)).toEqual({ kind: 'app', placement: 'account' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(check))))
      .toEqual({ kind: 'app', placement: 'account' });
    expect(resolveApprovalExecutor({ ...check, actionArgs: input })).toEqual({ kind: 'daemon', machineId: target.machineId });
    const unsigned = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: origin });
    expect(resolveApprovalExecutor(unsigned)).toEqual({ kind: 'app', placement: 'account' });
    expect(resolveApprovalExecutor(requestFor(actionId, input, 'ui'))).toEqual({ kind: 'app', placement: 'account' });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'daemon', machineId: target.machineId });
  });

  it('retains signed API-token Account replay on its originating host after public projection', () => {
    const request = requestFor('workflow.trigger.run_now', { automationId: 'automation' }, 'api');
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      serverIdentityId: 'stable-home', target, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', principalId: 'principal', credentialId: 'credential',
        serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'account',
        installationId: 'installation', actionId: request.actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target, grant: API_TOKEN_FULL_GRANT_V1,
      } } } });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'daemon', machineId: 'machine' });
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(signed))))
      .toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it('keeps signed API-token power on its Home-admitted Machine while unsigned power remains Account-owned', () => {
    const request = requestFor('machines.managed.power.set', { homeId: 'home', managedId: 'managed',
      intent: 'stop', when: 'now', expectedRevision: 0 }, 'api');
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      serverIdentityId: 'stable-home', target, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', principalId: 'principal', credentialId: 'credential',
        serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'account',
        installationId: 'installation', actionId: request.actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target, grant: API_TOKEN_FULL_GRANT_V1,
      } } } });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'daemon', machineId: 'machine' });
    const deferred = ApprovalRequestV2Schema.parse({ ...signed,
      actionArgs: { homeId: 'home', managedId: 'managed', intent: 'stop', when: 'after-idle' } });
    expect(resolveApprovalExecutor(deferred)).toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it('keeps native deployment replay on its recorded controller and refuses an unplaced automated proposal', () => {
    const request = requestFor('deployments.deploy', { serverId: 'stable-home', environmentId: 'environment',
      expectedRevision: 9, requestKey: 'native-deploy', targetLinkId: 'target-link', expectedTargetLinkRevision: 1,
      contentArtifactId: 'candidate', contentHeaderVersion: 3, contentBodyVersion: 3 }, 'ui');
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'daemon', machineId: 'machine' });
    const { machineId: _machineId, sessionId: _sessionId, ...unplacedOrigin } = request.executionOriginV1;
    const unplaced = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: unplacedOrigin });
    expect(resolveApprovalExecutor(unplaced)).toEqual({ kind: 'unavailable', reason: 'missing_machine' });
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const signed = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      serverIdentityId: 'stable-home', target, externalActionInputSignature: 'a'.repeat(4_412),
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'stable-home', machineId: 'machine', custodianAccountId: 'account',
        installationId: 'installation', actionId: request.actionId, requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43), target,
      } } } });
    expect(resolveApprovalExecutor(signed)).toEqual({ kind: 'daemon', machineId: 'machine' });
    const publicRead = ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(signed));
    expect(publicRead.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
    expect(publicRead.executionOriginV1.externalActionInputSignature).toBeUndefined();
    expect(resolveApprovalExecutor(publicRead)).toEqual({ kind: 'daemon', machineId: 'machine' });
    const caller = { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 };
    const proposal = ApprovalRequestV2Schema.parse({ ...signed, requestedSurface: 'agent',
      createdBy: { surface: 'agent', sessionId: 'session' }, executionOriginV1: { ...signed.executionOriginV1,
        surface: 'agent', caller, callerPermissionMode: null,
        sessionInputSource: { sourceSessionId: 'session', sourceTurnId: 'turn', via: 'action' },
        externalActionExecutionAuthorization: { ...signed.executionOriginV1.externalActionExecutionAuthorization,
          binding: { ...signed.executionOriginV1.externalActionExecutionAuthorization!.binding,
            actionId: 'approval.request.create', sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn',
              callerPermissionMode: null, requestId: 'request' },
            sessionActionSource: { machineId: 'machine', installationId: 'installation' } } },
      } });
    expect(resolveApprovalExecutor(proposal)).toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it('keeps targeted Saved Secret binding preparation on its controller across public approval reads', () => {
    const actionId = 'deployments.bindings.set';
    const input = getActionSpec(actionId).inputSchema.parse({ serverId: 'stable-home', environmentId: 'environment',
      expectedRevision: 9, set: [{ purpose: 'dataRole', role: 'readOnlyPassword', service: 'database',
        source: { kind: 'secret', ref: 'happier:shared-secret:v1:secret', resourceRevision: 1 } }], remove: [] });
    const request = requestFor(actionId, input);
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null,
      context: { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'stable-home', runtimeAccountId: 'account',
        actionRequestId: 'read-role-request', externalActionTarget: target,
        signExternalActionApprovalInput: () => 'a'.repeat(4_412),
        externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
          accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 },
          serverIdentityId: 'stable-home', machineId: 'controller', custodianAccountId: 'account',
          installationId: 'installation', actionId, requestId: 'read-role-request',
          requestEnvelopeDigest: 'a'.repeat(43), target,
        } } } });
    const targeted = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: origin });
    expect(resolveApprovalExecutor(targeted)).toEqual({ kind: 'daemon', machineId: 'controller' });
    const publicRead = ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(targeted));
    expect(publicRead.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
    expect(publicRead.executionOriginV1.externalActionInputSignature).toBeUndefined();
    expect(resolveApprovalExecutor(publicRead)).toEqual({ kind: 'daemon', machineId: 'controller' });
    expect(resolveApprovalExecutor({ ...publicRead, actionArgs: { serverId: 'stable-home' } }))
      .toEqual({ kind: 'unavailable', reason: 'invalid_input' });
  });

  it('returns a Machine-targeted native deployment approval to its controller without an external caller carrier', () => {
    const request = requestFor('deployments.deploy', { serverId: 'stable-home', environmentId: 'environment',
      expectedRevision: 9, requestKey: 'native-deploy', targetLinkId: 'target-link', expectedTargetLinkRevision: 1,
      contentArtifactId: 'candidate', contentHeaderVersion: 3, contentBodyVersion: 3 }, 'mcp');
    const retained = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1,
      serverIdentityId: 'stable-home', machineId: 'controller',
      target: { kind: 'machine', machineId: 'controller' },
    } });
    expect(resolveApprovalExecutor(retained)).toEqual({ kind: 'daemon', machineId: 'controller' });
  });

  it('keeps only Workflow model reservations on their captured daemon', () => {
    const request = requestFor('discussion.invite', { discussionId: 'discussion', participant: {
      kind: 'model', participantSlotId: 'workflow:run:invocation', launch: {
        executionTarget: { serverId: 'home', machineId: 'machine' },
        directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      },
    } }, 'agent');
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'app', placement: 'account' });
    const workflow = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: {
      ...request.executionOriginV1, caller: { kind: 'workflowRun', runId: 'run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
    } });
    expect(resolveApprovalExecutor(workflow)).toEqual({ kind: 'app', placement: 'account' });
    const reservation = ApprovalRequestV2Schema.parse({ ...workflow, executionOriginV1: {
      ...workflow.executionOriginV1, caller: { ...workflow.executionOriginV1.caller,
        discussionModelReservation: { discussionId: 'discussion', participantSlotId: 'workflow:run:invocation' },
      },
    } });
    expect(resolveApprovalExecutor(reservation)).toEqual({ kind: 'daemon', machineId: 'machine' });
  });

  it('returns an approved Workflow plan save to the computer that admitted the Run', () => {
    const draft = requestFor('tasks.internal.create', {
      plan: { kind: 'workflow', title: 'Release checklist', tasks: [{ id: 'check', title: 'Check the logs' }] },
    }, 'agent');
    const workflow = ApprovalRequestV2Schema.parse({ ...draft, executionOriginV1: {
      ...draft.executionOriginV1, caller: { kind: 'workflowRun', runId: 'run', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
    } });
    expect(resolveApprovalExecutor(workflow)).toEqual({ kind: 'daemon', machineId: 'machine' });
    expect(resolveApprovalExecutor({ ...workflow, executionOriginV1: { ...workflow.executionOriginV1, machineId: undefined } }))
      .toEqual({ kind: 'unavailable', reason: 'missing_machine' });
  });

  it('uses input-dependent placement and refuses missing daemon placement without inventing a Machine', () => {
    const account = requestFor('providers.connections.describe', {});
    expect(resolveApprovalExecutor(account)).toEqual({ kind: 'app', placement: 'account' });
    const machine = requestFor('providers.connections.describe', { machineId: 'machine' });
    expect(resolveApprovalExecutor(machine)).toEqual({ kind: 'daemon', machineId: 'machine' });
    expect(resolveApprovalExecutor({ ...machine, executionOriginV1: { ...machine.executionOriginV1, machineId: undefined } }))
      .toEqual({ kind: 'unavailable', reason: 'missing_machine' });
    expect(resolveApprovalExecutor({ ...account, actionArgs: { scope: 'invalid' } }))
      .toEqual({ kind: 'unavailable', reason: 'invalid_input' });
  });

  it('runs a dangerous client proposal in the approving app even without a source Machine', () => {
    const request = requestFor('relay.runtime.uninstall', {}, 'agent');
    expect(resolveApprovalExecutor({ ...request, executionOriginV1: { ...request.executionOriginV1, machineId: undefined } }))
      .toEqual({ kind: 'app', placement: 'client' });
  });

  it('keeps released V1 history readable without treating it as executable', () => {
    const request = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, actionId: 'session.stop', actionArgs: { sessionId: 'session' }, summary: 'Stop' });
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'unavailable', reason: 'legacy_request' });
  });

  it('routes blocking installed-policy managed controls to the retained controller daemon instead of a live CLI room', () => {
    for (const [actionId, actionArgs] of [
      ['machines.managed.power.set', { homeId: 'home', managedId: 'guest', intent: 'start', when: 'now', expectedRevision: 1 }],
      ['machines.managed.delete', { homeId: 'home', managedId: 'guest', intent: 'delete', when: 'now', expectedRevision: 1, reviewedDependencies: true }],
    ] as const) {
      const base = requestFor(actionId, actionArgs, 'cli');
      const policy = ApprovalRequestV2Schema.parse({
        ...base,
        deciderRequirement: 'person',
        approval: { flow: 'blocking', result: 'required' },
        executionOriginV1: {
          ...base.executionOriginV1,
          authority: 'account_automation',
          caller: { kind: 'host' },
          machineId: 'retained-controller',
          target: { kind: 'machine', machineId: 'retained-controller' },
        },
      });
      const expected = { kind: 'live_invocation', daemonMachineId: 'retained-controller' } as const;
      expect(resolveApprovalExecutor(policy)).toEqual(expected);
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(policy))))
        .toEqual(expected);
      // Present-user terminal blocking requests without a retained policy authority keep live CLI routing.
      const terminal = ApprovalRequestV2Schema.parse({
        ...policy,
        executionOriginV1: { ...policy.executionOriginV1, authority: 'present_user' },
      });
      expect(resolveApprovalExecutor(terminal)).toEqual({ kind: 'live_invocation' });
      // Without the policy's person mark, the Ask keeps its original waiter and that waiter's decision rule.
      const { deciderRequirement: _mark, ...unmarked } = policy;
      expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(unmarked))).toEqual({ kind: 'live_invocation' });
    }
  });

  it('routes contributed approvals by captured placement and preserves their private live input', () => {
    const request = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
      createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'system' }, requestedSurface: 'plugin',
      qualifiedActionId: 'example.plugin/actions/publish', input: {},
      sourceCustody: { kind: 'development', registeredRootId: 'root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish',
      replayPlacement: { serverId: 'home', machineId: 'machine', defaultSessionId: 'session' } });
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'daemon', machineId: 'machine', sessionId: 'session' });
    expect(resolveApprovalExecutor({ ...request, approvalInputCustody: 'live_only' })).toEqual({ kind: 'live_invocation', daemonMachineId: 'machine' });
    expect(resolveApprovalExecutor({ ...request, replayPlacement: undefined })).toEqual({ kind: 'unavailable', reason: 'missing_machine' });
  });
});

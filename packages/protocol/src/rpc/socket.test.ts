import { describe, expect, it } from 'vitest';
import * as socketProtocol from './socket.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from './methods.js';
import { resolveMachineRpcRoutePolicy } from '../machines/peer/mediation/rpc/routePolicyV1.js';

it('retains the exact native destination in signed TARGET routing', () => {
  const routing = { v: 1, phase: 'prepare', operationId: 'native-copy', accountServerId: 'home',
    targetMachineId: 'controller', targetRootPath: '/same/path',
    targetManaged: { managedId: 'guest', controller: { machineId: 'controller', installationId: 'installed-controller' } },
    targetContext: { machineAdmission: { machineId: 'controller', installationId: 'installed-controller',
      actorAccountId: 'account', custodianAccountId: 'account', role: 'manage', encryptionMode: 'plain' }, callerAuthority: 'present_user' } };
  expect(socketProtocol.WorkspaceSyncTargetRoutingV1Schema.parse(routing)).toEqual(routing);
  const named = { ...routing, targetRootPath: '/same/a\\b ' };
  expect(socketProtocol.WorkspaceSyncTargetRoutingV1Schema.parse(named)).toEqual(named);
  expect(socketProtocol.WorkspaceSyncTargetRoutingV1Schema.safeParse({ ...routing,
    targetManaged: { ...routing.targetManaged, machineId: 'guest-machine' } }).success).toBe(false);
});

it('retains Home admission for fresh starts while a trusted admitted start receives Session scope', () => {
  const method = SESSION_RPC_METHODS.EXECUTION_RUN_START;
  expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(method, 'session-a')).toBeNull();
  expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(method, 'session-a', { admittedAgentStart: true }))
    .toEqual({ kind: 'session.write', sessionId: 'session-a', authority: 'sessionOwner' });
  // A Run's next turn arrives with the same admission; stopping or reading a Run doesn't.
  for (const turn of [SESSION_RPC_METHODS.EXECUTION_RUN_SEND, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START]) {
    expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(turn, 'session-a', { admittedAgentStart: true }))
      .toEqual({ kind: 'session.write', sessionId: 'session-a', authority: 'sessionOwner' });
  }
  expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
    'session-a', { admittedAgentStart: true })).toEqual(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(
    SESSION_RPC_METHODS.EXECUTION_RUN_STOP, 'session-a'));
  // Admission of a start supplies neither a permission actor nor another Session's access.
  expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(RPC_METHODS.SESSION_PERMISSION_RESPOND,
    'session-a', { admittedAgentStart: true })).toBeNull();
});

it('names the Session owner on each read of the Session’s Runs', () => {
  for (const read of [SESSION_RPC_METHODS.EXECUTION_RUN_GET, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, SESSION_RPC_METHODS.EXECUTION_RUN_LIST]) {
    expect(socketProtocol.resolveSocketRpcSameAccountSessionAuthorizationV1(read, 'session-a'), read)
      .toEqual({ kind: 'session.write', sessionId: 'session-a', authority: 'sessionOwner' });
  }
});

it('keeps the native applied-selection read on the exact Session owner', () => {
  expect(socketProtocol.resolveSocketRpcSessionAuthorization('session.agentStart.selection.read.v1'))
    .toMatchObject({ authority: 'sessionOwner', routeToSessionOwnerDaemon: true });
  expect(resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1))
    .toMatchObject({ routeClass: 'server_required', sharedMachineAccess: 'custodian_only', rpcClassification: 'internal_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true } });
});

it('keeps Home Machine-read authority closed and outside generic client authorization', () => {
  const authority = socketProtocol.SocketRpcMachineReadServerOriginAuthorizationContextV1Schema.parse({
    kind: 'machine.read.serverOrigin', accountId: 'alice', machineId: 'machine-a',
  });
  expect(socketProtocol.isSocketRpcMachineReadServerOriginAuthorizationContext(authority)).toBe(true);
  expect(socketProtocol.parseSocketRpcAuthorizationContext(authority)).toBeNull();
  for (const invalid of [{ ...authority, resourceId: 'injected' }, { ...authority, accountId: '' },
    { ...authority, machineId: '' }, { kind: authority.kind }]) {
    expect(socketProtocol.isSocketRpcMachineReadServerOriginAuthorizationContext(invalid)).toBe(false);
  }
});

it('classifies detached execution reads without weakening Session authority or the Session-only broker', () => {
  for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_GET, SESSION_RPC_METHODS.EXECUTION_RUN_LIST, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT]) {
    expect(socketProtocol.resolveSocketRpcSessionAuthorization(method)).toMatchObject({
      authority: 'readTranscript', routeToSessionOwnerDaemon: true, machineScope: true,
    });
    expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required', sharedMachineAccess: 'use' });
  }
  expect(resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER))
    .toMatchObject({ routeClass: 'server_required', sharedMachineAccess: 'custodian_only' });
  expect(socketProtocol.resolveSocketRpcSessionAuthorization(SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1))
    .toMatchObject({ authority: 'sessionOwner', routeToSessionOwnerDaemon: true });
  expect(socketProtocol.resolveSocketRpcSessionAuthorization(SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1)?.machineScope).toBeUndefined();
});

it('admits turn abort under its own Action while retaining submit-input capability', () => {
  expect(socketProtocol.resolveSocketRpcSessionAuthorization('session-a:abort')).toMatchObject({
    authority: 'submitAgentInput', actionId: 'session.turn.cancel', routeToSessionOwnerDaemon: true,
  });
});

it('keeps explicit replies on the exact publisher Session with Action authority and origin', () => {
  const method = 'session.message.reply';
  expect(socketProtocol.resolveSocketRpcSessionAuthorization(`session-a:${method}`)).toMatchObject({
    authority: 'sessionOwner', actionId: method, routeToSessionOwnerDaemon: true,
  });
  expect(socketProtocol.isSessionActionRpcMethodV1(`session-a:${method}`)).toBe(true);
  expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({
    routeClass: 'server_required', sharedMachineAccess: 'custodian_only',
  });
});

it('carries Session question origin only through the modern question operations', () => {
  expect(socketProtocol.isSessionActionRpcMethodV1(RPC_METHODS.SESSION_USER_ACTION_ANSWER)).toBe(true);
  expect(socketProtocol.isSessionActionRpcMethodV1(SESSION_RPC_METHODS.SESSION_NEEDS_YOU_RAISE)).toBe(true);
  for (const method of ['permission', 'session.structuredQuestion.respond.v1', RPC_METHODS.APPROVAL_REQUEST_DECIDE]) {
    expect(socketProtocol.isSessionActionRpcMethodV1(method), method).toBe(false);
  }
});

it('admits optional exact Session read proof on PR evidence without changing Machine routing', () => {
  for (const method of [RPC_METHODS.SCM_PULL_REQUEST_LIST, RPC_METHODS.SCM_PULL_REQUEST_GET]) {
    expect(socketProtocol.resolveSocketRpcSessionAuthorization(`machine:${method}`)).toMatchObject({
      authority: 'readTranscript', optionalSessionScope: true, routeToSessionOwnerDaemon: false,
    });
  }
});

it('keeps batched SCM evidence on Home admission and excludes its stamp from generic caller proof', () => {
  expect(socketProtocol.resolveSocketRpcSessionAuthorization(`machine:${RPC_METHODS.SCM_WORK_EVIDENCE_READ}`))
    .toMatchObject({ authority: 'readTranscript', routeToSessionOwnerDaemon: false });
  expect(resolveMachineRpcRoutePolicy(RPC_METHODS.SCM_WORK_EVIDENCE_READ))
    .toMatchObject({ routeClass: 'server_required', readOnly: true, rpcClassification: 'internal_only' });
  expect(socketProtocol.parseSocketRpcAuthorizationContext({ kind: 'scm.workEvidence.admitted',
    admissions: [{ kind: 'session.write', sessionId: 'other-session' }] })).toBeNull();
});

it('keeps Machine access-loss custody server-origin private and closed', () => {
  const marker = { kind: 'machine.accessLoss.serverOrigin' };
  expect(socketProtocol.isSocketRpcMachineAccessLossServerOriginAuthorizationContext(marker)).toBe(true);
  expect(socketProtocol.isSocketRpcMachineAccessLossServerOriginAuthorizationContext({ ...marker, subjectAccountId: 'bob' })).toBe(false);
  expect(socketProtocol.parseSocketRpcAuthorizationContext(marker)).toBeNull();
});

it('preserves the predecessor Session-write shape and rejects additional authority fields', () => {
  const authorization = { kind: 'session.write', sessionId: ' session-a ' };
  expect(socketProtocol.parseSocketRpcAuthorizationContext(authorization))
    .toEqual({ kind: 'session.write', sessionId: 'session-a' });
  expect(socketProtocol.parseSocketRpcAuthorizationContext({ ...authorization, accountId: 'other-account' }))
    .toBeNull();
  expect(socketProtocol.parseSocketRpcAuthorizationContext(Object.assign([], authorization))).toBeNull();
  expect(socketProtocol.parseSocketRpcAuthorizationContext(Object.create(authorization))).toBeNull();
});

it('keeps Session-read proof separate from write and owner authority', () => {
  const authorization = { kind: 'session.read', sessionId: ' session-a ' };
  expect(socketProtocol.parseSocketRpcAuthorizationContext(authorization))
    .toEqual({ kind: 'session.read', sessionId: 'session-a' });
  for (const invalid of [{ ...authorization, authority: 'sessionOwner' }, { ...authorization, accountId: 'other' },
    { ...authorization, sessionId: '' }, Object.create(authorization)]) {
    expect(socketProtocol.parseSocketRpcAuthorizationContext(invalid)).toBeNull();
  }
});

it('retains only the literal server-proven Session-owner authority in the closed Session-write carrier', () => {
  const authorization = { kind: 'session.write', sessionId: ' session-a ', authority: 'sessionOwner' };
  expect(socketProtocol.parseSocketRpcAuthorizationContext(authorization))
    .toEqual({ kind: 'session.write', sessionId: 'session-a', authority: 'sessionOwner' });
  for (const invalid of [{ ...authorization, authority: 'present_user' }, { ...authorization, authority: true },
    { ...authorization, accountId: 'other-account' }]) {
    expect(socketProtocol.parseSocketRpcAuthorizationContext(invalid)).toBeNull();
  }
});

it('requires Session ownership for native Realtime Start while preserving shared input and question capability', () => {
  expect(socketProtocol.resolveSocketRpcSessionAuthorization(`session-a:${SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START}`))
    .toMatchObject({ authority: 'sessionOwner', routeToSessionOwnerDaemon: true });
  for (const method of [SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, RPC_METHODS.SESSION_USER_ACTION_ANSWER]) {
    expect(socketProtocol.resolveSocketRpcSessionAuthorization(`session-a:${method}`))
      .toMatchObject({ authority: 'submitAgentInput', routeToSessionOwnerDaemon: true });
  }
});

import {
  SOCKET_RPC_EVENTS,
  SocketRpcCancellationPayloadSchema,
  SocketRpcTransportResponseEnvelopeV1Schema,
} from './socket.js';

it('admits only non-secret Session transfer routing for attachment kinds', () => {
  const schema = socketProtocol.SessionTransferRoutingV1Schema;
  expect(schema).toBeDefined();
  const routing = { method: RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, t: 'session_attachment_upload_v1', sessionId: 'session-a' };
  expect(schema.safeParse(routing).success).toBe(true);
  expect(schema.safeParse({ ...routing, t: 'session_file_download_v1' }).success).toBe(false);
  expect(schema.safeParse({ ...routing, method: RPC_METHODS.READ_FILE }).success).toBe(false);
  expect(schema.safeParse({ ...routing, fileName: 'private.txt' }).success).toBe(false);
  expect(schema.safeParse({ ...routing, sessionId: ' session-a ' }).success).toBe(false);
  expect(schema.safeParse({ method: RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
    t: 'session_attachment_download_v1', sessionId: 'session-a' }).success).toBe(true);
  expect(schema.safeParse({ method: RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
    t: 'composer_media_stage_inspect_v1', sessionId: 'session-a' }).success).toBe(false);
});

describe('SOCKET_RPC_EVENTS wire ABI', () => {
  it('preserves the established socket event literals', () => {
    expect(SOCKET_RPC_EVENTS).toEqual({
      REGISTER: 'rpc-register',
      REGISTERED: 'rpc-registered',
      REGISTERED_BATCH: 'rpc-registered-batch',
      UNREGISTER: 'rpc-unregister',
      UNREGISTERED: 'rpc-unregistered',
      ERROR: 'rpc-error',
      CALL: 'rpc-call',
      REQUEST: 'rpc-request',
      CANCEL: 'rpc-cancel',
      CONTINUATION: 'rpc-continuation',
    });
  });
});

describe('SocketRpcCancellationPayloadSchema', () => {
  it('accepts only one bounded request correlation field', () => {
    expect(SocketRpcCancellationPayloadSchema.parse({ requestId: 'rpc_request-1' }))
      .toEqual({ requestId: 'rpc_request-1' });
    expect(SocketRpcCancellationPayloadSchema.safeParse({ requestId: '' }).success).toBe(false);
    expect(SocketRpcCancellationPayloadSchema.safeParse({ requestId: 'rpc_request-1', target: 'other' }).success)
      .toBe(false);
  });
});

describe('SocketRpcTransportResponseEnvelopeV1Schema', () => {
  it('accepts only the strict non-secret stopped acknowledgement', () => {
    expect(SocketRpcTransportResponseEnvelopeV1Schema.parse({
      v: 1,
      result: 'opaque-encrypted-result',
      acknowledgement: {
        kind: 'session.stop',
        status: 'stopped',
      },
    })).toEqual({
      v: 1,
      result: 'opaque-encrypted-result',
      acknowledgement: {
        kind: 'session.stop',
        status: 'stopped',
      },
    });

    expect(SocketRpcTransportResponseEnvelopeV1Schema.safeParse({
      v: 1,
      result: 'opaque-encrypted-result',
      acknowledgement: {
        kind: 'session.stop',
        status: 'requested',
      },
    }).success).toBe(false);
    expect(SocketRpcTransportResponseEnvelopeV1Schema.safeParse({
      v: 1,
      result: 'opaque-encrypted-result',
      acknowledgement: {
        kind: 'session.stop',
        status: 'stopped',
        sessionId: 'must-not-leak',
      },
    }).success).toBe(false);
  });

  it('requires an own result property when stopped proof is present', () => {
    expect(SocketRpcTransportResponseEnvelopeV1Schema.safeParse({
      v: 1,
      acknowledgement: {
        kind: 'session.stop',
        status: 'stopped',
      },
    }).success).toBe(false);
  });
});

describe('isHandoffTargetNamedByOriginalRequestV1', () => {
  it('accepts only the computer and folder a readable request names, and leaves a sealed one to its source', () => {
    const { isHandoffTargetNamedByOriginalRequestV1: isNamed } = socketProtocol;
    const envelope = (input: unknown) => ({ v: 1, requestId: 'request', target: { kind: 'machine', machineId: 'source' }, input }) as
      Parameters<typeof isNamed>[0];
    const target = { targetMachineId: 'target', targetRootPath: '/shared/folder' };
    expect(isNamed(envelope({ targetMachineId: 'target', targetPath: ' /shared/folder ' }), target)).toBe(true);
    for (const input of [{ targetMachineId: 'target', targetPath: '/shared/other' }, { targetMachineId: 'other', targetPath: '/shared/folder' },
      { targetMachineId: 'target' }, null, 'target']) expect(isNamed(envelope(input), target)).toBe(false);
    const spaced = { targetMachineId: 'target', targetPath: '/shared/folder ' };
    expect(isNamed(envelope(spaced), target)).toBe(false);
    expect(isNamed(envelope(spaced), { ...target, targetRootPath: '/shared/folder ' })).toBe(true);
    expect(isNamed({ v: 2 } as Parameters<typeof isNamed>[0], target)).toBe(true);
  });
});

describe('isSignedWorkspaceSyncRequesterPhaseV1', () => {
  const PHASES = ['preflight', 'prepare', 'release', 'inspect', 'dependencies', 'remove', 'resolve'] as const;
  const phasesOf = (actionId: string, options: Readonly<{ accountId?: string; decision?: 'approve' | 'reject' }> = {}) => {
    const authorization = { binding: { actionId, requestId: 'request', accountId: options.accountId ?? 'guest', custodianAccountId: 'owner',
      ...(options.decision ? { approvalDecisionAdmission: { artifactId: 'ask', decision: options.decision } } : {}) } } as
      Parameters<typeof socketProtocol.isSignedWorkspaceSyncRequesterPhaseV1>[1];
    return PHASES.filter(phase => socketProtocol.isSignedWorkspaceSyncRequesterPhaseV1({ target: { phase } }, authorization));
  };

  it('lets each signed request of a guest carry only its own steps', () => {
    expect(phasesOf('session.handoff')).toEqual(['release']);
    expect(phasesOf('workspace.sync.relationship.create')).toEqual(['release']);
    expect(phasesOf('workspace.sync.relationship.replace')).toEqual(['release']);
    expect(phasesOf('projects.worker.copy.inspect')).toEqual(['inspect']);
    expect(phasesOf('workspace.sync.conflict.inspect')).toEqual(['inspect']);
    expect(phasesOf('workspace.sync.conflict.resolve')).toEqual(['inspect', 'resolve']);
    expect(phasesOf('projects.worker.copy.retire')).toEqual(['inspect', 'dependencies', 'remove']);
    expect(phasesOf('approval.request.decide', { decision: 'approve' })).toEqual(['inspect', 'dependencies', 'remove', 'resolve']);
    expect(phasesOf('approval.request.decide', { decision: 'reject' })).toEqual([]);
    expect(phasesOf('projects.open')).toEqual([]);
  });

  it('keeps the source owner’s admission for a link release', () => {
    for (const actionId of ['workspace.sync.relationship.create', 'workspace.sync.relationship.replace', 'session.handoff']) {
      expect(phasesOf(actionId, { accountId: 'owner' })).toEqual(['release']);
    }
    for (const actionId of ['projects.worker.copy.inspect', 'workspace.sync.conflict.inspect', 'workspace.sync.conflict.resolve', 'projects.worker.copy.retire']) {
      expect(phasesOf(actionId, { accountId: 'owner' })).toEqual([]);
    }
    expect(socketProtocol.isSignedWorkspaceSyncRequesterPhaseV1({ target: { phase: 'inspect' } }, undefined)).toBe(false);
  });
});

describe('isSignedWorkspaceSyncHandoffReleaseV1', () => {
  const buildAuth = (actionId: string, accountId = 'guest', custodianAccountId = 'owner') =>
    ({ binding: { actionId, accountId, custodianAccountId } }) as Parameters<typeof socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1>[1];

  it('matches release routing paired with a session.handoff authorization across both routing shapes', () => {
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ phase: 'release' }, buildAuth('session.handoff'))).toBe(true);
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase: 'release' } }, buildAuth('session.handoff'))).toBe(true);
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase: 'release' } }, buildAuth('session.handoff', 'owner', 'owner'))).toBe(true);
  });

  it('returns false for non-release phases, missing routing or authorization, and non-handoff actions', () => {
    for (const phase of ['preflight', 'prepare', 'inspect', 'dependencies', 'remove'] as const) {
      expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ phase }, buildAuth('session.handoff'))).toBe(false);
      expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase } }, buildAuth('session.handoff'))).toBe(false);
    }
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase: 'release' } }, undefined)).toBe(false);
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase: 'release' } }, null)).toBe(false);
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1(undefined, buildAuth('session.handoff'))).toBe(false);
    expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1(null, buildAuth('session.handoff'))).toBe(false);
    for (const actionId of ['projects.open', 'workspace.sync.relationship.create', 'workspace.sync.relationship.replace']) {
      expect(socketProtocol.isSignedWorkspaceSyncHandoffReleaseV1({ target: { phase: 'release' } }, buildAuth(actionId))).toBe(false);
    }
  });
});

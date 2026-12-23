import { describe, expect, it } from 'vitest';

import {
  DaemonLocalServiceActionExecuteRequestV1Schema,
  DaemonLocalServiceActionExecuteResponseV1Schema,
} from '../local/services/actions/v1.js';
import {
  DaemonLocalServiceInventoryRefreshRequestV1Schema,
  DaemonLocalServiceInventoryRefreshResponseV1Schema,
  DaemonLocalServiceInventorySnapshotRequestV1Schema,
  DaemonLocalServiceInventorySnapshotResponseV1Schema,
} from '../local/services/inventory/v1.js';
import {
  DaemonLocalServiceLauncherSnapshotRequestV1Schema,
  DaemonLocalServiceLauncherSnapshotResponseV1Schema,
  DaemonLocalServiceLauncherStartRequestV1Schema,
  DaemonLocalServiceLauncherStartResponseV1Schema,
} from '../local/services/launcher/v1.js';
import {
  DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema,
  DaemonLocalServicePublicPreviewCreateRequestV1Schema,
  DaemonLocalServicePublicPreviewRevokeRequestV1Schema,
  DaemonLocalServicePublicPreviewStatusRequestV1Schema,
} from '../local/services/public/v1.js';
import {
  RPC_ERROR_CODES,
  RPC_ERROR_MESSAGES,
  RPC_METHODS,
  SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS,
  SESSION_RPC_METHODS,
  isSocketRpcAutomationReplyHandoffServerOriginAuthorizationContext,
  isRpcMethodNotFoundResult,
  parseSocketRpcAuthorizationContext,
  resolveSocketRpcSessionPermissionDecisionAuthorizationMethod,
  resolveSocketRpcSessionWriteAuthorizationMethod,
} from './index.js';

describe('rpc wire compatibility', () => {
  it('pins the current negotiation and Session access refusal literals', () => {
    expect(RPC_ERROR_CODES).toEqual({
      CLIENT_AMBIGUOUS: 'RPC_CLIENT_AMBIGUOUS',
      CLIENT_NOT_AVAILABLE: 'RPC_CLIENT_NOT_AVAILABLE',
      UPDATE_REQUIRED: 'RPC_UPDATE_REQUIRED',
      METHOD_NOT_AVAILABLE: 'RPC_METHOD_NOT_AVAILABLE',
      METHOD_NOT_FOUND: 'RPC_METHOD_NOT_FOUND',
      TRANSPORT_UNAVAILABLE: 'RPC_TRANSPORT_UNAVAILABLE',
      OUTCOME_UNKNOWN: 'RPC_OUTCOME_UNKNOWN',
      FORBIDDEN: 'RPC_FORBIDDEN',
      MACHINE_REACH_DENIED: 'machine_reach_denied',
      MACHINE_KEY_UNCONFIRMED: 'machine_key_unconfirmed',
      MACHINE_ROLE_INACTIVE: 'machine_role_inactive',
      SESSION_MACHINE_CONTROL_UNAVAILABLE: 'RPC_SESSION_MACHINE_CONTROL_UNAVAILABLE',
      TEAM_AUTHENTICATION_REQUIRED: 'RPC_TEAM_AUTHENTICATION_REQUIRED',
      TEAM_AUTHENTICATION_UNAVAILABLE: 'RPC_TEAM_AUTHENTICATION_UNAVAILABLE',
    });
    expect(RPC_ERROR_MESSAGES).toEqual({
      METHOD_NOT_AVAILABLE: 'RPC method not available',
      METHOD_NOT_FOUND: 'Method not found',
      FORBIDDEN: 'Forbidden',
      SESSION_MACHINE_CONTROL_UNAVAILABLE: 'Session machine control unavailable',
      TEAM_AUTHENTICATION_REQUIRED: 'Team authentication required',
      TEAM_AUTHENTICATION_UNAVAILABLE: 'Team authentication unavailable',
    });
  });

  it('treats both legacy message-only and current coded method-not-found results as unsupported', () => {
    expect(isRpcMethodNotFoundResult({
      errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
      error: 'future daemon payload',
    })).toBe(true);
    expect(isRpcMethodNotFoundResult({
      error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
    })).toBe(true);
    expect(isRpcMethodNotFoundResult({
      error: `${RPC_ERROR_MESSAGES.METHOD_NOT_FOUND}: daemon.executionRuns.list`,
    })).toBe(false);
  });

  it('pins execution-run and replay method literals consumed across rpc boundaries', () => {
    expect(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST).toBe('daemon.executionRuns.list');
    expect(RPC_METHODS.SESSION_SPAWN_NEW).toBe('session.spawnNew');
    expect(RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY).toBe('session.continueWithReplay');
    expect(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).toBe(
      'daemon.extensions.contributionRegistryProjection.describe',
    );
    expect(RPC_METHODS.DAEMON_PLUGIN_UI_ARTIFACT_BYTES_READ).toBe('daemon.plugins.uiArtifacts.bytes.read');
    expect(RPC_METHODS.DAEMON_PLUGIN_COLLECTION_CANDIDATE_PREPARATION_EXECUTE).toBe(
      'daemon.plugins.collections.candidatePreparation.execute',
    );
    expect(RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH).toBe(
      'daemon.plugins.composerReferences.search',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT).toBe(
      'daemon.localServices.inventory.snapshot',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH).toBe(
      'daemon.localServices.inventory.refresh',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT).toBe(
      'daemon.localServices.launcher.snapshot',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START).toBe(
      'daemon.localServices.launcher.start',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_EXECUTE).toBe(
      'daemon.localServices.actions.execute',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT).toBe('daemon.localServices.preview.snapshot');
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS).toBe(
      'daemon.localServices.publicPreview.status',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE).toBe(
      'daemon.localServices.publicPreview.create',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE).toBe(
      'daemon.localServices.publicPreview.revoke',
    );
    expect(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_COPY_URL).toBe(
      'daemon.localServices.publicPreview.copyUrl',
    );
    expect(RPC_METHODS.DAEMON_BROWSER_CONTEXT_DISPATCH).toBe('daemon.browser.context.dispatch');
    expect(RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT).toBe('daemon.browser.diagnostics.snapshot');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_START).toBe('daemon.browser.recording.start');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_STOP).toBe('daemon.browser.recording.stop');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_CANCEL).toBe('daemon.browser.recording.cancel');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_STATUS).toBe('daemon.browser.recording.status');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_LIST).toBe('daemon.browser.recording.list');
    expect(RPC_METHODS.DAEMON_BROWSER_RECORDING_CLEANUP).toBe('daemon.browser.recording.cleanup');
    expect(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT).toBe('daemon.devices.simulator.preview.snapshot');
    expect(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION).toBe('daemon.devices.simulator.preview.action');
    expect(SESSION_RPC_METHODS.EXECUTION_RUN_START).toBe('execution.run.start');
    expect(SESSION_RPC_METHODS.EXECUTION_RUN_LIST).toBe('execution.run.list');
    expect(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_OPEN_V1)
      .toBe('managedServer.endpoint.read.open.v1');
    expect(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_NEXT_V1)
      .toBe('managedServer.endpoint.read.next.v1');
    expect(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_CANCEL_V1)
      .toBe('managedServer.endpoint.read.cancel.v1');
    expect((SESSION_RPC_METHODS as any).SESSION_TERMINAL_COMPOSER_CLEAR).toBe('session.terminalComposer.clear');
  });

  it('exposes only the live session generation-apply seam', () => {
    expect((RPC_METHODS as Record<string, string>).DAEMON_CONNECTED_SERVICE_AUTH_GROUP_GENERATION_APPLY).toBeUndefined();
    expect((SESSION_RPC_METHODS as Record<string, string>).SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION).toBe(
      'session.connectedServiceAuth.applyGeneration',
    );
  });

  it('classifies and parses session-write socket RPC authorization context', () => {
    expect(SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE).toBe('session.write');
    expect(resolveSocketRpcSessionWriteAuthorizationMethod('machine-1:daemon.sessionRunner.restart.confirmedBackground'))
      .toBe('daemon.sessionRunner.restart.confirmedBackground');
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART,
    )).toBe(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART);
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_V2,
    )).toBe(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_V2);
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      `machine-1:${RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART}`,
    )).toBe(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART);
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      RPC_METHODS.STOP_SESSION,
    )).toBe(RPC_METHODS.STOP_SESSION);
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      `machine-1:${RPC_METHODS.STOP_SESSION}`,
    )).toBe(RPC_METHODS.STOP_SESSION);
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      'session-1:session.permission.remote.grants.list',
    )).toBe('session.permission.remote.grants.list');
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      'session-1:session.permission.remote.grants.revoke',
    )).toBe('session.permission.remote.grants.revoke');
    expect(resolveSocketRpcSessionWriteAuthorizationMethod(
      RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_ALL,
    )).toBeNull();
    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
      sessionId: ' sess_1 ',
    })).toEqual({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
      sessionId: 'sess_1',
    });
    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
      sessionId: '',
    })).toBeNull();
  });

  it('classifies decision RPCs and accepts only a strict server-stamped account actor', () => {
    expect(SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND).toBe(
      'session.permission.respond',
    );
    expect(resolveSocketRpcSessionPermissionDecisionAuthorizationMethod(
      `session-1:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
    )).toBe(RPC_METHODS.SESSION_PERMISSION_RESPOND);
    expect(resolveSocketRpcSessionPermissionDecisionAuthorizationMethod('session-1:permission')).toBe('permission');
    expect(resolveSocketRpcSessionPermissionDecisionAuthorizationMethod('session-1:approval.request.decide')).toBe('approval.request.decide');
    expect(resolveSocketRpcSessionPermissionDecisionAuthorizationMethod(
      `session-1:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`,
    )).toBe(RPC_METHODS.SESSION_USER_ACTION_ANSWER);
    expect(resolveSocketRpcSessionPermissionDecisionAuthorizationMethod('session-1:permission.extra')).toBeNull();

    const requesterDecision = { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: 'session-1', actor: { kind: 'accountUser', accountId: 'requester', relationship: 'sharedApprover' },
      authentication: { tokenEpoch: 4, evidence: { v: 1, evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } } };
    expect(parseSocketRpcAuthorizationContext(requesterDecision)).toEqual(requesterDecision);
    expect(parseSocketRpcAuthorizationContext({ ...requesterDecision,
      authentication: { ...requesterDecision.authentication, authority: 'present_user' } })).toBeNull();
    expect(parseSocketRpcAuthorizationContext({ ...requesterDecision,
      authentication: { tokenEpoch: -1 } })).toBeNull();

    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: ' session-1 ',
      actor: {
        kind: 'accountUser',
        accountId: 'account-owner',
        relationship: 'owner',
      },
    })).toEqual({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: 'session-1',
      actor: {
        kind: 'accountUser',
        accountId: 'account-owner',
        relationship: 'owner',
      },
    });

    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: 'session-1',
      actor: {
        kind: 'externalHuman',
        assurance: 'pluginAsserted',
        namespace: 'channels',
        principalId: 'person-1',
        assertedBy: { pluginId: 'happier.channels', contributionLocalId: 'telegram' },
      },
    })).toBeNull();
    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: 'session-1',
      actor: {
        kind: 'accountUser',
        accountId: 'account-owner',
        relationship: 'owner',
        forged: true,
      },
    })).toBeNull();
    expect(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
      sessionId: 'session-1',
      actor: {
        kind: 'accountUser',
        accountId: 'account-owner',
        relationship: 'owner',
      },
      forged: true,
    })).toBeNull();
  });

  it('keeps the Automation reply-handoff transport origin out of the generic session authorization parser', () => {
    const serverOrigin = {
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.AUTOMATION_REPLY_HANDOFF_SERVER_ORIGIN,
    } as const;
    const readParsedSessionId = (
      authorization: ReturnType<typeof parseSocketRpcAuthorizationContext>,
    ): string | null => authorization?.sessionId ?? null;

    expect(SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.AUTOMATION_REPLY_HANDOFF_SERVER_ORIGIN)
      .toBe('automation.replyHandoff.serverOrigin');
    expect(isSocketRpcAutomationReplyHandoffServerOriginAuthorizationContext(serverOrigin)).toBe(true);
    expect(isSocketRpcAutomationReplyHandoffServerOriginAuthorizationContext({
      ...serverOrigin,
      forged: true,
    })).toBe(false);
    expect(parseSocketRpcAuthorizationContext(serverOrigin)).toBeNull();
    expect(readParsedSessionId(parseSocketRpcAuthorizationContext({
      kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
      sessionId: 'session-1',
    }))).toBe('session-1');
  });

  it('parses Local Services inventory rpc envelopes for snapshot and refresh results', () => {
    expect(DaemonLocalServiceInventorySnapshotRequestV1Schema.parse({
      machineId: 'machine-a',
    })).toEqual({
      machineId: 'machine-a',
    });

    expect(DaemonLocalServiceInventoryRefreshRequestV1Schema.parse({
      machineId: 'machine-a',
    })).toEqual({
      machineId: 'machine-a',
    });

    const successSnapshot = {
      v: 1,
      machineId: 'machine-a',
      generatedAt: 3_000,
      refreshState: 'idle',
      entries: [],
      diagnostics: [],
    } as const;
    expect(DaemonLocalServiceInventorySnapshotResponseV1Schema.parse({
      protocolVersion: 1,
      snapshot: successSnapshot,
    }).snapshot.refreshState).toBe('idle');

    expect(DaemonLocalServiceInventoryRefreshResponseV1Schema.parse({
      protocolVersion: 1,
      snapshot: {
        ...successSnapshot,
        generatedAt: 3_500,
        refreshState: 'error',
        diagnostics: [{
          code: 'scan_failed',
          message: 'scanner unavailable',
          severity: 'error',
        }],
      },
    }).snapshot.refreshState).toBe('error');

    expect(DaemonLocalServiceInventorySnapshotResponseV1Schema.safeParse({
      protocolVersion: 1,
      snapshot: successSnapshot,
      controlServerToken: 'must-not-leak',
    }).success).toBe(false);
  });

  it('parses Local Services launcher snapshot and action execute rpc envelopes', () => {
    expect(DaemonLocalServiceLauncherSnapshotRequestV1Schema.parse({
      machineId: 'machine-a',
      sessionId: 'session-a',
    })).toEqual({
      machineId: 'machine-a',
      sessionId: 'session-a',
    });

    expect(DaemonLocalServiceLauncherSnapshotResponseV1Schema.parse({
      protocolVersion: 1,
      snapshot: {
        v: 1,
        machineId: 'machine-a',
        sessionId: 'session-a',
        updatedAt: 4_000,
        targets: [],
      },
    }).snapshot.machineId).toBe('machine-a');

    expect(DaemonLocalServiceLauncherStartRequestV1Schema.parse({
      machineId: 'machine-a',
      targetId: 'managed:web',
    })).toEqual({
      machineId: 'machine-a',
      targetId: 'managed:web',
    });

    expect(DaemonLocalServiceLauncherStartResponseV1Schema.parse({
      protocolVersion: 1,
      machineId: 'machine-a',
      targetId: 'managed:web',
      status: 'succeeded',
      snapshot: {
        v: 1,
        machineId: 'machine-a',
        updatedAt: 4_000,
        targets: [],
      },
    }).targetId).toBe('managed:web');

    const actionRequest = DaemonLocalServiceActionExecuteRequestV1Schema.parse({
      requestId: 'request-a',
      target: {
        kind: 'inventory_entry',
        inventoryEntryId: 'inventory-a',
        machineId: 'machine-a',
      },
      action: 'forget',
    });
    expect(actionRequest.action).toBe('forget');

    expect(DaemonLocalServiceActionExecuteResponseV1Schema.parse({
      protocolVersion: 1,
      result: {
        v: 1,
        requestId: 'request-a',
        action: 'forget',
        status: 'succeeded',
        auditEvents: [{
          v: 1,
          eventId: 'event-a',
          requestId: 'request-a',
          machineId: 'machine-a',
          action: 'forget',
          result: 'succeeded',
          recordedAt: 4_100,
        }],
      },
    }).result.status).toBe('succeeded');

    expect(DaemonLocalServiceActionExecuteResponseV1Schema.parse({
      protocolVersion: 1,
      result: {
        v: 1,
        requestId: 'request-b',
        action: 'terminate_detected',
        status: 'failed',
        reasonCode: 'process_not_found',
        auditEvents: [],
      },
    }).result.reasonCode).toBe('process_not_found');

    expect(DaemonLocalServiceActionExecuteResponseV1Schema.safeParse({
      protocolVersion: 1,
      result: {
        v: 1,
        requestId: 'request-b',
        action: 'terminate_detected',
        status: 'failed',
        auditEvents: [],
      },
    }).success).toBe(false);
  });


  it('parses Local Services public preview rpc control envelopes', () => {
    expect(DaemonLocalServicePublicPreviewStatusRequestV1Schema.parse({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
    })).toEqual({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
    });

    expect(DaemonLocalServicePublicPreviewCreateRequestV1Schema.parse({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      mode: 'secret_link',
      ttlMs: 300_000,
    })).toEqual({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      mode: 'secret_link',
      ttlMs: 300_000,
    });

    expect(DaemonLocalServicePublicPreviewRevokeRequestV1Schema.parse({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      exposureId: 'exposure-a',
    })).toEqual({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      exposureId: 'exposure-a',
    });

    expect(DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema.parse({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      exposureId: 'exposure-a',
    })).toEqual({
      machineId: 'machine-a',
      sessionId: 'session-a',
      previewId: 'preview-a',
      exposureId: 'exposure-a',
    });
  });
});

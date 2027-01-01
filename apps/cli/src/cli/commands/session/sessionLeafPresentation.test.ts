import { describe, expect, it } from 'vitest';
import { listActionCliCommandDeclarations } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/commandResults';
import { listPendingRequests, projectSessionStatusPendingRequestsV1 } from '@happier-dev/session-core/pending';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { printActionCliSuccessWarning } from '@/cli/actions/commandPresentation';
import { compileActionCliCommands } from '@/cli/actions/compiledCommands';
import { captureConsoleText, captureStdout } from '@/testkit/logger/captureOutput';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { summarizeSessionRecord } from '@/cli/output/session/sessionSummary';
import { SESSION_STATUS_PRESENTATION, SESSION_STOP_PRESENTATION } from './sessionLeafPresentation';

describe('Session status presentation', () => {
  it('prints the pending permission and observed native controls', async () => {
    const argumentsFixture = { text: 'Check the fixture' };
    const pendingRequests = projectSessionStatusPendingRequestsV1(listPendingRequests({
      sessionId: 'session', active: true, permissionRelationship: 'owner',
      agentState: AgentStateSchema.parse({ requests: {
        'permission-address': { tool: 'mcp__fixture__echo', kind: 'permission', arguments: argumentsFixture, createdAt: 1 },
      } }),
      actionConfirmations: null, presentationCompletedRequests: null, projected: null,
    }));
    const session = summarizeSessionRecord({ credentials: { token: 'test-token', encryption: null }, accountEncryptionMode: 'plain',
      session: createSessionRecordFixture({ id: 'session', active: true, encryptionMode: 'plain', metadata: '{}' }) });
    const observedControls = { model: { id: 'test/selected', reasoningEffort: 'low' }, modeId: 'plan' };
    const payload = SessionStatusResultSchema.parse({ session, pendingRequests, observedControls });
    const command = compileActionCliCommands(listActionCliCommandDeclarations()).find(candidate => candidate.actionId === 'session.status.get');
    if (!command) throw new Error('Missing status command');
    const output = captureStdout();
    try {
      await SESSION_STATUS_PRESENTATION.presentSuccess!(payload, { command, json: true, input: { sessionId: 'session' }, callerInput: {} });
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, kind: 'session_status', data: {
        pendingRequests: [{ requestId: 'permission-address', kind: 'permission', tool: 'mcp__fixture__echo', arguments: argumentsFixture }],
        observedControls,
      } });
    } finally {
      output.restore();
    }
  });
});

describe('Session stop presentation', () => {
  const payload = { sessionId: 'session', stopped: false, holdRecorded: false, holdFailure: 'metadata_tuple_conflict',
    stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } };
  const command = () => {
    const found = compileActionCliCommands(listActionCliCommandDeclarations()).find(candidate => candidate.actionId === 'session.stop');
    if (!found) throw new Error('Missing stop command');
    return found;
  };

  it('shows the failed hold beside an unconfirmed Stop in JSON', async () => {
    const output = captureStdout();
    try {
      await SESSION_STOP_PRESENTATION.presentSuccess!(payload, { command: command(), json: true, input: { sessionId: 'session' }, callerInput: {} });
      expect(JSON.parse(output.text())).toMatchObject({ ok: true, kind: 'session_stop', data: {
        stopped: false, holdRecorded: false, holdFailure: 'metadata_tuple_conflict',
        stopOutcome: { status: 'physical_stop_unconfirmed' } } });
    } finally {
      output.restore();
    }
  });

  it('shows the failed hold beside an unconfirmed Stop in text', async () => {
    const output = captureConsoleText();
    try {
      await SESSION_STOP_PRESENTATION.presentSuccess!(payload, { command: command(), json: false, input: { sessionId: 'session' }, callerInput: {} });
      expect(output.text()).toContain('Could not save the Stop hold until Resume.');
      expect(output.text()).toContain('stop could not be confirmed');
    } finally {
      output.restore();
    }
  });

  it('treats an accepted Stop as stopping, but keeps a failed hold an error', async () => {
    const stopOutcome = { status: 'physical_stop_unconfirmed', reason: 'daemon_stop_requested' };
    const accepted = { sessionId: 'session', stopped: false, stopOutcome };
    expect(SESSION_STOP_PRESENTATION.classifyResult!(accepted, { actionId: 'session.stop' })).toBeNull();
    expect(SESSION_STOP_PRESENTATION.classifyResult!({ ...payload, stopOutcome }, { actionId: 'session.stop' }))
      .toMatchObject({ errorCode: 'session_stop_unconfirmed', details: { holdFailure: 'metadata_tuple_conflict' } });
    const output = captureConsoleText();
    try {
      await SESSION_STOP_PRESENTATION.presentSuccess!(accepted, { command: command(), json: false, input: { sessionId: 'session' }, callerInput: {} });
      expect(output.text()).toContain('session is stopping');
      expect(output.text()).not.toContain('could not be confirmed');
    } finally {
      output.restore();
    }
  });

  it('points to computer removal when the missing daemon cannot confirm Stop', () => {
    expect(SESSION_STOP_PRESENTATION.classifyResult!(payload, { actionId: 'session.stop' })).toMatchObject({
      errorCode: 'session_stop_unconfirmed',
      errorMessage: expect.stringContaining('Machines → Details → Remove machine'),
    });
  });
});

describe('Approval decision presentation', () => {
  it('prints the leftover setup key path and retains rewind warnings on the registered decision route', async () => {
    const path = '/var/lib/happier/join.key';
    const output = captureConsoleText();
    try {
      await printActionCliSuccessWarning(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { execution: { ok: true, result: {
        status: 'applied', machineId: 'target-machine', metadataVersion: 4, posture: null, selections: [],
        observation: { revision: 1, management: { daemon: 'ready', providers: [], publicSsh: 'unknown' },
          privateNetworks: [], ingress: [] },
        credentialCleanup: 'recoveryRequired', credentialCleanupPath: path,
      } } });
      await printActionCliSuccessWarning(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { execution: { ok: true, result: {
        rangePublicationFailure: { code: 'session_rollback_range_not_recorded' },
      } } });
      expect(output.text()).toContain(`Ask an administrator to remove the leftover setup key file at ${path}`);
      expect(output.text()).toContain('session_rollback_range_not_recorded');
    } finally {
      output.restore();
    }
  });
});

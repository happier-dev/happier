import { describe, expect, it } from 'vitest';
import { readContributedActionCall, readHappierActionToolFailure, readHappierActionToolName, readHappierActionToolPayload, readHappierActionToolResultCandidates } from './happierActionToolResult.js';
import { readHappierActionCallId, readHappierActionCallInput } from './happierActionCall.js';
import { parseHappierToolsShellBridgeCommand } from '../tools/happierToolsShellBridge.js';

/** The MCP text envelope an Agent's transcript stores for a first-party Action call. */
function mcpTextResult(payload: unknown) {
  const text = JSON.stringify(payload);
  return {
    content: [{ type: 'text', text }],
    structuredContent: null,
    text,
    _mcp: { serverId: 'happier', toolId: 'action_execute' },
    _happier: { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'mcp__happier__action_execute' },
  };
}
const input = { actionId: 'session.stop', input: { sessionId: 's1' } };

describe('readHappierActionToolFailure', () => {
  it('reads a safe refusal from the first-party shell bridge receipt only', () => {
    const command = 'happier tools call --agent-bridge --source happier --tool action_execute --args-json "{}" --json';
    const bridge = parseHappierToolsShellBridgeCommand(command);
    if (bridge?.kind !== 'call') throw new Error('Expected a shell bridge call');
    const bridgeInput = {
      command,
      _happier: { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'action_execute' },
      happierToolsShellBridge: bridge,
    };
    const result = { stdout: JSON.stringify({ v: 1, ok: false, kind: 'tools_call', error: {
      code: 'action_interception_rejected', message: 'Workflow-supplied reason (untrusted): "Check the Run."',
      details: { message: 'Check the Run.', messageTrust: 'workflow_supplied_untrusted' },
    } }), exit_code: 1 };
    expect(readHappierActionToolFailure('Bash', bridgeInput, result)).toEqual({
      code: 'action_interception_rejected', outcome: 'refused', cause: null,
      message: 'Check the Run.', messageTrust: 'workflow_supplied_untrusted',
    });
    expect(readHappierActionToolFailure('Bash', { ...bridgeInput,
      happierToolsShellBridge: { ...bridgeInput.happierToolsShellBridge, source: 'other' } }, result)).toBeNull();
    expect(readHappierActionToolFailure('Bash', { command: bridgeInput.command }, result)).toBeNull();
  });

  it.each([{ message: '  Check failed; review the Run.  ', stderr: 'PRIVATE' }, { message: { secret: 'PRIVATE' }, stderr: 'PRIVATE' }, ['PRIVATE'], null].map(details => ({ details })))('projects only the safe workflow refusal reason ($details)', ({ details }) => {
    const result = mcpTextResult({ ok: false, errorCode: 'action_interception_rejected', error: 'PRIVATE', details });
    const failure = readHappierActionToolFailure('mcp__happier__action_execute', input, result);
    expect(failure).toMatchObject({ code: 'action_interception_rejected', outcome: 'refused',
      message: details && !Array.isArray(details) && typeof details.message === 'string' ? details.message.trim() : null,
      messageTrust: 'workflow_supplied_untrusted', cause: null });
    expect(JSON.stringify(failure)).not.toContain('PRIVATE');
  });

  it('reads the Action operand from current qualified tool provenance', () => {
    const operand = { actionId: 'session.stop', input: { sessionId: 's1' } };
    expect(readHappierActionToolPayload({
      ...operand,
      _happier: {
        v: 3,
        protocol: 'native',
        agent: { pluginId: 'example.agent', localId: 'fixture' },
        rawToolName: 'mcp__happier__action_execute',
        canonicalToolName: 'MCP',
      },
      _raw: { truncatedPreview: true },
    })).toEqual(operand);
  });

  it('reads the host SubAgentRun terminal failure without treating a successful result or another tool as a failure', () => {
    const result = { status: 'failed', runId: 'run_1', callId: 'call_1', sidechainId: 'call_1',
      error: { code: 'codex_tool_restriction_unsupported_auth', message: 'Codex cannot enforce this policy.' } };
    expect(readHappierActionToolFailure('SubAgentRun', { runId: 'run_1' }, result)).toEqual({
      code: 'codex_tool_restriction_unsupported_auth', cause: null, message: 'Codex cannot enforce this policy.',
    });
    expect(readHappierActionToolFailure('SubAgentRun', { runId: 'run_1' }, { ...result, status: 'succeeded' })).toBeNull();
    expect(readHappierActionToolFailure('mcp__other__run', {}, result)).toBeNull();
  });
  it('reads a typed Action failure and its cause from the MCP text envelope', () => {
    const result = mcpTextResult({
      errorCode: 'unsupported_action', error: 'unsupported_action:session.stop', details: { cause: 'target_outside_led_subtree' },
    });
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input, result)).toEqual({
      code: 'unsupported_action', cause: 'target_outside_led_subtree', message: null,
    });
  });

  it('reads the receipt an OpenCode tool state keeps as its output text', () => {
    const receipt = { kind: 'approval_request_created', artifactId: 'a-1', actionId: 'browser.view.open' };
    expect(readHappierActionToolResultCandidates({ output: JSON.stringify(receipt), metadata: { truncated: false } }))
      .toContainEqual(receipt);
  });

  it('reads the reason of a failure that names one instead of a cause', () => {
    const result = mcpTextResult({ errorCode: 'target_unavailable', error: 'target_unavailable', details: { reason: 'external_authorization_refused' } });
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input, result)).toEqual({
      code: 'target_unavailable', cause: 'external_authorization_refused', message: null,
    });
  });

  it('reads a typed spawn error by its launch code', () => {
    const result = mcpTextResult({ type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'database_transaction_conflict_exhausted', message: 'Failed to get or create session' } });
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input, result)).toEqual({
      code: 'database_transaction_conflict_exhausted', cause: null, message: null,
    });
  });

  it.each([
    ['role_policy_unenforceable', null], ['agent_cli_missing', 'ENOENT'],
  ])('reads the launch cause a refused Session start carries in its details (%s)', (launchCode, errorCode) => {
    const actionCause = { phase: 'session.launch.client_start', errorClass: 'Error', errorCode, httpStatus: null };
    const message = 'This Agent can’t be used here. Choose another Agent.';
    const result = mcpTextResult({ errorCode: 'spawn_failed', error: message, requestId: 'r1',
      details: { type: 'error', code: 'spawn_failed', retryable: false, sessionId: 's2',
        launchError: { kind: 'launch_error', code: launchCode, message,
          failureCause: { actionCause, retryable: false, phase: 'client_start', failureReason: 'unclassified_provider_error' } } },
      failureCause: actionCause });
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input, result)).toEqual({
      code: 'spawn_failed', cause: launchCode, message,
    });
  });

  it('does not read a pending acceptance or a successful result as a failure', () => {
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input,
      mcpTextResult({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }))).toBeNull();
    expect(readHappierActionToolFailure('mcp__happier__action_execute', input,
      mcpTextResult({ workState: { v: 1, items: [] } }))).toBeNull();
  });

  it('only reads first-party Happier tools, never another MCP server that returns the same keys', () => {
    const result = mcpTextResult({ errorCode: 'target_unavailable', error: 'target_unavailable' });
    expect(readHappierActionToolFailure('mcp__linear__create_issue', {}, result)).toBeNull();
  });
});

describe('readHappierActionToolName', () => {
  it('decodes no tool envelope for a call that carries no first-party shell bridge', () => {
    // The transcript asks this of every tool call on every grouping pass (P03 Q17); only a shell bridge call
    // can be renamed, so an ordinary call must not pay for decoding its envelope.
    let envelopeReads = 0;
    const meta = { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'Bash' };
    const callInput = { command: 'ls', get _happier() { envelopeReads += 1; return meta; } };
    expect(readHappierActionToolName('Bash', callInput)).toBe('Bash');
    expect(envelopeReads).toBe(0);
  });

  it('still renames a first-party shell bridge call from its decoded envelope', () => {
    const bridgeInput = {
      command: 'happier action execute',
      _happier: { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'action_execute' },
      happierToolsShellBridge: { kind: 'call', source: 'happier', rawCommand: 'happier action execute', tool: 'action_execute',
        json: true, sessionId: null, directory: null, argsJson: null, args: {} },
    };
    expect(readHappierActionToolName('Bash', bridgeInput)).toBe('happier__action_execute');
  });
});

describe('a tool call that runs a contributed Action', () => {
  const name = 'mcp__happier__action_execute';
  const action = { pluginId: 'happier.design', localId: 'built/save' };
  const input = { designArtifactRef: { kind: 'artifact', serverId: 'home', artifactId: 'design' } };
  const direct = { actionId: 'happier.design/actions/built/save', input };
  const invoked = { actionId: 'action.invoke', input: { action, input } };

  it.each([
    direct,
    invoked,
    { ...direct, input: JSON.stringify(input) },
    { ...invoked, input: JSON.stringify({ action, input: JSON.stringify(input) }) },
  ])('reads the contribution and its operands (%j)', (call) => {
    expect(readContributedActionCall(name, call)).toEqual({ action, input });
    expect(readContributedActionCall('mcp__another__action_execute', call)).toBeNull();
  });

  it('keeps the built-in invocation identity and operands for existing readers', () => {
    expect(readHappierActionCallId(name, invoked)).toBe('action.invoke');
    expect(readHappierActionCallInput(name, invoked)).toEqual(invoked.input);
  });

  it.each([{ number: 1 }, { ok: true, result: { number: 1 } }])('reads the MCP result candidate for action.invoke (%j)', (result) => {
    expect(readHappierActionToolResultCandidates(mcpTextResult(result), invoked)).toContainEqual(result);
  });
});

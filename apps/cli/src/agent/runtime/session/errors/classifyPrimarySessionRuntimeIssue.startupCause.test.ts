import { RequestError } from '@agentclientprotocol/sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { describe, expect, it, vi } from 'vitest';
import { classifyPrimarySessionRuntimeIssue, readSessionPreparationFailureDiagnostic } from './classifyPrimarySessionRuntimeIssue';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { withRetry } from '@/agent/acp/withRetry';
import { createPublicAcpDiagnostic } from '@/agent/acp/runtime/publicSession/diagnostic';
import { projectNativeStartupFailureCauseMessage, readNativeStartupFailureDetail } from './nativeStartupFailureDetail';
import { createRuntimeFailureTranscriptProjector } from '../transcripts/runtimeFailureTranscript';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { appendBoundedChildStderr, buildChildExitBeforeWebhookFailure } from '@/daemon/spawn/childStderrDiagnostic';
import { McpServerCatalogUnavailableError } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { logger } from '@/ui/logger';
import { isInterruptedSessionStartupHomeRead, readAfterHomeReconnect } from '@/api/client/retryHomeOperation';
import { HttpStatusError } from '@/api/client/httpStatusError';
import { parseAccountEncryptionCurrentnessResponse } from '@/api/client/accountEncryptionCurrentness';
import { classifyHomeReadPreparationError } from '@/agent/prompts/library/homeReadPreparationError';
import { projectRequesterHomeReadFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import { classifyPendingActivationSpawnResult } from '@/daemon/sessions/activatePendingInactiveSession';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';

describe('native startup failure cause retention', () => {
  it.each([{ exitCode: 23, signal: null }, { exitCode: null, signal: 15 }])(
    'retains a failed Project Setup process in the Session transcript and launch result (%j)', outcome => {
      const code = 'project_setup_step_failed';
      const error = new PluginError({ code, message: 'Setup failed', details: {
        kind: 'finiteCommand', phase: 'setup', step: 0, ...outcome,
      }, failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null } });
      const issue = classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', startupPhase: 'client_start', error,
      });
      const publicIssue = projectRuntimeIssueForServer(issue);
      expect(SessionRuntimeIssueV1Schema.parse(JSON.parse(JSON.stringify(publicIssue))).failureCause)
        .toMatchObject({ finiteCommandFailure: outcome });
      const { failureCause } = readSessionPreparationFailureDiagnostic(error);
      expect(SessionSpawnLaunchErrorV1Schema.parse({ kind: 'launch_error', code, message: 'Setup failed', failureCause }).failureCause)
        .toMatchObject({ finiteCommandFailure: outcome });
    });

  it.each(['client_start', 'turn_start'] as const)('retains Provider launch causes at the known %s boundary', phase => {
    const failureCause = { phase: 'dispatch', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503 } as const;
    const error = Object.assign(new Error('PRIVATE_PROVIDER_BODY'), createProviderErrorV1('provider_materialization_failed', { failureCause }));
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: phase, error });
    expect(issue.failureCause).toMatchObject({ phase, code: error.code, providerErrorCode: 'ECONNRESET', httpStatus: 503 });
    expect(JSON.stringify(issue)).not.toContain('PRIVATE_PROVIDER_BODY');
  });

  it.each(['provider_materialization_failed', 'provider_endpoint_unavailable'] as const)(
    'keeps unstructured prose private for the typed Provider startup refusal %s', code => {
      const error = Object.assign(new Error('PRIVATE_PROVIDER_BODY'), createProviderErrorV1(code));
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error, occurredAt: 100 });
      expect(issue.code).toBe(code);
      expect(JSON.stringify(issue)).not.toContain('PRIVATE_PROVIDER_BODY');
      expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', occurredAt: 100, error: {
        code: issue.code, details: { v: 1, source: issue.source, failureCause: issue.failureCause },
      } })).toEqual(issue);
    },
  );

  it.each([['root', false], ['root', true], ['details', false], ['details', true]] as const)(
    'redacts a typed %s cause while dropping unrelated native context (forced=%s)', (envelope, forceSafeShape) => {
    const failureCause = { code: 'resource_unavailable', phase: 'authentication', failureReason: 'unknown',
      providerErrorMessage: 'Broker refused api_key=synthetic-private-token' };
    const native = Object.assign(new Error('Startup failed'), envelope === 'root' ? { failureCause, raw: 'PRIVATE_CONTEXT' }
      : { details: { failureCause }, raw: 'PRIVATE_CONTEXT' });
    const error = sanitizeNativeAgentSessionBoundaryError(native, forceSafeShape);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ code: 'resource_unavailable', phase: 'authentication',
      providerErrorMessage: redactBugReportSensitiveText(failureCause.providerErrorMessage) });
    expect(JSON.stringify(error)).not.toMatch(/synthetic-private-token|PRIVATE_CONTEXT/);
    const malformed = Object.assign(new Error('Startup failed'), { failureCause: { ...failureCause, raw: 'PRIVATE_CONTEXT' } });
    expect(sanitizeNativeAgentSessionBoundaryError(malformed, true)).not.toHaveProperty('failureCause');
  });
  it.each(['resource_unavailable', 'resource_forbidden', 'broker_unavailable'] as const)(
    'retains the typed Team broker %s refusal through the native privacy boundary', code => {
      const original = new SessionTeamCredentialLaunchUnavailableError(code, 'readiness');
      const error = sanitizeNativeAgentSessionBoundaryError(original, true);
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
      expect(issue.failureCause).toMatchObject({ code, phase: 'authentication', failureReason: 'unknown' });
      expect(issue.failureCause?.failureReason).not.toBe('unclassified_provider_error');
    });
  it('enriches an existing unclassified startup cause without losing its native evidence', () => {
    const error = Object.assign(new Error('Native open refused'), { code: -32603,
      details: { failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error' } } });
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ providerErrorCode: -32603, providerErrorMessage: 'Native open refused' });
  });
  it('retains native details through the generic host privacy boundary', () => {
    const native = { code: -32603, message: 'Native session refused token=synthetic-private-token', data: { prompt: 'PRIVATE_PROMPT' } };
    const error = sanitizeNativeAgentSessionBoundaryError(native, true);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ providerErrorCode: -32603, providerErrorMessage: redactBugReportSensitiveText(native.message) });
    expect(JSON.stringify(issue)).not.toMatch(/synthetic-private-token|PRIVATE_PROMPT/);
  });
  it('retains a real JSON-RPC rejection through ACP retry normalization and publication', async () => {
    const native = { code: -32603, message: 'Native initialization refused token=synthetic-private-token',
      data: { prompt: 'PRIVATE_PROMPT', stderr: 'PRIVATE_STDERR' } };
    let error: unknown;
    try { await withRetry(async () => { throw native; }, { operationName: 'Initialize', maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }); }
    catch (caught) { error = caught; }
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ phase: 'client_start', providerErrorCode: -32603,
      providerErrorMessage: redactBugReportSensitiveText(native.message) });
    expect(JSON.stringify(issue)).not.toMatch(/synthetic-private-token|PRIVATE_PROMPT|PRIVATE_STDERR/);
    const replay = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: {
      code: issue.code, details: { v: 1, source: issue.source, failureCause: issue.failureCause } } });
    expect(replay.failureCause).toEqual(issue.failureCause);
  });

  it('says why the Agent refused when its JSON-RPC internal error keeps the reason in data', async () => {
    const native = new RequestError(-32603, 'Internal error',
      'Configuration value not found: GOOSE_PROVIDER token=synthetic-private-token\nPRIVATE_STDERR');
    let error: unknown;
    try { await withRetry(async () => { throw native; }, { operationName: 'NewSession', maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }); }
    catch (caught) { error = sanitizeNativeAgentSessionBoundaryError(caught, true); }
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ providerErrorCode: -32603,
      providerErrorMessage: expect.stringContaining('Configuration value not found: GOOSE_PROVIDER') });
    expect(JSON.stringify(issue)).not.toMatch(/synthetic-private-token|PRIVATE_STDERR/);
  });

  it('says why an Agent refused the chosen mode while the Session was being opened', () => {
    const reason = 'Cannot enable privileged approval modes in an untrusted folder.';
    const diagnostic = createPublicAcpDiagnostic('acp_configuration_update_failed', 'Internal error',
      new RequestError(-32603, 'Internal error', reason));
    const error = sanitizeNativeAgentSessionBoundaryError(Object.assign(new Error('Agent refused its settings'), { diagnostic }), true);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ phase: 'client_start', providerErrorCode: -32603 });
    expect(projectNativeStartupFailureCauseMessage(issue.failureCause)).toBe(reason);
  });

  it('retains a native string rejection without serializing surrounding context', async () => {
    let error: unknown;
    try { await withRetry(async () => { throw 'Native request refused token=synthetic-private-token'; },
      { operationName: 'Initialize', maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }); }
    catch (caught) { error = caught; }
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause?.providerErrorMessage).toContain('Native request refused');
    expect(JSON.stringify(issue)).not.toContain('synthetic-private-token');
  });

  it('retains native Error codes and only the first redacted message line', () => {
    const native = Object.assign(new Error('Native launch refused api_key=synthetic-private-token\nPRIVATE_STDERR'), { code: 'EACCES' });
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start',
      error: new Error('Host wrapper', { cause: native }) });
    expect(issue.failureCause).toMatchObject({ providerErrorCode: 'EACCES', providerErrorMessage: redactBugReportSensitiveText(native.message.split('\n')[0]!) });
    expect(JSON.stringify(issue)).not.toMatch(/synthetic-private-token|PRIVATE_STDERR/);
    const replay = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: {
      code: issue.code, details: { v: 1, source: issue.source, failureCause: issue.failureCause } } });
    expect(replay.failureCause).toEqual(issue.failureCause);
  });
  it.each([
    [
      'node:fs:483\n  const result = binding.open(\n                         ^\nError: ENOENT: no such file or directory, open \'/home/alice/missing.txt\'\n    at Object.openSync (node:fs:483:10)\nNode.js v22.14.0',
      "Error: ENOENT: no such file or directory, open '[REDACTED_PATH]'",
    ],
    [
      'Traceback (most recent call last):\n  File \'/home/alice/runner.py\', line 1, in <module>\n    open(\'missing\')\nFileNotFoundError: [Errno 2] No such file or directory: \'missing\'',
      "FileNotFoundError: [Errno 2] No such file or directory: 'missing'",
    ],
    ['agent refused to start', 'agent refused to start'],
    ['Usage limit reached.\nHttpError: 429', 'Usage limit reached.'],
  ] as const)('projects the useful error line from multiline startup output', (message, expected) => {
    expect(readNativeStartupFailureDetail(message).providerErrorMessage).toBe(expected);
  });
  it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])('omits native multiline context after the first line (%j)', separator => {
    const firstLine = 'Native startup refused api_key=synthetic-private-token';
    const message = `${firstLine}${separator}PRIVATE_STDERR`;
    const native = Object.assign(new Error(message), { code: 'EACCES' });
    const error = sanitizeNativeAgentSessionBoundaryError(new Error('Host wrapper', { cause: native }), true);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause).toMatchObject({ providerErrorCode: 'EACCES',
      providerErrorMessage: redactBugReportSensitiveText(firstLine) });
    expect(readNativeStartupFailureDetail(message).providerErrorMessage).toBe(redactBugReportSensitiveText(firstLine));
    expect(JSON.stringify({ issue, detail: readNativeStartupFailureDetail(native) })).not.toMatch(/PRIVATE_STDERR|synthetic-private-token/);
  });

  it('does not promote private context after an empty native message line', () => {
    expect(readNativeStartupFailureDetail('\nPRIVATE_STDERR').providerErrorMessage).toBeUndefined();
  });

  it.each([false, true])('does not promote stderr after a blank public line through native sanitization and history (forced=%s)', async forceSafeShape => {
    const native = Object.assign(new Error(' \nPRIVATE_STDERR'), { code: 'EACCES' });
    const error = sanitizeNativeAgentSessionBoundaryError(native, forceSafeShape);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    const stored: unknown[] = [];
    const project = createRuntimeFailureTranscriptProjector({ provider: 'codex', providerName: 'Codex', session: {
      sessionId: 'native-privacy', enqueueAgentMessageCommitted: async (provider, body, options) => {
        stored.push({ provider, body, meta: options.meta });
        return { persisted: true, delivered: true, committedSequence: 1 };
      },
    } });
    await project({ kind: 'turn-failed', sessionId: 'native-privacy', turnId: 'startup', sequence: 1,
      emittedAtMs: 1, diagnostic: { code: issue.code, severity: 'error' } }, { issue });
    expect(issue.failureCause?.providerErrorCode).toBe('EACCES');
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify({ issue, stored })).not.toContain('PRIVATE_STDERR');
  });

  it.each([false, true])('does not promote a private native code after a blank line (forced=%s)', forceSafeShape => {
    const native = Object.assign(new Error('Native startup refused'), { code: ' \nPRIVATE_NATIVE_CODE' });
    const error = sanitizeNativeAgentSessionBoundaryError(native, forceSafeShape);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue.failureCause?.providerErrorMessage).toBe('Native startup refused');
    expect(JSON.stringify({ error, issue })).not.toContain('PRIVATE_NATIVE_CODE');
  });

  it.each([' \nPRIVATE_STDERR', { message: ' \nPRIVATE_STDERR', code: 'EACCES' }])(
    'does not promote a blank native public line from a non-Error rejection (%j)', native => {
      const error = sanitizeNativeAgentSessionBoundaryError(native, true);
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
      expect(JSON.stringify({ error, issue })).not.toContain('PRIVATE_STDERR');
    });

  it.each([
    ['Authentication required', 'authentication_required'],
    // An explicitly selected model the native catalog refuses is invalid, not missing (500a4007318).
    ['The selected model is unavailable in the native catalog', 'model_selection_invalid'],
  ] as const)('refines %s without replacing the native causal evidence', (message, failureReason) => {
    const failureCause = { phase: 'thread_open' as const, failureReason: 'unclassified_provider_error' as const,
      providerErrorCode: -32000, providerErrorMessage: 'Native refusal token=synthetic-private-token' };
    const error = Object.assign(new Error(message), { details: { failureCause } });
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error, occurredAt: 100 });
    expect(issue.failureCause).toMatchObject({ ...failureCause, failureReason,
      providerErrorMessage: redactBugReportSensitiveText(failureCause.providerErrorMessage) });
    expect(JSON.stringify(issue)).not.toContain('synthetic-private-token');
    const replay = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', occurredAt: 100, error: {
      code: issue.code, details: { v: 1, source: issue.source, failureCause: issue.failureCause } } });
    expect(replay.failureCause).toEqual(issue.failureCause);
  });

});

it.each(['scope-retired', 'configuration-changed'] as const)(
    'publishes the MCP catalog currentness reason %s through Session startup and the child launch result',
    async reason => {
        const error = new McpServerCatalogUnavailableError(reason);
        const expected = { code: reason, phase: 'client_start', failureReason: 'unknown' } as const;
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error, startupPhase: 'client_start' });
        const persisted: unknown[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId: 'c1234567890123456789012345',
            enqueueSessionTurnMutation: async mutation => { persisted.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const file = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
        const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
        try {
            const exitCode = reportSessionRunnerFailure(error);
            const capture = appendBoundedChildStderr({ head: '', tail: '' }, consoleError.mock.calls.flat().join('\n'));
            const launch = buildChildExitBeforeWebhookFailure({ pid: 1234, code: exitCode, signal: null, failureCause: capture.failureCause });
            await lifecycle.failTurn({ issue, allocateWhenIdle: true });

            expect(readSessionPreparationFailureDiagnostic(error)).toMatchObject({
                originalCode: 'mcp_catalog_unavailable', reason, failureCause: expected,
            });
            expect(persisted).toContainEqual(expect.objectContaining({ action: 'fail', issue: expect.objectContaining({
                code: 'mcp_catalog_unavailable', source: 'dependency_failure', failureCause: expected,
            }) }));
            expect(SessionSpawnLaunchErrorV1Schema.parse(launch.errorDetail).failureCause).toEqual(expected);
            expect(exitCode).toBe(1);
        } finally {
            lifecycle.dispose();
            consoleError.mockRestore();
            file.mockRestore();
            fatal.mockRestore();
        }
    });

it('retains the Project read failure on the Session when startup was refused', () => {
    const code = 'project_account_rows_unavailable';
    const error = sanitizeNativeAgentSessionBoundaryError(new PluginError({ code, message: code }), true);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(SessionRuntimeIssueV1Schema.parse(issue)).toMatchObject({
        code, source: 'dependency_failure', failureCause: { phase: 'client_start', failureReason: 'unknown' },
    });
});

it('keeps ordinary MCP runtime failures and retryable Home preparation on their existing paths', () => {
    expect(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: new McpServerCatalogUnavailableError('scope-retired'),
    })).toMatchObject({ code: 'agent_session_error', source: 'agent_session_error' });
    expect(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', startupPhase: 'client_start', error: new McpServerCatalogUnavailableError('unreachable'),
    })).toMatchObject({ code: 'preparation_pending', source: 'dependency_failure' });
    expect(readSessionPreparationFailureDiagnostic(new McpServerCatalogUnavailableError('redaction-sentinel'))).toEqual({
        originalCode: 'mcp_catalog_unavailable', contextSource: 'unknown', reason: 'unknown',
    });
});

it('leaves the first input waiting when the admitted runner loses its Home before registration', async () => {
    const home = { read: () => ({ phase: 'online' } as const), subscribe: (listener: (state: { phase: 'shutting_down' }) => void) => {
        listener({ phase: 'shutting_down' });
        return () => {};
    } };
    const reset = Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' });
    const error = await readAfterHomeReconnect(home, new AbortController().signal, async () => { throw reset; })
        .catch((cause: unknown) => cause);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
        const exitCode = reportSessionRunnerFailure(error);
        const capture = appendBoundedChildStderr({ head: '', tail: '' }, consoleError.mock.calls.flat().join('\n'));
        const launch = buildChildExitBeforeWebhookFailure({ pid: 1234, code: exitCode, signal: null, failureCause: capture.failureCause });
        expect(classifyPendingActivationSpawnResult(launch, 'session')).toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
        expect(launch.errorDetail.failureCause?.actionCause?.errorCode).toBe('ECONNRESET');
    } finally {
        consoleError.mockRestore();
        file.mockRestore();
        fatal.mockRestore();
    }
});

it.each([502, 503])('retains the Home read interrupted by HTTP %i in the Session and runner exit', async (status) => {
    const currentnessRead = await Promise.resolve().then(() =>
        parseAccountEncryptionCurrentnessResponse({ status, data: 'gateway unavailable' }))
        .catch((cause: unknown) => cause);
    const requesterRead = projectRequesterHomeReadFailure(currentnessRead);
    const interruptedRead = await readAfterHomeReconnect(null, new AbortController().signal, async () => { throw requesterRead; })
        .catch((cause: unknown) => cause);
    for (const error of [currentnessRead, interruptedRead]) {
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
        expect(issue).toMatchObject({
            code: 'preparation_pending', source: 'dependency_failure',
            failureCause: { retryable: true, actionCause: { phase: 'session.home.read', httpStatus: status } },
        });
        expect(isInterruptedSessionStartupHomeRead(SessionRuntimeIssueV1Schema.parse(issue).failureCause)).toBe(true);
        const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
        const file = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
        const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
        try {
            const code = reportSessionRunnerFailure(error);
            const capture = appendBoundedChildStderr({ head: '', tail: '' }, stderr.mock.calls.flat().join('\n'));
            const exit = buildChildExitBeforeWebhookFailure({ pid: 1234, code, signal: null, failureCause: capture.failureCause });
            expect(isInterruptedSessionStartupHomeRead(exit.errorDetail.failureCause)).toBe(true);
            expect(exit.errorDetail.failureCause?.actionCause?.httpStatus).toBe(status);
            expect(classifyPendingActivationSpawnResult(exit, 'session')).toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
        } finally {
            stderr.mockRestore();
            file.mockRestore();
            fatal.mockRestore();
        }
    }
});

it.each([
    ['requester admission', () => projectRequesterHomeReadFailure(Object.assign(new Error('Home disconnected'), { code: 'ECONNRESET' }))],
    ['project prompt preparation', () => classifyHomeReadPreparationError(new HttpStatusError(502, 'Home unavailable'))],
])('keeps waiting input eligible when %s is interrupted by the Home', (_step, readFailure) => {
    const error = readFailure();
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
    expect(issue).toMatchObject({
        code: 'preparation_pending', source: 'dependency_failure',
        failureCause: { retryable: true, actionCause: { phase: 'session.home.read' } },
    });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
        const code = reportSessionRunnerFailure(error);
        const capture = appendBoundedChildStderr({ head: '', tail: '' }, stderr.mock.calls.flat().join('\n'));
        const exit = buildChildExitBeforeWebhookFailure({ pid: 1234, code, signal: null, failureCause: capture.failureCause });
        expect(classifyPendingActivationSpawnResult(exit, 'session')).toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
    } finally {
        stderr.mockRestore();
        file.mockRestore();
        fatal.mockRestore();
    }
});

it('does not turn a named Home refusal or an unconfirmed tuple into an interrupted startup read', () => {
    let currentnessRefusal: unknown;
    try {
        parseAccountEncryptionCurrentnessResponse({ status: 503, data: { error: 'project_not_admitted' } });
    } catch (error) { currentnessRefusal = error; }
    expect(currentnessRefusal).toBeInstanceOf(Error);
    for (const error of [
        currentnessRefusal,
        new HttpStatusError(503, 'write outcome unknown'),
        new HttpStatusError(503, 'named refusal', 'project_not_admitted'),
        projectRequesterHomeReadFailure(new HttpStatusError(503, 'named refusal', 'project_not_admitted')),
        classifyHomeReadPreparationError(new HttpStatusError(503, 'named refusal', 'project_not_admitted')),
        new HttpStatusError(403, 'scope refused', 'credential_scope_denied'),
        Object.assign(new Error('Session metadata tuple result is ambiguous'), { code: 'metadata_tuple_ambiguous' }),
    ]) {
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
        expect(isInterruptedSessionStartupHomeRead(issue.failureCause)).toBe(false);
    }
});

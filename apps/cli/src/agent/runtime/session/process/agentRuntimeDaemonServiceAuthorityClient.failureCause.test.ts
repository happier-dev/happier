import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuntimeDaemonServiceAuthorityFixture as createTestAuthority } from './agentRuntimeDaemonServiceAuthority.testkit';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { readProviderRuntimeRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { createNativeAgentSessionEffectBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { dispatchCurrentAgentRuntimeDaemonServiceRequest, dispatchCurrentRunnerDaemonPluginService,
  openCurrentRunnerTeamCredentialProviderBinding, projectDaemonServiceRefusalCause } from './agentRuntimeDaemonServiceAuthorityClient';
import { prepareRunnerDaemonPluginServices } from './runnerDaemonPluginServices';

const roots: string[] = [];
const servers: Server[] = [];
const processIdentityMock = vi.hoisted(() => vi.fn());
const runnerIdentityMock = vi.hoisted(() => vi.fn());
// Only OS process identity is substituted; daemon HTTP uses a real loopback server.
vi.mock(import('@/daemon/processIdentity'), async (importOriginal) => ({
  ...await importOriginal(),
  readProcessIdentityByPid: processIdentityMock,
}));
vi.mock(
  '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity',
  () => ({
    resolveSessionRunnerEntrypointIdentityFromProcessCommand:
      runnerIdentityMock,
  }),
);
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const reconnectRequired = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;

describe('daemon service refusal cause', () => {
  it.each(['turn admission 400', 'unparsed 500', 'typed daemon result', 'connect refused', 'managed supervision connect refused', 'Team effort refusal', 'shared sign-in ended', 'lent key gone', 'runner service preparation 500'] as const)(
    'keeps the typed cause across the daemon boundary (%s)',
    async (scenario) => {
      const happyHomeDir = await mkdtemp(
        join(tmpdir(), 'happier-daemon-boundary-cause-'),
      );
      roots.push(happyHomeDir);
      const command = `${process.execPath} /fixture/.runner-snapshots/boundary-cause/index.mjs daemon start-sync`;
      const runner = {
        pid: process.pid,
        processStartTimeMs: 1_717_171_717_000,
        processCommandHash: hashProcessCommand(command),
        snapshotIdentity: 'snapshot:boundary-cause',
      };
      processIdentityMock.mockResolvedValue({
        pid: runner.pid,
        processStartTimeMs: runner.processStartTimeMs,
        command,
      });
      const { resolveSessionRunnerEntrypointIdentityFromProcessCommand } =
        await vi.importActual<
          typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')
        >('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity');
      runnerIdentityMock.mockImplementation(
        resolveSessionRunnerEntrypointIdentityFromProcessCommand,
      );
      const authority = await createTestAuthority({ happyHomeDir, runner });
      const effortCause = { phase: 'providers.team_credential.binding', errorClass: 'Error',
        errorCode: 'reasoning_effort_not_allowed', httpStatus: 403,
        reasoningEffort: { allowedValues: ['minimal'], runnableValues: ['low', 'medium'] } };
      // The daemon control route is the HTTP boundary; the runner client is real.
      const server = createServer((_request, response) => {
        response.setHeader('content-type', 'application/json');
        if (scenario === 'turn admission 400') {
          response.statusCode = 400;
          response.end(JSON.stringify({ statusCode: 400, error: 'Bad Request', message: 'private-response-body' }));
        } else if (scenario === 'unparsed 500' || scenario === 'runner service preparation 500') {
          response.statusCode = 500;
          response.end(
            JSON.stringify({
              statusCode: 500,
              error: 'Internal Server Error',
              message: 'private-response-body',
            }),
          );
        } else if (scenario === 'Team effort refusal') {
          response.end(JSON.stringify({ ok: false, error: {
            code: 'reasoning_effort_not_allowed', message: 'Team effort refused', failureCause: effortCause,
          } }));
        } else if (scenario === 'shared sign-in ended') {
          response.end(JSON.stringify({ ok: false, error: { code: reconnectRequired, message: reconnectRequired } }));
        } else if (scenario === 'lent key gone') {
          response.end(JSON.stringify({ ok: false, error: {
            code: 'lent_accounts_session_restart_required', message: 'Happier restarted on this computer.',
          } }));
        } else
          response.end(
            JSON.stringify({
              ok: false,
              error: {
                code: 'agent_runtime_daemon_service_generation_not_current',
                message: 'private-response-body',
              },
            }),
          );
      });
      servers.push(server);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing fixture HTTP port');
      await publishAgentRuntimeDaemonServiceAuthority({
        ...authority,
        httpPort: address.port,
        capability: 'A'.repeat(43),
      });
      // A departed daemon leaves its published port refusing connections.
      if (scenario === 'connect refused' || scenario === 'managed supervision connect refused') {
        servers.splice(servers.indexOf(server), 1);
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (scenario === 'managed supervision connect refused') {
        const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({
          authority, signal: new AbortController().signal,
          createRequest: token => ({
            v: 1, context: { token, sessionId: 'session-1' },
            operation: { kind: 'managed_server.supervision.authorize', requestId: 'authorize-1',
              contributionId: 'opencode', operationClaimId: 'claim-1', serverId: 'opencode',
              executable: { kind: 'systemTool', id: 'opencode' }, environmentKeys: [] },
          }),
        });
        expect(response).toMatchObject({ ok: false, error: {
          failureCause: { phase: 'agent_runtime.daemon_connect', errorCode: 'ECONNREFUSED' },
        } });
        return;
      }
      if (scenario === 'turn admission 400') {
        const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({
          authority, admitsTurn: true, signal: new AbortController().signal,
          createRequest: token => ({
            v: 1, context: { token, sessionId: 'session-1' },
            operation: { kind: 'turn.admission.authorize', requestId: 'input-1',
              witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 7, userMessageSeqs: [7] } },
          }),
        });
        if (response.ok) throw new Error('Expected the daemon to refuse admission');
        const error = Object.assign(createNativeAgentSessionEffectBoundaryError('authority_unavailable_before_effect'), {
          failureCause: projectDaemonServiceRefusalCause(response.error),
        });
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error });
        expect(issue).toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable',
          sanitizedPreview: readSessionStartupFailurePreview('native_agent_privileged_effect_authority_unavailable'),
          failureCause: { phase: 'turn_start', actionCause: {
            phase: 'agent_runtime.daemon_response', errorClass: 'HttpStatusError', httpStatus: 400,
          } },
        });
        expect(readProviderRuntimeRefusalV1(issue)).toBeUndefined();
        expect(JSON.stringify(issue)).not.toContain('private-response-body');
        return;
      }
      if (scenario === 'runner service preparation 500') {
        const failure = await prepareRunnerDaemonPluginServices({ invocationId: 'invocation-1', signal: new AbortController().signal,
          local: createUnavailablePluginServices(),
          dispatch: (operation, options) => dispatchCurrentRunnerDaemonPluginService({ authority, operation, ...options }),
        }).then(() => null, (error: unknown) => sanitizeNativeAgentSessionBoundaryError(error, true));
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure, startupPhase: 'client_start' });
        expect(issue).toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable',
          sanitizedPreview: readSessionStartupFailurePreview('native_agent_privileged_effect_authority_unavailable'),
          failureCause: { phase: 'client_start', httpStatus: 500, actionCause: {
            phase: 'agent_runtime.daemon_response', errorClass: 'HttpStatusError', errorCode: null, httpStatus: 500,
          } },
        });
        expect(JSON.stringify(issue)).not.toContain('private-response-body');
        return;
      }
      const expected =
        scenario === 'unparsed 500'
          ? {
              phase: 'agent_runtime.daemon_response',
              errorClass: 'HttpStatusError',
              errorCode: null,
              httpStatus: 500,
            }
          : scenario === 'typed daemon result'
            ? {
                phase: 'agent_runtime.daemon_result',
                errorCode:
                  'agent_runtime_daemon_service_generation_not_current',
              }
            : {
                phase: 'agent_runtime.daemon_connect',
                errorClass: 'TypeError',
                errorCode: 'ECONNREFUSED',
              };
      const error = await openCurrentRunnerTeamCredentialProviderBinding({
        authority,
        operation: {
          kind: 'provider_broker.binding.open',
          resourceId: 'resource-1',
          expectedResourceRevision: 3,
          agentTargetKey: 'agent:acme.plugin/acme-agent',
          modelId: 'model',
        },
      }).then(
        () => null,
        (failure: unknown) => failure,
      );
      if (scenario === 'Team effort refusal') {
        expect(error).toMatchObject({ code: 'reasoning_effort_not_allowed', failureCause: {
          code: 'reasoning_effort_not_allowed', actionCause: effortCause,
        } });
        const publishedIssue = classifyPrimarySessionRuntimeIssue({
          cause: 'session_error', error, startupPhase: 'client_start',
        });
        expect(publishedIssue.code).toBe('reasoning_effort_not_allowed');
        expect(publishedIssue.failureCause?.actionCause?.errorCode).toBe('reasoning_effort_not_allowed');
        expect(JSON.stringify(publishedIssue)).not.toContain('minimal');
        return;
      }
      if (scenario === 'shared sign-in ended') {
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error, startupPhase: 'client_start' });
        expect(projectRuntimeIssueForServer(issue)).toMatchObject({
          code: reconnectRequired,
          source: 'team_credential',
          teamCredential: { v: 1, resourceId: 'resource-1', reasonCode: reconnectRequired },
        });
        return;
      }
      if (scenario === 'lent key gone') {
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error, startupPhase: 'client_start' });
        expect(issue).toMatchObject({ code: 'lent_accounts_session_restart_required',
          sanitizedPreview: 'Stop this Session and send a message to continue it.' });
        return;
      }
      expect(error).toMatchObject({
        code: 'native_agent_privileged_effect_authority_unavailable',
        failureCause: { phase: 'turn_start', actionCause: expected },
      });
      expect(JSON.stringify(error)).not.toContain('private-response-body');
    },
  );
});

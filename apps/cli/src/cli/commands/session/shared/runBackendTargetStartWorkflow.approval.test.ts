import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import {
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionResponseEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { ApprovalRequestV2Schema, decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { z } from 'zod';

import { reloadConfiguration } from '@/configuration';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { cmdSessionDelegateStart } from '../delegate/start';
import { cmdSessionPlanStart } from '../plan/start';
import { cmdSessionVoiceAgentStart } from '../voiceAgent/start';

it.each([
  ['delegate', 'subagents.delegate.start', cmdSessionDelegateStart],
  ['plan', 'subagents.plan.start', cmdSessionPlanStart],
  ['voice-agent', 'voice_agent.start', cmdSessionVoiceAgentStart],
] as const)('shows pending approval when %s start returns a saved Ask receipt', async (command, startAction, start) => {
  const accountId = 'starting-account';
  const serverId = 'start-approval-home';
  const machineId = 'start-machine';
  const sessionId = 'c123456789012345678901234';
  const apiToken = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
  const ownerToken = ['e30', Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url'), 'signature'].join('.');
  const backend = 'agent:pi';
  const settings = { actionsSettingsV1: normalizeActionsSettingsV1({
    v: 1, actions: { [startAction]: { approvalRequiredSurfaces: ['cli'] } },
  }) };
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  const homeDir = await createTempDir('happier-start-approval-');
  const app = Fastify();
  const features = registerAccountHomeHttp(app, { accountId, serverId, settings });
  const artifacts = registerPlainArtifactRoutes(app, accountId);
  let execute: ReturnType<typeof createCliActionExecutorHarness>['executor']['execute'];
  const runStart = vi.fn(async () => ({ runId: 'unexpected-run' }));
  let approvalId: string | null = null;
  let received = false;
  app.post<{ Params: { actionId: string }; Body: unknown }>('/v1/actions/:actionId', async request => {
    const { actionId } = request.params;
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
    expect(request.headers.authorization).toBe('Bearer ' + apiToken);
    const execution = await (async () => {
      if (actionId === 'session.list') return { ok: true, result: { sessions: [{ id: sessionId, tag: 'start-approval',
        createdAt: 1, updatedAt: 2, active: true, activeAt: 2, share: null, encryption: null }], nextCursor: null, hasNext: false } };
      if (actionId === 'action.options.resolve') return { ok: true, result: {
        actionId: startAction, fieldPath: 'backendTargetKeys', optionsSourceId: 'execution.backends.enabled',
        options: [{ value: backend, label: 'Fixture Agent' }],
      } };
      expect(actionId).toBe(startAction);
      expect(envelope.target).toEqual({ kind: 'machine', machineId });
      received = true;
      const result = await execute(startAction, envelope.input, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
        defaultSessionId: sessionId, defaultSessionMachineId: machineId,
        externalActionTarget: { kind: 'machine', machineId }, actionRequestId: envelope.requestId,
      });
      if (result.ok && result.result && typeof result.result === 'object'
        && 'artifactId' in result.result && typeof result.result.artifactId === 'string') approvalId = result.result.artifactId;
      return result;
    })();
    return ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId, execution });
  });
  const output = captureConsoleLogAndMuteStdout();
  const realFetch = globalThis.fetch;
  const fetchHome = vi.spyOn(globalThis, 'fetch');
  const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error('CLI exited with ' + code + ': ' + output.logs.join(''));
  });
  try {
    const home = await app.listen({ host: '127.0.0.1', port: 0 });
    fetchHome.mockImplementation(async (input, init) => String(input).endsWith('/v1/features')
      ? Response.json(features) : realFetch(input, init));
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: home });
    reloadConfiguration();
    execute = createCliActionExecutorHarness({ credentials: { token: ownerToken, encryption: null }, token: ownerToken,
      sessionId, ctx: null, mode: 'plain', serverId, serverIdentityId: serverId, serverHttpBaseUrl: home,
      actionsSettingsProvider: { getActionsSettings: () => settings.actionsSettingsV1, getAccountSettings: () => settings },
    }, { executionRunStart: runStart }).executor.execute;
    await start([command, 'start', 'start-approval', '--backends', 'Fixture Agent',
      '--instructions', 'Report progress.', '--machine-id', machineId], {
      readCredentialsFn: async () => ({ token: apiToken, encryption: null, credentialProvenance: 'api_token' }),
    });
    expect(received).toBe(true);
    expect(approvalId).toEqual(expect.any(String));
    const artifact = artifacts.read(approvalId!);
    expect(artifact).toBeDefined();
    const stored = z.object({ body: z.string() }).parse(decodePlainArtifactStoredContent(artifact!.body));
    expect(ApprovalRequestV2Schema.parse(JSON.parse(stored.body))).toMatchObject({
      status: 'open', actionId: startAction, executionOriginV1: { accountId, machineId, sessionId },
    });
    expect(runStart).not.toHaveBeenCalled();
    expect(output.logs.join('')).toContain(approvalId);
    expect(output.logs.join('')).not.toContain(' started');
  } finally {
    exit.mockRestore();
    fetchHome.mockRestore();
    output.restore();
    await app.close();
    env.restore();
    reloadConfiguration();
    await removeTempDir(homeDir);
  }
});

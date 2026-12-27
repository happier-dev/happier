import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, type ProviderSettingsV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';

import { createAccountTokenForTests } from '../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { configuration } from '@/configuration';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalContext';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as persistence from '@/persistence';
import { createInMemoryAccountProviderActions } from '@/providers/connections/service/accountActions.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from './actions';
import { handleAuthCommand } from './auth';
import { handleAutomationCommand } from './automation';
import { executeProvidersCommand } from './providers/index';
import { routeProviderCliActions } from './providers/actionDependencies';
import { resolveProviderCliDependencies } from './providers/deps';
import { handleProvidersCliCommand } from './providers';
import { handleSessionCommand } from './session/handleSessionCommand';
import { openSessionMcpBoundary } from './sessionMcpBoundary.testkit';
import { executeSessionMcpAction } from './toolsSessionMcp';
import { resolveAdmittedActionCliCommand } from '../commandRegistry';
import { runCompiledActionCliCommand } from '../actions/executeCommand';

const TOKEN_ID = '12345678-1234-4234-8234-123456789abc';
const OTHER_SESSION_ID = 'cmvbeu0ig0041m203zcysq5v9';
const token = createAccountTokenForTests('shell-owner', { currentAccount: true, signInId: 'terminal-sign-in' });
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetServerFeaturesClientForTests();
  resetInMemoryAccountSettingsContextForTests();
});

/** The person is signed in on this computer. Credential storage and Home's HTTP answers are the boundaries. */
async function signInPerson() {
  const directory = await mkdtemp(join(tmpdir(), 'happier-agent-shell-'));
  const original = { happyHomeDir: configuration.happyHomeDir, settingsFile: configuration.settingsFile,
    activeServerDir: configuration.activeServerDir, serversDir: configuration.serversDir, serverUrl: configuration.serverUrl, apiServerUrl: configuration.apiServerUrl,
    clientEncryptionRequirement: configuration.clientEncryptionRequirement };
  cleanups.push(() => rm(directory, { recursive: true, force: true }), () => { Object.assign(configuration, original); });
  Object.assign(configuration, { happyHomeDir: directory, settingsFile: join(directory, 'settings.json'), activeServerDir: directory, serversDir: directory,
    serverUrl: 'https://agent-shell.example.test', apiServerUrl: 'https://agent-shell.example.test', clientEncryptionRequirement: 'follow_account' });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null, credentialProvenance: 'stored_session' });
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { version: 1, content: { t: 'plain', v: {} } } });
  // The only way to change something as the person is a request to Home.
  const sentAsPerson: unknown[] = [];
  const refuse = async (...request: unknown[]) => {
    // Loading the installed plugins reads their settings with a POST.
    if (!String(request[0]).endsWith('/list')) sentAsPerson.push(request);
    throw new Error('Sent as the person');
  };
  vi.spyOn(axios, 'post').mockImplementation(refuse);
  vi.spyOn(axios, 'request').mockImplementation(refuse);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => init?.method && init.method !== 'GET' ? refuse(_url, init)
    : Response.json({ features: { providers: { enabled: true } }, capabilities: {} })));
  return sentAsPerson;
}

/** The Agent's own Session, with one invented Provider connection in its Account. */
async function openAgentShell() {
  let settings: ProviderSettingsV1 = DEFAULT_PROVIDER_SETTINGS_V1;
  const account = createInMemoryAccountProviderActions({
    loadSnapshot: async () => withSavedSecretMaterializer({ accountSettings: AccountSettingsSchema.parse({}), rawAccountSettings: {},
      providerSettings: settings, providerSettingsDiagnostics: [], registry: { providersByContributionKey: new Map() } }),
    updateProviderSettings: async mutate => settings = mutate(settings),
    now: () => 100,
  });
  const direct = routeProviderCliActions(await resolveProviderCliDependencies(), (actionId, input) => account({ actionId, input } as Parameters<typeof account>[0]));
  await executeProvidersCommand(['add', '--custom', '--name', 'Invented', '--protocol', 'openai-chat',
    '--base-url', 'https://invented.example/v1', '--catalog', 'manual'], direct);
  const connectionId = settings.connections[0]!.id;
  const asked: ApprovalRequest[] = [];
  const actionsSettings = normalizeActionsSettingsV1({ v: 1 });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account: request => account(request),
      setDefault: async () => { throw new Error('Unexpected default mutation'); },
      rpc: async () => { throw new Error('Unexpected machine request'); } }),
    approvalsCreate: async ({ request }) => { asked.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'approval-1' }; } });
  const boundary = await openSessionMcpBoundary(false, {
    execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, actionsSettings }) });
  cleanups.push(() => boundary.close());
  return { asked, boundary, connectionId, connections: () => settings.connections.map(({ id }) => id) };
}

/** Records what reaches the Agent's own Session; `results` answers the Actions a command reads from. */
async function recordAgentCalls(results: Readonly<Record<string, unknown>> = {}) {
  const received: { actionId: string; input: unknown }[] = [];
  const boundary = await openSessionMcpBoundary(false, { execute: async (actionId, input) => {
    received.push({ actionId, input });
    return { ok: true, result: results[actionId] ?? {} };
  } });
  cleanups.push(() => boundary.close());
  return received;
}

async function runJson(run: () => Promise<unknown>) {
  const output = captureStdoutJsonOutput();
  const previousExitCode = process.exitCode;
  try { await run(); return output.json(); }
  finally { output.restore(); process.exitCode = previousExitCode; }
}

describe.skipIf(!supportsSessionMcpLocalTransport())("a `happier` command in an Agent's shell", () => {
  it('refuses Watch on the one-result channel and lets Wait observe the same pending operation', async () => {
    const sentAsPerson = await signInPerson();
    const input = {
      target: { kind: 'action_operation', serverId: 'home', machineId: 'machine', operationId: 'operation' },
      condition: { kind: 'terminal' },
    };
    const entered = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    let delivered = 0;
    const boundary = await openSessionMcpBoundary(false, { execute: async (_id, request) => {
      expect(request).toEqual(input);
      delivered++;
      entered.resolve();
      await completed.promise;
      return { ok: true, result: { ...input, disposition: 'matched' } };
    } });
    cleanups.push(() => boundary.close());
    const invoke = async (binding: 'watch' | 'wait') => {
      const argv = [binding, '--json', '--input-json', JSON.stringify(input)];
      const command = await resolveAdmittedActionCliCommand(argv);
      if (!command) throw new Error('Expected the compiled observation command');
      return await runJson(() => runCompiledActionCliCommand({ command, argv }));
    };
    const watch = invoke('watch');
    let wait: Promise<unknown> | undefined;
    try {
      expect(await Promise.race([watch, entered.promise.then(() => 'entered the blocking wait')]))
        .toMatchObject({ ok: true, data: { ...input, disposition: 'unsupported_condition' } });
      wait = invoke('wait');
      expect(await Promise.race([wait, entered.promise.then(() => 'entered the blocking wait')]))
        .toBe('entered the blocking wait');
      completed.resolve();
      expect(await wait).toMatchObject({ ok: true, data: { ...input, disposition: 'matched' } });
      expect(delivered).toBe(1);
      expect(sentAsPerson).toEqual([]);
    } finally {
      completed.resolve();
      await Promise.allSettled([watch, wait]);
    }
  });

  it('asks before `providers remove` and removes nothing', async () => {
    const sentAsPerson = await signInPerson();
    const shell = await openAgentShell();
    const args = ['providers', 'remove', shell.connectionId, '--json'];
    const printed = await runJson(() => handleProvidersCliCommand({ args, rawArgv: args, terminalRuntime: null }));
    expect(shell.asked, JSON.stringify(printed)).toMatchObject([{ actionId: 'providers.connections.delete',
      actionArgs: { connectionId: shell.connectionId }, createdBy: { surface: 'agent' } }]);
    expect(printed).toMatchObject({ kind: 'providers_remove', data: { kind: 'approval_request_created', artifactId: 'approval-1' } });
    expect(shell.connections()).toEqual([shell.connectionId]);
    expect(sentAsPerson).toEqual([]);
  }, 60_000);

  it('asks before `auth api-tokens revoke`', async () => {
    const sentAsPerson = await signInPerson();
    const shell = await openAgentShell();
    const printed = await runJson(() => handleAuthCommand(['api-tokens', 'revoke', TOKEN_ID, '--yes', '--json']));
    expect(shell.asked, JSON.stringify(printed)).toMatchObject([{ actionId: 'account.apiTokens.revoke', actionArgs: { tokenId: TOKEN_ID } }]);
    expect(sentAsPerson).toEqual([]);
  }, 60_000);

  it('keeps `actions invoke` the Agent\'s own request when it names another Session', async () => {
    const sentAsPerson = await signInPerson();
    const received = await recordAgentCalls();
    const invoke = (...args: string[]) => handleActionsCommand(['invoke', ...args, '--json']);
    // The Agent's Session can't be swapped for another one; without a field in the Action nothing is sent.
    const refused = await runJson(() => invoke('artifact.publish_from_file', '--path', 'notes.md', '--session-id', OTHER_SESSION_ID));
    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(received).toEqual([]);
    // As the Action's own subject it travels in the input, through the Agent's Session.
    await runJson(() => invoke('session.stop', '--input-json', JSON.stringify({ sessionId: OTHER_SESSION_ID })));
    expect(received).toMatchObject([{ actionId: 'session.stop', input: { sessionId: OTHER_SESSION_ID } }]);
    expect(sentAsPerson).toEqual([]);
  }, 60_000);

  it('runs a trigger now as the Agent, never as the person at the keyboard', async () => {
    const sentAsPerson = await signInPerson();
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue({ token, encryption: null, credentialProvenance: 'stored_session' });
    const received = await recordAgentCalls();
    // The recorded Session has no Run to print, so the command itself ends with an error.
    await runJson(() => handleAutomationCommand(['run', 'automation-1', '--json'])).catch(() => undefined);
    expect(received).toMatchObject([{ actionId: 'workflow.trigger.run_now', input: { automationId: 'automation-1' } }]);
    expect(sentAsPerson).toEqual([]);
  }, 60_000);

  it('refuses what only this process could carry to the Session, instead of dropping it', async () => {
    await signInPerson();
    const shell = await openAgentShell();
    const before = shell.boundary.calls.length;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const input = { connectionId: shell.connectionId };
    expect(await createCliActionExecutorFromCredentials({ credentials, machineId: 'another-computer' })
      .execute('providers.connections.delete', input, { surface: 'cli' })).toMatchObject({ ok: false, errorCode: 'invalid_arguments' });
    expect(await createCliActionExecutorFromCredentials({ credentials })
      .execute('session.spawn_new', {}, { surface: 'cli', actionRequestId: 'attempt', resumeActionRequest: true }))
      .toMatchObject({ ok: false, errorCode: 'invalid_arguments' });
    expect(shell.boundary.calls).toHaveLength(before);
  }, 60_000);

  it.each([
    ['review.start', ['review', 'start', OTHER_SESSION_ID, '--engines', 'codex', '--instructions', 'Look.']],
    ['subagents.delegate.start', ['delegate', 'start', OTHER_SESSION_ID, '--agent', 'codex', 'Look.']],
    ['subagents.plan.start', ['plan', 'start', OTHER_SESSION_ID, '--backends', 'codex', '--instructions', 'Look.']],
  ])('starts %s in the Session the command names, not in the Agent\'s own', async (actionId, args) => {
    await signInPerson();
    const received = await recordAgentCalls({
      'action.options.resolve': { options: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex', aliases: ['codex'] }] },
      [actionId]: { intent: actionId.split('.').at(-2), sessionId: OTHER_SESSION_ID, reviewRound: { reviewId: 'review-1', roundOrdinal: 1 }, results: [{ key: 'step-1-reviewer-1', ok: true, result: { runId: 'run-1' } }] },
    });
    const printed = await runJson(() => handleSessionCommand([...args, '--json'], { readCredentialsFn: async () => (
      { token, encryption: null, credentialProvenance: 'stored_session' as const }) }));
    expect(received.filter(call => call.actionId === actionId), JSON.stringify({ printed, received }))
      .toMatchObject([{ input: { sessionId: OTHER_SESSION_ID } }]);
    expect(printed).toMatchObject({ ok: true, data: { sessionId: OTHER_SESSION_ID } });
  }, 60_000);

  it('carries a call for this computer, or for one its input names', async () => {
    await signInPerson();
    await updateMachineRegistration(current => ({ ...current, machineId: 'this-computer' }));
    const received = await recordAgentCalls();
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const attempt = { attemptId: '12345678-1234-4234-8234-123456789abc' };
    const cancelled = await createCliActionExecutorFromCredentials({ credentials, machineId: 'this-computer' })
      .execute('connectedServices.authentication.cancel', attempt, { surface: 'cli' });
    const created = await createCliActionExecutorFromCredentials({ credentials, machineId: 'another-computer' })
      .execute('session.spawn_new', { executionTarget: { machineId: 'another-computer' } }, { surface: 'cli' });
    expect(received.map(call => call.actionId), JSON.stringify({ cancelled, created }))
      .toEqual(['connectedServices.authentication.cancel', 'session.spawn_new']);
  }, 60_000);

  it.each(['a Session that refuses', 'a Session that ended'])('says in a sentence why a reading command stops: %s', async kind => {
    const sentAsPerson = await signInPerson();
    const { boundary } = await openAgentShell();
    if (kind === 'a Session that refuses') {
      await writeFile(boundary.contextPath, JSON.stringify({ v: 1, socketPath: boundary.socketPath }));
    } else await rm(boundary.contextPath);
    const printed = await runJson(() => handleActionsCommand(['invoke', 'machines.list', '--input-json', '{}', '--json']));
    expect(printed).toMatchObject({ ok: false, error: { message: expect.stringContaining("the Agent's Session doesn't answer") } });
    expect(sentAsPerson).toEqual([]);
  }, 60_000);

  it('keeps a call that was cancelled apart from a Session that is gone', async () => {
    const cancel = new AbortController();
    const boundary = await openSessionMcpBoundary(false, { execute: async () => {
      cancel.abort();
      return { ok: true, result: {} };
    } });
    cleanups.push(() => boundary.close());
    expect(await executeSessionMcpAction('machines.list', {}, { signal: cancel.signal }))
      .toMatchObject({ ok: false, error: 'mcp_socket_access_unavailable' });
  }, 60_000);

  it('leaves a command the person types, and an API token that somebody named, on their own road', async () => {
    const sentAsPerson = await signInPerson();
    const shell = await openAgentShell();
    const revoke = (credentialProvenance: 'stored_session' | 'api_token') => createCliActionExecutorFromCredentials({
      credentials: { token, encryption: null, credentialProvenance } }).execute('account.apiTokens.revoke', { tokenId: TOKEN_ID }, { surface: 'cli' }).catch(() => undefined);
    await revoke('api_token');
    vi.stubEnv('HAPPIER_SESSION_MCP_CONTEXT_FILE', '');
    await revoke('stored_session');
    expect(sentAsPerson).not.toEqual([]);
    expect(shell.boundary.calls).toEqual([]);
    expect(shell.asked).toEqual([]);
  }, 60_000);
});

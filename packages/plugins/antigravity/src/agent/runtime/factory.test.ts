import { afterAll, beforeAll, expect, it } from 'vitest';
import type {
  AgentAcpRuntimeOptions, AgentExecutionRunRuntime, AgentExecutionRunRuntimeContextV1, AgentLaunchEnvironment,
  AgentRuntime, AgentSessionRuntime, AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

let host: PluginTestkit;
let runtime: AgentRuntime;
beforeAll(async () => {
  host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const factory = host.registration('agents', 'antigravity')?.factory;
  if (!factory) throw new Error('Antigravity Agent factory unavailable');
  runtime = await factory({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
    agent: { id: 'antigravity' }, signal: new AbortController().signal });
});
afterAll(async () => { await host?.dispose(); });

type Opened = Readonly<{ launchEnvironment: AgentLaunchEnvironment | undefined; options: AgentAcpRuntimeOptions }>;

/** Host ACP transport and inherited environment are the boundaries; plugin launch decisions stay real. */
async function openAll(values: Record<string, string>, inherited: Record<string, string> = {}): Promise<readonly Opened[]> {
  const opened: Opened[] = [];
  const sessionBoundary: AgentSessionRuntime = {
    async send() { return { status: 'admitted' }; }, watch() { return { dispose() {} }; }, async dispose() {},
  };
  const runBoundary: AgentExecutionRunRuntime = {
    async send() { return { status: 'admitted' }; }, async stop() { return { status: 'notRunning' }; },
    watch() { return { dispose() {} }; }, async dispose() {},
  };
  const record = (request: { launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) => {
    opened.push({ launchEnvironment: request.launchEnvironment, options });
  };
  const context = {
    services: { exec: { readEnvironment: (keys: readonly string[]) =>
      Object.fromEntries(keys.flatMap(key => inherited[key] === undefined ? [] : [[key, inherited[key]]])) } },
    protocols: { acp: {
      async open(request: { launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) { record(request, options); return sessionBoundary; },
      async openExecutionRunV1(request: { launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) { record(request, options); return runBoundary; },
    } },
  } as unknown as AgentSessionRuntimeContext;
  const sessions = runtime.sessions;
  const runs = sessions?.executionRunContextV1;
  if (!sessions || !runs) throw new Error('Registered runtimes unavailable');
  const launchEnvironment = { values, unset: [] };
  await sessions.open({ kind: 'create', sessionId: 'fake-create', cwd: '/fake-workspace', launchEnvironment }, context);
  await sessions.open({ kind: 'resume', sessionId: 'fake-resume', cwd: '/fake-workspace',
    providerSessionId: 'fake-native-session', launchEnvironment }, context);
  await runs.open({ kind: 'create', runId: 'fake-run', cwd: '/fake-workspace',
    profile: { pluginId: PLUGIN_MANIFEST.id, localId: 'antigravity' }, input: { text: 'fake request' }, launchEnvironment },
  context as unknown as AgentExecutionRunRuntimeContextV1);
  return opened;
}

function selectMethod(options: AgentAcpRuntimeOptions, agentVersion: string | null) {
  const auth = options.definition?.auth;
  if (!auth || !('selectMethod' in auth)) throw new Error('Missing launch selector');
  return auth.selectMethod({ advertisedMethodIds: ['oauth-personal', 'gemini-api-key'], initializeMetadata: null, agentVersion });
}

it('runs machine sign-in on native agy with the keyring selection intact for create, resume and Runs', async () => {
  // The inherited flag (e.g. from the user's shell) is stripped through the launch unset list.
  const opened = await openAll({ OTHER: 'kept' }, { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  expect(opened).toHaveLength(3);
  for (const { launchEnvironment, options } of opened) {
    expect(options.transport).toEqual({ kind: 'stdio', executable: { kind: 'systemTool', id: 'antigravity-cli' }, args: ['acp'] });
    expect(launchEnvironment).toEqual({ values: { OTHER: 'kept' }, unset: ['AGY_CLI_FORCE_FILE_TOKEN_STORAGE'] });
    // Machine sign-in never authenticates explicitly and has no version floor.
    expect(selectMethod(options, '1.5.15')).toBeNull();
  }
  expect(opened[0]!.options.providerTurnSource).toEqual(expect.any(Function));
  expect(JSON.stringify(opened.map(entry => entry.options))).not.toMatch(/managedDependency|agy-acp-server|oauth-personal/u);
});

it('passes a user GEMINI_HOME to native agy as its profile directory', async () => {
  const [machine] = await openAll({}, { GEMINI_HOME: '/user/custom-gemini' });
  expect(machine!.options.transport).toMatchObject({
    args: ['acp', '--gemini-dir', '/user/custom-gemini', '--app-data-dir', 'antigravity-cli'],
  });
});

it('isolates a connected Google account in its materialized profile and requires agy 1.5.18 before any Session', async () => {
  const opened = await openAll({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: '/accounts/a/gemini-home' },
    { GEMINI_HOME: '/user/custom-gemini' });
  for (const { launchEnvironment, options } of opened) {
    expect(options.transport).toMatchObject({
      args: ['acp', '--gemini-dir', '/accounts/a/gemini-home', '--app-data-dir', 'antigravity-cli'],
    });
    expect(launchEnvironment?.values.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(launchEnvironment?.unset).not.toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
    expect(selectMethod(options, '1.5.18')).toBeNull();
    expect(selectMethod(options, '1.6.0-beta.1')).toBeNull();
    for (const version of ['1.5.15', null]) {
      expect(() => selectMethod(options, version)).toThrow(expect.objectContaining({ code: 'antigravity_cli_update_required' }));
    }
  }
});

it('authenticates Gemini API-key accounts explicitly inside a private profile and fails closed without one', async () => {
  const opened = await openAll({ GEMINI_API_KEY: 'fake-selected-key', GEMINI_HOME: '/accounts/key/gemini-home' });
  for (const { launchEnvironment, options } of opened) {
    expect(selectMethod(options, '1.5.18')).toEqual({ methodId: 'gemini-api-key' });
    expect(() => selectMethod(options, '1.5.15')).toThrow(expect.objectContaining({ code: 'antigravity_cli_update_required' }));
    expect(launchEnvironment?.values).toMatchObject({ GEMINI_API_KEY: 'fake-selected-key', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
    expect(options.transport).toMatchObject({ args: ['acp', '--gemini-dir', '/accounts/key/gemini-home', '--app-data-dir', 'antigravity-cli'] });
  }
  await expect(openAll({ GEMINI_API_KEY: 'fake-selected-key' }, { GEMINI_HOME: '/user/custom-gemini' }))
    .rejects.toMatchObject({ code: 'antigravity_connected_home_unavailable' });
});

it('classifies the native invalid API-key refusal and selects models from the native model option', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  expect(options.definition?.modelConfigOptionId).toBe('model');
  const project = options.definition?.sessionUpdates?.projectOutputDiagnostic;
  // Captured from agy 1.5.18 with an invalid Gemini API key (stopReason end_turn).
  const sample = '\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[service:generativelanguage.googleapis.com] reason:API_KEY_INVALID] map[@type:type.googleapis.com/google.rpc.LocalizedMessage locale:en-US message:API key not valid. Please pass a valid API key.]]\n';
  expect(project?.(sample)).toMatchObject({
    code: 'acp_turn_failed',
    message: 'API key not valid. Please pass a valid API key.',
    details: { failureCause: { failureReason: 'authentication_required' } },
  });
  expect(project?.('API key not valid. Please pass a valid API key.')).toBeNull();
  expect(options.definition).not.toHaveProperty('usageLimitDiagnostic');
  expect(options.definition?.auth).not.toHaveProperty('setupFailure');
});

/**
 * agy acp printed only "Verification required" (observed). The link comes from the account's Code Assist
 * entitlement, read with the token agy itself used. The host native-home, transcript and Google HTTP
 * services are the boundaries; the projection, token codec and entitlement reader stay real.
 */
async function openConnectedSession(loadCodeAssist: Record<string, unknown>, consent: Readonly<{ accountStatusConsented?: true }> = { accountStatusConsented: true }) {
  const { encodeAgyNativeCliCredential } = await import('../../connectedAccounts/nativeTokenFile.js');
  const { ANTIGRAVITY_NATIVE_TOKEN_FILE } = await import('../install/cliRuntime.js');
  const requests: Array<{ url: string; headers?: Readonly<Record<string, string>> }> = [];
  const messages: string[] = [];
  const warnings: string[] = [];
  let published!: () => void;
  const publication = new Promise<void>(resolve => { published = resolve; });
  let options: AgentAcpRuntimeOptions | undefined;
  const token = encodeAgyNativeCliCredential({ accessToken: 'fake-materialized-access', refreshToken: 'fake-refresh',
    expiresAt: Date.now() + 3_600_000, email: null, nowMs: Date.now() });
  const context = {
    signal: new AbortController().signal,
    services: {
      exec: { readEnvironment: () => ({}) },
      logger: { warn(message: string, fields?: Record<string, unknown>) { warnings.push(`${message} ${JSON.stringify(fields ?? {})}`); published(); } },
      http: { async request(request: { url: string; headers?: Readonly<Record<string, string>> }) {
        requests.push(request);
        return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(loadCodeAssist)) };
      } },
    },
    session: { id: 'fake-session', services: {
      nativeHome: { async readFiles(ids: readonly string[]) { return ids.includes(ANTIGRAVITY_NATIVE_TOKEN_FILE) ? { [ANTIGRAVITY_NATIVE_TOKEN_FILE]: token } : {}; } },
      transcripts: { async publishSessionEvent(raw: unknown) {
        const event = TranscriptRawAgentEventV1Schema.parse(raw);
        if (event.type !== 'message') throw new Error('Expected a Session notice');
        messages.push(event.message);
        published();
        return { status: 'accepted' };
      } },
    } },
    protocols: { acp: { async open(_request: unknown, opened: AgentAcpRuntimeOptions) {
      options = opened;
      return { async send() { return { status: 'admitted' }; }, watch() { return { dispose() {} }; }, async dispose() {} };
    } } },
  } as unknown as AgentSessionRuntimeContext;
  await runtime.sessions!.open({ kind: 'create', sessionId: 'fake-session', cwd: '/fake-workspace',
    launchEnvironment: { values: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: '/accounts/a/gemini-home' }, unset: [] },
    // The host computes consent (account-status setting or pool) once per selected account.
    connectedAccounts: [{ purpose: 'model_upstream', ...consent,
      account: { service: { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' }, accountId: 'fake-account' } }] }, context);
  return { project: options!.definition!.sessionUpdates!.projectOutputDiagnostic!, requests, messages, warnings, publication };
}

it('shows the entitlement verification link when agy prints none', async () => {
  const link = 'https://accounts.google.com/signin/continue?sarp=1&scc=1&continue=https://developers.google.com/gemini-code-assist/auth&plt=fake';
  const session = await openConnectedSession({ ineligibleTiers: [
    { reasonCode: 'VALIDATION_REQUIRED', reasonMessage: 'Verify your account to continue.', validationUrl: link },
  ] });
  expect(session.project('\n⚠ Verification required\n')).toMatchObject({ message: 'Verification required' });
  await session.publication;
  expect(session.requests).toEqual([expect.objectContaining({ url: 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
    headers: expect.objectContaining({ Authorization: 'Bearer fake-materialized-access' }) })]);
  expect(session.messages).toEqual([expect.stringMatching(/verify this Antigravity account/u)]);
  expect(session.messages[0]!.endsWith(link)).toBe(true);
});

it('never shows a verification link outside https Google pages, and skips the lookup when agy printed one', async () => {
  const foreign = await openConnectedSession({ ineligibleTiers: [
    { reasonCode: 'VALIDATION_REQUIRED', validationUrl: 'https://accounts.google.com.example.net/verify?x=1' },
  ] });
  foreign.project('\n⚠ Verification required\n');
  await foreign.publication;
  expect(foreign.messages).toEqual([]);
  expect(foreign.warnings).toEqual([expect.stringContaining('validation_url_not_usable')]);

  const printed = await openConnectedSession({ ineligibleTiers: [] });
  printed.project('\n⚠ Verification required. Please complete verification in your browser to continue. https://accounts.google.com/signin/continue?plt=x\n');
  printed.project('\n⚠ Individual quota reached. Resets in 1h.\n');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(printed.requests).toEqual([]);
});

it('without consent makes no Google lookup and tells the person where to verify', async () => {
  const session = await openConnectedSession({ ineligibleTiers: [
    { reasonCode: 'VALIDATION_REQUIRED', validationUrl: 'https://accounts.google.com/signin/continue?plt=fake' },
  ] }, {});
  session.project('\n⚠ Verification required\n');
  await session.publication;
  expect(session.requests).toEqual([]);
  expect(session.messages).toEqual(['Google needs to verify this Antigravity account before it can be used. '
    + 'Sign in with this account in the Antigravity app or `agy` to complete verification, then resend your message.']);
});

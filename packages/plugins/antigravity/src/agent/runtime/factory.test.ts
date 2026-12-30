import type { AgentConversationOpener, AgentExecutionRunOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type {
  AgentAcpRuntimeOptions, AgentExecutionRunConversationRuntimeV1, AgentExecutionRunRuntimeContextV1, AgentLaunchEnvironment,
  AgentRuntime, AgentSessionRuntime, AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS } from './preflight.js';
import { resolvePermissionMode } from '../../../../../../apps/cli/src/agent/acp/runtime/publicSession/permissionMode';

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

/** The host lists the names it prepared for the launch; what a person exported is never among them. */
const prepared = <Values extends Record<string, string>>(values: Values) =>
  ({ ...values, [HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV]: JSON.stringify(Object.keys(values)) });

/** The model check prepares its launch the way the host does, then picks agy's sign-in from what that left. */
async function selectPreflightMethod(values: Record<string, string>, version: string) {
  const { launchEnvironment } = ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS.catalogs.projectLaunchProfile(values);
  const environment = Object.fromEntries(Object.entries(launchEnvironment.values).filter(([key]) => !launchEnvironment.unset.includes(key)));
  return ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS.catalogs.selectAuthentication({
    initializeResult: { agentInfo: { version } },
    probe: {
      accountSettings: null,
      environment: {},
      nonblankEnvironment: Object.fromEntries(Object.keys(environment).map(key => [key, true])),
      matchesEnvironment: (key, value) => environment[key] === value,
    },
  });
}

type Opened = Readonly<{ launchEnvironment: AgentLaunchEnvironment | undefined; options: AgentAcpRuntimeOptions }>;

/** Host ACP transport and inherited environment are the boundaries; plugin launch decisions stay real. */
async function openAll(
  values: Record<string, string>,
  inherited: Record<string, string> = {},
  run?: Readonly<{
    configuration: AgentExecutionRunOpenRequest['configuration'];
    retained?: boolean;
    inspectLaunch(options: AgentAcpRuntimeOptions): Promise<void>;
  }>,
): Promise<readonly Opened[]> {
  const opened: Opened[] = [];
  const sessionBoundary: AgentSessionRuntime = {
    async send() { return { status: 'admitted' }; }, watch() { return { dispose() {} }; }, async dispose() {},
  };
  const runBoundary: AgentExecutionRunConversationRuntimeV1 = {
    async send() { return { status: 'admitted' }; }, async stop() { return { status: 'notRunning' }; },
    watch() { return { dispose() {} }; }, async dispose() {},
  };
  const record = (request: { launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) => {
    opened.push({ launchEnvironment: request.launchEnvironment, options });
  };
  const context = {
    session: { services: { transcripts: { publishSessionEvent: async () => undefined } } },
    services: {
      exec: { readEnvironment: (keys: readonly string[]) =>
        Object.fromEntries(keys.flatMap(key => inherited[key] === undefined ? [] : [[key, inherited[key]]])) },
      logger: { warn() {} },
    },
    protocols: { acp: {
      async open(request: { sessionId: string; launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) {
        record(request, options);
        if (request.sessionId === 'fake-retained-run') await run?.inspectLaunch(options);
        return sessionBoundary;
      },
      async openExecutionRunConversationV1(request: { launchEnvironment?: AgentLaunchEnvironment }, options: AgentAcpRuntimeOptions) {
        record(request, options);
        await run?.inspectLaunch(options);
        return runBoundary;
      },
    } },
  } as unknown as AgentSessionRuntimeContext;
  const sessions = runtime.sessions;
  const openRun = (sessions?.open as AgentConversationOpener | undefined);
  if (!sessions || !openRun) throw new Error('Registered runtimes unavailable');
  const launchEnvironment = { values, unset: [] };
  await sessions.open({ kind: 'create', sessionId: 'fake-create', cwd: '/fake-workspace', launchEnvironment }, context);
  await sessions.open({ kind: 'resume', sessionId: 'fake-resume', cwd: '/fake-workspace',
    providerSessionId: 'fake-native-session', launchEnvironment }, context);
  if (run?.retained) {
    const retained = await sessions.open({ kind: 'create', sessionId: 'fake-retained-run', cwd: '/fake-workspace',
      launchEnvironment, configuration: run.configuration },
    { ...context, session: { ...context.session, executionRunId: 'fake-run' } });
    await retained.dispose();
    return opened;
  }
  const openedRun = await openRun({ kind: 'create', runId: 'fake-run', cwd: '/fake-workspace',
    profile: { pluginId: PLUGIN_MANIFEST.id, localId: 'antigravity' }, input: { text: 'fake request' }, launchEnvironment,
    configuration: run?.configuration,
  }, context as unknown as AgentExecutionRunRuntimeContextV1);
  await openedRun.dispose();
  return opened;
}

function selectMethod(options: AgentAcpRuntimeOptions, agentVersion: string | null) {
  const auth = options.definition?.auth;
  if (!auth || !('selectMethod' in auth)) throw new Error('Missing launch selector');
  return auth.selectMethod({ advertisedMethodIds: ['oauth-personal', 'gemini-api-key', 'agent-platform'], initializeMetadata: null, agentVersion });
}

it('runs machine sign-in on native agy with the keyring selection intact for create, resume and Runs', async () => {
  // The inherited flag (e.g. from the user's shell) is stripped through the launch unset list.
  const opened = await openAll({ OTHER: 'kept' }, { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  expect(opened).toHaveLength(3);
  for (const { launchEnvironment, options } of opened) {
    expect(options.transport).toEqual({ kind: 'stdio', executable: { kind: 'systemTool', id: 'antigravity-cli' }, args: ['acp'] });
    expect(launchEnvironment).toEqual({ values: { OTHER: 'kept' }, unset: ['AGY_CLI_FORCE_FILE_TOKEN_STORAGE'] });
    // Machine sign-in never authenticates explicitly; its only floor is agy acp serving every client.
    expect(selectMethod(options, '1.5.15')).toBeNull();
    expect(selectMethod(options, '1.5.1')).toBeNull();
    expect(selectMethod(options, null)).toBeNull();
    // agy acp 1.5.0 offers models other than Gemini only to a fixed list of editors.
    expect(() => selectMethod(options, '1.5.0')).toThrow(expect.objectContaining({ code: 'agent_cli_update_required',
      message: expect.stringMatching(/1\.5\.1 or newer.*found 1\.5\.0.*`agy update`/u) }));
  }
  expect(opened[0]!.options.providerTurnSource).toEqual(expect.any(Function));
  // agy's session/load replays the whole conversation Happier already holds; session/resume does not.
  for (const { options } of opened) expect(options.preferSessionResume).toBe(true);
  expect(JSON.stringify(opened.map(entry => entry.options))).not.toMatch(/managedDependency|agy-acp-server|oauth-personal/u);
});

it.each<{ exported: string; values: Record<string, string>; args: string[] }>([
  { exported: 'a key', values: { GEMINI_API_KEY: 'own-key' }, args: ['acp'] },
  { exported: 'a key and a profile', values: { GEMINI_API_KEY: 'own-key', GEMINI_HOME: '/user/custom-gemini' },
    args: ['acp', '--gemini-dir', '/user/custom-gemini', '--app-data-dir', 'antigravity-cli'] },
  { exported: 'Vertex settings', values: { GOOGLE_GENAI_USE_VERTEXAI: '1', GOOGLE_CLOUD_PROJECT: 'own-project' }, args: ['acp'] },
  { exported: 'a key next to an account for something else', args: ['acp'],
    values: { GEMINI_API_KEY: 'own-key', ...prepared({ GITHUB_TOKEN: 'fake' }) } },
])('leaves the sign-in to agy when a person exported $exported and picked no account', async ({ values, args }) => {
  const opened = await openAll({ ...values, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  expect(opened).toHaveLength(3);
  for (const { launchEnvironment, options } of opened) {
    expect(options.transport).toMatchObject({ args });
    expect(launchEnvironment).toEqual({ values, unset: ['AGY_CLI_FORCE_FILE_TOKEN_STORAGE'] });
    // agy records an explicit method in the profile, where it breaks the person's own login.
    expect(selectMethod(options, '1.5.15')).toBeNull();
  }
  expect(await selectPreflightMethod(values, '1.5.15')).toBeNull();
});

it('passes a user GEMINI_HOME to native agy as its profile directory', async () => {
  const [machine] = await openAll({}, { GEMINI_HOME: '/user/custom-gemini' });
  expect(machine!.options.transport).toMatchObject({
    args: ['acp', '--gemini-dir', '/user/custom-gemini', '--app-data-dir', 'antigravity-cli'],
  });
});

it('isolates a connected Google account in its materialized profile and requires agy 1.5.16 before any Session', async () => {
  const selected = prepared({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: '/accounts/a/gemini-home' });
  const opened = await openAll(selected, { GEMINI_HOME: '/user/custom-gemini' });
  const args = ['--gemini-dir', '/accounts/a/gemini-home', '--app-data-dir', 'antigravity-cli'];
  expect(ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS.catalogs.projectLaunchProfile(selected)).toMatchObject({
    commandArgsSuffix: args, launchEnvironment: { values: selected, unset: [] },
  });
  for (const { launchEnvironment, options } of opened) {
    expect(options.transport).toMatchObject({ args: ['acp', ...args] });
    expect(launchEnvironment?.values.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(launchEnvironment?.unset).not.toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
    expect(selectMethod(options, '1.5.16')).toBeNull();
    expect(selectMethod(options, '1.6.0-beta.1')).toBeNull();
    for (const version of ['1.5.15', null]) {
      expect(() => selectMethod(options, version)).toThrow(expect.objectContaining({ code: 'agent_cli_update_required' }));
    }
    expect(() => selectMethod(options, '1.5.11')).toThrow(expect.objectContaining({
      message: expect.stringMatching(/1\.5\.16 or newer.*found 1\.5\.11.*`agy update`/u),
    }));
  }
});

it('authenticates Gemini API-key accounts explicitly inside a private profile and fails closed without one', async () => {
  const opened = await openAll(prepared({ GEMINI_API_KEY: 'fake-selected-key', GEMINI_HOME: '/accounts/key/gemini-home' }));
  for (const { launchEnvironment, options } of opened) {
    expect(selectMethod(options, '1.5.18')).toEqual({ methodId: 'gemini-api-key' });
    expect(() => selectMethod(options, '1.5.15')).toThrow(expect.objectContaining({ code: 'agent_cli_update_required' }));
    expect(launchEnvironment?.values).toMatchObject({ GEMINI_API_KEY: 'fake-selected-key', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
    expect(options.transport).toMatchObject({ args: ['acp', '--gemini-dir', '/accounts/key/gemini-home', '--app-data-dir', 'antigravity-cli'] });
  }
  await expect(openAll(prepared({ GEMINI_API_KEY: 'fake-selected-key' }), { GEMINI_HOME: '/user/custom-gemini' }))
    .rejects.toMatchObject({ code: 'antigravity_connected_home_unavailable' });
});

it('uses the host-materialized Gemini service account for Sessions, Runs and ACP preflight', async () => {
  const portable = prepared({
    GEMINI_HOME: '/accounts/cloud/gemini-home',
    GOOGLE_APPLICATION_CREDENTIALS: '/accounts/cloud/credential.json',
    GOOGLE_CLOUD_PROJECT: 'connected-project',
    GOOGLE_CLOUD_LOCATION: 'global',
    GOOGLE_GENAI_USE_VERTEXAI: '1',
  });
  const opened = await openAll(portable);
  for (const { launchEnvironment, options } of opened) {
    expect(launchEnvironment?.values.GOOGLE_APPLICATION_CREDENTIALS).toBe(portable.GOOGLE_APPLICATION_CREDENTIALS);
    expect(options.transport).toMatchObject({
      args: ['acp', '--gemini-dir', portable.GEMINI_HOME, '--app-data-dir', 'antigravity-cli'],
    });
    expect(selectMethod(options, '1.5.27')).toEqual({ methodId: 'agent-platform' });
  }
  expect(await selectPreflightMethod(portable, '1.5.27')).toEqual({ methodId: 'agent-platform' });
});

it.each(['true', 'false'])('applies the same explicit ADC opt-in to a Machine launch and preflight (%s)', async (flag) => {
  const expected = flag === 'true' ? { methodId: 'agent-platform' } : null;
  for (const { options } of await openAll({ AGY_ADC_AUTH: flag })) {
    expect(selectMethod(options, '1.5.27')).toEqual(expected);
  }
  const auth = ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS.catalogs.selectAuthentication({
    initializeResult: { agentInfo: { version: '1.5.27' } },
    probe: {
      accountSettings: null, environment: { AGY_ADC_AUTH: true }, nonblankEnvironment: { AGY_ADC_AUTH: true },
      matchesEnvironment: (key, value) => key === 'AGY_ADC_AUTH' && flag === value,
    },
  });
  expect(auth).toEqual(expected);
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
  expect(options.definition?.auth).not.toHaveProperty('setupFailure');
});

it('ignores a quoted terminal warning after the assistant has answered', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const project = options.definition?.sessionUpdates?.projectOutputDiagnostic;
  const warning = '\n⚠ You have exhausted your quota on this model.\n';
  const turnText = `The warning you asked about is:${warning}`;

  expect(project?.(turnText)).toBeNull();
  expect(project?.(warning, { providerSessionId: null, turnText })).toBeNull();
  expect(project?.(warning)).toMatchObject({ details: { usageLimit: { limitCategory: 'usage_limit' } } });
});

it('distinguishes a plain native 429 from a subscription quota', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const project = options.definition?.sessionUpdates?.projectOutputDiagnostic;
  expect(project?.('\n⚠ agent executor error: Error 429, Message: Resource has been exhausted., Status: RESOURCE_EXHAUSTED, Details: []\n'))
    .toMatchObject({ details: { usageLimit: { limitCategory: 'rate_limit', quotaScope: 'unknown', resetAtMs: null } } });
  expect(project?.('\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h2m3s.\n'))
    .toMatchObject({ details: { usageLimitEvidence: 'terminal_text',
      usageLimit: { limitCategory: 'usage_limit', quotaScope: 'account', retryAfterMs: 3_723_000 } } });
});

it.each([
  ['agent executor error: You have exhausted your quota on this model.', 'usage_limit', 'You have exhausted your quota on this model.'],
  // Observed live (agy acp, 2026-11-27).
  ['Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h7m6s.', 'usage_limit', 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h7m6s.'],
  ['agent executor error: generating and executing: Error 429, Message: Resource has been exhausted., Status: RESOURCE_EXHAUSTED, Details: []', 'rate_limit', 'Resource has been exhausted.'],
  // Observed live (agy acp, 2026-11-27, new account): the whole reply was "\n⚠ Verification required\n".
  ['Verification required', 'authentication_required', 'Verification required'],
  ["Your organization's prepaid balance is insufficient. Contact your administrator to add funds.", 'plan', "Your organization's prepaid balance is insufficient. Contact your administrator to add funds."],
  // agy 1.5.18 binary literals (research-closed-source-agent-limits.md Agent 8 §1); their ⚠ rendering is inferred.
  ['Your AI credits balance is too low to continue.', 'usage_limit', 'Your AI credits balance is too low to continue.'],
  ['Our servers are experiencing high traffic right now, please try again in a minute.', 'capacity', 'Our servers are experiencing high traffic right now, please try again in a minute.'],
  ['The model API is currently overloaded and may experience intermittent errors.', 'capacity', 'The model API is currently overloaded and may experience intermittent errors.'],
  ['Sign-in update needed', 'authentication_required', 'Sign-in update needed'],
  ['Eligibility check failed: rpc error. Please log out (/logout) and log back in (/login).', 'authentication_required', 'Eligibility check failed: rpc error. Please log out (/logout) and log back in (/login).'],
  ['agent executor error: oauth2: token expired and refresh token is not set', 'authentication_required', 'agent executor error: oauth2: token expired and refresh token is not set'],
  ['Sign in once with the Antigravity CLI on this machine (agy), or configure GEMINI_API_KEY or Application Default Credentials, then try again.', 'authentication_required', 'Sign in once with the Antigravity CLI on this machine (agy), or configure GEMINI_API_KEY or Application Default Credentials, then try again.'],
])('classifies the native terminal failure %j', async (failure, failureReason, message) => {
  const [{ options }] = await openAll({}) as [Opened];
  const project = options.definition?.sessionUpdates?.projectOutputDiagnostic;
  expect(project?.(`\n⚠ ${failure}\n`)).toMatchObject({
    message, details: { failureCause: { phase: 'turn', failureReason } },
  });
  expect(project?.(`The CLI said: ${failure}`)).toBeNull();
  expect(project?.(`⚠ ${failure}\nHere is how to fix it.`)).toBeNull();
});

// agy 1.5.18 `agy acp` advertises default, accept-edits and plan; auto only on eligible accounts (probed 2026-11-26).
const AGY_MODES = ['default', 'accept-edits', 'plan'].map(id => ({ id, name: id }));
it.each([
  ['default', false, null],
  ['read-only', false, 'default'],
  ['safe-yolo', false, 'accept-edits'],
  ['safe-yolo', true, 'auto'],
  ['yolo', false, 'accept-edits'],
  ['yolo', true, 'auto'],
  ['plan', false, 'plan'],
] as const)('maps the %s permission intent to an advertised agy mode (auto advertised: %s) for every launch', async (intent, withAuto, expected) => {
  const availableModes = withAuto ? [...AGY_MODES, { id: 'auto', name: 'auto' }] : AGY_MODES;
  for (const { options } of await openAll({})) {
    const mapping = options.definition?.permissionModeMapping;
    expect(resolvePermissionMode(mapping?.[intent], { currentModeId: 'default', availableModes })).toBe(expected);
  }
  // The manifest declaration is what the UI reads to describe the effective permission mode.
  expect(PLUGIN_MANIFEST.contributes.agents[0]?.runtime).toMatchObject({ permissionModeMapping: (await openAll({}))[0]?.options.definition?.permissionModeMapping });
});

it.each([
  ['Your AI credits balance is too low to continue.', 'usage_limit', 'account'],
  ["Your organization's prepaid balance is insufficient. Contact your administrator to add funds.", 'plan_invalid', 'organization'],
  ['Our servers are experiencing high traffic right now, please try again in a minute.', 'capacity', 'provider'],
])('reports the scope and category of %j without a quota reset', async (failure, limitCategory, quotaScope) => {
  const [{ options }] = await openAll({}) as [Opened];
  const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.(`\n⚠ ${failure}\n`);
  expect(diagnostic).toMatchObject({ details: { usageLimit: { limitCategory, quotaScope, resetAtMs: null, retryAfterMs: null } } });
});

it('retains the verification link agy prints', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const link = 'https://accounts.google.com/signin/continue?sarp=1&plt=abc';
  const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.(
    `\n⚠ Verification required. Please complete verification in your browser to continue. ${link}\n`);
  expect(diagnostic).toMatchObject({ details: { usageLimit: { limitCategory: 'validation_failed', action: { kind: 'open_url', labelKey: 'verify_account', url: link } } } });
});

it('offers only a Google account link agy prints as an action, since model output can imitate the failure line', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.(
    '\n⚠ Verify your account to continue. https://accounts.google.com.example.net/verify?x=1\n');
  expect(diagnostic).toMatchObject({ details: { usageLimit: { limitCategory: 'validation_failed' } } });
  expect(diagnostic?.details).not.toHaveProperty('usageLimit.action');
});

it('fails the turn as an unclassified provider error for any other terminal failure record', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.('\n⚠ Agent execution terminated due to error.\n');
  expect(diagnostic).toMatchObject({ code: 'acp_turn_failed', message: 'Agent execution terminated due to error.',
    details: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error' } } });
  expect(diagnostic?.details).not.toHaveProperty('usageLimit');
  // A CLI notice sharing the rendering ends a finished turn (changelog literal).
  expect(options.definition?.sessionUpdates?.projectOutputDiagnostic?.('Done.\n⚠ The Linear plugin needs you to sign in. Open /plugin to sign in.\n')).toBeNull();
});

it('reads the quota reset from the Go-map details of the failure record', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const before = Date.now();
  const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.(
    '\n⚠ agent executor error: Error 429, Message: Individual quota reached., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo metadata:map[quotaResetDelay:4m42.5s] reason:QUOTA_EXHAUSTED]]\n');
  expect(diagnostic).toMatchObject({ details: { usageLimit: { limitCategory: 'usage_limit', retryAfterMs: 282_500,
    resetAtMs: expect.any(Number) } } });
  expect((diagnostic?.details as { usageLimit?: { resetAtMs?: number } })?.usageLimit?.resetAtMs).toBeGreaterThanOrEqual(before + 282_500);
});

it('fails a refused turn as a usage limit: agy maps only an exhausted quota to refusal', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const project = options.definition?.sessionUpdates?.projectOutputDiagnostic;
  const diagnostic = project?.('', { stopReason: 'refusal', providerSessionId: null });
  expect(diagnostic).toMatchObject({ details: { failureCause: { phase: 'turn', failureReason: 'usage_limit' } } });
  expect(diagnostic).toMatchObject({ details: { usageLimit: { limitCategory: 'usage_limit', quotaScope: 'unknown', resetAtMs: null } } });
  expect(project?.('', { stopReason: 'end_turn', providerSessionId: null })).toBeNull();
});

// Shapes observed in local agy 1.5.x conversation stores (values replaced).
const RECORDED_QUOTA_ERROR = `Individual quota reached. Resets in 1h33m38s.\u0001RESOURCE_EXHAUSTED (code 429): Individual quota reached.
{ "error": { "code": 429, "details": [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo",
  "metadata": { "quotaResetDelay": "4m42.5s", "quotaResetTimeStamp": "2026-11-29T21:45:20Z" }, "reason": "QUOTA_EXHAUSTED" }],
  "status": "RESOURCE_EXHAUSTED" } }`;
const RECORDED_VERIFY_URL = 'https://accounts.google.com/signin/continue?sarp=1&continue=private-value';
const RECORDED_VERIFICATION_ERROR = `Verification Required\u0001PERMISSION_DENIED (code 403): Verify your account to continue.
{ "error": { "code": 403, "details": [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", "metadata": {
  "validation_learn_more_url": "https://support.google.com/learn-more",
  "validation_url": "https://accounts.google.com/signin/continue?sarp=1\\u0026continue=private-value" },
  "reason": "VALIDATION_REQUIRED" }], "status": "PERMISSION_DENIED" } }`;
const ERROR_STEP = 17;

/** A conversation in the profile's native store: table `steps`, the failed turn's error as its last step. */
async function withConversationStore<T>(steps: ReadonlyArray<readonly [number, string]>, run: (geminiHome: string) => Promise<T>): Promise<T> {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { openSqliteDatabaseSync } = await import('@happier-dev/plugin-sdk/fs');
  const geminiHome = await mkdtemp(join(tmpdir(), 'agy-conversations-'));
  try {
    await mkdir(join(geminiHome, 'antigravity-cli', 'conversations'), { recursive: true });
    const db = openSqliteDatabaseSync(join(geminiHome, 'antigravity-cli', 'conversations', 'native-session.db'));
    db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)');
    steps.forEach(([type, payload], idx) => {
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(idx, type, new TextEncoder().encode(`\u0008\u0012${payload}`));
    });
    db.close();
    return await run(geminiHome);
  } finally {
    await rm(geminiHome, { recursive: true, force: true });
  }
}

it('classifies the error agy recorded for the failed turn in the profile conversation store', async () => {
  await withConversationStore([[14, 'user input'], [15, 'partial answer'], [ERROR_STEP, RECORDED_QUOTA_ERROR]], async (geminiHome) => {
    const [{ options }] = await openAll(prepared({ GEMINI_HOME: geminiHome, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' })) as [Opened];
    const updates = options.definition?.sessionUpdates;
    const turn = { providerSessionId: 'native-session' };
    const expectedLimit = { limitCategory: 'usage_limit', quotaScope: 'account', retryAfterMs: 282_500,
      connectedService: { serviceId: 'happier.agent.antigravity/antigravity-account' } };
    const warning = '\n⚠ Agent execution terminated due to error.\n';
    const fromChunk = updates?.projectOutputDiagnostic?.(warning, { ...turn, turnText: `Partial answer.${warning}` });
    expect(fromChunk).toMatchObject({ details: { usageLimit: expectedLimit } });
    expect(fromChunk?.details).not.toHaveProperty('usageLimitEvidence');
    expect(updates?.projectOutputDiagnostic?.('', { ...turn, stopReason: 'refusal' }))
      .toMatchObject({ details: { usageLimit: expectedLimit } });
  });
});

it('reports a generic terminal failure after partial output if the conversation store is unreadable', async () => {
  await withConversationStore([], async (geminiHome) => {
    await writeFile(join(geminiHome, 'antigravity-cli', 'conversations', 'native-session.db'), 'invalid sqlite database');
    const [{ options }] = await openAll({}, { GEMINI_HOME: geminiHome }) as [Opened];
    const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.(TERMINATED_CHUNK, {
      providerSessionId: 'native-session',
      turnText: `Partial answer.${TERMINATED_CHUNK}`,
    });
    expect(diagnostic).toMatchObject({ code: 'acp_turn_failed', severity: 'error',
      details: { failureCause: { failureReason: 'unclassified_provider_error' } } });
    expect(diagnostic?.details).not.toHaveProperty('usageLimit');
    expect(diagnostic?.details).not.toHaveProperty('turnFailureContinuation');
  });
});

it('offers the verification link agy recorded with the failed turn, and ignores an earlier turn\'s error', async () => {
  await withConversationStore([[14, 'user input'], [ERROR_STEP, RECORDED_VERIFICATION_ERROR]], async (geminiHome) => {
    const [{ options }] = await openAll({}, { GEMINI_HOME: geminiHome }) as [Opened];
    expect(options.definition?.sessionUpdates?.projectOutputDiagnostic?.('\n⚠ Verification required\n', { providerSessionId: 'native-session' }))
      .toMatchObject({ details: { usageLimit: { action: { kind: 'open_url', labelKey: 'verify_account', url: RECORDED_VERIFY_URL } } } });
  });
  await withConversationStore([[ERROR_STEP, RECORDED_VERIFICATION_ERROR], [14, 'user input'], [15, 'answer']], async (geminiHome) => {
    const [{ options }] = await openAll({}, { GEMINI_HOME: geminiHome }) as [Opened];
    const diagnostic = options.definition?.sessionUpdates?.projectOutputDiagnostic?.('\n⚠ Agent execution terminated due to error.\n', { providerSessionId: 'native-session' });
    expect(diagnostic?.details).not.toHaveProperty('usageLimit.action');
  });
});

// Recorded on agy 1.5.x (one local sample): the error step of a turn that ended on an upstream 404.
const RECORDED_NOT_FOUND_ERROR = 'Agent execution terminated due to error.\u0012NOT_FOUND (code 404): Requested entity was not found.';
const TERMINATED_CHUNK = '\n⚠ Agent execution terminated due to error.\n';

it('marks an upstream 404 after the model answered as continuable, and only that', async () => {
  const project = async (steps: ReadonlyArray<readonly [number, string]>, turnText: string, segment = TERMINATED_CHUNK) => withConversationStore(steps, async (geminiHome) => {
    const [{ options }] = await openAll({}, { GEMINI_HOME: geminiHome }) as [Opened];
    return options.definition?.sessionUpdates?.projectOutputDiagnostic?.(segment, { providerSessionId: 'native-session', turnText }) as
      { details?: Record<string, unknown> } | null | undefined;
  });
  // After a mid-turn steer; agy may append a bookkeeping step after the error (observed: type 101).
  const afterSteer = await project([[14, 'user input'], [15, 'partial answer'], [14, 'steer'], [ERROR_STEP, RECORDED_NOT_FOUND_ERROR], [101, 'trailing']],
    `Here is the first part.${TERMINATED_CHUNK}`, `Here is the first part.${TERMINATED_CHUNK}`);
  expect(afterSteer?.details).toMatchObject({ turnFailureContinuation: true, failureCause: { failureReason: 'unclassified_provider_error' } });
  // Before the model answered: an unknown or unentitled model, never continued.
  expect((await project([[14, 'user input'], [ERROR_STEP, RECORDED_NOT_FOUND_ERROR]], TERMINATED_CHUNK))?.details)
    .not.toHaveProperty('turnFailureContinuation');
  // Any other failure after the model answered fails the turn as before.
  expect((await project([[14, 'user input'], [15, 'partial answer'], [ERROR_STEP, RECORDED_QUOTA_ERROR]], `Here is the first part.${TERMINATED_CHUNK}`))?.details)
    .not.toHaveProperty('turnFailureContinuation');
});

/** A connected Google account; the host transcript and HTTP services are the boundaries. */
async function openConnectedSession() {
  const requests: string[] = [];
  const messages: string[] = [];
  let options: AgentAcpRuntimeOptions | undefined;
  const context = {
    signal: new AbortController().signal,
    services: {
      exec: { readEnvironment: () => ({}) },
      logger: { warn() {} },
      http: { async request(request: { url: string }) { requests.push(request.url); throw new Error('unexpected request'); } },
    },
    session: { id: 'fake-session', services: {
      transcripts: { async publishSessionEvent(raw: unknown) {
        const event = TranscriptRawAgentEventV1Schema.parse(raw);
        if (event.type !== 'message') throw new Error('Expected a Session notice');
        messages.push(event.message);
        return { status: 'accepted' };
      } },
    } },
    protocols: { acp: { async open(_request: unknown, opened: AgentAcpRuntimeOptions) {
      options = opened;
      return { async send() { return { status: 'admitted' }; }, watch() { return { dispose() {} }; }, async dispose() {} };
    } } },
  } as unknown as AgentSessionRuntimeContext;
  await runtime.sessions!.open({ kind: 'create', sessionId: 'fake-session', cwd: '/fake-workspace',
    launchEnvironment: { values: prepared({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: '/accounts/a/gemini-home' }), unset: [] },
    connectedAccounts: [{ purpose: 'model_upstream',
      account: { service: { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' }, accountId: 'fake-account' } }] }, context);
  return { project: options!.definition!.sessionUpdates!.projectOutputDiagnostic!, requests, messages };
}

it('tells a connected account without a verification link where to verify, without any request to Google', async () => {
  const session = await openConnectedSession();
  expect(session.project('\n⚠ Verification required\n', { providerSessionId: null })).toMatchObject({ message: 'Verification required' });
  await expect.poll(() => session.messages).toEqual([expect.stringMatching(/verify this Antigravity account/u)]);
  expect(session.messages[0]).not.toMatch(/https?:/u);
  session.project('\n⚠ Verification required. Please complete verification in your browser to continue. https://accounts.google.com/signin/continue?plt=x\n', { providerSessionId: null });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(session.messages).toHaveLength(1);
  expect(session.requests).toEqual([]);
});

it.each([
  { retained: false, noTools: false, extraDeny: ['write_file(*)'] },
  { retained: false, noTools: true, extraDeny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)'] },
  { retained: true, noTools: false, extraDeny: ['write_file(*)'] },
])('enforces native restrictions for a Run (retained: $retained, no tools: $noTools)', async ({ retained, noTools, extraDeny }) => {
  const profile = await mkdtemp(join(tmpdir(), 'agy-restricted-run-'));
  const appData = join(profile, 'antigravity-cli');
  const settings = { model: 'test-model', agentMode: 'auto', permissions: { allow: ['write_file(*)'], deny: ['read_file(private.txt)'] } };
  try {
    await mkdir(appData);
    await writeFile(join(appData, 'settings.json'), JSON.stringify(settings));
    await openAll({ GEMINI_HOME: profile }, {}, {
      retained,
      configuration: {
        permissionIntent: { value: 'read-only', updatedAt: 0 },
        mode: { value: null, updatedAt: 0 }, model: { value: null, updatedAt: 0 }, options: {},
        ...(noTools ? { allowedTools: [], unlistedTools: 'deny' as const } : {}),
      },
      async inspectLaunch(options) {
        if (options.transport.kind !== 'stdio') throw new Error('Expected stdio transport');
        const args = options.transport.args ?? [];
        expect(args).toContain('--sandbox');
        const overlayName = args.at(args.indexOf('--cli_dir_name') + 1)!;
        expect(args).toContain('--cli_dir_name');
        const overlay = JSON.parse(await readFile(join(appData, overlayName, 'settings.json'), 'utf8'));
        expect(overlay).toMatchObject({
          model: 'test-model',
          toolPermission: noTools ? 'strict' : 'request-review',
          permissions: { allow: [], deny: ['read_file(private.txt)', ...extraDeny] },
        });
        expect(() => selectMethod(options, '1.5.29')).toThrow();
        expect(selectMethod(options, '1.5.30')).toBeNull();
        if (retained) expect(options.providerTurnSource).toEqual(expect.any(Function));
      },
    });
    expect(await readdir(appData)).toEqual(['settings.json']);
    expect(JSON.parse(await readFile(join(appData, 'settings.json'), 'utf8'))).toEqual(settings);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

it.each([false, true])('discards an ephemeral helper from the launch profile and its index (file removal fails: %s)', async fileRemovalFails => {
  const isolation = runtime.sessions?.ephemeralRunIsolation;
  if (!isolation) throw new Error('Ephemeral Run isolation unavailable');
  const cwd = await mkdtemp(join(tmpdir(), 'agy-ephemeral-'));
  try {
    const profile = join(cwd, 'profile');
    const store = join(profile, 'antigravity-cli');
    const request = { runId: 'run-helper', cwd, launchEnvironment: { values: { GEMINI_HOME: 'profile' }, unset: [] } };
    await mkdir(join(profile, 'config'), { recursive: true });
    const admitted = await isolation.prepare(request);
    if (admitted.status !== 'admitted') throw new Error('expected an admitted Run');

    const id = '0b6f3f4e-5a51-4c8e-9a7a-3c1d2e4f5a6b';
    await mkdir(join(store, 'conversations'), { recursive: true });
    await mkdir(join(store, 'brain', id), { recursive: true });
    await mkdir(join(store, 'annotations'), { recursive: true });
    for (const name of [`${id}.db`, `${id}.db-shm`, 'kept.db']) await writeFile(join(store, 'conversations', name), 'x');
    const wal = join(store, 'conversations', `${id}.db-wal`);
    if (fileRemovalFails) await mkdir(wal);
    else await writeFile(wal, 'x');
    await writeFile(join(store, 'annotations', `${id}.pbtxt`), 'title');
    const indexPath = join(store, 'conversation_summaries.db');
    const index = openSqliteDatabaseSync(indexPath);
    try {
      index.exec(`
        CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT);
        CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED, body);
        CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT);
      `);
      for (const conversationId of [id, 'kept']) {
        index.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(conversationId, 'title');
        index.prepare('INSERT INTO conversations_fts VALUES (?, ?)').run(conversationId, 'text');
        index.prepare('INSERT INTO conversation_parents VALUES (?, ?)').run(conversationId, 'parent');
      }
      index.prepare('INSERT INTO conversation_parents VALUES (?, ?)').run('child', id);
    } finally {
      index.close();
    }

    const discard = admitted.discard?.({ providerSessionIds: [id, '../escape'] });
    if (fileRemovalFails) {
      await expect(discard).rejects.toBeInstanceOf(AggregateError);
      await rm(wal, { recursive: true });
    } else await discard;
    expect(await readdir(join(store, 'conversations'))).toEqual(['kept.db']);
    expect(await readdir(join(store, 'brain'))).toEqual([]);
    expect(await readdir(join(store, 'annotations'))).toEqual([]);

    const persistedIndex = openSqliteDatabaseSync(indexPath, { readOnly: true });
    try {
      for (const table of ['conversation_summaries', 'conversations_fts', 'conversation_parents']) {
        expect(persistedIndex.prepare(`SELECT conversation_id FROM ${table}`).all()).toEqual([{ conversation_id: 'kept' }]);
      }
    } finally {
      persistedIndex.close();
    }

    // The account's own agy sessions run the same servers and hooks; a helper Run runs with them too.
    await writeFile(join(profile, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { docs: { command: 'docs' } } }));
    await writeFile(join(profile, 'config', 'hooks.json'), JSON.stringify({ PreToolUse: [{ command: 'audit' }] }));
    await expect(isolation.prepare(request)).resolves.toMatchObject({ status: 'admitted' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('projects the native auto-review verdict on a pending tool update as tool metadata', async () => {
  const [{ options }] = await openAll({}) as [Opened];
  const project = options.definition?.sessionUpdates?.project;
  // Captured from agy 1.5.25 in accept-edits: the verdict rides only on the pending update's `_meta`.
  expect(project?.({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'pending',
    _meta: { antigravity: { autoReview: { decision: 'escalated', mode: 'accept-edits', trigger: { type: 'default_fallback' } } } } }))
    .toEqual({ toolMetadata: { autoReview: { decision: 'escalated', mode: 'accept-edits', trigger: 'default_fallback' } } });
  expect(project?.({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'pending',
    _meta: { antigravity: { autoReview: { decision: 'approved', mode: 'accept-edits' } } } }))
    .toEqual({ toolMetadata: { autoReview: { decision: 'approved', mode: 'accept-edits' } } });
  expect(project?.({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'in_progress' })).toBeNull();
});

import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { isHostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues, serializeConnectedServiceMaterializedEnvKeys } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { createDeferred } from '@/testkit/async/deferred';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';

import { resolveBackendEngineAdapterResolution } from './engineRegistry';

const { notify, outbox } = vi.hoisted(() => ({ notify: vi.fn(), outbox: { path: '' } }));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonConnectedServiceRuntimeAuthFailure: notify,
}));
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, {
    activeServerDir: { get: () => outbox.path || actual.configuration.activeServerDir },
  }) };
});

const pluginId = 'happier.agent.antigravity';
const serviceId = 'happier.agent.antigravity/antigravity-account';
const groupId = 'antigravity-pool';
const nativeSession = '01a221eb-92f1-724c-a468-7d220e4cf02d';

// The simulated ACP process owns the credential and the native conversation store.
const vendorScript = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
const cwd = process.cwd();
const home = process.env.GEMINI_HOME;
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== '1') throw Error('Expected file-only auth');
const account = readFileSync(join(home, 'fixture-sign-in'), 'utf8');
const sessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const conversations = join(home, 'antigravity-cli', 'conversations');
const dbPath = join(conversations, sessionId + '.db');
const record = value => appendFileSync(join(cwd, 'wire'), JSON.stringify(value) + '\n');
const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
const update = text => send({ method: 'session/update', params: { sessionId, update: {
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
} } });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') {
    result = { protocolVersion: 1, agentInfo: { name: 'agy', version: '1.5.25' }, authMethods: [],
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } };
  }
  if (method === 'session/new') {
    mkdirSync(conversations, { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)');
    db.close();
    result = { sessionId };
  }
  if (method === 'session/resume' || method === 'session/load') {
    if (!existsSync(dbPath) || params.sessionId !== sessionId) throw Error('Wrong resume identity');
    record({ resume: params.sessionId, account });
  }
  if (method === 'session/prompt') {
    if (params.sessionId !== sessionId) throw Error('Wrong prompt identity');
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n').trim().split('\n').at(-1);
    record({ account, sessionId, text });
    const conversation = new DatabaseSync(dbPath);
    conversation.prepare('INSERT INTO steps (step_type, step_payload) VALUES (?, ?)').run(14, text);
    conversation.close();
    if (text === 'plain 429') {
      update('\n⚠ agent executor error: Error 429, Message: Resource has been exhausted., Status: RESOURCE_EXHAUSTED, Details: []\n');
      result = { stopReason: 'end_turn' };
    } else if (text === 'Verification warning' || text === 'Foreign verification URL') {
      const url = text === 'Verification warning' ? 'https://accounts.google.com/signin/continue?plt=printed' : 'https://accounts.google.com.example.org/signin';
      update('\n⚠ Verification required. Please complete verification in your browser to continue. ' + url + '\n');
      result = { stopReason: 'end_turn' };
    } else if (text === 'Recorded verification') {
      const db = new DatabaseSync(dbPath);
      db.prepare('INSERT INTO steps (step_type, step_payload) VALUES (?, ?)').run(17, JSON.stringify({
        error: { code: 403, status: 'PERMISSION_DENIED', details: [{
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'VALIDATION_REQUIRED',
          metadata: { validation_url: 'https://accounts.google.com/signin/continue?plt=recorded' },
        }] },
      }));
      db.close();
      result = { stopReason: 'refusal' };
    } else if (text === 'Disabled account' || text === 'Invalid credentials' || text === 'Missing prepaid balance') {
      const errors = {
        'Disabled account': 'Your account is blocked due to a Terms of Service violation.',
        'Invalid credentials': 'Sign-in update needed to continue.',
        'Missing prepaid balance': "Your organization's prepaid balance is insufficient. Contact your administrator to add funds.",
      };
      update('\n⚠ ' + errors[text] + '\n');
      result = { stopReason: 'end_turn' };
    } else if (text === 'Exhaust primary') {
      if (account !== 'primary') throw Error('Quota belongs to the primary account');
      const db = new DatabaseSync(dbPath);
      db.prepare('INSERT INTO steps (step_type, step_payload) VALUES (?, ?)').run(17, JSON.stringify({
        error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'QUOTA_EXHAUSTED', metadata: { quotaResetDelay: '4m42.5s' },
        }] },
      }));
      db.close();
      result = { stopReason: 'refusal' };
    } else {
      update(account + ' answered');
      result = { stopReason: 'end_turn' };
    }
  }
  send({ id, result });
}
`;

afterAll(() => pluginReloadController.shutdown());

it.each(['session', 'run'] as const)('uses the backup Antigravity account in the original %s conversation after exhaustion', async scope => {
  await withTempDir('antigravity-pool-', async cwd => {
    const runId = 'antigravity-pool-run';
    const nowMs = () => 1_000;
    const revision = 'csr_abcdefghijklmnopqrstuv';
    let pool: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId, activeProfileId: 'primary', generation: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['primary', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map(),
    };
    const selection = () => ({ kind: 'group', serviceId, groupId, activeProfileId: pool.activeProfileId!,
      generation: pool.generation, fallbackProfileId: 'backup', policy: null, credentialRevision: revision } as const);
    const wire = join(cwd, 'wire');
    await writeFile(wire, '');
    const script = join(cwd, 'antigravity.mjs');
    await writeFile(script, vendorScript);
    const shared = join(cwd, 'shared-conversations');
    await mkdir(shared);
    for (const profileId of ['primary', 'backup']) {
      const home = join(cwd, profileId);
      await mkdir(join(home, 'antigravity-cli'), { recursive: true });
      await symlink(shared, join(home, 'antigravity-cli', 'conversations'), 'junction');
      await writeFile(join(home, 'fixture-sign-in'), profileId);
    }
    const agentCliLaunch = { localAgentId: 'antigravity', spec: { source: 'override', resolvedPath: script,
      command: process.execPath, args: [script], providerExitOwnership: 'direct' } } as const;
    const environment = () => ({
      PATH: process.env.PATH ?? '', GEMINI_HOME: join(cwd, pool.activeProfileId!), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection()])!,
      [HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]:
        serializeConnectedServiceMaterializedEnvKeys(['GEMINI_HOME', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'])!,
    });
    const commits: string[] = [];
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
      loadState: async () => pool,
      commitSwitch: async ({ toProfileId }) => {
        commits.push(toProfileId);
        return (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 });
      },
      applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
    });
    const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [pluginId] } });
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    outbox.path = cwd;
    let dispose: (() => Promise<void>) | undefined;
    try {
      const runtimeRegistry = { ...fixture.registry,
        createAgentInvocationServices: (input: Parameters<typeof fixture.registry.createAgentInvocationServices>[0]) =>
          fixture.registry.createAgentInvocationServices({ ...input, agentCliLaunch, prepareAgentNativeLaunch: async () => undefined }),
      };
      const resolved = await resolveBackendEngineAdapterResolution('antigravity', { runtimeRegistry });
      if (!resolved) throw new Error('Missing bundled Antigravity runtime');
      const engine = resolved.engineAdapter.runtimeCore;
      if (scope === 'run') {
        const initialSelection = selection();
        const registry = new ConnectedServiceRuntimeRegistry();
        const target = registry.registerRunTarget({
          runKey: runId, pid: process.pid, agentId: 'antigravity',
          connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([initialSelection]),
        });
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
          nowMs, store: { read: () => null, write() {} },
          resume: async () => { throw new Error('Confirmed usage exhaustion should rotate'); },
        });
        const run = engine.createExecutionRunBackend({
          cwd, runId, scope: 'detached', backendId: 'antigravity', permissionMode: 'default',
          start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' },
          isolation: { env: environment() },
          async prepareRuntimeFailureRecovery({ diagnostic, interruptedOriginId, signal }) {
            const classification = await classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic });
            if (!classification) return { status: 'failed' };
            const recovery = await recoverConnectedServiceRuntimeFailure({
              scope: { kind: 'run', runId }, selection: initialSelection, classification,
              switchCoordinator: coordinator, temporaryThrottleScheduler: scheduler,
              signal, nowMs, isCurrent: () => !signal.aborted,
              continuation: { interruptedOriginId, recoveryKind: classification.kind,
                resumePromptMode: 'standard', customResumePrompt: null },
            });
            return recovery.status === 'continue' && recovery.rematerialize
              ? { status: 'continue', input: recovery.input, prepareResume: async () => ({ values: environment(), unset: [] }) }
              : { status: 'failed' };
          },
        });
        const messages: AgentMessage[] = [];
        const unsubscribe = run.subscribeMessages(message => messages.push(message));
        dispose = async () => { unsubscribe(); scheduler.dispose(); await run.dispose(); };
        await expect(run.provisionRuntime({ initialPrompt: 'Exhaust primary' })).resolves.toEqual({ runtimeId: runId });
        if (!run.waitForTurnCompletion) throw new Error('Missing Antigravity Run completion');
        await run.waitForTurnCompletion();
        expect(messages.flatMap(message => message.type === 'model-output' && message.textDelta ? [message.textDelta] : []).join(''))
          .toBe('backup answered');
        expect(messages.filter(message => message.type === 'status' && (message.status === 'stopped' || message.status === 'error')))
          .toEqual([{ type: 'status', status: 'stopped' }]);
      } else {
        const sessionId = 'antigravity-pool-session';
        const tracked = { trackingKey: legacyPidSessionTrackingKey(114), pid: 114, startedBy: 'daemon' as const, happySessionId: sessionId };
        const selectionAtOpen = selection();
        notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
          result: await handleConnectedServiceRuntimeAuthFailureForSession({
            getChildren: () => [tracked], sessionId: id, nowMs, switchCoordinator: coordinator, classification,
            resolveRegisteredRuntimeAuthFailureSource: async () => ({
              serviceId, groupId, profileId: selectionAtOpen.activeProfileId, generation: selectionAtOpen.generation,
              credentialRevision: revision,
            }),
          }),
        }));
        async function open(resume?: string) {
          const base = createLifecycleParams({ sessionId, policyAgentId: 'antigravity', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
          base.session.getProjectKey = () => null;
          const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
          transcript.mockImplementation(async () => ({ persisted: true, delivered: true, committedSequence: transcript.mock.calls.length }));
          const metadata = { ...createMetadata(), path: cwd, happyHomeDir: cwd };
          const ready = createDeferred<() => void>();
          const launch = environment();
          const running = runInHostedSessionScope({ environment: launch }, async () => {
            const plan = await engine.createSessionRuntime({ credentials: base.opts.credentials,
              directory: cwd, environmentVariables: launch, agentCliLaunch, ...(resume ? { resume } : {}) });
            if (!isHostSessionRuntimePlan(plan) || !plan.config.createSessionRuntime) throw new Error('Missing Antigravity Session plan');
            const permissionHandler = new ProviderEnforcedPermissionHandler(base.session, { logPrefix: '[Antigravity pool]' });
            const { operations: runtime, nativeRuntime } = await plan.config.createSessionRuntime({
              directory: cwd, metadata, session: base.session, transcriptSession: base.session,
              machineId: base.machineId, agentTargetKey: 'agent:happier.agent.antigravity/antigravity', messageBuffer: base.messageBuffer,
              currentSessionPresentation: createCurrentSessionPresentationHost({
                session: base.session, signal: new AbortController().signal,
              }).bindCurrentSession,
              mcpServers: {}, getPermissionMode: () => 'default', permissionHandler,
              memoryRecallGuidanceEnabled: false, strictNativeResumeIdentity: resume !== undefined,
              runnerProcessIdentity: null, startupModelSelection: null,
              runWithTerminalModelSelection: async effect => ({ status: 'completed', value: await effect(null,
                async localEffect => ({ status: 'completed', value: await localEffect() })) }),
            });
            try {
              if (!nativeRuntime) throw new Error('Missing Antigravity native Session hooks');
              await runSessionLoopLifecycle({
                ...base, runtime, hookRuntime: nativeRuntime, permissionHandler, runtimeDirectory: cwd, runtimeMetadata: metadata,
                ...(resume ? { initialResumeId: resume } : {}),
                deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
                  const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
                  ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
                  return handlers;
                } },
              });
            } finally { await runtime.resetOrDisposeRuntime(); }
          });
          void running.catch(error => ready.reject(error));
          const stop = await ready.promise;
          return {
            transcript,
            mutations: vi.mocked(base.session.enqueueSessionTurnMutation!),
            send: (text: string, userMessageSeq: number) => base.permissionModeState.messageQueue.push({
              text, localId: `antigravity-input-${userMessageSeq}`, userMessageSeq,
            }, { permissionMode: 'default' }),
            async close() { stop(); await running; },
          };
        }
        const primary = await open();
        dispose = primary.close;
        primary.send('plain 429', 1);
        await expect.poll(() => primary.mutations.mock.calls.filter(([mutation]) => mutation.action === 'fail').length).toBe(1);
        expect(commits).toEqual([]);
        // The computer decides whether a pool pays for the model; without one it leaves this failure alone.
        expect(notify.mock.calls.map(([report]) => report)).toEqual([{ sessionId: expect.any(String), reportId: expect.any(String),
          modelSourceFailure: { runtimeIssueFingerprint: expect.any(String) } }]);
        const refusals = [
          ['Verification warning', 'authentication_required', 'validation_failed', 'https://accounts.google.com/signin/continue?plt=printed'],
          ['Recorded verification', 'authentication_required', 'validation_failed', 'https://accounts.google.com/signin/continue?plt=recorded'],
          ['Foreign verification URL', 'authentication_required', 'validation_failed', undefined],
          ['Disabled account', 'authentication_required', 'disabled', undefined],
          ['Invalid credentials', 'authentication_required', 'auth_invalid', undefined],
          ['Missing prepaid balance', 'plan', 'plan_invalid', undefined],
        ] as const;
        for (const [index, [prompt, reason, category, url]] of refusals.entries()) {
          primary.send(prompt, index + 2);
          const failures = () => primary.mutations.mock.calls.flatMap(([mutation]) => mutation.action === 'fail' ? [mutation.issue] : []);
          await expect.poll(() => failures().length).toBe(index + 2);
          expect(failures().at(-1)).toMatchObject({ failureCause: { failureReason: reason }, usageLimit: { limitCategory: category } });
          expect(failures().at(-1)?.usageLimit?.action).toEqual(url ? { kind: 'open_url', labelKey: 'verify_account', url } : undefined);
        }
        primary.send('Exhaust primary', refusals.length + 2);
        await expect.poll(() => commits).toEqual(['backup']);
        await primary.close();
        dispose = undefined;
        const backup = await open(nativeSession);
        dispose = backup.close;
        backup.send('Next message', 3);
        await expect.poll(() => backup.transcript.mock.calls.some(([, row]) =>
          row.type === 'message' && row.message === 'backup answered')).toBe(true);
      }
      const records = (await readFile(wire, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(row => !(row.resume && row.account === 'primary'));
      expect(records).toEqual([
        ...(scope === 'session' ? ['plain 429', 'Verification warning', 'Recorded verification', 'Foreign verification URL',
          'Disabled account', 'Invalid credentials', 'Missing prepaid balance'].map(text => ({ account: 'primary', sessionId: nativeSession, text })) : []),
        { account: 'primary', sessionId: nativeSession, text: 'Exhaust primary' },
        { resume: nativeSession, account: 'backup' },
        { account: 'backup', sessionId: nativeSession, text: scope === 'session' ? 'Next message' : 'Continue where you left off' },
      ]);
      expect(commits).toEqual(['backup']);
    } finally {
      await dispose?.();
      notify.mockReset();
      outbox.path = '';
      restoreHttp();
      await fixture.dispose();
    }
  });
});

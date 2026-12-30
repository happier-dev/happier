import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { afterEach, expect, it, vi } from 'vitest';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture, createNativeSessionClientTestPort,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { writeSessionMarker } from '@/daemon/sessionRegistry';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { authorizeResolvedAgentNativeExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createSessionStartupProjectSpawn } from '@/session/actions/lifecycle/sessionStartupProjectOperation';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private HTTP listener is the transport boundary. The daemon's dispatcher and Project owner stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

it.each([
  { agent: 'starts its process while it opens', process: 'while opening', answer: 'skip' },
  { agent: 'starts its process beside opening, without waiting for it', process: 'beside opening', answer: 'skip' },
  { agent: 'starts its process with the first message', process: 'first message', answer: 'skip' },
  { agent: 'starts its process with the first message', process: 'first message', answer: 'run' },
  { agent: 'starts its process with the first message, in a Session a person opens again,', process: 'first message', answer: 'run', reopens: true },
] as const)('asks the person who waits for a Session about setup before an Agent that $agent counts as opened ($answer)', async ({ process: starts, answer, ...session }) => {
  await openSession({ starts, answer, reopens: 'reopens' in session });
}, 120_000);

it.each(['beside opening', 'first message'] as const)('runs steps the person agreed to earlier in a new folder, without asking, when the Agent starts its process %s', async starts => {
  await openSession({ starts, answer: 'agreed earlier', reopens: false });
}, 120_000);

it.each(['while opening', 'first message'] as const)('opens a Session that starts again by itself without its setup steps, and says so, when the Agent starts its process %s', async starts => {
  await openSession({ starts, answer: 'nobody', reopens: true });
}, 120_000);

it.each(['due Workflow', 'due Automation', 'Run Now'] as const)('opens a Session with the right Project setup behavior for %s', async launch => {
  await openSession({ starts: 'while opening', answer: launch === 'Run Now' ? 'run' : 'nobody', reopens: false, launch });
}, 120_000);

it('runs the steps the person agreed to earlier when a due Workflow opens a Session in a new folder', async () => {
  await openSession({ starts: 'while opening', answer: 'agreed earlier', reopens: false, launch: 'due Workflow' });
}, 120_000);

it('ends the start of a due Workflow when its agreed steps change the setup and nobody can answer', async () => {
  await openSession({ starts: 'while opening', answer: 'agreed earlier', reopens: false, launch: 'due Workflow', change: 'ask again' });
}, 120_000);

it.each(['ask again', 'saved choice'] as const)('continues a held Session start when the setup recipe changes during its first step (%s)', async change => {
  await openSession({ starts: 'while opening', answer: 'run', reopens: false, change });
}, 120_000);

it('explains a late setup change and reviews the current steps when a message reopens the stopped Session', async () => {
  await openSession({ starts: 'while opening', answer: 'run', reopens: false, lateChange: true });
}, 120_000);

async function openSession({ starts, answer, reopens, change, lateChange, launch }: Readonly<{ starts: 'while opening' | 'beside opening' | 'first message';
  answer: 'skip' | 'run' | 'agreed earlier' | 'nobody'; reopens: boolean; change?: 'ask again' | 'saved choice'; lateChange?: true;
  launch?: 'due Workflow' | 'due Automation' | 'Run Now' }>): Promise<void> {
  let changeDuringEnvironmentProduction: (() => Promise<void>) | undefined;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, undefined, undefined, {
    externalActionAccountId: 'requester', ordinaryAccountSession: true,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_native_owner', machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    ...(lateChange ? { beforeEnvironmentProduction: async () => {
      const changeManifest = changeDuringEnvironmentProduction;
      changeDuringEnvironmentProduction = undefined;
      await changeManifest?.();
    } } : {}),
  });
  const { tracked, runner, retainedAgent, sessionId, cwd, signal } = h;
  const authorityPath = join(h.f.directory, 'open-authority.json');
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
    startedBy: 'daemon', processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });
  const setupRan = join(cwd, 'setup-ran.txt');
  if (launch || answer === 'nobody') {
    await h.requireSetup('printf previous > previous-setup.txt');
    await h.agreeToProject();
    // Editing the Project leaves the former review in place.
    const manifest = join(cwd, '.happier/project.json');
    await writeFile(manifest, JSON.stringify({ version: 1,
      toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' },
      workspace: { setup: [{ kind: 'command', command: 'printf ran > setup-ran.txt' }] } }));
  } else {
    await h.requireSetup('printf ran > setup-ran.txt');
  }
  const firstStep = join(cwd, 'first-step.txt');
  const releaseStep = join(cwd, 'release-step.txt');
  const oldSecondStep = join(cwd, 'old-second-step.txt');
  if (lateChange) {
    await writeFile(join(cwd, '.happier/project.json'), JSON.stringify({ version: 1,
      toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' } }));
    await h.agreeToProject();
    changeDuringEnvironmentProduction = () => h.requireSetup('printf ran > setup-ran.txt');
  }
  if (change) {
    await writeFile(join(cwd, '.happier/project.json'), JSON.stringify({ version: 1,
      workspace: { setup: [
        { kind: 'command', command: 'touch first-step.txt; until test -f release-step.txt; do sleep 0.1; done' },
        { kind: 'command', command: 'touch old-second-step.txt' },
      ] } }));
  }
  if (answer === 'agreed earlier') await h.agreeToProject();
  const runs = answer === 'run' || answer === 'agreed earlier';
  const openedWhenAsked: boolean[] = [];
  const reviewedDigests: string[] = [];
  if (reopens) tracked.reopensSession = true;
  const operation = (actionRequestId: string): NonNullable<typeof tracked.projectSetupOperation> => ({ signal, actionRequestId,
    operationProgress: { update: () => {} }, operationOwnerUpdate: { update: () => {} },
    operationReview: { waitForResume: async (question, producer) => {
      openedWhenAsked.push(tracked.agentRuntimeDaemonServiceSessionOpenAttestation !== undefined);
      if (change || lateChange) {
        expect(existsSync(setupRan)).toBe(false);
        if (reviewedDigests.length > 0) {
          expect(question.reviewedEffectDigest).not.toBe(reviewedDigests[0]);
          expect(existsSync(oldSecondStep)).toBe(true);
        }
        if (reviewedDigests.length > 0 || lateChange) {
          expect(JSON.stringify(question.reviewedEffect)).toContain('printf ran > setup-ran.txt');
        }
        reviewedDigests.push(question.reviewedEffectDigest);
      }
      // The person presses Skip, or lets the steps run this time.
      await producer?.review({ reviewedEffectDigest: question.reviewedEffectDigest, skipForInvocation: !runs });
    } } });
  if (!launch && answer !== 'nobody') tracked.projectSetupOperation = operation('start');

  const launches: Promise<void>[] = [];
  const attested = Promise.withResolvers<void>();
  const runtime: AgentRuntime = { sessions: { async open(_request, context) {
    const launch = () => {
      const launched = authorizeResolvedAgentNativeExecLaunchForHost(context.services.exec,
        { command: process.execPath, args: [], cwd, env: {} }, signal, context.session.services.nativeLaunch)
        .then(authorized => authorized.release());
      launches.push(launched);
      return launched;
    };
    if (starts === 'while opening') await launch();
    // Claude's process is ready to start only when the open is already over.
    if (starts === 'beside opening') void attested.promise.then(launch).catch(() => undefined);
    return {
      send: async () => {
        if (starts === 'first message') await launch();
        return { status: 'admitted' };
      },
      watch: () => ({ dispose() {} }), dispose: async () => {},
    };
  } } };
  const contributions = createExternalContributionFixtures('agent');
  const plan = await createNativeAgentRuntimeSessionPlanFixture({
    runtime, generationSignal: signal, ...contributions, lease: createLease('agent'), createSessionHostServiceOwners,
    sessionInput: buildPluginSessionBindingInput({ credentials: { token: 'fixture-token', encryption: null }, directory: cwd, startedBy: 'daemon',
      backendTarget: { kind: 'backend', backendId: 'agent' } }),
    createInvocationServices: async () => await prepareRunnerDaemonPluginServices({ invocationId: randomUUID(), signal,
      local: createUnavailablePluginServices(), dispatch: async operation => {
        const response = await h.dispatch(operation);
        if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing daemon service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } }),
    attestSessionOpen: async ({ phase, request, providerSessionId, failure }) => {
      expect(await h.dispatch({ kind: 'session.open.attest', requestId: randomUUID(), phase, request, providerSessionId,
        ...(failure ? { failure } : {}) })).toMatchObject({ ok: true });
      if (phase === 'commit') attested.resolve();
    },
  });
  const createRuntime = plan.config.createSessionRuntime;
  if (!createRuntime) throw new Error('Expected the native runtime factory');
  const session = createNativeSessionClientTestPort(sessionId);
  const written = vi.fn(async () => ({ persisted: true }) as never);
  session.enqueueSessionEventCommitted = written;
  const open = () => createRuntime({
    directory: cwd, metadata: {}, machineId: 'machine', session,
    transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
    getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
  } as never);
  const opening = launch ? (async () => {
    const cause = AutomationRunCauseSchema.parse(launch === 'Run Now' ? { kind: 'manual', invokedAt: 3000 } : {
      kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
      occurrenceKey: 'A'.repeat(43), occurredAt: 3000, evidence: { scheduledFor: 3000 },
    });
    const actionCaller = launch === 'due Automation'
      ? { kind: 'automationRun' as const, automationId: 'automation', runId: 'run', cause }
      : buildWorkflowActionContext({ runId: 'run', automationId: 'automation', automationCause: cause,
        sessionStartup: true, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }).actionCaller;
    let opened: Awaited<ReturnType<typeof open>> | undefined;
    const spawn = createSessionStartupProjectSpawn({
      context: { signal, localActionContext: { ...operation('start'), actionCaller,
        operationAcceptance: { operationId: 'start', actionId: 'session.spawn_new', accept: () => {} } } },
      spawnSession: async options => {
        tracked.projectSetupOperation = options.projectSetupOperation;
        opened = await open();
        return { type: 'success', sessionId };
      },
      stopSession: async () => true,
      awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({
        ...input, getTrackedSessions: () => [tracked], subscribeChanges: () => () => {},
      }),
    });
    expect(await spawn({ directory: cwd })).toMatchObject({ type: 'success', sessionId });
    if (!opened) throw new Error('Expected the Agent to open');
    return opened;
  })() : open();
  if (change) {
    try {
      await Promise.race([
        vi.waitFor(() => expect(existsSync(firstStep)).toBe(true), { timeout: 15_000 }),
        opening,
      ]);
      await h.requireSetup('printf ran > setup-ran.txt');
      if (change === 'saved choice') await h.agreeToProject();
    } finally {
      await writeFile(releaseStep, '');
    }
    if (launch) {
      await expect(opening).rejects.toThrow('project_setup');
      expect(openedWhenAsked).toEqual([]);
      expect(existsSync(setupRan)).toBe(false);
      return;
    }
  }
  if (lateChange) {
    await expect(opening).rejects.toThrow('project_setup_effect_changed');
    const failure = tracked.agentRuntimeDaemonServiceSessionOpenAttestation?.failure;
    expect(failure?.failureCause?.code).toBe('project_setup_effect_changed');
    expect(failure?.code).toBe('project_setup_effect_changed');
    expect(readSessionStartupFailurePreview(failure?.code)).toMatch(/setup changed.*message.*review/i);
    expect(openedWhenAsked).toEqual([]);
    expect(existsSync(setupRan)).toBe(false);
    await Promise.allSettled(launches.splice(0));
    // The person's next message starts a new runner for this Session with an operation that can ask them.
    tracked.reopensSession = true;
    delete tracked.agentRuntimeDaemonServiceSessionOpenAttestation;
    tracked.projectSetupOperation = operation('message');
  }
  const opened = await (lateChange ? open() : opening);
  // Opened now, and the start is over. The question came while it was still waiting.
  const asked = answer === 'nobody' || answer === 'agreed earlier' ? [] : change === 'ask again' ? [false, false] : [false];
  expect(tracked.agentRuntimeDaemonServiceSessionOpenAttestation).toBeDefined();
  expect(openedWhenAsked).toEqual(asked);
  await opened.operations.sendTurnPrompt('first', { localId: 'first', turnId: 'first' });
  await Promise.all(launches);
  expect(launches).toHaveLength(1);
  expect(openedWhenAsked).toEqual(asked);
  if (change) expect(existsSync(oldSecondStep)).toBe(true);
  // Skip leaves out the steps, not the Project's own tools. Without any answer both stay out.
  expect(existsSync(setupRan)).toBe(runs);
  expect(existsSync(join(cwd, 'previous-setup.txt'))).toBe(false);
  expect(h.nativeEffects() > 0).toBe(answer !== 'nobody');
  // Only when nobody could be asked does the Session say that its steps were left out.
  expect(written.mock.calls).toEqual(answer === 'nobody'
    ? [[expect.objectContaining({ type: 'message', message: expect.stringContaining('setup steps') }), undefined, { awaitDelivery: false }]] : []);
}

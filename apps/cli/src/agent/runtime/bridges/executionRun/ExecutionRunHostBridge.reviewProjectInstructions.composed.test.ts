import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import {
  createFiniteExecutionRunHostRuntime,
  type AgentExecutionRunConversationEventV1,
  type AgentRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';

import { readRetainedExecutionRunRecord, readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import { projectRpcRequesterWorkAttribution } from '@/daemon/lifecycle/requesterWorkAttribution';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { writeCredentialsTokenOnly, writeStoredCredentialsForServerId } from '@/persistence';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import { installReviewInstructionsProjectHomeFixture } from '@/workspaces/reviewInstructionsProjectHomeFixture.testkit';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { PluginDaemonModuleNamespace } from '@/plugins/runtime/types';
import { ExecutionRunHostBridge, type RetainedRunWaitRecovery } from './ExecutionRunHostBridge';
import { resolveExecutionRunRuntimeBackendTarget } from './backendTargets';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

// The daemon control route is a separate process. Its reply represents an isolated home.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: (async input => {
    const connectedServicesBindings = ConnectedServiceBindingsV2Schema.parse(input.connectedServices);
    return { ok: true, result: {
      activationId: '00000000-0000-4000-8000-000000000001', env: {}, connectedServicesBindings,
      registration: { v: 1, runKey: input.runId, agentId: input.agentId, materializationKey: input.runId,
        connectedServicesBindings, connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null },
    } };
  }) satisfies typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization'],
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

const reviewProjectInstructionsJourneys = [
  { continuity: 'fresh', outcome: 'a fresh New round' },
  { continuity: 'retained', outcome: 'a retained New round with structured output repair' },
  { continuity: 'restart', outcome: 'a restarted Run after a usage limit before input acceptance' },
] as const;

it.each(reviewProjectInstructionsJourneys)('opens local Project Review instructions at first start and $outcome', async ({ continuity }) => {
  const retained = continuity !== 'fresh';
  const restarting = continuity === 'restart';
  const ownerAccountId = 'installed-account';
  const homeServerIdentityId = 'srv_review_prompt';
  const machineId = 'machine';
  const serverId = homeServerIdentityId;
  const { rootPath: projectDirectory } = createLocalScmRepositoryFixture({
    executable: 'git', repoMode: '.git', prefix: 'happier-review-project-p-',
  });
  onTestFinished(() => rm(projectDirectory, { recursive: true, force: true }));
  const otherProjectDirectory = await realpath(await mkdtemp(join(tmpdir(), 'happier-review-project-q-')), 'utf8');
  onTestFinished(() => rm(otherProjectDirectory, { recursive: true, force: true }));
  const project = installReviewInstructionsProjectHomeFixture({ serverId, machineId, accountId: ownerAccountId,
    projectDirectory, otherProjectDirectory, entryId: 'review-instructions' });
  onTestFinished(project.restore);
  const getProject = vi.mocked(axios.get).getMockImplementation()!;
  const postProject = vi.mocked(axios.post).getMockImplementation()!;
  const f = await createProjectSessionRuntimeFixture({
    serverId, serverUrl: `https://${randomUUID()}.home.test`, homeServerIdentityId, accountId: ownerAccountId,
    credentials: project.credentials,
    readAdditionalHttpResponse: async (url, request) => {
      if (!new URL(url).pathname.startsWith('/v1/artifacts')) return undefined;
      const response = await getProject(url, request);
      if (typeof response !== 'object' || response === null || !('status' in response)
        || typeof response.status !== 'number' || !('data' in response)) {
        throw new Error('Invalid Project artifact fixture response');
      }
      return { status: response.status, data: response.data };
    },
  });
  const { directory } = f;
  const { credentials, savedSecretOperationContext } = f.bootstrap;
  const machineAdmission = {
    actorAccountId: ownerAccountId, custodianAccountId: ownerAccountId, machineId,
    installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain',
  } as const;
  const requesterWorkAttributionV1 = projectRpcRequesterWorkAttribution({ machineAdmission }, serverId);
  if (!requesterWorkAttributionV1) throw new Error('Missing fixture requester attribution');
  await writeCredentialsTokenOnly(credentials);
  await writeStoredCredentialsForServerId(serverId, credentials);
  vi.mocked(axios.post).mockImplementation(async (url, body, request) => {
    const availability = absentAccountPluginAvailabilityHttpResponse(String(url), body);
    return availability ?? await postProject(url, body, request);
  });
  const reviewInstructions = 'Check that previous migrations still load.';
  const revisedReviewInstructions = 'Verify migration rollback after updating the database.';
  const focus = 'Review this guidance for clarity.';
  expect(await project.save(reviewInstructions)).toMatchObject({ ok: true });
  const opened: { accountId?: string; text: string }[] = [];
  const open: NonNullable<AgentRuntime['executionRuns']>['open'] = (request, context) => {
    if (request.kind !== 'create') throw new Error('Expected a new Review');
    opened.push({ accountId: context.requesterAccount?.accountId, text: request.input.text });
    return createFiniteExecutionRunHostRuntime({
      request, signal: context.signal,
      unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
      mapFailure: error => ({ code: 'fixture_failure', severity: 'error', message: String(error) }),
      async execute({ emit }) {
        emit({ kind: 'output-delta', channel: 'assistant', text: '{"summary":"Reviewed","findings":[]}' });
        return { status: 'complete' };
      },
    });
  };
  const conversationOpens: ('create' | 'resume' | 'fork')[] = [];
  const providerSessionId = 'retained-reviewer';
  const malformedReviewAnswer = 'The migration rollback still needs a finding in JSON.';
  const limitResetAtMs = Date.now() + 60 * 60 * 1_000;
  const firstSend = Promise.withResolvers<() => void>();
  const openConversation = createFixtureConversationOpener((request, context) => {
    conversationOpens.push(request.kind);
    if (request.kind === 'resume') expect(request.checkpointId).toBe(providerSessionId);
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    return {
      watch(next) {
        listener = next;
        listener({ kind: 'provider-session-id', providerSessionId, emittedAtMs: 1 });
        return { dispose() { listener = undefined; } };
      },
      async send(input) {
        opened.push({ accountId: context.requesterAccount?.accountId, text: input.input.text });
        const turn = opened.length;
        if (restarting && turn === 1) {
          firstSend.resolve(() => listener?.({
            kind: 'runtime-ended', cause: 'processExited', retryable: true, diagnostic: {
              code: 'usage_limit', severity: 'error', details: {
                v: 1, source: 'usage_limit',
                usageLimit: { v: 1, resetAtMs: limitResetAtMs, retryAfterMs: null, quotaScope: 'account',
                  recoverability: 'wait', limitCategory: 'usage_limit' },
                runtimeAuthClassification: {
                  kind: 'usage_limit', serviceId: 'happier.agent.claude/claude-subscription',
                  profileId: null, groupId: null, resetsAtMs: limitResetAtMs, retryAfterMs: null,
                  limitCategory: 'usage_limit', quotaScope: 'account',
                  planType: null, rateLimits: null, source: 'structured_provider_error',
                },
              },
            },
          }));
          return { status: 'admitted' };
        }
        const summary = turn === 3 ? 'Reviewed after repair' : 'Reviewed';
        const text = !restarting && turn === 2 ? malformedReviewAnswer : JSON.stringify({ summary, findings: [] });
        listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery, emittedAtMs: 1 });
        listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
        queueMicrotask(() => {
          listener?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text });
          listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
        });
        return { status: 'admitted' };
      },
      async cancel(input) { return { status: 'requested', turnId: input.turnId }; },
      dispose() {},
    };
  });
  const createResumableRuntime = (): AgentRuntime => ({ sessions: { open: openConversation } });
  const plugin = definePlugin({ id: 'test.review-requester', version: '0.0.0', displayName: 'Review requester',
    entrypoints: { daemon: './daemon.mjs' }, agents: { reviewer: retained ? {
      declaration: { title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true,
          workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: createResumableRuntime,
      sessionRunnerFactory: { module: './agent-runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    } : {
      declaration: { title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } } },
      factory: () => ({ executionRuns: { open } }),
    } } });
  let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let bridge: ExecutionRunHostBridge | undefined;
  let lostBridge: ExecutionRunHostBridge | undefined;
  try {
    fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, controller: pluginReloadController,
      runtimeOptions: { agentIsolation: {
        requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: homeServerIdentityId,
          hostAccountAgent: { accountId: ownerAccountId, custodianAccountId: ownerAccountId,
            machineId, installationId: f.installation.installationId } }),
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      } },
      plugins: [{
        manifest: plugin.manifest,
        ...(retained ? {
          files: {
            'agent-runtime.mjs': 'let factory; export function configure(next) { factory = next; } export function createRuntime(context) { return factory(context); }',
            'daemon.mjs': `import * as leaf from './agent-runtime.mjs';
              export function activate(api) { api.agents.register('reviewer', leaf.createRuntime, {
                sessionRunnerFactory: { module: './agent-runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }
              export function configureProviderFixture(factory) { leaf.configure(factory); return { activate }; }`,
          },
          instantiateCommittedModule(module) {
            if (typeof module.configureProviderFixture !== 'function') throw new Error('Missing fixture provider leaf');
            const configured: unknown = module.configureProviderFixture(createResumableRuntime);
            if (!configured || typeof configured !== 'object' || !('activate' in configured)) throw new Error('Missing fixture activation');
            return configured as PluginDaemonModuleNamespace;
          },
        } : {
          files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: plugin.activate }),
        }),
      }],
    });
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const scmRegistry = createTestGitScmBackendRegistry();
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({
      resolveReviewScmScope: request => resolveReviewScmScope({ ...request, registry: scmRegistry }),
    });
    const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
    if (!role) throw new Error('Missing fixture Reviewer role');
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const { reviewRound } = await reviewRecords.start({ reviewId: 'project-review', title: 'Review Project',
      subjectKind: 'repository', sourceKind: 'direct', reviewerIds: ['first'], startedAt: 1 });
    const createBridge = () => new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: projectDirectory, happyHomeDir: directory, runtimeAccountId: ownerAccountId, machineId,
      resolveAccountSettingsSnapshot: Object.assign(async () => null, {
        readOperationContext: () => savedSecretOperationContext,
      }),
      reviewComments: createReviewRunCommentService({ cwd: projectDirectory,
        scope: { workspace: { machineId, path: projectDirectory } }, reviewRecords,
        execute: async actionId => {
          if (actionId === 'reviews.comments.list') return { items: [] };
          throw new Error('Review comment service is outside this fixture');
        },
      }),
      sendAcp: async () => {}, resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }),
    });
    bridge = createBridge();
    const runnerAgentTarget = { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'reviewer' } } as const;
    const backendTarget = resolveExecutionRunRuntimeBackendTarget(runnerAgentTarget);
    if (!backendTarget) throw new Error('Missing fixture Reviewer backend target');
    const begin = (admittedAccountId: string | null, cwd: string, kept = false) => bridge!.start({
        sessionId: null, cwd, intent: 'review', admittedAccountId, instructions: focus,
        ...(restarting ? { accountSettings: accountSettingsParse({ usageLimitRecoverySettingsV1: { mode: 'auto_wait' } }) } : {}),
        ...(admittedAccountId === ownerAccountId ? { promptCredentials: credentials, requesterWorkAttributionV1 } : {}),
        ...(kept ? { intentInput: { instructions: focus, scope: 'repository',
          reviewers: [{ kind: 'engine', engineId: 'codex' }], reviewRound, reviewReviewerId: 'first',
          reviewRoundSettlement: 'execution' } } : {}),
        backendTarget, runnerAgentTarget,
        permissionMode: 'read_only', retentionPolicy: retained ? 'resumable' : 'ephemeral', runClass: 'bounded',
        ioMode: retained ? 'streaming' : 'request_response',
        roleId: role.roleId, resolvedRole: role,
      });
    const start = async (admittedAccountId: string | null, cwd: string, kept = false) => {
      const started = await begin(admittedAccountId, cwd, kept);
      await bridge!.waitForTerminal(started.runId);
      expect(bridge!.getStructuredMeta(started.runId), JSON.stringify(bridge!.getPublic(started.runId))).toMatchObject({
        kind: 'review_findings.v2', payload: { summary: 'Reviewed', findings: [] },
      });
      return started;
    };
    const expectProjectInstructions = (text: string, instructions: string) => {
      expect(text).toContain(focus);
      expect(text).toContain(instructions);
      expect(text.split(instructions)).toHaveLength(2);
      expect(text.indexOf(instructions)).toBeLessThan(text.indexOf(focus));
      expect(text).not.toContain('Ordinary Context with a matching title.');
    };

    const readIndex = project.reads.length;
    if (restarting) {
      const { runId } = await begin(ownerAccountId, projectDirectory, true);
      const firstBridge = bridge;
      const terminal = firstBridge.waitForTerminal(runId).then(() => {
        throw new Error(`The Review ended before storing its wait: ${JSON.stringify(firstBridge.getPublic(runId))}`);
      });
      const refuseUnacceptedInput = await Promise.race([firstSend.promise, terminal]);
      expectProjectInstructions(opened[0]!.text, reviewInstructions);

      const observation = new AbortController();
      const readStoredWait = async () => {
        for (;;) {
          observation.signal.throwIfAborted();
          // Subscribe before reading so a checkpoint published during the file read still wakes this observer.
          const changed = firstBridge.waitForRunStateChange(runId, observation.signal).catch(() => {});
          const recordsOnDisk = await readRetainedExecutionRunRecords();
          const record = recordsOnDisk.find(({ state }) => state.runId === runId);
          if (record?.state.interruptedInput) return record;
          await changed;
        }
      };
      const storedWait = readStoredWait();
      refuseUnacceptedInput();
      const stored = await Promise.race([storedWait, terminal]).finally(() => observation.abort());
      expect(stored?.state.interruptedInput).toMatchObject({ reachedAgent: false });
      expect.soft(JSON.stringify(stored).includes(reviewInstructions), 'Private Project text written to retained Run').toBe(false);
      expect(stored?.state.interruptedInput?.text).toContain(focus);
      expect(stored?.requesterWorkAttributionV1).toEqual(requesterWorkAttributionV1);

      // Declare the original process lost, as in the retained quota journey. Its shutdown handlers did not run.
      lostBridge = firstBridge;
      expect(await project.save(revisedReviewInstructions)).toMatchObject({ ok: true });
      const restartReadIndex = project.reads.length;
      bridge = createBridge();
      const wake: RetainedRunWaitRecovery = {
        // The daemon supplies its wake after the quota reset. The Run restores its input from disk.
        async wait() { return { status: 'resumed', input: 'Continue an already accepted turn.' }; },
        async cancel() {},
      };
      await bridge.restoreRetainedRunWaits(wake, () => false);
      await bridge.waitForTerminal(runId);
      const restored = bridge.getPublic(runId);
      expect(restored, JSON.stringify({ error: restored?.error, conversationOpens, sends: opened.length }))
        .toMatchObject({ status: 'succeeded' });
      expect(conversationOpens).toEqual(['create', 'create']);
      expect(opened).toHaveLength(2);
      const restarted = opened[1]!.text;
      expectProjectInstructions(restarted, revisedReviewInstructions);
      expect(restarted).not.toContain(reviewInstructions);
      expect(restarted).not.toContain('Continue an already accepted turn.');
      expect(project.reads.slice(restartReadIndex).filter(({ path }) => path === '/v1/artifacts/read')).toHaveLength(1);
      return;
    }
    if (!retained) {
      for (const admittedAccountId of ['guest-account', null] as const) {
        await start(admittedAccountId, projectDirectory);
      }
      expect(opened.map(({ accountId }) => accountId)).toEqual(['guest-account', undefined]);
      for (const { text } of opened) {
        expect(text).toContain(focus);
        expect(text).not.toContain(reviewInstructions);
      }
      expect(project.reads.slice(readIndex)).toEqual([]);
    }

    const firstIndex = opened.length;
    const first = await start(ownerAccountId, projectDirectory, true);
    const firstOpen = opened[firstIndex]!;
    if (!retained) expect(firstOpen.accountId).toBe(ownerAccountId);
    const firstReads = project.reads.slice(readIndex);
    expect(await project.save(revisedReviewInstructions)).toMatchObject({ ok: true });
    const newRoundReadIndex = project.reads.length;
    const actionAutomationPort = createEmptyActionAutomationPort(ownerAccountId);
    onTestFinished(() => actionAutomationPort.dispose());
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge,
      context: { sessionId: null, cwd: projectDirectory, machineId, serverId, runtimeAccountId: ownerAccountId,
        readHomeServerIdentityId: () => homeServerIdentityId },
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      isExecutionRunsEnabled: () => true,
    });
    const callerContext = {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionAutomationPort,
      machineAdmission, requesterWorkAttributionV1, serverId, executionRunTargetMachineId: machineId,
      verifyMachineAdmissionCurrent: f.bootstrap.isCurrent,
      agentStartContext: { initiator: 'user', caller: { kind: 'host' }, baseline: { machineId, directory: projectDirectory },
        ledSubtreeSessionIds: [], workDepthLimit: 0, roles: { [role.roleId]: role }, callerPermissionCeiling: 'read-only' },
    } satisfies NonNullable<Parameters<typeof actions.execute>[2]>;
    const result = await actions.execute(REVIEW_NEW_ROUND_ACTION_ID_V1,
      { runId: first.runId, target: { kind: 'detached' }, ...(retained ? {} : { fresh: true }) }, callerContext);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { reviewRound: { roundOrdinal: 2 } } });
    if (!result.ok) throw new Error(result.error);
    const round = ReviewNativeNewRoundResultV1Schema.parse(result.result);
    await bridge.waitForTerminal(round.runId);
    expect(bridge.getStructuredMeta(round.runId), JSON.stringify(bridge.getPublic(round.runId))).toMatchObject({ kind: 'review_findings.v2' });
    const roundReads = project.reads.slice(newRoundReadIndex);
    const roundOpen = opened[firstIndex + 1]!;
    if (!retained) expect(roundOpen.accountId).toBe(ownerAccountId);
    if (retained) {
      expect(opened).toHaveLength(3);
      expect(conversationOpens.filter(kind => kind === 'create')).toEqual(['create']);
      expect(bridge.getStructuredMeta(round.runId)).toMatchObject({ payload: { summary: 'Reviewed after repair' } });
      const repairPrompt = opened[2]!.text;
      expect(repairPrompt.includes(malformedReviewAnswer)).toBe(true);
      expect(repairPrompt.includes(revisedReviewInstructions)).toBe(false);
      expect(roundReads.filter(({ path }) => path === '/v1/artifacts/read')).toHaveLength(1);

      const retainedRun = await readRetainedExecutionRunRecord(round.runId);
      const retainedInput = ReviewStartInputSchema.parse(retainedRun?.state.intentInput);
      expect(retainedInput).toMatchObject({ instructions: focus, reviewers: [{ kind: 'engine', engineId: 'codex' }] });
      expect(retainedInput.sourceSession).toBeUndefined();
      const savedReview = await reviewRecords.read(round.reviewRound.reviewId);
      expect(savedReview?.rounds).toHaveLength(2);

      const refused = await actions.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, {
        runId: round.runId, target: { kind: 'detached' },
        reviewer: { kind: 'engine', engineId: 'codex', includeSessionTranscript: true },
      }, callerContext);
      expect(refused, JSON.stringify(refused)).toMatchObject({
        ok: false,
        errorCode: 'execution_run_invalid_action_input',
        error: "The reviewer can read the Session's conversation only if the Review was started with it.",
      });
      expect(await reviewRecords.read(round.reviewRound.reviewId)).toEqual(savedReview);
    } else {
      await start(ownerAccountId, otherProjectDirectory);
      expect(opened).toHaveLength(5);
      expect(opened[4]!.text).toContain(focus);
      expect(opened[4]!.text).not.toContain(reviewInstructions);
      expect(opened[4]!.text).not.toContain(revisedReviewInstructions);
      expect(opened[4]!.text).not.toContain('Ordinary Context with a matching title.');
    }
    expectProjectInstructions(roundOpen.text, revisedReviewInstructions);
    expect(roundOpen.text).not.toContain(reviewInstructions);
    expectProjectInstructions(firstOpen.text, reviewInstructions);
    expect(firstReads).toEqual(expect.arrayContaining([expect.objectContaining({ path: '/v1/artifacts/read' })]));
    expect(roundReads).toEqual(expect.arrayContaining([expect.objectContaining({ path: '/v1/artifacts/read' })]));
  } finally {
    await bridge?.dispose();
    await lostBridge?.dispose();
    await fixture?.dispose();
  }
});

import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import { configuration, reloadConfiguration } from '@/configuration';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createRunnerExecutionRunSnapshotResolver } from './runnerExecutionRunSnapshot';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { projectRunnerDaemonPluginServicesFailure } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createRunnerExecutionRunSnapshots } from '@/daemon/agentRuntime/runnerExecutionRunSnapshots';
import { resolveRunnerAgentSessionDescriptorForLease } from '@/daemon/spawn/prepareAgentRuntimeSessionBridge';
import { type AgentRuntimeDaemonServiceResponseV1, AgentRuntimeDaemonServiceRequestV1Schema } from './agentRuntimeDaemonServiceProtocol';
import { resolveExecutionRunIntentProfileFromCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

// OS process inspection is the boundary; authority parsing/currentness and
// the actual Runner service transport remain real.
const processIdentity = vi.hoisted(() => vi.fn());
vi.mock('@/daemon/processIdentity', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/processIdentity')>(),
  readProcessIdentityByPid: processIdentity,
}));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); reloadConfiguration(); });

describe('Runner pinned Execution Run snapshot', () => {
  it('resolves an attached Claude Review when its engine and selected runner are the same Agent', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-daemon-restart' });
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      pluginIds: ['happier.agent.claude', 'happier.agent.codex', 'happier.scm.backend.git'],
    } });
    const createSnapshots = () => createRunnerExecutionRunSnapshots({ controller: runtime.controller });
    let snapshots = createSnapshots();
    const sessionId = 'session-1';
    const backendTarget = { kind: 'backend' as const, backendId: 'claude' };
    const descriptor = await resolveRunnerAgentSessionDescriptorForLease({ target: backendTarget, lease: runtime.lease });
    const retainedAgent = descriptor && runtime.registry.agentRuntimesByAgentId.get(descriptor.agentId)?.sessionRunnerFactoryBinding;
    if (!retainedAgent) throw new Error('Missing admitted Claude Session runner');
    const command = `${process.execPath} ${process.cwd()}/src/index.ts`;
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: `path:${process.cwd()}` };
    processIdentity.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    let reviewCwd = repo.rootPath;
    let beforeSnapshotReply: (() => Promise<unknown>) | undefined;
    let refuseAcquisition = false;
    let dropAcquisitionConnection = false;
    const releases: string[] = [];
    const createDaemon = (revision: string) => {
      const prepared = new Set<string>();
      const fixtures = new Set<string>();
      return createServer(async (request, response) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const parsed = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
          const operation = parsed.operation;
          if (operation.kind === 'execution_run.snapshot.acquire_v1') {
            acquisitions.push(operation);
            if (dropAcquisitionConnection) {
              dropAcquisitionConnection = false;
              response.destroy();
              return;
            }
            if (refuseAcquisition) throw new PluginError({ code: 'target_unavailable', message: 'Agent removed' });
          }
          // The vendor response is simulated at the remote service boundary;
          // the HTTP transport and the daemon's SCM and snapshot custody are real.
          const providerResult = (): AgentRuntimeDaemonServiceResponseV1 | undefined => {
            const id = parsed.context.executionRunSnapshotId;
            if (!id || !fixtures.has(id)) return;
            if (operation.kind === 'execution_run.provider.prepare_v1') {
              prepared.add(id);
              return { ok: true, result: { kind: 'execution_run.provider.prepared', ok: true,
                ordinaryNativeHome: repo.rootPath,
                providerBinding: { connectionId: ProviderConnectionIdSchema.parse('pc_fixture_gateway'),
                  model: { id: 'gateway', name: 'Gateway' },
                  upstream: { protocol: 'anthropic', normalizedUrl: 'https://gateway.example', credential: 'none' },
                  materialization: { v: 1, kind: 'spawnEnv', nativeSignInStandInEnvKeys: ['ANTHROPIC_AUTH_TOKEN'] } },
                backgroundTaskGeneration: true, environmentOverlay: [{ name: 'FIXTURE_PROVIDER', value: revision, source: 'provider' }],
                additionalRedactionValues: [] } };
            }
            if (operation.kind === 'execution_run.native_offered_model.read_v1') {
              return { ok: true, result: { kind: 'execution_run.native_offered_model', model: null } };
            }
            if (!prepared.has(id)) return;
            if (operation.kind === 'execution_run.provider.revalidate_v1') {
              return { ok: true, result: { kind: 'execution_run.provider.revalidated', result: { ok: true } } };
            }
            if (operation.kind === 'execution_run.provider.generate_background_task_v1') {
              return { ok: true, result: { kind: 'execution_run.provider.background_task_result',
                result: { ok: true, text: `${revision}: ${operation.prompt}` } } };
            }
            if (operation.kind === 'execution_run.provider.release_v1') {
              prepared.delete(id);
              return { ok: true, result: { kind: 'execution_run.provider.released' } };
            }
            return undefined;
          };
          const result = providerResult() ?? await snapshots.dispatch(parsed, {
            sessionId, runner, retainedAgent,
            invocationContext: { cwd: reviewCwd, environment: {}, providerBindingActive: false },
            trackedSession: { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid,
              startedBy: 'daemon', happySessionId: sessionId },
            isCurrent: async () => true,
          });
          if (result.ok && result.result.kind === 'execution_run.snapshot') {
            fixtures.add(result.result.snapshotId);
            await beforeSnapshotReply?.();
          }
          if (result.ok && operation.kind === 'execution_run.snapshot.release_v1') {
            releases.push(operation.snapshotId);
            fixtures.delete(operation.snapshotId);
          }
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(result));
        } catch (error) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: false, error: projectRunnerDaemonPluginServicesFailure(error, 'dispatch') }));
        }
      });
    };
    const acquisitions: Array<Extract<ReturnType<typeof AgentRuntimeDaemonServiceRequestV1Schema.parse>['operation'],
      { kind: 'execution_run.snapshot.acquire_v1' }>> = [];
    let server = createDaemon('first daemon');
    try {
      vi.stubEnv('HAPPIER_HOME_DIR', runtime.happyHomeDir);
      reloadConfiguration();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback address');
      const publicReleaseRing = configuration.publicReleaseRing;
      const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: runtime.happyHomeDir, publicReleaseRing });
      await publishAgentRuntimeDaemonServiceAuthority({ path, happyHomeDir: runtime.happyHomeDir, publicReleaseRing,
        sessionId, runner, retainedAgent, httpPort: address.port, capability: 'A'.repeat(43) });
      vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, path);
      const resolve = createRunnerExecutionRunSnapshotResolver({ sessionId });
      // The mixed-Agent control uses the same transport, authority and registry.
      for (const localId of ['codex', 'claude']) {
        processIdentity.mockClear();
        const resolution = await resolve({ kind: 'builtInAgent', agentId: 'claude' }, {
          kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId },
        });
        expect(resolution.engineRegistry?.contributions.agents).toHaveLength(localId === 'claude' ? 1 : 2);
        await resolution.release?.();
        // The intermediate endpoint check shares each retained source's authority observation.
        expect(processIdentity.mock.calls.length).toBeLessThanOrEqual(localId === 'claude' ? 4 : 6);
      }
      const qualified = await resolve({ kind: 'builtInAgent', agentId: 'happier.agent.claude/claude' });
      expect.soft(qualified).toHaveProperty('engineRegistry.contributions.agents', expect.arrayContaining([
        expect.objectContaining({ identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }),
      ]));
      if (qualified && typeof qualified === 'object' && 'release' in qualified && typeof qualified.release === 'function') {
        await qualified.release();
      }

      const missing = 'acme.agent.missing/claude';
      await expect(resolve({ kind: 'builtInAgent', agentId: missing }))
        .rejects.toMatchObject({ code: 'target_unavailable', message: expect.stringContaining(missing) });

      const abandoned = await resolve({ kind: 'builtInAgent', agentId: 'claude' });
      const kept = await resolve({ kind: 'builtInAgent', agentId: 'claude' }, undefined, null, ['PICKED_SECRET'], 'review-account');
      const originalEngines = kept.engineRegistry;
      const provider = await kept.providerLaunch!.prepareLaunch({
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, agentId: 'claude',
        runId: 'kept-review', backgroundTaskDirect: true, expectedAccountSettingsScopeKey: 'fixture-account',
      });
      const profile = resolveExecutionRunIntentProfileFromCatalog(kept.profileCatalog, 'review');
      const prepareReviewRound = (intentInput: Record<string, unknown> = { scope: 'changes', changeType: 'uncommitted' }) =>
        profile.prepareStartParams!({ cwd: reviewCwd, sessionId,
        request: { intent: 'review', sessionId, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Review the latest changes.', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          intentInput } });
      await writeFile(join(repo.rootPath, repo.trackedPath), 'first round\n');
      await expect(prepareReviewRound()).resolves.toMatchObject({ intentInput: { scmReviewScope: { status: 'supported', selectedPaths: [repo.trackedPath] } } });
      const unborn = await createTempDir('review-unborn-');
      try {
        runScmExecutable(unborn, 'git', ['init', '-b', 'main']);
        reviewCwd = unborn;
        await expect(prepareReviewRound({ scope: 'changes', changeType: 'committed' })).rejects.toMatchObject({
          code: 'scm_status_unavailable',
          message: 'This repository has no commit yet. Make one commit, then start the Review.',
        });
        await expect(prepareReviewRound({ scope: 'repository' })).resolves.toMatchObject({
          intentInput: { scmReviewScope: { status: 'supported', scope: 'repository' } },
        });
        await writeFile(join(unborn, 'pending.txt'), 'first change\n');
        await expect(prepareReviewRound()).resolves.toMatchObject({
          intentInput: { scmReviewScope: { status: 'supported', selectedPaths: ['pending.txt'] } },
        });
      } finally {
        reviewCwd = repo.rootPath;
        await removeTempDir(unborn);
      }
      const admittedWith = acquisitions.at(-1);
      const acquisitionsBefore = acquisitions.length;
      const old = server;
      const oldSnapshots = snapshots;
      snapshots = createSnapshots();
      server = createDaemon('replacement daemon');
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const replacement = server.address();
      if (!replacement || typeof replacement === 'string') throw new Error('Missing replacement daemon address');
      await publishAgentRuntimeDaemonServiceAuthority({ path, happyHomeDir: runtime.happyHomeDir, publicReleaseRing,
        sessionId, runner, retainedAgent, httpPort: replacement.port, capability: 'B'.repeat(43) });
      old.closeAllConnections();
      await new Promise<void>(resolve => old.close(() => resolve()));
      await oldSnapshots.dispose();

      await writeFile(join(repo.rootPath, repo.trackedPath), 'second round\n');
      dropAcquisitionConnection = true;
      await expect(prepareReviewRound()).rejects.toMatchObject({ code: 'native_agent_privileged_effect_outcome_unknown' });
      expect(acquisitions.slice(acquisitionsBefore)).toEqual([admittedWith]);

      const nextRounds = await Promise.all([prepareReviewRound(), prepareReviewRound()]);
      for (const next of nextRounds) {
        expect(next).toMatchObject({ intentInput: { scmReviewScope: { status: 'supported', selectedPaths: [repo.trackedPath] } } });
      }
      expect(kept.engineRegistry).toBe(originalEngines);
      expect(acquisitions.slice(acquisitionsBefore)).toEqual([admittedWith, admittedWith]);
      await expect(kept.readNativeOfferedModel!({
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, cwd: repo.rootPath, modelId: 'fixture-missing-model',
      })).resolves.toBeUndefined();
      await expect(provider.revalidateBeforeCommit()).resolves.toEqual({ ok: true });
      await expect(provider.generateBackgroundTaskText!('next question', new AbortController().signal))
        .resolves.toBe('replacement daemon: next question');
      expect(provider.environment).toEqual({ FIXTURE_PROVIDER: 'first daemon' });
      expect(provider.ordinaryNativeHome).toBe(repo.rootPath);
      expect(provider.providerBinding?.materialization).toMatchObject({ nativeSignInStandInEnvKeys: ['ANTHROPIC_AUTH_TOKEN'] });
      await prepareReviewRound();
      expect(acquisitions).toHaveLength(acquisitionsBefore + 2);
      if (!provider.cleanupOnExit) throw new Error('Expected the prepared Provider release callback');
      await provider.cleanupOnExit();
      const releaseCount = releases.length;
      await abandoned.release?.();
      expect(releases).toHaveLength(releaseCount);
      await kept.release?.();
      expect(releases).toHaveLength(releaseCount + 1);

      const refused = await resolve({ kind: 'builtInAgent', agentId: 'claude' });
      const refusedProfile = resolveExecutionRunIntentProfileFromCatalog(refused.profileCatalog, 'review');
      await publishAgentRuntimeDaemonServiceAuthority({ path, happyHomeDir: runtime.happyHomeDir, publicReleaseRing,
        sessionId, runner, retainedAgent, httpPort: replacement.port, capability: 'C'.repeat(43) });
      refuseAcquisition = true;
      const beforeRefusal = acquisitions.length;
      await expect(refusedProfile.prepareStartParams!({ cwd: repo.rootPath, sessionId,
        request: { intent: 'review', sessionId, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Review the latest changes.', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          intentInput: { scope: 'changes', changeType: 'uncommitted' } } }))
        .rejects.toMatchObject({ code: 'target_unavailable' });
      expect(acquisitions).toHaveLength(beforeRefusal + 1);
      await refused.release?.();
      refuseAcquisition = false;

      beforeSnapshotReply = () => publishAgentRuntimeDaemonServiceAuthority({
        path, happyHomeDir: runtime.happyHomeDir, publicReleaseRing,
        sessionId, runner, retainedAgent, httpPort: replacement.port, capability: 'D'.repeat(43),
      });
      await expect(resolve({ kind: 'builtInAgent', agentId: 'claude' }))
        .rejects.toMatchObject({ code: 'execution_run_contribution_snapshot_unavailable' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await snapshots.dispose();
      await runtime.dispose();
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });
  it.each([
    { title: 'Team refusal', refusal: { code: 'team_credential_provider_selection_not_current', message: 'PRIVATE_REFUSAL' } },
    { title: 'Team access refusal', reason: 'access_removed',
      refusal: projectRunnerDaemonPluginServicesFailure(new SessionTeamCredentialBindingRejectedError('access_removed')) },
    { title: 'unexpected exception', refusal: projectRunnerDaemonPluginServicesFailure(new TypeError('PRIVATE_REFUSAL')) },
    { title: 'typed source failure', refusal: projectRunnerDaemonPluginServicesFailure(new PluginError({
        code: 'managed_source_refused', message: 'PRIVATE_REFUSAL',
        details: { cause: { code: 'ENOENT', stage: 'registry_acquisition' } },
      })) },
    { title: 'hosted Session typed source failure', hosted: true, refusal: projectRunnerDaemonPluginServicesFailure(new PluginError({
        code: 'managed_source_refused', message: 'PRIVATE_REFUSAL',
        details: { cause: { code: 'ENOENT', stage: 'registry_acquisition' } },
      })) },
  ])('retains a $title across the pinned service transport without private error text', async ({ refusal, ...testCase }) => {
    const happyHomeDir = await createTempDir('happier-run-native-refusal-', tmpdir());
    const command = `${process.execPath} /fixture/.runner-snapshots/runner-a/index.mjs daemon start-sync`;
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:runner-a' };
    processIdentity.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
    reloadConfiguration();
    const server = createServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: refusal }));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback address');
      const publicReleaseRing = configuration.publicReleaseRing;
      const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir, publicReleaseRing });
      const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.plugin', pluginVersion: '1.2.3',
        agentId: 'acme-agent', localAgentId: 'acme-agent', sourceCustody: { kind: 'managed',
          immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
        locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
        normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js' });
      await publishAgentRuntimeDaemonServiceAuthority({ path, happyHomeDir, publicReleaseRing, runner, retainedAgent,
        sessionId: 'session-1', httpPort: address.port, capability: 'A'.repeat(43) });
      const read = () => createRunnerExecutionRunSnapshotResolver({ sessionId: 'session-1' })(undefined);
      const hosted = 'hosted' in testCase;
      vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, hosted ? undefined : path);
      const failure = await Promise.resolve(hosted ? runAddedHostedSession({
        environment: { ...process.env, [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: path },
        workingDirectory: happyHomeDir, end: () => undefined,
      }, read) : read()).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: refusal.code });
      if ('cause' in refusal && refusal.cause) {
        expect(failure).toMatchObject({ cause: refusal.cause, details: { cause: refusal.cause } });
      }
      expect(String(failure)).not.toContain('PRIVATE_REFUSAL');
      // The Run says why the Team refused, not only that it did.
      if ('reason' in testCase) expect(projectExecutionRunError(failure).details).toEqual({ reason: testCase.reason });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await removeTempDir(happyHomeDir);
    }
  });
});

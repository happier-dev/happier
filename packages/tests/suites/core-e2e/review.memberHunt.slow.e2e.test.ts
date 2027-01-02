import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { ensureManagedJavaScriptRuntimeCommand, resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestPublicSettlementSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DaemonAgentInstallStartResponseSchema } from '@happier-dev/protocol/daemon/agentInstallJobs';
import { normalizeCustomProviderTemplateV1, ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { MachineAgentIsolationOwnStatusV1Schema, MachineAgentIsolationPreviewResultV1Schema } from '@happier-dev/protocol/machines/agentIsolationV1';
import { MachineAdminAccessInspectResultV1Schema, MachineAdminAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/adminAccessV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const place = process.env.HAPPIER_HUNTMEMBER_PLACE;
it.skipIf(!place || process.env.HAPPIER_RUN_REAL_UID_INTEGRATION !== '1')('starts, restarts and stops a separate Linux member Hunt through ordinary Account Actions', async () => {
  const root = place!;
  const binary = process.env.HAPPIER_TEST_MEMBER_CLI_BINARY;
  if (!binary) throw new Error('The disposable Linux place must publish a Happier CLI');
  const vendorPath = join(root, 'clawpatch.cjs');
  const toolsRoot = join(root, 'tools');
  const runtimeEnv = { ...process.env, HAPPIER_MANAGED_TOOLS_ROOT: toolsRoot };
  const runtime = await ensureManagedJavaScriptRuntimeCommand(runtimeEnv);
  if (!runtime) throw new Error('Fixture JavaScript runtime unavailable');
  const command = resolveAgentCliManagedCommandPathForRuntime({
    id: 'dep.review-clawpatch', title: 'clawpatch', binaryName: 'clawpatch', sourcePreferenceDefault: 'managed-first',
    managedInstall: { kind: 'managed_package', packageName: 'clawpatch@0.8.4', binaryName: 'clawpatch' },
    manualInstallKind: 'none', manualInstallRecipes: {}, acceptsJavaScriptFileOverride: false,
  }, { processEnv: runtimeEnv });
  const packageDir = join(dirname(dirname(command)), 'workspace', 'node_modules', 'clawpatch');
  await mkdir(packageDir, { recursive: true });
  await writeFile(vendorPath, `const fs = require('node:fs');
const {join} = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.8.4'); return; }
const state = args[args.indexOf('--state-dir') + 1];
function save(name, value) {
  const file = join(state, name);
  fs.mkdirSync(require('node:path').dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value), {mode: 0o600});
}
if (args[0] === 'init') {
  save('project.json', {});
  save('config.json', {exclude: [], provider: {}});
  for (const dir of ['features', 'runs', 'findings', 'locks']) fs.mkdirSync(join(state, dir), {recursive: true});
  console.log('{}');
}
if (args[0] === 'map') {
  save('features/member.json', {schemaVersion: 1, featureId: 'member', status: 'pending'});
  console.log('{"features":1}');
}
if (args[0] === 'clean-locks') console.log('{}');
if (args[0] === 'review') {
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : null;
  save('vendor-process.json', {uid: process.getuid(), pid: process.pid, root: args[args.indexOf('--root') + 1], state, model});
  console.error('clawpatch review feature-start index=1 total=1 feature=member');
  if (fs.existsSync(join(process.cwd(), 'hold'))) {
    setInterval(() => {}, 1000);
  } else {
    save('runs/fixture.json', {schemaVersion: 1, runId: 'fixture', command: 'review', status: 'completed',
      claimedFeatureIds: ['member'], findingIds: [], errors: []});
    console.log('{"run":"fixture"}');
  }
}
`, { mode: 0o644 });
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name: 'clawpatch', version: '0.8.4', bin: { clawpatch: 'index.cjs' } }));
  await writeFile(join(packageDir, 'index.cjs'), await readFile(vendorPath));
  const upstream = createServer((_request, reply) => {
    reply.writeHead(200, { 'content-type': 'application/json' });
    reply.end(JSON.stringify({ data: [{ id: 'member-fixture-model' }] }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Provider port unavailable');
  let fixture: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
  try {
    fixture = await startTeamSetupFFixture({ testDir: join(root, 'fixture'), dbProvider: 'sqlite', personActionSurface: 'coreAction' });
    const owner = await fixture.createAccount('hunt-owner');
    const member = await fixture.createAccount('hunt-member');
    const peer = await fixture.createAccount('hunt-peer');
    const unprepared = await fixture.createAccount('hunt-unprepared');
    await fixture.claimHomeOwner(owner);
    const machine = await fixture.enrollDaemon(owner, {
      cliLaunchSpec: { command: binary, args: [] }, preserveRuntimeOnRestart: true,
      env: { HAPPIER_MANAGED_TOOLS_ROOT: toolsRoot },
    });
    const target = { externalActionTarget: { kind: 'machine' as const, machineId: machine.target.machineId } };
    const sessionTarget = (sessionId: string): Partial<ActionExecutorContext> =>
      ({ externalActionTarget: { kind: 'session', sessionId } });
    async function act(account: typeof owner, id: ActionId, input: unknown, context: Partial<ActionExecutorContext> = target) {
      const spec = getActionSpec(id);
      const result = spec.surfaces.ui
        ? await account.executeAsPerson(id, input, context)
        : await account.executeReviewed(id, input, context);
      if (!result.ok) throw new Error(`${id}: ${result.errorCode} ${result.error}`);
      const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
      if (!approval.success) return result.result;
      const { artifactId } = approval.data;
      const decided = await account.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
      if (!decided.ok) throw new Error(`${id} approval: ${decided.errorCode}`);
      const read = await account.executeAsPerson('approval.request.get', { artifactId });
      if (!read.ok) throw new Error(`${id} approval settlement: ${read.errorCode}`);
      const stored = getActionSpec('approval.request.get').outputSchema?.parse(read.result);
      if (!stored || typeof stored !== 'object' || !('request' in stored)) throw new Error('Approval settlement missing');
      const execution = ApprovalRequestPublicSettlementSchema.parse(stored.request).execution;
      if (!execution.ok) throw new Error(`${id}: ${execution.errorCode}`);
      return execution.result;
    }
    const adminAccess = MachineAdminAccessInspectResultV1Schema.parse(await act(owner,
      'machines.setup.adminAccess.inspect', machine.target));
    if (!('adminAccess' in adminAccess)) throw new Error(`Machine administrator access: ${adminAccess.status}`);
    expect(adminAccess.observation.passwordlessSudoToRoot).toBe('allowed');
    const changedAccess = MachineAdminAccessMutationResultV1Schema.parse(await act(owner, 'machines.setup.adminAccess.set', {
      ...machine.target, expectedMetadataVersion: adminAccess.metadataVersion, expectedAdminAccess: adminAccess.adminAccess,
      adminAccess: { version: 1, mode: 'preauthorized' }, comparison: 'field',
    }));
    expect(changedAccess).toMatchObject({ status: expect.stringMatching(/^(applied|satisfied|unchanged)$/),
      policy: { version: 1, mode: 'preauthorized' } });
    const preview = MachineAgentIsolationPreviewResultV1Schema.parse(await act(owner, 'machines.agentIsolation.preview', {
      ...machine.target, enabled: true, memberProvisioning: 'linuxUsersV1',
    }));
    if (preview.kind !== 'ready') throw new Error(`Separate-user Machine preview: ${JSON.stringify(preview)}`);
    console.info('Owner administrator access configured and separate-user preview ready');
    await act(owner, 'machines.agentIsolation.set', {
      ...machine.target, enabled: true, memberProvisioning: 'linuxUsersV1', expectedPolicy: preview.policy,
      expectedMetadataVersion: preview.metadataVersion, expectedPlanDigest: preview.plan.planDigest,
    });
    const team = TeamCreationResultV1Schema.parse(await act(owner, 'teams.create', { v: 1, name: 'Hunt worker',
      initialOwnerAccountId: readAccountIdFromToken(owner.credentials.token), requestKey: randomUUID() }));
    for (const account of [member, peer, unprepared]) await act(owner, 'teams.members.add', {
      v: 1, teamId: team.id, accountId: readAccountIdFromToken(account.credentials.token), role: 'member', historyAccess: 'all_existing',
    });
    expect(await act(owner, 'machines.access.grant.set', { ...machine.target, principal: { kind: 'team', teamId: team.id }, level: 'view' })).toMatchObject({ kind: 'saved' });
    await act(owner, 'machines.access.prepareKeys', machine.target);
    async function provision(account: typeof owner) {
      const installed = DaemonAgentInstallStartResponseSchema.parse(await act(account, 'machines.agents.install', {
        machineId: machine.target.machineId, agentId: 'codex', intent: 'install', waitForTerminal: true,
      }));
      expect(installed).toMatchObject({ ok: true, executionScope: 'member' });
      if (!installed.ok) throw new Error(`Member install: ${installed.errorCode}`);
      expect(await act(account, 'machines.agents.install.status', {
        machineId: machine.target.machineId, jobId: installed.jobId, cursor: 0, waitForTerminal: true,
      })).toMatchObject({ ok: true, done: true, outcome: { kind: 'succeeded' } });
      const result = MachineAgentIsolationOwnStatusV1Schema.parse(await act(account, 'machines.agentIsolation.status', machine.target));
      if (result.protection !== 'member_separated' || !result.directories) throw new Error('Member account was not provisioned');
      return { ...result.directories, uid: (await stat(result.directories.workspace)).uid };
    }
    const primary = await provision(member);
    const second = await provision(peer);
    expect(new Set([process.getuid!(), primary.uid, second.uid]).size).toBe(3);
    console.info('Two member accounts provisioned under distinct Linux UIDs');
    const as = (uid: number, command: string, args: string[]) =>
      execFileSync('sudo', ['-n', '-u', `#${uid}`, '--', command, ...args], { encoding: 'utf8' });
    function repo(path: string, uid: number, hold: boolean) {
      as(uid, '/bin/sh', ['-eu', '-c', 'mkdir -p "$1"; cd "$1"; git init -q; printf initial > tracked; git add tracked; git -c user.email=fixture@example.invalid -c user.name=Fixture commit -qm initial; printf changed > tracked; if [ "$2" = yes ]; then touch hold; fi', 'fixture', path, hold ? 'yes' : 'no']);
      return path;
    }
    const ownerRepo = repo(machine.workspaceDir, process.getuid!(), false);
    const memberRepo = repo(join(primary.workspace, 'hunt'), primary.uid, true);
    const attachedRepo = repo(join(primary.workspace, 'hunt-attached'), primary.uid, true);
    const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
    const connectionId = ProviderConnectionIdSchema.parse('pc_member_hunt_fixture');
    const modelId = 'member-fixture-model';
    await act(member, 'providers.connections.create_custom', {
      action: 'createCustom', connectionId, savedSecretId: null, enable: true,
      template: normalizeCustomProviderTemplateV1({ name: 'Member Hunt stand-in', protocol: 'openai-responses',
        baseUrl: `http://127.0.0.1:${address.port}/v1`, catalog: 'manual' }),
      manualModels: [{ id: modelId }],
    });
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await act(member, 'providers.models.projection', {
      agentTargetKey: buildBackendTargetKeyV2(agentTarget), machineId: machine.target.machineId, mode: 'picker',
    }));
    const ref = projection.status === 'success'
      ? projection.groups.flatMap(group => group.rows).find(({ ref }) => 'providerConnectionId' in ref && ref.providerConnectionId === connectionId && ref.modelId === modelId)?.ref
      : undefined;
    if (!ref) throw new Error('The selected member Provider model did not project');
    const selected = createPersonalSessionModelSelection(ref, Date.now());
    const hunt = (account: typeof owner, cwd: string, sessionId?: string) => {
      const input = {
        ...(sessionId ? { sessionId } : { target: { kind: 'detached' } }), cwd, scope: 'repository',
        instructions: 'Find fixture regressions', reviewCommentAuthorIntent: 'open',
        reviewers: [{ kind: 'engine', engineId: 'clawpatch',
          ...(account === owner ? {} : { runnerAgentTarget: agentTarget, modelSelection: selected }) }],
      };
      return account.executeReviewed('review.start', input, sessionId ? sessionTarget(sessionId) : target);
    };
    async function start(account: typeof owner, cwd: string, sessionId?: string) {
      const result = await hunt(account, cwd, sessionId);
      if (!result.ok) throw new Error(`Hunt start: ${result.errorCode} ${result.error}`);
      expect(result.result).toMatchObject({ results: [{ ok: true, result: { runId: expect.any(String) } }] });
      const outcome = result.result as { results: [{ result: unknown }] };
      return ExecutionRunStartResponseSchema.parse(outcome.results[0].result).runId;
    }
    const present = (pid: number) => {
      try { execFileSync('sudo', ['-n', 'test', '-d', `/proc/${pid}`]); return true; }
      catch { return false; }
    };
    const witness = async (directory: string, uid: number, root: string, active = false) => {
      let observed: { uid: number; pid: number; root: string; state: string; model: string | null } | undefined;
      await waitFor(async () => {
        const paths = as(uid, 'find', [directory, '-name', 'vendor-process.json', '-print']).trim().split('\n').filter(Boolean);
        for (const path of paths) {
          const candidate = JSON.parse(as(uid, 'cat', [path]));
          if (candidate.root === root && (!active || present(candidate.pid))) {
            observed = candidate;
            return true;
          }
        }
        return false;
      }, { timeoutMs: 60_000, context: 'native vendor emitted Hunt progress' });
      expect(observed!.uid).toBe(uid);
      expect(as(uid, 'stat', ['-c', '%u', observed!.state]).trim()).toBe(String(uid));
      return observed!;
    };
    const ownerRun = await start(owner, ownerRepo);
    await act(owner, 'execution.run.wait', { runId: ownerRun, condition: 'terminal' });
    const ownerProgress = await witness(machine.homeDir, process.getuid!(), ownerRepo);
    const ownerWitnesses = () => as(process.getuid!(), 'find', [machine.homeDir, '-name', 'vendor-process.json', '-print']).trim();
    const ownerWitnessesAfterHunt = ownerWitnesses();
    expect(() => as(primary.uid, 'cat', [join(ownerProgress.state, 'vendor-process.json')])).toThrow();
    const detached = await start(member, memberRepo);
    const detachedProgress = await witness(primary.home, primary.uid, memberRepo, true);
    expect(detachedProgress.model).toBe(modelId);
    expect(() => as(second.uid, 'cat', [join(detachedProgress.state, 'vendor-process.json')])).toThrow();
    console.info('Detached member Hunt wrote private progress with the selected Provider');
    await machine.restart(async () => {});
    const reopened = ExecutionRunGetResponseSchema.parse(await act(member, 'execution.run.get', { runId: detached }));
    expect(reopened.run.runId).toBe(detached);
    if (reopened.run.status === 'running') {
      const current = await witness(primary.home, primary.uid, memberRepo, true);
      expect(as(primary.uid, 'stat', ['-c', '%u', `/proc/${current.pid}`]).trim()).toBe(String(primary.uid));
      await act(member, 'execution.run.stop', { runId: detached });
      await act(member, 'execution.run.wait', { runId: detached, condition: 'terminal' });
    } else {
      expect(reopened.run).toMatchObject({ status: 'failed', error: { code: 'execution_run_host_lost' } });
    }
    await waitFor(() => !present(detachedProgress.pid),
      { timeoutMs: 60_000, context: 'pre-restart vendor PID has exited' });
    console.info('Restart reopened the original Run with outcome', reopened.run.error?.code ?? reopened.run.status);
    const startSession = await member.executeReviewed('session.spawn_new', { executionTarget: machine.target,
      directory: { kind: 'path', path: attachedRepo }, agentTarget, modelSelection: selected, terminal: { mode: 'plain' } }, target);
    const joined = await joinSessionStart(member, machine.target.serverId, startSession);
    if (!joined.ok) throw new Error(`Session start: ${joined.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(joined.result);
    if (session.type !== 'success') throw new Error(`Session start outcome: ${session.type}`);
    const { sessionId } = session;
    const attached = await start(member, attachedRepo, sessionId);
    const attachedProgress = await witness(primary.home, primary.uid, attachedRepo, true);
    expect(attachedProgress.model).toBe(modelId);
    await act(member, 'execution.run.stop', { runId: attached, sessionId }, sessionTarget(sessionId));
    await act(member, 'execution.run.wait', { runId: attached, sessionId, condition: 'terminal' }, sessionTarget(sessionId));
    await waitFor(() => !present(attachedProgress.pid),
      { timeoutMs: 60_000, context: 'Stop removed the exact attached vendor PID' });
    console.info('Attached member Hunt preserved the Provider and Stop removed its vendor PID');
    const refused = await hunt(unprepared, ownerRepo);
    expect(refused.ok ? refused.result : refused).toEqual(expect.objectContaining(
      refused.ok ? { results: [expect.objectContaining({ ok: false, errorCode: 'agent_isolation_unavailable' })] }
        : { errorCode: 'agent_isolation_unavailable' }));
    expect(ownerWitnesses()).toBe(ownerWitnessesAfterHunt);
    expect((await witness(machine.homeDir, process.getuid!(), ownerRepo)).pid).toBe(ownerProgress.pid);
    console.info('Unprepared Account refused and owner Hunt progress was unchanged');
  } finally {
    try { await fixture?.stop(); }
    finally { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
  }
});

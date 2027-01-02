import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFailed } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { TEAM_CREATE_ACTION_ID_V1, TEAM_MEMBER_ADD_ACTION_ID_V1, TEAM_POLICY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TeamCreationResultV1Schema, TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { sleep, waitFor } from '../../src/testkit/timing';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';

type Account = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Account['withPersonActionClient']>[0]>[0];
type Compose = Parameters<Parameters<Account['withPersonActionClient']>[0]>[1];
type Helper = 'preset' | 'project' | 'fixed' | 'freed';

const run = createRunDirs({ runLabel: 'quiet-helper-settings' });
const anchor = 'coordination.helperQuietReport';
const minute = 60_000;
const actionWaitMs = 60_000;
const cloneUrl = 'https://github.com/example/quiet-helper.git';
const repository = {
  provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'example/quiet-helper', cloneUrl }, protocol: 'https',
};

function success(result: Awaited<ReturnType<Execute>>, action: string) {
  if (!result.ok) throw new Error(`${action} refused: ${result.errorCode}`);
  return result.result;
}

async function act(execute: Execute, action: ActionId, input: unknown, sessionId?: string) {
  return success(await execute(action, input, sessionId ? { defaultSessionId: sessionId } : undefined), action);
}

async function authorChoices(home: ProjectDaemonFixture, account: Account, homeOwner: Account = account) {
  const accountId = readAccountIdFromToken(account.credentials.token);
  if (!accountId) throw new Error('The Team owner Account has no identity');
  expect((await home.claimHomeOwner(homeOwner)).result.status).toBe('claimed');
  const { id: teamId } = await homeOwner.withPersonActionClient(async execute =>
    TeamCreationResultV1Schema.parse(await act(execute, TEAM_CREATE_ACTION_ID_V1, {
      v: 1, name: 'Quiet helper Team', requestKey: randomUUID(), initialOwnerAccountId: accountId,
    })));
  const scope = await account.withPersonActionClient(async execute => {
    expect(await act(execute, 'settings.set', {
      anchor, target: { kind: 'team', serverId: home.serverId, teamId }, value: { afterMinutes: 3 },
    })).toMatchObject({ value: { afterMinutes: 3 }, effective: { source: 'team' } });

    expect(await act(execute, 'settings.set', { anchor, value: { afterMinutes: null } }))
      .toMatchObject({ value: { afterMinutes: null }, effective: { source: 'member' } });

    const shared = ProjectSourcesReadOutputV1Schema.parse(await act(execute, 'projects.sources.create', {
      serverId: home.serverId, name: 'Quiet helper Project', requestKey: randomUUID(),
      owner: { kind: 'team', teamId }, repository,
    }));
    if (!shared.ok) throw new Error(`The shared Project could not be created: ${shared.error}`);
    const sourceRef = { serverId: home.serverId, sourceId: shared.source.id };
    const projectRef = { serverId: home.serverId, projectKey: 'quiet-helper-project' };
    const projectSetting = { anchor, target: { kind: 'project', scope: 'shared', ...sourceRef, ...projectRef } };
    expect(await act(execute, 'settings.set', { ...projectSetting, value: { afterMinutes: 2 } }))
      .toMatchObject({ value: { afterMinutes: 2 }, effective: { source: 'project', value: { afterMinutes: 2 } } });
    return { source: shared.source, projectContext: { sourceRef, projectRef }, projectSetting };
  });

  const now = Date.now();
  const profile = {
    v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Quiet helper Preset', createdAt: now, updatedAt: now,
    settings: { coordinationHelperQuietReport: { afterMinutes: 1 } },
  };
  const created = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(
    success(await account.executeReviewed('launch_profiles.create', { expectedRevision: 'absent', profile }), 'launch_profiles.create'));
  if (created.status !== 'updated' || typeof created.revision !== 'number') {
    throw new Error(`The Preset create did not publish an Account revision: ${created.status}`);
  }
  return { ...scope, profile, profileRevision: created.revision };
}

/** Opening the shared Project in a folder is what links that folder, and the Sessions in it, to the Project's Team. */
async function openSharedProject(account: Account, machine: Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>,
  source: Readonly<{ id: string; revision: number }>) {
  execFileSync('git', ['init', '--quiet'], { cwd: machine.workspaceDir });
  execFileSync('git', ['remote', 'add', 'origin', cloneUrl], { cwd: machine.workspaceDir });
  const opened = OpenProjectResultV1Schema.parse(success(await account.executeReviewed('projects.open', {
    ...machine.target,
    source: { kind: 'source', id: source.id, revision: source.revision, selector: repository, checkoutPath: machine.workspaceDir },
    materialization: { kind: 'attach' },
  }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
    presentUserConfirmation: { actionId: 'projects.open' } }, account.executeAsPerson), 'projects.open'));
  if (opened.kind !== 'opened') throw new Error(`Project open: ${JSON.stringify(opened)}`);
  expect(opened.facts?.source).toMatchObject({ sourceId: source.id });
  // Sessions there carry the opened folder's own Project key, as the App sends it.
  return { sourceRef: { serverId: machine.target.serverId, sourceId: source.id },
    projectRef: { serverId: machine.target.serverId, projectKey: opened.facts?.projectKey ?? opened.workspace.workspaceId } };
}

async function launchSession(execute: Execute, machine: Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>,
  choices: { profile?: { id: string }; projectContext: Awaited<ReturnType<typeof authorChoices>>['projectContext'] },
  manager?: { sessionId: string; compose: Compose; logPath: string }) {
  const input = {
    executionTarget: machine.target,
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    ...(choices.profile ? { profileId: choices.profile.id } : {}),
    projectContext: choices.projectContext,
    directory: { kind: 'path', path: machine.workspaceDir },
    terminal: { mode: 'plain' },
    permissionMode: 'default',
    approvalProfileId: null,
  };
  const started = manager
    ? await runNativeSessionAction(manager.compose, manager.logPath, manager.sessionId, 'session.spawn_new', input)
    : await execute('session.spawn_new', input);
  const result = SessionSpawnNewActionResultV1Schema.parse(success(
    await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, started), 'session.spawn_new'));
  if (result.type !== 'success') throw new Error(`Session start returned ${result.type}`);
  return result.sessionId;
}

async function runNativeSessionAction(compose: Compose, logPath: string, sessionId: string, actionId: ActionId, input: unknown) {
  const request = { requestId: randomUUID(), actionId, input };
  expect(await compose(sessionId, `Ask a helper to check the release.\nSESSION_MCP_ACTION_JSON:${JSON.stringify(request)}`))
    .toMatchObject({ type: 'success' });

  const nativeResult = async () => (await readFakeClaudeLogEvents(logPath))
    .find(event => event.type === 'session_mcp_action_result' && event.requestId === request.requestId);
  await waitFor(async () => Boolean(await nativeResult()),
    { context: `native Session tool answers ${actionId}`, timeoutMs: actionWaitMs });
  return ActionExecuteResultSchema.parse((await nativeResult())?.result);
}

async function startAttachedHelper(execute: Execute, compose: Compose, logPath: string, sessionId: string, helper: Helper) {
  const actionId = 'subagents.delegate.start';
  success(await runNativeSessionAction(compose, logPath, sessionId, actionId, {
    backendTargetKeys: ['agent:claude'], instructions: `WALK worker ${helper}`,
    retentionPolicy: 'resumable', notifyParentOnCompletion: true,
  }), actionId);
  const runs = () => readAttachedRuns(execute, sessionId);
  await waitFor(async () => (await runs()).some(run => run.status === 'running'),
    { context: `the ${helper} helper is running on its lead Session`, timeoutMs: actionWaitMs });
  const [attached] = await runs();
  expect(attached).toMatchObject({ launchOrigin: { kind: 'session', sessionId } });
  if (!attached || attached.status !== 'running') throw new Error(`No running attached ${helper} helper`);
  await waitForFakeClaudeUserText(logPath, text => text.includes(`WALK worker ${helper}`), { timeoutMs: actionWaitMs });
  return attached.runId;
}

async function readAttachedRuns(execute: Execute, sessionId: string) {
  return ExecutionRunListResponseSchema.parse(await act(execute, 'execution.run.list', { sessionId }, sessionId)).runs;
}

async function quietReports(execute: Execute, sessionId: string, runId: string) {
  const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(await act(execute, 'session.transcript.get', {
    sessionId, scope: 'main', includeEvents: true, includeRaw: true,
  }, sessionId));
  return items.flatMap(item => {
    const decoded = TranscriptRawRecordV1Schema.safeParse(item.raw);
    if (!decoded.success || decoded.data.role !== 'agent') return [];
    const { content } = decoded.data;
    // A running Session's host writes its events in the Agent's envelope.
    const event = content.type === 'event' ? content.data
      : content.type === 'acp' && content.data.type === 'event' ? content.data.data : undefined;
    if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'worker-update' || !('update' in event)) return [];
    const update = WorkerUpdateV1Schema.parse(event.update);
    return update.workerId === runId && update.wake === 'quiet' ? [{ id: item.id, createdAt: item.createdAt, ...update }] : [];
  });
}

async function waitForQuietReports(execute: Execute, sessionId: string, runId: string, count: number, minutes: number, notBefore = 0) {
  const read = async () => (await quietReports(execute, sessionId, runId)).filter(report => report.createdAt >= notBefore);
  await waitFor(async () => (await read()).length >= count, {
    context: `the lead receives quiet report ${count} after the ${minutes}-minute choice`,
    intervalMs: 1_000, timeoutMs: minutes * minute + actionWaitMs, failFast: true,
  });
  const reports = await read();
  expect(reports).toHaveLength(count);
  const elapsed = /No material progress for ([\d,]+) seconds/u.exec(reports[count - 1]?.result ?? '')?.[1];
  expect(Number(elapsed?.replaceAll(',', ''))).toBeGreaterThanOrEqual(minutes * 60);
  expect(Number(elapsed?.replaceAll(',', ''))).toBeLessThan((minutes + 1) * 60);
  return reports.map(report => report.id);
}

async function finishHelper(execute: Execute, releasePath: string, sessionId: string, runId: string, helper: Helper) {
  await writeFile(`${releasePath}.${helper}.finish`, '');
  await waitFor(async () => (await readAttachedRuns(execute, sessionId)).some(run => run.runId === runId && run.status === 'succeeded'),
    { context: `the ${helper} helper completes`, timeoutMs: actionWaitMs });
}

it('keeps quiet stretches and admitted choices on an attached helper after ordinary Send', async () => {
  let checkpoint = 'start the disposable Postgres Home';
  onTestFailed(() => { console.info(`Quiet helper checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('attached-quiet-helper');
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  try {
    const home = await startProjectDaemonFixture({
      testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api' },
    });
    try {
      checkpoint = 'save distinct Team, Me, shared Project and Preset settings using their Actions';
      const account = await home.createAccount('quiet-helper-lead');
      let choices = await authorChoices(home, account);
      const releasePath = join(testDir, 'quiet-helper-release');
      const native = await createIsolatedFakeClaudeControlShim({
        testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'settings-quiet-helper',
        runtimeContinuityReleaseFile: releasePath,
      });
      const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
      choices = { ...choices, projectContext: await openSharedProject(account, machine, choices.source) };

      const preset = await account.withPersonActionClient(async (execute, compose) => {
        checkpoint = 'launch the Preset lead and use ordinary Send to start an attached helper';
        const sessionId = await launchSession(execute, machine, choices);
        expect(await account.readSessionMetadata(sessionId)).toMatchObject({ profileId: choices.profile.id });
        const runId = await startAttachedHelper(execute, compose, native.logPath, sessionId, 'preset');

        checkpoint = 'receive one Preset quiet report and wait through another interval with no progress';
        const first = await waitForQuietReports(execute, sessionId, runId, 1, 1);
        await sleep(minute);
        expect((await quietReports(execute, sessionId, runId)).map(report => report.id)).toEqual(first);

        checkpoint = 'commit progress, then receive exactly one new quiet report';
        await writeFile(`${releasePath}.preset.progress`, '');
        const ids = await waitForQuietReports(execute, sessionId, runId, 2, 1);
        expect(ids[0]).toBe(first[0]);
        expect(new Set(ids).size).toBe(2);
        await finishHelper(execute, releasePath, sessionId, runId, 'preset');
        return { sessionId, runId, ids };
      });

      checkpoint = 'clear the Preset quiet choice through the Preset save Action';
      const saved = await account.executeReviewed('launch_profiles.save', {
        id: choices.profile.id, expectedRevision: choices.profileRevision, profile: { ...choices.profile, settings: {} },
      });
      const cleared = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.save'].parse(success(saved, 'launch_profiles.save'));
      if (cleared.status !== 'updated' || typeof cleared.revision !== 'number') {
        throw new Error(`The Preset reset did not publish an Account revision: ${cleared.status}`);
      }
      expect(cleared.revision).toBeGreaterThan(choices.profileRevision);

      const project = await account.withPersonActionClient(async (execute, compose) => {
        checkpoint = 'start the next attached helper with Project chosen over Me Never';
        expect(await act(execute, 'settings.get', choices.projectSetting)).toMatchObject({
          effective: { source: 'project', value: { afterMinutes: 2 } },
        });
        expect(await act(execute, 'settings.get', { anchor })).toMatchObject({ value: { afterMinutes: null } });
        const sessionId = await launchSession(execute, machine, choices);
        const runId = await startAttachedHelper(execute, compose, native.logPath, sessionId, 'project');
        expect(await quietReports(execute, sessionId, runId)).toEqual([]);

        checkpoint = 'change the Project setting to Never and receive the admitted two-minute report';
        expect(await act(execute, 'settings.set', { ...choices.projectSetting, value: { afterMinutes: null } }))
          .toMatchObject({ effective: { source: 'project', value: { afterMinutes: null } } });
        const ids = await waitForQuietReports(execute, sessionId, runId, 1, 2);
        await finishHelper(execute, releasePath, sessionId, runId, 'project');
        return { sessionId, runId, ids };
      });

      checkpoint = 'reopen both lead transcripts from a fresh signed-in Action client';
      await account.withPersonActionClient(async execute => {
        for (const { sessionId, runId, ids } of [preset, project]) {
          const reports = await quietReports(execute, sessionId, runId);
          expect(reports.map(report => report.id)).toEqual(ids);
          for (const report of reports) {
            expect(report).toMatchObject({
              workerKind: 'execution_run', ownerState: 'running', wake: 'quiet',
              transcriptPointer: { kind: 'execution_run', sessionId, runId },
            });
          }
        }
      });
    } finally {
      await home.stop();
    }
  } finally {
    await database.stop();
  }
});

it('uses the Team fixed quiet choice at real helper start and restores the member choice on the next start', async () => {
  let checkpoint = 'start the SQLite Home for U4';
  onTestFailed(() => { console.info(`U4 checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('team-fixed-quiet-helper');
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const owner = await home.createAccount('quiet-lock-owner');
    const admin = await home.createAccount('quiet-lock-admin');
    const member = await home.createAccount('quiet-lock-member');
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const adminId = readAccountIdFromToken(admin.credentials.token);
    const memberId = readAccountIdFromToken(member.credentials.token);
    if (!ownerId || !adminId || !memberId) throw new Error('The U4 fixture Accounts have no identity');
    expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
    const { teamId, source } = await owner.withPersonActionClient(async execute => {
      const { id: teamId } = TeamCreationResultV1Schema.parse(await act(execute, TEAM_CREATE_ACTION_ID_V1, {
        v: 1, name: 'Quiet lock Team', requestKey: randomUUID(), initialOwnerAccountId: ownerId,
      }));
      await act(execute, TEAM_MEMBER_ADD_ACTION_ID_V1, { v: 1, teamId, accountId: adminId, role: 'admin', historyAccess: 'all_existing' });
      await act(execute, TEAM_MEMBER_ADD_ACTION_ID_V1, { v: 1, teamId, accountId: memberId, role: 'member', historyAccess: 'all_existing' });
      const project = ProjectSourcesReadOutputV1Schema.parse(await act(execute, 'projects.sources.create', {
        serverId: home.serverId, name: 'Fixed quiet Project', requestKey: randomUUID(), owner: { kind: 'team', teamId },
        repository,
      }));
      if (!project.ok) throw new Error(project.error);
      return { teamId, source: project.source };
    });
    expect(success(await member.executeAsPerson('settings.set', { anchor, value: { afterMinutes: 2 } }), 'settings.set'))
      .toMatchObject({ value: { afterMinutes: 2 } });
    const settingId = 'coordinationHelperQuietReport';
    checkpoint = 'fix and change the Team value through real Actions';
    const teamSetting = { anchor, target: { kind: 'team', serverId: home.serverId, teamId } };
    const fixed = { v: 1, teamId, managedFixedSetting: { settingId, mode: 'fixed', value: { afterMinutes: 5 }, expectedRevision: 0 } };
    await admin.withPersonActionClient(async execute => {
      const locked = TeamSummaryV1Schema.parse(await act(execute, TEAM_POLICY_SET_ACTION_ID_V1, fixed));
      expect(locked.policy.managedDefaultsRevision).toBe(1);
      expect(await act(execute, 'settings.set', { ...teamSetting, value: { afterMinutes: 1 } }))
        .toMatchObject({ value: { afterMinutes: 1 }, revision: 2,
          effective: { source: 'team', value: { afterMinutes: 1 }, lock: { organization: 'Quiet lock Team' } } });
    });

    const releasePath = join(testDir, 'quiet-lock-release');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'settings-quiet-helper',
      runtimeContinuityReleaseFile: releasePath,
    });
    checkpoint = 'enroll the member daemon';
    const machine = await home.enrollDaemon(member, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    checkpoint = 'open the shared Project in a folder of the member computer';
    const projectContext = await openSharedProject(member, machine, source);
    const personal = { anchor, target: { kind: 'project', scope: 'personal', ...projectContext.projectRef, ...projectContext.sourceRef } };
    const { leadId, firstSessionId, firstRunId } = await member.withPersonActionClient(async (execute, compose) => {
      expect(await act(execute, 'settings.get', personal)).toMatchObject({
        effective: { source: 'team', value: { afterMinutes: 1 }, lock: { organization: 'Quiet lock Team' } },
      });
      expect(await execute('settings.set', { ...personal, value: { afterMinutes: 5 } })).toMatchObject({
        ok: false, errorCode: 'setting_fixed_by_team',
      });
      expect(await execute('settings.reset', personal)).toMatchObject({ ok: false, errorCode: 'setting_fixed_by_team' });

      await act(execute, 'actions.policy.set', { actionId: 'session.spawn_new', audience: 'agent', mode: 'allowed' });
      await act(execute, 'actions.policy.set', { actionId: 'subagents.delegate.start', audience: 'agent', mode: 'allowed' });
      checkpoint = 'start the lead Session for the two managed helpers';
      const leadId = await launchSession(execute, machine, { projectContext });
      const manager = { sessionId: leadId, compose, logPath: native.logPath };
      checkpoint = 'read the fixed interval from the first managed Session';
      const firstSessionId = await launchSession(execute, machine, { projectContext }, manager);
      expect((await member.readSessionMetadata(firstSessionId))?.tellLeadWhenQuietAfterMs).toBe(minute);
      checkpoint = 'start the attached Run while the Team choice still binds';
      const firstRunId = await startAttachedHelper(execute, compose, native.logPath, firstSessionId, 'fixed');
      return { leadId, firstSessionId, firstRunId };
    });

    checkpoint = 'free the Team setting as admin while the first Run remains active';
    success(await admin.executeAsPerson(TEAM_POLICY_SET_ACTION_ID_V1, {
      v: 1, teamId, managedFixedSetting: { settingId, mode: 'member_choice', expectedRevision: 2 },
    }), 'teams.policy.set');

    checkpoint = 'reopen the member client and read the restored choice';
    await member.withPersonActionClient(async (execute, compose) => {
      expect(await act(execute, 'settings.get', { anchor })).toMatchObject({ value: { afterMinutes: 2 } });
      expect(await act(execute, 'settings.get', personal)).toMatchObject({
        effective: { source: 'member', value: { afterMinutes: 2 }, lock: null },
      });
      expect(await readAttachedRuns(execute, firstSessionId)).toContainEqual(expect.objectContaining({ runId: firstRunId, status: 'running' }));
      const progressReleasedAt = Date.now();
      await writeFile(`${releasePath}.fixed.progress`, '');

      const manager = { sessionId: leadId, compose, logPath: native.logPath };
      checkpoint = 'read the restored interval from the next managed Session';
      const secondSessionId = await launchSession(execute, machine, { projectContext }, manager);
      expect(secondSessionId).not.toBe(firstSessionId);
      expect.soft((await member.readSessionMetadata(secondSessionId))?.tellLeadWhenQuietAfterMs,
        'the next Session admits the member interval').toBe(2 * minute);
      expect.soft((await member.readSessionMetadata(firstSessionId))?.tellLeadWhenQuietAfterMs,
        'the first Session retains its admitted interval').toBe(minute);
      checkpoint = 'start the attached Run after the Team frees the choice';
      const secondRunId = await startAttachedHelper(execute, compose, native.logPath, secondSessionId, 'freed');
      checkpoint = 'observe both admitted quiet intervals on the lead transcripts';
      await Promise.all([
        waitForQuietReports(execute, firstSessionId, firstRunId, 1, 1, progressReleasedAt + minute),
        waitForQuietReports(execute, secondSessionId, secondRunId, 1, 2),
      ]);
      await finishHelper(execute, releasePath, firstSessionId, firstRunId, 'fixed');
      await finishHelper(execute, releasePath, secondSessionId, secondRunId, 'freed');
    });
  } finally {
    await home.stop();
  }
});

it('lets a Session Agent change Collect for a Team it manages and refuses the same change for a member', async () => {
  const testDir = run.testDir('agent-collect-team-permission');
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const homeOwner = await home.createAccount('agent-collect-home-owner');
    const owner = await home.createAccount('agent-collect-owner');
    const otherOwner = await home.createAccount('agent-collect-other-owner');
    const ownerId = readAccountIdFromToken(owner.credentials.token);
    const otherOwnerId = readAccountIdFromToken(otherOwner.credentials.token);
    if (!ownerId || !otherOwnerId) throw new Error('The Team fixture Accounts have no identity');
    const { projectContext, source } = await authorChoices(home, owner, homeOwner);
    if (source.owner.kind !== 'team') throw new Error('The Project does not have a Team owner');
    const teamId = source.owner.teamId;
    const { id: memberTeam } = await homeOwner.withPersonActionClient(async execute =>
      TeamCreationResultV1Schema.parse(await act(execute, TEAM_CREATE_ACTION_ID_V1, {
        v: 1, name: 'Team the requester cannot manage', requestKey: randomUUID(), initialOwnerAccountId: otherOwnerId,
      })));
    await otherOwner.withPersonActionClient(execute => act(execute, TEAM_MEMBER_ADD_ACTION_ID_V1, {
      v: 1, teamId: memberTeam, accountId: ownerId, role: 'member', historyAccess: 'all_existing',
    }));
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'settings-quiet-helper',
    });
    const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    await owner.withPersonActionClient(async (execute, compose) => {
      await act(execute, 'actions.policy.set', { actionId: 'settings.set', audience: 'agent', mode: 'allowed' });
      await act(execute, 'actions.policy.set', { actionId: TEAM_POLICY_SET_ACTION_ID_V1, audience: 'agent', mode: 'allowed' });
      const sessionId = await launchSession(execute, machine, { projectContext });
      const set = (setting: string, teamId: string, afterMinutes: number | null) =>
        runNativeSessionAction(compose, native.logPath, sessionId, 'settings.set', {
          anchor: setting, target: { kind: 'team', serverId: home.serverId, teamId }, value: { afterMinutes },
        });
      const assertWrite = (response: Awaited<ReturnType<typeof set>>, afterMinutes: number | null) => {
        if (!response.ok) {
          const { errorCode, error, details } = response;
          throw new Error(`Session Agent Team settings.set failure: ${JSON.stringify({ errorCode, error, details: details ?? null })}`);
        }
        expect(response.result).toMatchObject({ value: { afterMinutes } });
      };
      assertWrite(await set(anchor, teamId, 6), 6);
      expect(await set(anchor, memberTeam, 5)).toMatchObject({ ok: false, errorCode: 'team_forbidden' });

      const collect = 'coordination.sessionMessageCollect';
      assertWrite(await set(collect, teamId, null), null);
      expect(await set(collect, memberTeam, 5)).toMatchObject({ ok: false, errorCode: 'team_forbidden' });
      expect(await execute('settings.get', { anchor: collect, target: { kind: 'team', serverId: home.serverId, teamId } }))
        .toMatchObject({ ok: true, result: { value: { afterMinutes: null }, effective: { source: 'team' } } });

      const target = { kind: 'home', serverId: home.serverId };
      expect(await runNativeSessionAction(compose, native.logPath, sessionId, 'settings.get', { anchor: collect, target }))
        .toMatchObject({ ok: true, result: { unset: true } });
    });
  } finally {
    await home.stop();
  }
});

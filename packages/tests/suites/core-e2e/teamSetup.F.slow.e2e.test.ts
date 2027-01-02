import { appendFile, mkdir, mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { bindExternalActionExecutionAuthorizationHttpPathV1,
  ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SavedSecretReferenceV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationListResultV1Schema,
  WorkflowRunStartResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startPluginHostedMcpLoopbackServer } from '../../../../apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer';
import { mergeMcpServers, parseMcpConfigs } from '../../src/fixtures/fake-claude-code-cli.helpers.cjs';
import { connectStdioMcp } from '../../src/testkit/externalMcp';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, readFakeClaudeLogEvents, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { waitFor } from '../../src/testkit/timing';
import { readRetainedExecutionRunRecord } from '../../../../apps/cli/src/daemon/executionRunRegistry';
import { reloadConfiguration } from '../../../../apps/cli/src/configuration';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { isRecord } from '@happier-dev/protocol/common/records';

async function createApprovalProfile(member: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>, name: string) {
  const created = await member.executeAsPerson('actions.policy.set', {
    profileChange: { kind: 'create', profile: { name } },
  });
  if (!created.ok) throw new Error(`Profile fixture creation refused (${created.errorCode})`);
  const result = ActionPolicyOutputSchemas['actions.policy.set'].parse(created.result);
  if (!('profileChange' in result) || result.profileChange.kind !== 'create') {
    throw new Error('Profile fixture creation did not return its Artifact identity');
  }
  return result.profileChange.id;
}

describe('Team setup F: every launcher captures Session defaults', () => {
  let fixture: TeamSetupFFixture | undefined;
  afterEach(async () => { await fixture?.stop(); fixture = undefined; }, 0);

  it('TS.F.allLaunchers captures a Machine approval default at creation and preserves existing Sessions after edits', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'team-setup-f-launchers-'));
    fixture = await startTeamSetupFFixture({ testDir, observeActionRequests: true, advertiseRequestObservationEndpoint: true });
    const member = await fixture.createAccount('member');
    const machine = await fixture.enrollDaemon(member);
    const control = await fixture.assertKnownGoodSessionControl(member, machine);
    expect(control.metadata.machineId).toBe(machine.target.machineId);
    expect(control.metadata.approvalProfileId ?? null).toBeNull();
    // A saved sandbox choice must reach its placement owner. Replacing the
    // authored placement with a bare Machine would silently start directly.
    expect(await member.execute('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      sessionPlacement: { kind: 'machine', target: machine.target, projectFiles: { kind: 'copy_once' },
        configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'not-configured', lifecycle: 'fresh',
          provisioner: { pluginId: 'happier.provisioner.local', localId: 'local' }, presetId: 'not-configured' } },
    })).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
      details: { reason: 'machine_isolation_sandbox_unavailable' } });
    const firstProfile = await createApprovalProfile(member, 'F first');
    const secondProfile = await createApprovalProfile(member, 'F second');
    const changeMachineDefault = async (id: string | null) => {
      const changed = await member.executeAsPerson('actions.policy.set', { profileChange: {
        kind: 'machine_default', machineId: machine.target.machineId, id,
      } });
      if (!changed.ok) throw new Error(`Machine default fixture write refused (${changed.errorCode})`);
    };
    const create = async (surface: 'cli' | 'ui', approvalProfileId?: string | null,
      projectContext?: Readonly<{ projectRef?: { serverId: string; projectKey: string }; sourceRef?: { serverId: string; sourceId: string } }>) => {
      const input = {
        executionTarget: machine.target,
        directory: { kind: 'path' as const, path: machine.workspaceDir },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        terminal: { mode: 'plain' as const },
        ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
        ...(projectContext ? { projectContext } : {}),
      };
      const result = surface === 'ui' ? await member.executeAsPerson('session.spawn_new', input)
        : await member.executeReviewed('session.spawn_new', input, { surface });
      if (!result.ok) throw new Error(`Session creation refused (${result.errorCode})`);
      const created = SessionSpawnNewActionResultV1Schema.parse(result.result);
      expect(created.type).toBe('success');
      if (created.type !== 'success') throw new Error(`Session creation did not settle (${created.type === 'error' ? created.code : created.outcome})`);
      return { sessionId: created.sessionId, metadata: await member.readSessionMetadata(created.sessionId) };
    };

    await changeMachineDefault(firstProfile);
    const first = await create('cli');
    expect(first.metadata.approvalProfileId).toBe(firstProfile);
    expect(first.metadata.approvalProfileTeamOrGroupDerived).toBe(false);
    await changeMachineDefault(secondProfile);
    expect((await member.readSessionMetadata(first.sessionId)).approvalProfileId).toBe(firstProfile);
    expect(resolveSessionApprovalProfileReferenceV1(first.metadata)).toBe(firstProfile);
    expect((await create('ui')).metadata.approvalProfileId).toBe(secondProfile);
    expect((await create('cli', firstProfile)).metadata.approvalProfileId).toBe(firstProfile);
    const accountSettings = await create('ui', null);
    expect(accountSettings.metadata.approvalProfileId).toBeNull();
    expect(accountSettings.metadata.approvalProfileTeamOrGroupDerived).toBe(false);
    expect(resolveSessionApprovalProfileReferenceV1(accountSettings.metadata)).toBeNull();

    const createdSource = await member.executeReviewed('projects.sources.create', { serverId: fixture.serverId,
      name: 'Account Project defaults', requestKey: 'f-launcher-source' });
    if (!createdSource.ok) throw new Error(`Project Source creation refused (${createdSource.errorCode})`);
    const source = ProjectSourcesReadOutputV1Schema.parse(createdSource.result);
    if (!source.ok) throw new Error(`Project Source creation refused (${source.error})`);
    const sourceDefaults = await member.executeReviewed('projects.sources.update', { serverId: fixture.serverId,
      sourceId: source.source.id, expectedRevision: source.source.revision,
      patch: { sessionDefaults: { expectedRevision: 'absent', defaults: { approvalProfileId: firstProfile,
        defaultAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionModeByAgentTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' },
        modelByAgentTargetKey: { 'agent:happier.agent.claude/claude': { v: 2, updatedAt: 1,
          ref: { source: 'native', agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'f-source-model' } } },
        placement: { kind: 'machine', target: machine.target } } } } });
    expect(sourceDefaults).toMatchObject({ ok: true, result: { ok: true } });
    const openedProject = await member.executeAsPerson('projects.open', { ...machine.target,
      source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } });
    if (!openedProject.ok) throw new Error(`F Project open refused (${openedProject.errorCode})`);
    const project = OpenProjectResultV1Schema.parse(openedProject.result);
    if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error('F Project omitted its canonical key');
    const projectContext = { projectRef: { serverId: fixture.serverId, projectKey: project.facts.projectKey },
      sourceRef: { serverId: fixture.serverId, sourceId: source.source.id } };
    const fromSource = await create('cli', undefined, projectContext);
    expect(fromSource.metadata).toMatchObject({ approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: true });
    fixture.takeRequestObservations();
    const inheritedTargetResult = await member.executeReviewed('session.spawn_new', {
      projectContext, directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    });
    expect(inheritedTargetResult).toMatchObject({ ok: true, result: { type: 'success' } });
    if (!inheritedTargetResult.ok) throw new Error(`Selected Project launch refused (${inheritedTargetResult.errorCode})`);
    const inheritedTarget = SessionSpawnNewActionResultV1Schema.parse(inheritedTargetResult.result);
    if (inheritedTarget.type !== 'success') throw new Error('Selected Project launch did not settle');
    expect(await member.readSessionMetadata(inheritedTarget.sessionId)).toMatchObject({
      machineId: machine.target.machineId, approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: true,
      permissionMode: 'read-only',
      modelSelectionIntentV2: { v: 2, ref: { source: 'native', agentTargetKey: 'agent:happier.agent.claude/claude',
        modelId: 'f-source-model' } },
    });
    const creationRequests = fixture.takeRequestObservations();
    expect(creationRequests.filter(request => request.method === 'GET'
      && request.path.startsWith(`/v1/projects/sources/${encodeURIComponent(source.source.id)}?`))).toHaveLength(1);
    const argvCreated = await fixture.createSessionFromArgv(machine,
      ['--project-context-json', JSON.stringify(projectContext)], 'project-defaults-argv');
    expect(argvCreated).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: expect.any(String) } } });
    if (!argvCreated.data || typeof argvCreated.data !== 'object' || !('session' in argvCreated.data)
      || !argvCreated.data.session || typeof argvCreated.data.session !== 'object'
      || !('id' in argvCreated.data.session) || typeof argvCreated.data.session.id !== 'string') {
      throw new Error('CLI Session creation did not return a Session identity');
    }
    expect(await member.readSessionMetadata(argvCreated.data.session.id)).toMatchObject({
      machineId: machine.target.machineId, approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: true,
      permissionMode: 'read-only',
      modelSelectionIntentV2: { v: 2, ref: { source: 'native', modelId: 'f-source-model' } },
    });
    const voice: unknown = JSON.parse(await member.executeViaVoiceSpawn({ projectContext,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } }));
    expect(voice).toMatchObject({ ok: true, result: { type: 'success' } });
    if (!isRecord(voice) || voice.ok !== true) throw new Error('Voice Project creation refused');
    const voiceSession = SessionSpawnNewActionResultV1Schema.parse(voice.result);
    if (voiceSession.type !== 'success') throw new Error('Voice Project creation did not settle');
    expect(await member.readSessionMetadata(voiceSession.sessionId)).toMatchObject({
      machineId: machine.target.machineId, approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: true,
      permissionMode: 'read-only',
      modelSelectionIntentV2: { v: 2, ref: { source: 'native', agentTargetKey: 'agent:happier.agent.claude/claude',
        modelId: 'f-source-model' } },
    });
    const savedPersonal = await member.executeReviewed('projects.organization.update', {
      projectRef: projectContext.projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults: { approvalProfileId: secondProfile } },
    });
    expect(savedPersonal).toMatchObject({ ok: true });
    expect((await create('ui', undefined, projectContext)).metadata).toMatchObject({
      approvalProfileId: secondProfile, approvalProfileTeamOrGroupDerived: false });
    expect((await create('cli', firstProfile, projectContext)).metadata).toMatchObject({
      approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: false });
    expect((await member.readSessionMetadata(fromSource.sessionId))).toMatchObject({
      approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: true });
    const parentId = fromSource.sessionId;
    expect(await member.execute('session.message.send', {
      sessionId: parentId, message: 'Establish the applied Project model for an attached Run.',
    })).toMatchObject({ ok: true, result: { status: 'accepted' } });
    await fixture.assertSessionAgentOutput(member, parentId);
    fixture.takeRequestObservations();
    const localInputId = randomUUID();
    const child = await member.executeAsPerson('execution.run.start', {
      sessionId: parentId, intent: 'agent',
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      instructions: 'Reply ready.', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response', localInputId,
    });
    if (!child.ok) throw new Error(`Attached Run start refused (${child.errorCode})`);
    const { runId } = ExecutionRunStartResponseSchema.parse(child.result);
    const observed = await member.executeAsPerson('execution.run.get', { sessionId: parentId, runId, waitForInputId: localInputId });
    if (!observed.ok) throw new Error(`Attached Run observation refused (${observed.errorCode})`);
    // The fake native Agent reports its applied model after the first turn.
    // It is the Project's model, which the launch above passed to it.
    const { run: attachedRun } = ExecutionRunGetResponseSchema.parse(observed.result);
    expect(attachedRun, attachedRun.error?.code).toMatchObject({
      resolvedSelection: { source: 'inherited', modelId: 'f-source-model' },
      // Attached output stays in the Session transcript; this receipt witnesses the native turn.
      inputTurns: { last: { inputIds: [localInputId], state: 'completed' } },
    });
    expect(await member.executeAsPerson('execution.run.stop', { sessionId: parentId, runId })).toMatchObject({ ok: true });
    expect(fixture.takeRequestObservations().filter(request => request.method === 'GET'
      && request.path.startsWith(`/v1/projects/sources/${encodeURIComponent(source.source.id)}?`))).toHaveLength(0);
    const inheritedStored = await fetchSessionV2(fixture.server.baseUrl, member.credentials.token, fromSource.sessionId);
    expect(await member.executeAsPerson('session.approval_profile.set', { sessionId: fromSource.sessionId,
      serverId: fixture.serverId, expectedMetadataRevision: inheritedStored.metadataVersion,
      approvalProfileId: firstProfile })).toMatchObject({ ok: true });
    expect(await member.readSessionMetadata(fromSource.sessionId)).toMatchObject({
      approvalProfileId: firstProfile, approvalProfileTeamOrGroupDerived: false });
  // Server and daemon owners bound their lifecycle waits; resource admission
  // may remain queued without a competing whole-journey cutoff.
  });
  it('TS.F.detachedRun captures Source approval defaults once and keeps them when resuming', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'team-setup-f-run-'));
    fixture = await startTeamSetupFFixture({ testDir, observeActionRequests: true, advertiseRequestObservationEndpoint: true });
    const member = await fixture.createAccount('run-member');
    const machine = await fixture.enrollDaemon(member);
    await fixture.assertKnownGoodSessionControl(member, machine);
    const profiles = [await createApprovalProfile(member, 'F Run first'),
      await createApprovalProfile(member, 'F Run second')] as const;
    const created = await member.executeReviewed('projects.sources.create', { serverId: fixture.serverId,
      name: 'Run defaults', requestKey: 'f-run-source' });
    if (!created.ok) throw new Error(`Run Source creation refused (${created.errorCode})`);
    let source = ProjectSourcesReadOutputV1Schema.parse(created.result);
    if (!source.ok) throw new Error(`Run Source creation refused (${source.error})`);
    const sourceId = source.source.id;
    const takeSourceReads = () => fixture!.takeRequestObservations().filter(request => request.method === 'GET'
      && request.path.startsWith(`/v1/projects/sources/${encodeURIComponent(sourceId)}?`));
    const sourceModel = { source: 'native' as const, agentTargetKey: 'agent:happier.agent.claude/claude',
      modelId: 'f-detached-source-model' };
    const setSourceDefault = async (approvalProfileId: string) => {
      if (!source.ok) throw new Error('Run Source is unavailable');
      const changed = await member.executeReviewed('projects.sources.update', { serverId: fixture!.serverId, sourceId,
        expectedRevision: source.source.revision, patch: { sessionDefaults: {
          expectedRevision: source.sessionDefaults?.revision ?? 'absent', defaults: { approvalProfileId,
            modelByAgentTargetKey: { [sourceModel.agentTargetKey]: { v: 2, updatedAt: 1, ref: sourceModel } },
          },
        } } });
      if (!changed.ok) throw new Error(`Run Source update refused (${changed.errorCode})`);
      source = ProjectSourcesReadOutputV1Schema.parse(changed.result);
      if (!source.ok) throw new Error(`Run Source update refused (${source.error})`);
    };
    const projectContext = { sourceRef: { serverId: fixture.serverId, sourceId } };
    const context = { executionRunTargetMachineId: machine.target.machineId,
      externalActionTarget: { kind: 'machine' as const, machineId: machine.target.machineId,
        project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } };
    const observeCompletedInput = async (runId: string, inputId: string) => {
      const opened = await member.executeAsPerson('execution.run.get', { sessionId: null, runId, waitForInputId: inputId }, context);
      if (!opened.ok) throw new Error(`Detached Run observation refused (${opened.errorCode})`);
      const { run } = ExecutionRunGetResponseSchema.parse(opened.result);
      expect(run.inputTurns?.last).toMatchObject({ inputIds: [inputId], state: 'completed',
        result: { kind: 'text', value: expect.stringContaining('FAKE_CLAUDE_OK_') } });
    };
    const stop = async (runId: string) => {
      expect(await member.executeAsPerson('execution.run.stop', { sessionId: null, runId }, context)).toMatchObject({ ok: true });
    };
    const start = async (approvalProfileId?: null) => {
      const localInputId = randomUUID();
      const result = await member.executeAsPerson('execution.run.start', { sessionId: null, intent: 'agent',
        backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        instructions: 'Reply ready.', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response', cwd: machine.workspaceDir, projectContext,
        localInputId, ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      }, context);
      if (!result.ok) throw new Error(`Detached Run start refused (${result.errorCode})`);
      const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
      // An interactive Run can finish a turn while remaining available for more input.
      await observeCompletedInput(runId, localInputId);
      await stop(runId);
      return runId;
    };
    const readCaptured = async (runId: string) => {
      // The real local persistence owner opens the daemon's sealed record.
      // Select its Home through the same environment adapter as the daemon.
      const previousHome = process.env.HAPPIER_HOME_DIR;
      const previousVariant = process.env.HAPPIER_VARIANT;
      try {
        process.env.HAPPIER_HOME_DIR = machine.homeDir;
        process.env.HAPPIER_VARIANT = 'dev';
        reloadConfiguration();
        const record = await readRetainedExecutionRunRecord(runId);
        if (!record) throw new Error('Detached Run retained record is missing');
        return record.state;
      } finally {
        if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
        else process.env.HAPPIER_HOME_DIR = previousHome;
        if (previousVariant === undefined) delete process.env.HAPPIER_VARIANT;
        else process.env.HAPPIER_VARIANT = previousVariant;
        reloadConfiguration();
      }
    };
    await setSourceDefault(profiles[0]);
    fixture.takeRequestObservations();
    const first = await start();
    expect(await readCaptured(first)).toMatchObject({ approvalProfileId: profiles[0],
      approvalProfileTeamOrGroupDerived: true, launch: { modelId: sourceModel.modelId } });
    expect(takeSourceReads()).toHaveLength(1);
    await setSourceDefault(profiles[1]);
    fixture.takeRequestObservations();
    const resumedInputId = randomUUID();
    expect(await member.executeAsPerson('execution.run.send', { sessionId: null, runId: first,
      message: 'Reply ready again.', resume: true, delivery: 'prompt', localInputId: resumedInputId }, context)).toMatchObject({ ok: true });
    await observeCompletedInput(first, resumedInputId);
    await stop(first);
    expect(await readCaptured(first)).toMatchObject({ approvalProfileId: profiles[0],
      approvalProfileTeamOrGroupDerived: true, launch: { modelId: sourceModel.modelId } });
    expect(takeSourceReads()).toHaveLength(0);
    expect(await readCaptured(await start())).toMatchObject({ approvalProfileId: profiles[1], approvalProfileTeamOrGroupDerived: true });
    expect(takeSourceReads()).toHaveLength(1);
    expect(await readCaptured(await start(null))).toMatchObject({ approvalProfileId: null, approvalProfileTeamOrGroupDerived: false });
  });
  describe('Core F3: a signed detached Run on a shared Machine', () => {
    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('execution.run.start');
    type FixtureAccount = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
    type FixtureMachine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
    let detachedFixture: TeamSetupFFixture;
    let native: Awaited<ReturnType<typeof createIsolatedFakeClaudeControlShim>>;
    let custodian: FixtureAccount;
    let requester: FixtureAccount;
    let outsider: FixtureAccount;
    let machine: FixtureMachine;
    let shared: SharedMachine;
    const disposeMcpEndpoints: Array<() => Promise<void>> = [];
    let releaseProjectTurn: string;
    /** Sample names set in the daemon environment. */
    const sampleEnvironmentNames = ['EXAMPLE_HOST_VALUE', 'OPENAI_API_KEY'];
    const requesterCredentialName = 'ANTHROPIC_API_KEY';

    const context = () => contextFor(machine);
    const launch = (cwd = machine.workspaceDir) => ({ sessionId: null, intent: 'agent',
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', cwd });
    const observe = (runId: string, localInputId: string) => custodian.executeAsPerson('execution.run.get', {
      sessionId: null, runId, waitForInputId: localInputId,
    }, context());
    const stop = (runId: string) => custodian.executeAsPerson('execution.run.stop', { sessionId: null, runId }, context());

    type SharedMachine = Readonly<{ fixture: TeamSetupFFixture; native: typeof native; machine: FixtureMachine; custodian: FixtureAccount }>;
    const contextFor = ({ target, workspaceDir }: FixtureMachine) => ({ executionRunTargetMachineId: target.machineId,
      externalActionTarget: { kind: 'machine' as const, machineId: target.machineId,
        project: { machineId: target.machineId, directory: workspaceDir } } });
    const createNative = (testDir: string) => createIsolatedFakeClaudeControlShim({ testDir,
      captureEnvironmentKeys: [...sampleEnvironmentNames, requesterCredentialName],
      logFullStdin: true, scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: join(testDir, 'release-project-turn') });

    /** One Machine, reached by its custodian and by the given Team members through a Can use grant. */
    async function shareMachine(fixture: TeamSetupFFixture, native: SharedMachine['native'], custodian: FixtureAccount,
      members: readonly FixtureAccount[]): Promise<SharedMachine> {
      await appendFile(native.logPath, '');
      expect((await fixture.claimHomeOwner(custodian)).result.status).toBe('claimed');
      const accountIdOf = (account: FixtureAccount) => {
        const accountId = readAccountIdFromToken(account.credentials.token);
        if (!accountId) throw new Error('Expected authenticated Account identities');
        return accountId;
      };
      const created = await custodian.executeAsPerson('teams.create', { v: 1,
        name: 'Detached Run collaborators', initialOwnerAccountId: accountIdOf(custodian), requestKey: randomUUID() });
      if (!created.ok) throw new Error(`Team creation refused: ${created.errorCode}`);
      const { id: teamId } = TeamCreationResultV1Schema.parse(created.result);
      for (const member of members) {
        expect(await custodian.executeAsPerson('teams.members.add', { v: 1, teamId,
          accountId: accountIdOf(member), role: 'member', historyAccess: 'all_existing' })).toMatchObject({ ok: true });
      }
      const machine = await fixture.enrollDaemon(custodian, { env: { HAPPIER_CLAUDE_PATH: native.executablePath,
        ...Object.fromEntries(sampleEnvironmentNames.map(name => [name, 'dummy-value'])) } });
      await fixture.assertKnownGoodMachineControl(custodian, machine);
      for (const member of members) {
        expect(await custodian.executeAsPerson('machines.access.grant.set', {
          ...machine.target, principal: { kind: 'account', accountId: accountIdOf(member) }, level: 'view',
        })).toMatchObject({ ok: true, result: { kind: 'saved' } });
        const readGrant = () => member.execute('machines.access.grants.list', { ...machine.target, includeAccessClass: true });
        const access = await readGrant();
        if (access.ok && MachineAccessGrantsListResponseV1Schema.parse(access.result).access?.accessState === 'key_pending') {
          expect(await custodian.executeAsPerson('machines.access.prepareKeys', machine.target))
            .toMatchObject({ ok: true, result: { kind: 'prepared' } });
        }
        expect(await readGrant()).toMatchObject({ ok: true, result: { access: { accessState: 'ready', effectiveAccessClass: 'full' } } });
      }
      return { fixture, native, machine, custodian };
    }

    beforeAll(async () => {
      const testDir = await mkdtemp(join(tmpdir(), 'detached-project-mcp-'));
      detachedFixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', observeActionRequests: true,
        captureResponseBody: request => request.path === mintPath, personActionSurface: 'coreAction' });
      releaseProjectTurn = join(testDir, 'release-project-turn');
      native = await createNative(testDir);
      [custodian, requester, outsider] = await Promise.all([
        detachedFixture.createAccount('mcp-machine-custodian'), detachedFixture.createAccount('mcp-project-requester'),
        detachedFixture.createAccount('mcp-outsider'),
      ]);
      shared = await shareMachine(detachedFixture, native, custodian, [requester]);
      machine = shared.machine;
    }, 0);

    afterAll(async () => {
      try { await detachedFixture?.stop(); }
      finally { await Promise.all(disposeMcpEndpoints.map(dispose => dispose())); }
    }, 0);

    async function runNativeControl(account: FixtureAccount, on: SharedMachine = shared, credential?: SavedSecretReferenceV1) {
      const context = () => contextFor(on.machine);
      const controlInput = randomUUID();
      const earlierEvents = (await readFakeClaudeLogEvents(on.native.logPath)).length;
      const previousRequestId = on.fixture.requestProxy?.entries().at(-1)?.id ?? 0;
      const control = await account.executeAsPerson('execution.run.start', { ...launch(on.machine.workspaceDir), connectedServices: 'native',
        ...(credential ? { secretReferenceOverlay: { v: 1, bindings: { [requesterCredentialName]: credential } } } : {}),
        capabilitySelection: { mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
        instructions: 'Reply ready.', localInputId: controlInput }, context());
      if (!control.ok) {
        throw new Error(`Ordinary detached Run refused: ${control.errorCode} (${control.failureCause?.phase ?? 'phase unavailable'})`);
      }
      if (account !== on.custodian) {
        const mint = on.fixture.requestProxy?.entries().find(request => request.id > previousRequestId && request.path === mintPath);
        const signed = mint?.responseBody?.text && ExternalActionExecutionAuthorizationV1Schema.safeParse(JSON.parse(mint.responseBody.text));
        const binding = signed && signed.success ? signed.data.binding : null;
        expect(binding && { accountId: binding.accountId, custodianAccountId: binding.custodianAccountId }).toEqual({
          accountId: readAccountIdFromToken(account.credentials.token), custodianAccountId: readAccountIdFromToken(on.custodian.credentials.token),
        });
      }
      const controlId = ExecutionRunStartResponseSchema.parse(control.result).runId;
      try {
        const observed = await account.executeAsPerson('execution.run.get', {
          sessionId: null, runId: controlId, waitForInputId: controlInput,
        }, context());
        if (!observed.ok) throw new Error(`Detached Run read refused: ${observed.errorCode}`);
        const { run } = ExecutionRunGetResponseSchema.parse(observed.result);
        const turn = run.inputTurns?.last;
        if (turn?.state === 'failed') {
          const error = turn.error ?? run.error;
          throw new Error(`Detached native input failed: ${error?.code ?? 'unknown'} (${error?.failureCause?.phase ?? 'phase unavailable'})`);
        }
        expect(turn).toMatchObject({ state: 'completed', inputIds: [controlInput],
          result: { kind: 'text', value: expect.stringContaining('FAKE_CLAUDE_OK_') } });
        const launches = (await readFakeClaudeLogEvents(on.native.logPath)).slice(earlierEvents)
          .filter(event => event.type === 'invocation' && event.mode === 'sdk');
        expect(launches.length).toBeGreaterThan(0);
        for (const { environmentAttestation } of launches) {
          if (!isRecord(environmentAttestation)) throw new Error('The native Agent recorded no environment names');
          // Compare names, not values.
          expect(sampleEnvironmentNames.filter(name => {
            const observed = environmentAttestation[name];
            return isRecord(observed) && observed.present === true;
          })).toEqual(account === on.custodian ? sampleEnvironmentNames : []);
          if (credential) expect(environmentAttestation[requesterCredentialName]).toMatchObject({ present: true });
        }
        if (account !== on.custodian) {
          expect(await on.custodian.executeAsPerson('execution.run.get', { sessionId: null, runId: controlId }, context()))
            .toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
        }
      } finally { await account.executeAsPerson('execution.run.stop', { sessionId: null, runId: controlId }, context()); }
    }

    it('opens and completes the ordinary detached Run on the installed Account’s Machine', async () => {
      await runNativeControl(custodian);
    });

    it('lets an enrolled requester start a detached Run on a Full shared Machine (Core F3, U3 and U4)', async () => {
      expect(await outsider.executeAsPerson('execution.run.start', { ...launch(), instructions: 'Reply ready.' }, context()))
        .toMatchObject({ ok: false });
      const saved = await requester.executeAsPerson('secrets.create', {
        name: 'Requester fixture credential', kind: 'apiKey', value: `requester-fixture-${randomUUID()}`,
      });
      if (!saved.ok) throw new Error(`Requester credential fixture refused: ${saved.errorCode}`);
      const { secretId, secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(saved.result);
      const listed = await requester.executeAsPerson('secrets.list', { secretId });
      if (!listed.ok) throw new Error(`Requester credential fixture read refused: ${listed.errorCode}`);
      const { secrets } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(listed.result);
      const credential = secrets.find(row => row.secretId === secretId && row.secretRef === secretRef);
      if (!credential) throw new Error('Requester credential was missing from the catalog');
      await runNativeControl(requester, shared, { ref: secretRef, revision: credential.updatedAt });
    });

    describe('on a Home with Plain Accounts', () => {
      let plain: SharedMachine;
      let plainRequester: FixtureAccount;
      let plainFixture: TeamSetupFFixture | undefined;

      beforeAll(async () => {
        const testDir = await mkdtemp(join(tmpdir(), 'detached-plain-'));
        plainFixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', observeActionRequests: true,
          captureResponseBody: request => request.path === mintPath, personActionSurface: 'coreAction',
          serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
        const owner = await plainFixture.createAccount('plain-custodian', { encryptionMode: 'plain' });
        plainRequester = await plainFixture.createAccount('plain-requester', { encryptionMode: 'plain' });
        plain = await shareMachine(plainFixture, await createNative(testDir), owner, [plainRequester]);
      }, 0);
      afterAll(async () => { await plainFixture?.stop(); }, 0);

      it('completes a detached Run for a Plain requester on a shared Machine', async () => {
        await runNativeControl(plainRequester, plain);
      });
    });

    async function configureProjectMcp(account: FixtureAccount, names: readonly string[]) {
      const list = await account.executeAsPerson('mcp.servers.list', {});
      if (!list.ok) throw new Error(`MCP list refused: ${list.errorCode}`);
      const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(list.result);
      if (catalog.status !== 'ready') throw new Error(`MCP catalog is ${catalog.status}`);
      const projects = [];
      for (const name of names) {
        const directory = join(machine.workspaceDir, name);
        await mkdir(directory);
        const opened = await account.executeAsPerson('projects.open', { ...machine.target, source: { kind: 'folder', path: directory },
          materialization: { kind: 'attach' } });
        if (!opened.ok) throw new Error(`Project open refused: ${opened.errorCode}`);
        const project = OpenProjectResultV1Schema.parse(opened.result);
        if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error('Project open did not return its key');
        const pluginId = 'project-mcp';
        const toolName = `ext.${pluginId}.${name}_records`;
        const mcp = await startPluginHostedMcpLoopbackServer({ pluginId, spec: {
          id: `${name}.records`, name,
          transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
          hosted: { tools: [{ name: toolName, inputSchema: { type: 'object' },
            handler: async () => ({ content: [{ type: 'text' as const, text: `${name} verification record` }] }) }] },
        } });
        disposeMcpEndpoints.push(mcp.dispose);
        projects.push({ id: randomUUID(), name, toolName, projectKey: project.facts.projectKey, endpoint: mcp.endpoint });
      }
      expect(new Set(projects.map(project => project.projectKey)).size).toBe(2);
      const createdServers = await account.executeAsPerson('mcp.servers.create', { expectedRevision: catalog.revision,
        entries: projects.map(({ id, projectKey, name, endpoint }) => ({
          entry: { id, name, transport: 'http', env: {}, createdAt: Date.now(), updatedAt: Date.now(),
            remote: { url: endpoint.url, headers: { authorization: { t: 'literal', v: endpoint.headers.authorization } } },
            tools: { default: 'allow_all', overrides: {} } },
          where: { kind: 'replace', rules: [{ target: { t: 'project', projectKey }, enabled: true }] },
        })),
      });
      expect(createdServers).toMatchObject({ ok: true, result: { status: 'updated' } });
      return projects;
    }

    it('saves and independently reopens each Project-scoped MCP entry for the Machine custodian', async () => {
      const projects = await configureProjectMcp(custodian, ['release-control', 'support-control']);
      for (const { id, name, projectKey } of projects) {
        const read = await custodian.execute('mcp.servers.read', { serverId: id });
        expect(read).toMatchObject({ ok: true, result: { status: 'present',
          server: { id, name }, bindings: [{ target: { t: 'project', projectKey }, enabled: true }],
        } });
      }
    });

    it('selects only the admitted Project MCP at a shared working directory (Core F3, U3 and U4, PC-SPINE U1)', async () => {
      // Creating encrypted Project rows needs the Account key. The separate
      // signed-start check exercises a requester on another Account's Machine.
      const projects = await configureProjectMcp(custodian, ['release', 'support']);
      const skillName = 'records-verification';
      const skillBody = 'Use the record ID to verify the result independently.';
      const skillText = `---\nname: ${skillName}\ndescription: Verify a Project record\n---\n${skillBody}\n`;
      const saved = await custodian.executeAsPerson('skills.create', { name: skillName, files: [
        { path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(skillText).toString('base64') },
      ] });
      if (!saved.ok) throw new Error(`Selected skill creation refused: ${saved.errorCode}`);
      const { skillId } = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(saved.result);
      const capabilitySelection = {
        skills: { v: 1, forceIncludeSkillIds: [skillId], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
      };
      const workspaceDir = await realpath(machine.workspaceDir);
      const seenNative = new Set((await readFakeClaudeLogEvents(native.logPath)).map(event => event.invocationId));
      async function expectProjectToolOnNativeOpen(name: string, toolName: string) {
        const invocation = await waitForFakeClaudeInvocation(native.logPath, row => row.mode === 'sdk'
          && row.cwd === workspaceDir && !seenNative.has(row.invocationId));
        seenNative.add(invocation.invocationId);
        await waitFor(async () => (await readFakeClaudeLogEvents(native.logPath)).some(event =>
          event.type === 'runtime_continuity_provider_effect_entered' && event.invocationId === invocation.invocationId),
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'native Project turn ready to use the admitted MCP server' });
        const pluginRoots = invocation.argv.flatMap((arg, index) => arg === '--plugin-dir'
          ? [invocation.argv[index + 1]].filter((root): root is string => typeof root === 'string') : []);
        const deliveredSkills = await Promise.all(pluginRoots.map(root => readFile(join(root, 'skills', skillName, 'SKILL.md'), 'utf8')
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return undefined;
          })));
        expect(deliveredSkills.filter(content => content?.includes(skillBody))).toHaveLength(1);
        // Claude receives an owner-only file during the live process. Inspect its keys
        // and use the exact relay in memory without logging the configuration.
        const advertised = mergeMcpServers(parseMcpConfigs(invocation.argv, true));
        expect(Object.keys(advertised).filter(key => projects.some(project => project.name === key))).toEqual([name]);
        const config = advertised[name];
        if (!isRecord(config) || typeof config.command !== 'string' || !Array.isArray(config.args) || !isRecord(config.env)) {
          throw new Error('Expected the Agent-advertised MCP stdio relay');
        }
        const relay = await connectStdioMcp({ command: config.command, args: config.args.map(String),
          cwd: machine.workspaceDir, env: Object.fromEntries(Object.entries(config.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
        try {
          expect((await relay.client.listTools()).tools.map(tool => tool.name)).toEqual([toolName]);
          await expect(relay.client.callTool({ name: toolName, arguments: {} })).resolves.toMatchObject({
            content: [{ type: 'text', text: `${name} verification record` }],
          });
        } finally { await relay.client.close(); }
      }
      async function completeProjectTurn(runId: string, localInputId: string, name: string, toolName: string) {
        try { await expectProjectToolOnNativeOpen(name, toolName); }
        finally { await writeFile(releaseProjectTurn, 'ready'); }
        expect(await observe(runId, localInputId)).toMatchObject({ ok: true, result: { run: { runId, inputTurns: {
          last: { state: 'completed', inputIds: [localInputId] },
        } } } });
        await unlink(releaseProjectTurn);
      }
      for (const { name, toolName, projectKey } of projects) {
        const projectContext = { projectRef: { serverId: detachedFixture.serverId, projectKey } };
        const localInputId = randomUUID();
        const input = { ...launch(), projectContext, capabilitySelection, localInputId, connectedServices: 'native',
          instructions: `DAEMON_RUNTIME_CONTINUITY_HOLD_${localInputId}` };
        expect(await outsider.executeAsPerson('execution.run.start', input, context())).toMatchObject({ ok: false });
        const result = await custodian.executeAsPerson('execution.run.start', input, context());
        if (!result.ok) throw new Error(`Project Run refused: ${result.errorCode} (${result.failureCause?.phase ?? 'phase unavailable'})`);
        const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
        try {
          await completeProjectTurn(runId, localInputId, name, toolName);
          const warmInput = randomUUID();
          await custodian.withPersonActionClient(async execute => {
            detachedFixture.takeRequestObservations();
            expect(await execute('execution.run.send', { sessionId: null, runId,
              message: 'Read the retained Project again.', delivery: 'prompt', localInputId: warmInput }, context())).toMatchObject({ ok: true });
            expect(await execute('execution.run.get', { sessionId: null, runId, waitForInputId: warmInput }, context()))
              .toMatchObject({ ok: true, result: { run: { inputTurns: { last: { state: 'completed', inputIds: [warmInput] } } } } });
            expect(detachedFixture.takeRequestObservations().filter(({ path }) => path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1
              || path.startsWith(`${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}/`))).toEqual([]);
          });
          const warmInvocations = (await readFakeClaudeLogEvents(native.logPath)).filter(event => event.type === 'invocation'
            && event.mode === 'sdk' && event.cwd === workspaceDir && !seenNative.has(event.invocationId));
          expect(warmInvocations).toEqual([]);

          expect(await stop(runId)).toMatchObject({ ok: true });
          const reopenedInput = randomUUID();
          expect(await custodian.executeAsPerson('execution.run.send', { sessionId: null, runId, resume: true,
            message: `DAEMON_RUNTIME_CONTINUITY_HOLD_${reopenedInput}`, delivery: 'prompt', localInputId: reopenedInput }, context())).toMatchObject({ ok: true });
          await completeProjectTurn(runId, reopenedInput, name, toolName);
        } finally { await stop(runId); }
      }
    });
  });
  it('TS.F.workflow captures Source defaults through a saved Workflow Session launch', async () => {
    const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
    fixture = await startTeamSetupFFixture({ testDir: await mkdtemp(join(tmpdir(), 'team-setup-f-workflow-')),
      serverEnv: features });
    const member = await fixture.createAccount('workflow-member');
    const machine = await fixture.enrollDaemon(member, { env: features });
    await fixture.assertKnownGoodSessionControl(member, machine);
    const profiles = [await createApprovalProfile(member, 'F Workflow first'),
      await createApprovalProfile(member, 'F Workflow second')] as const;
    const createdSource = await member.executeReviewed('projects.sources.create', { serverId: fixture.serverId,
      name: 'Workflow Project defaults', requestKey: 'f-workflow-source' });
    if (!createdSource.ok) throw new Error(`Workflow Source creation refused (${createdSource.errorCode})`);
    let source = ProjectSourcesReadOutputV1Schema.parse(createdSource.result);
    if (!source.ok) throw new Error(`Workflow Source creation refused (${source.error})`);
    let defaultsRevision: number | 'absent' = 'absent';
    const setSourceDefault = async (approvalProfileId: string) => {
      if (!source.ok) throw new Error('Workflow Source is unavailable');
      const updated = await member.executeReviewed('projects.sources.update', { serverId: fixture!.serverId,
        sourceId: source.source.id, expectedRevision: source.source.revision,
        patch: { sessionDefaults: { expectedRevision: defaultsRevision, defaults: { approvalProfileId } } } });
      if (!updated.ok) throw new Error(`Workflow Source update refused (${updated.errorCode})`);
      source = ProjectSourcesReadOutputV1Schema.parse(updated.result);
      if (!source.ok) throw new Error(`Workflow Source update refused (${source.error})`);
      defaultsRevision = source.sessionDefaults?.revision ?? 'absent';
    };
    const projectContext = { sourceRef: { serverId: fixture.serverId, sourceId: source.source.id } };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const authored = await member.executeAsPerson('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Project defaults Session' }, definition: { version: 1,
        defaults: { agentTarget, projectContext, conversation: { kind: 'fresh' }, permissionMode: 'read-only', modelSelection: null,
          connectedServices: null, terminal: { mode: 'plain' } },
        blocks: [{ kind: 'step', id: 'create-session', inputMode: 'none',
          document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      } });
    if (!authored.ok) throw new Error(`Workflow save refused (${authored.errorCode})`);
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(authored.result);
    expect(saved.definition.defaults).toMatchObject({ agentTarget, projectContext });
    const start = async () => {
      const started = await member.executeAsPerson('workflow.run.start', { runId: randomUUID(),
        source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
        executionTarget: { kind: 'session' } }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
          project: { machineId: machine.target.machineId, directory: machine.workspaceDir } } });
      if (!started.ok) throw new Error(`Workflow start refused (${started.errorCode})`);
      const run = WorkflowRunStartResultV1Schema.parse(started.result).run;
      expect(run.machineId).toBe(machine.target.machineId);
      expect(await member.execute('workflow.run.wait', { runId: run.id, conditions: ['terminal'] }))
        .toMatchObject({ ok: true, result: { observation: 'terminal' } });
      const listed = await member.execute('workflow.run.invocations.list', { runId: run.id, includeContent: true });
      if (!listed.ok) throw new Error(`Workflow invocations unavailable (${listed.errorCode})`);
      const details = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails;
      const execution = details?.find(row => row.progress.blockKind === 'step')?.progress.execution;
      if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') throw new Error('Workflow Session correspondence is missing');
      return { sessionId: execution.sessionId, metadata: await member.readSessionMetadata(execution.sessionId) };
    };
    await setSourceDefault(profiles[0]);
    const first = await start();
    expect(first.metadata).toMatchObject({ machineId: machine.target.machineId,
      approvalProfileId: profiles[0], approvalProfileTeamOrGroupDerived: true });
    await setSourceDefault(profiles[1]);
    expect(await member.readSessionMetadata(first.sessionId)).toMatchObject({
      approvalProfileId: profiles[0], approvalProfileTeamOrGroupDerived: true });
    expect((await start()).metadata).toMatchObject({ machineId: machine.target.machineId,
      approvalProfileId: profiles[1], approvalProfileTeamOrGroupDerived: true });
    // The scheduled entry must carry the saved Project frame through admission
    // and the real Workflow executor into native Session creation.
    const triggerResult = await member.executeAsPerson('workflow.trigger.add', {
      workflow: saved.definitionId,
      project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
    });
    if (!triggerResult.ok) throw new Error(`Workflow trigger refused (${triggerResult.errorCode})`);
    const trigger = WorkflowTriggerWriteResultV1Schema.parse(triggerResult.result);
    try {
      expect(await member.executeAsPerson('workflow.trigger.run_now', { automationId: trigger.set.automationId }))
        .toMatchObject({ ok: true });
      let scheduledRunId: string | undefined;
      await waitFor(async () => {
        const history = await member.execute('workflow.run.list', { automationId: trigger.set.automationId });
        if (!history.ok) throw new Error(`Scheduled Workflow history unavailable (${history.errorCode})`);
        scheduledRunId = WorkflowRunListResultV1Schema.parse(history.result).runs[0]?.id;
        return scheduledRunId !== undefined;
      }, { context: 'F Project-default Automation Run appears' });
      if (!scheduledRunId) throw new Error('Scheduled Workflow Run missing');
      expect(await member.execute('workflow.run.wait', { runId: scheduledRunId, conditions: ['terminal'] }))
        .toMatchObject({ ok: true, result: { observation: 'terminal', run: { state: 'succeeded' } } });
      const opened = await member.execute('workflow.run.get', { runId: scheduledRunId });
      if (!opened.ok) throw new Error(`Scheduled Workflow Run unavailable (${opened.errorCode})`);
      const accepted = WorkflowRunGetResultV1Schema.parse(opened.result);
      expect(accepted.authoredDefinition.defaults).toMatchObject({ projectContext });
      expect(accepted.definition.defaults).toMatchObject({ projectContext });
      expect(accepted.acceptedContext.machineId).toBe(machine.target.machineId);
      const invocations = await member.execute('workflow.run.invocations.list', { runId: scheduledRunId, includeContent: true });
      if (!invocations.ok) throw new Error(`Scheduled Workflow invocations unavailable (${invocations.errorCode})`);
      const execution = WorkflowInvocationListResultV1Schema.parse(invocations.result).invocationDetails
        ?.find(row => row.progress.blockKind === 'step')?.progress.execution;
      if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') {
        throw new Error('Scheduled Workflow Session correspondence is missing');
      }
      expect(await member.readSessionMetadata(execution.sessionId)).toMatchObject({
        machineId: machine.target.machineId, approvalProfileId: profiles[1], approvalProfileTeamOrGroupDerived: true,
      });
    } finally {
      expect(await member.executeAsPerson('workflow.trigger.remove', {
        automationId: trigger.set.automationId, triggerId: trigger.triggerId,
      })).toMatchObject({ ok: true });
    }
  });
});

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isRecord } from '@happier-dev/protocol/common/records';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { CREW_DELETE_ACTION_ID_V1, CREW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/sessions';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionInitialTriggerV1Schema, WorkflowTriggerListResultV1Schema, type SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readEncryptedAccountSettingsV2OrEmpty, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'subagents-default-list' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
type Machine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;

// A lead-less Crew is the authored record for a Subagents list.
const gemini = { kind: 'agent', identity: { pluginId: 'happier.agent.gemini', localId: 'gemini' } } as const;
const personal = { rowId: 'account-review', as: 'subagent', label: 'Account reviewer', job: 'Read the release diff' };
const project = { rowId: 'project-review', as: 'subagent', label: 'Project reviewer', job: 'Review the Project change',
  setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(gemini) } } };
const reviewAfterTurn = { target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
  trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } },
} satisfies SessionInitialTriggerV1;

describe('Default Subagents list through the signed CLI Action executor', () => {
  let fixture: TeamSetupFFixture;
  let owner: Account;
  let machine: Machine;
  let logPath: string;

  beforeAll(async () => {
    const testDir = run.testDir('default-subagents');
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: false, captureStartupInstructions: true });
    logPath = native.logPath;
    fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      observeActionRequests: true, advertiseRequestObservationEndpoint: true });
    owner = await fixture.createAccount('default-subagents-author');
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    machine = await fixture.enrollDaemon(owner, { env: {
      HAPPIER_CLAUDE_PATH: native.executablePath,
      HAPPIER_GEMINI_PATH: join(repoRootDir(), 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs'),
      GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
    } });
  });

  afterAll(async () => { await fixture?.stop(); });

  async function createList(name: string, row: typeof personal | typeof project): Promise<string> {
    const created = await owner.executeReviewed('crews.create' as ActionId, { crew: { name, members: [row] } });
    if (!created.ok) {
      console.info('Crew create result:', created.errorCode);
      throw new Error(`crews.create refused: ${created.errorCode}`);
    }
    expect(created.result).toMatchObject({ crewId: expect.any(String) });
    if (created.result === null || typeof created.result !== 'object' || !('crewId' in created.result)
      || typeof created.result.crewId !== 'string') throw new Error('Missing Crew identity');
    return created.result.crewId;
  }

  async function startCode(projectRef?: { serverId: string; projectKey: string }, settings: {
    initialTriggers?: SessionInitialTriggerV1[];
    presetId?: string;
  } = {}): Promise<string> {
    const outcome = await owner.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      ...(projectRef ? { projectContext: { projectRef } } : {}),
      ...settings,
    });
    if (!outcome.ok) throw new Error(`Code start refused: ${outcome.errorCode}`);
    const parsed = SessionSpawnNewActionResultV1Schema.parse(outcome.result);
    if (parsed.type !== 'success') throw new Error(`Code start did not succeed: ${parsed.type}`);
    return parsed.sessionId;
  }

  it('creates an ordinary Session through the same signed start boundary', async () => {
    await fixture.assertKnownGoodMachineControl(owner, machine);
    const sessionId = await startCode();
    expect(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).toMatchObject({ id: sessionId });
  });

  it('receives an ordinary reply from the enrolled Gemini Agent (F12 control)', async () => {
    const started = await fixture.createSessionFromArgv(machine, ['--agent', 'gemini',
      '--env', 'GEMINI_API_KEY=e2e-fake-gemini-api-key', '--permission-mode', 'read-only',
      '--prompt', 'ACP_STUB_USAGE_UPDATE=project-review-control'], 'default-subagents-gemini-control');
    expect(started).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: expect.any(String) } } });
    if (!isRecord(started.data) || !isRecord(started.data.session) || typeof started.data.session.id !== 'string') {
      throw new Error('The Gemini CLI start did not return a Session identity');
    }
    await fixture.assertSessionAgentOutput(owner, started.data.session.id, 'ACP_STUB_USAGE_UPDATE_DONE project-review-control');
  });

  it('saves and reloads a personal Project default through signed Actions', async () => {
    const projectRef = { serverId: fixture.serverId, projectKey: 'release-review-defaults' };
    const key = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    const defaults = { permissionModeByAgentTargetKey: { [key]: 'read-only' } };
    expect(await owner.executeReviewed('projects.organization.update', { projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults },
    })).toMatchObject({ ok: true });
    expect(await owner.execute('projects.sessionDefaults.get', { projectRef }))
      .toMatchObject({ ok: true, result: { personalDefaultsRow: { defaults } } });
  });

  async function readReviewTriggers(sessionId: string) {
    const listed = await owner.execute('workflow.trigger.list', { lifetimeSession: { sessionId } });
    if (!listed.ok) throw new Error(`Session Automations could not be loaded: ${listed.errorCode}`);
    return WorkflowTriggerListResultV1Schema.parse(listed.result).sets
      .filter(set => set.target?.kind === 'workflow' && set.target.ref === reviewAfterTurn.target.ref)
      .flatMap(set => set.triggers);
  }

  it('lists the existing Session automation carried in the signed birth request (F10 control)', async () => {
    const initialTrigger = SessionInitialTriggerV1Schema.parse(reviewAfterTurn);
    const sessionId = await startCode(undefined, { initialTriggers: [initialTrigger] });
    expect(await readReviewTriggers(sessionId)).toEqual([
      expect.objectContaining({ kind: 'sessionLifecycle', events: ['parentTurnCompleted'] }),
    ]);
  });

  it('attaches a shared Role and Preset Automation just once at birth (F10)', async () => {
    const created = await owner.executeReviewed('roles.create', { role: {
      ...BUILT_IN_ROLES_V1.builder, name: 'Release Builder', automations: [reviewAfterTurn],
    } });
    if (!created.ok) throw new Error(`Role with Automations could not be saved: ${created.errorCode}`);
    const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(created.result);
    const presetId = randomUUID();
    const now = Date.now();
    expect(await owner.executeReviewed('session_presets.create' as ActionId, { expectedRevision: 'absent', profile: {
      v: 3, id: presetId, name: 'Build and review', createdAt: now, updatedAt: now,
      startsAs: { kind: 'role', roleId }, automations: [structuredClone(reviewAfterTurn)],
    } })).toMatchObject({ ok: true, result: { status: 'updated' } });

    fixture.takeRequestObservations();
    const sessionId = await startCode(undefined, { presetId });
    expect(await readReviewTriggers(sessionId)).toEqual([
      expect.objectContaining({ kind: 'sessionLifecycle', events: ['parentTurnCompleted'] }),
    ]);
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v3/automations'))
      .toEqual([]);
  });

  it('refuses a deleted winning Project Crew with the New Session request identity and no birth (F14)', async () => {
    const { submitUiSessionSpawnNew } = await import('@happier-tests/ui-action-client');
    const projectRef = { serverId: fixture.serverId, projectKey: 'release-start-defaults-crew' };
    const crewId = await createList('Release reviewers for the Project', project);
    expect(await owner.executeReviewed('projects.organization.update', { projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults: { subagentsCrewId: crewId } },
    })).toMatchObject({ ok: true });
    const working = await startCode(projectRef);
    const roster = readSessionRolesV1(await owner.readSessionMetadata(working))?.crew;
    expect(roster?.source).toMatchObject({ kind: 'project_personal' });
    expect(roster?.rows.map(row => row.rowId)).toEqual([project.rowId]);

    const crew = await owner.execute(CREW_GET_ACTION_ID_V1, { crewId });
    expect(crew).toMatchObject({ ok: true, result: { revision: expect.anything() } });
    if (!crew.ok || !isRecord(crew.result)) throw new Error('The saved default Crew is unavailable to its own Account');
    expect(await owner.executeReviewed(CREW_DELETE_ACTION_ID_V1, { crewId, expectedRevision: crew.result.revision }))
      .toMatchObject({ ok: true, result: { deleted: true } });

    fixture.takeRequestObservations();
    const userAttemptId = randomUUID();
    const refused = await submitUiSessionSpawnNew({ serverUrl: fixture.actionServerApiUrl,
      addressAnchorUrl: fixture.server.baseUrl, accountSecret: owner.auth.accountSigningSeed,
      machineHomeDir: machine.homeDir, userAttemptId,
      input: { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        terminal: { mode: 'plain' }, projectContext: { projectRef } },
    });
    expect(refused).toMatchObject({ ok: false, errorCode: 'crew_not_found', effectAttempted: false });
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
      .toEqual([]);
    expect(refused).toMatchObject({ requestId: userAttemptId });
  });

  it.fails('refuses a deleted winning Project Preset before birth (Presets and Crews U1, U3, U5 and U11, F14)', async () => {
    const projectKey = 'release-start-defaults-preset';
    const projectRef = { serverId: fixture.serverId, projectKey };
    const subagentsCrewId = await createList(`Reviewers for ${projectKey}`, project);
    const startAsPresetId = randomUUID();
    const now = Date.now();
    const preset = await owner.executeReviewed('session_presets.create' as ActionId, { expectedRevision: 'absent', profile: {
      v: 3, id: startAsPresetId, name: `Review for ${projectKey}`, createdAt: now, updatedAt: now,
      startsAs: { kind: 'role', roleId: 'assistant' },
    } });
    expect(preset).toMatchObject({ ok: true, result: { status: 'updated', revision: expect.any(Number) } });
    if (!preset.ok || !isRecord(preset.result)) throw new Error('The saved default Preset could not be created');
    const defaults = { startAsPresetId, subagentsCrewId };
    expect(await owner.executeReviewed('projects.organization.update', { projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults },
    })).toMatchObject({ ok: true });
    expect(await owner.execute('projects.sessionDefaults.get', { projectRef }))
      .toMatchObject({ ok: true, result: { personalDefaultsRow: { defaults } } });
    await startCode(projectRef);

    expect(await owner.executeReviewed('launch_profiles.delete' as ActionId, { id: startAsPresetId, expectedRevision: preset.result.revision }))
      .toMatchObject({ ok: true, result: { status: 'updated' } });
    fixture.takeRequestObservations();
    const refused = await owner.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir }, projectContext: { projectRef } });
    expect(refused).toMatchObject({ ok: false, effectAttempted: false,
      errorCode: expect.stringMatching(/preset.*(?:unavailable|not_shared|not_found)/),
    });
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions'))
      .toEqual([]);
  });

  it('carries the admitted Project Subagents roster into a plain child without reopening the Crew (F12)', async () => {
    const subagentsCrewId = await createList('Project reviewers inherited by children', project);
    const projectRef = { serverId: fixture.serverId, projectKey: 'subagents-project-inheritance' };
    const saved = await owner.executeReviewed('projects.organization.update', { projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults: { subagentsCrewId } },
    });
    expect(saved).toMatchObject({ ok: true });
    const leadId = await startCode(projectRef);
    const retained = readSessionRolesV1(await owner.readSessionMetadata(leadId))?.crew;
    expect(retained?.source).toMatchObject({ kind: 'project_personal' });
    expect(retained?.rows.map(row => row.rowId)).toEqual([project.rowId]);

    fixture.takeRequestObservations();
    const response = await fixture.executeSessionMcpAction(owner, { sessionId: leadId, logPath }, 'session.spawn_new', {
      directory: { kind: 'path', path: machine.workspaceDir },
    });
    if (!response.ok) throw new Error(`The plain child was refused: ${response.errorCode}`);
    const created = SessionSpawnNewActionResultV1Schema.parse(response.result);
    if (created.type !== 'success') throw new Error(`The plain child did not start: ${created.type}`);
    const child = readSessionRolesV1(await owner.readSessionMetadata(created.sessionId));
    expect(child?.crew).toEqual(retained);
    expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'GET'
      && path.split('?')[0] === `/v1/artifacts/${subagentsCrewId}`)).toEqual([]);
  });

  it.fails('selects one list at birth and delivers the Project row without an engine operand (Presets and Crews U11 and U3, F12)', async () => {
    const accountList = await createList('Account list', personal);
    const projectList = await createList('Project list', project);
    const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
    if (!material) throw new Error('The signed Account settings require its Account content material');
    const settings = { baseUrl: fixture.server.baseUrl, token: owner.credentials.token, material };
    const current = await readEncryptedAccountSettingsV2OrEmpty(settings);
    await upsertEncryptedAccountSettingsV2({ ...settings, expectedVersion: current.settingsVersion,
      settings: { ...current.rawSettings, defaultSubagentsCrewId: accountList },
    });

    const projectRef = { serverId: fixture.serverId, projectKey: 'subagents-project' };
    expect(await owner.executeReviewed('projects.organization.update', { projectRef, expectedRevision: 'absent',
      sessionDefaults: { expectedRevision: 'absent', defaults: { subagentsCrewId: projectList } },
    })).toMatchObject({ ok: true });
    const observedListReads = () => fixture.takeRequestObservations().filter(({ method, path }) => method === 'GET'
      && [accountList, projectList].some(id => path.split('?')[0] === `/v1/artifacts/${id}`));
    observedListReads();
    const accountSession = await startCode();
    expect(observedListReads().map(({ path }) => path.split('?')[0])).toEqual([`/v1/artifacts/${accountList}`]);
    const projectSession = await startCode(projectRef);
    expect(observedListReads().map(({ path }) => path.split('?')[0])).toEqual([`/v1/artifacts/${projectList}`]);
    const roster = async (id: string) => {
      const { work } = await owner.readSessionMetadata(id);
      return JSON.stringify(isRecord(work) ? work.sessionRolesV1 ?? null : null);
    };
    const accountRoster = await roster(accountSession);
    const projectRoster = await roster(projectSession);
    expect(accountRoster).toContain(personal.rowId);
    expect(accountRoster).toContain('account');
    expect(accountRoster).not.toContain(project.rowId);
    expect(projectRoster).toContain(project.rowId);
    expect(projectRoster).toContain(projectRef.projectKey);
    expect(projectRoster).not.toContain(personal.rowId);

    // The following evaluation runs as the actual Project Session native Agent.
    const readTurn = () => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, projectSession);
    const previous = await readTurn();
    const actionId = 'subagents.delegate.start';
    const response = await fixture.executeSessionMcpAction(owner, { sessionId: projectSession, logPath }, actionId, {
      sessionId: projectSession, crewRowId: project.rowId, instructions: 'Review the Project change. ACP_STUB_USAGE_UPDATE=project-review-worker',
    });
    const admitted = prepareActionCompletionV1(getActionSpec(actionId).completion, response);
    if (admitted.kind !== 'awaiting') throw new Error(`The default row did not retain a Run: ${admitted.kind}`);
    expect(admitted.state.awaitedRuns).toHaveLength(1);
    const runId = admitted.state.awaitedRuns?.[0]?.runId;
    if (!runId) throw new Error('The default row returned no Run identity');
    await waitFor(async () => {
      const observed = await owner.execute('execution.run.get', { sessionId: projectSession, runId });
      if (!observed.ok) throw new Error(`Project reviewer Run read refused: ${observed.errorCode}`);
      const run = ExecutionRunGetResponseSchema.parse(observed.result);
      if (run.run.status === 'running') return false;
      const target = run.run.backendTarget;
      if (target.kind !== 'builtInAgent') throw new Error('The reviewer did not start a bundled Agent');
      expect(areSameAgentRoutingIdentity(target.agentId,
        buildQualifiedPluginContributionKey(gemini.identity))).toBe(true);
      expect(JSON.stringify(run.latestToolResult)).toContain('ACP_STUB_USAGE_UPDATE_DONE project-review-worker');
      return true;
    }, { context: 'the Project reviewer reaches its selected Gemini Agent' });
    await waitFor(async () => {
      const current = await readTurn();
      return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
    }, { context: 'the delegate Action’s native turn completes' });
    expect(observedListReads()).toEqual([]);
    const startup = (await readFakeClaudeLogEvents(logPath)).filter(event => event.type === 'startup_instructions');
    expect(startup.some(event => typeof event.text === 'string'
      && event.text.includes(project.job) && event.text.includes(project.rowId))).toBe(true);

    const localRole = 'session-review';
    expect(await owner.executeReviewed('session.roles.add', { sessionId: projectSession,
      row: { rowId: localRole, label: 'Session reviewer', as: 'subagent', job: 'Review the session',
        instructions: 'Check the session evidence.' },
    })).toMatchObject({ ok: true, result: { updated: true } });
    observedListReads();
    const child = await fixture.executeSessionMcpAction(owner, { sessionId: projectSession, logPath }, 'session.spawn_new', {
      directory: { kind: 'path', path: machine.workspaceDir },
    });
    if (!child.ok) throw new Error(`Child Session refused: ${child.errorCode}`);
    const born = SessionSpawnNewActionResultV1Schema.parse(child.result);
    if (born.type !== 'success') throw new Error(`Child did not start: ${born.type}`);
    const childRoster = await roster(born.sessionId);
    expect(childRoster).toContain(project.rowId);
    expect(childRoster).toContain(localRole);
    expect(childRoster).not.toContain(personal.rowId);
    expect(observedListReads()).toEqual([]);
  });
});

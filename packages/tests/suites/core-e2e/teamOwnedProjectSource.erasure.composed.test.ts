import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import {
  ProjectSourcesMoveToTeamOutputV1Schema,
  ProjectSourcesReadOutputV1Schema,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'team-owned-project-source-erasure' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
const ownershipPaths = ['created', 'moved'] as const;
const defaults = { permissionModeByAgentTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' } };

function accountId(account: Account): string {
  const id = readAccountIdFromToken(account.credentials.token);
  if (!id) throw new Error('Signed fixture Account has no identity');
  return id;
}

async function invoke(account: Account, actionId: ActionId, input: unknown) {
  const response = await account.executeReviewed(actionId, input);
  if (!response.ok) throw new Error(`${actionId} refused: ${response.errorCode}`);
  return response.result;
}

describe('Project Source lifetime after a creator erases their Account', () => {
  let fixture: TeamSetupFFixture;
  let manager: Account;
  let teamId: string;
  let artifactId: string;
  const testDir = run.testDir('team-project-source-erasure');
  const retiringManagers = new Map<(typeof ownershipPaths)[number], Account>();

  beforeAll(async () => {
    fixture = await startTeamSetupFFixture({
      testDir,
      dbProvider: 'sqlite',
      personActionSurface: 'coreAction',
      observeActionRequests: true,
    });
    manager = await fixture.createAccount('surviving-manager');
    expect((await fixture.claimHomeOwner(manager)).result.status).toBe('claimed');
    teamId = TeamCreationResultV1Schema.parse(await invoke(manager, 'teams.create', {
      v: 1, name: 'Release project owners', requestKey: randomUUID(), initialOwnerAccountId: accountId(manager),
    })).id;
    for (const variant of ownershipPaths) {
      const retiring = await fixture.createAccount(`team-source-${variant}`);
      await invoke(manager, 'teams.members.add', {
        v: 1, teamId, role: 'admin', accountId: accountId(retiring), historyAccess: 'all_existing',
      });
      retiringManagers.set(variant, retiring);
    }
    artifactId = ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke(manager, 'artifact.create', {
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Release project context' },
      body: JSON.stringify({ v: 1, markdown: 'Ship the approved release.', createdAtMs: 1, updatedAtMs: 1 }),
    })).artifactId;
    await invoke(manager, 'artifact.access.grants.set', {
      artifactId, principal: { kind: 'team', teamId }, accessLevel: 'view',
    });
  });

  afterAll(async () => fixture?.stop());

  async function createSource(creator: Account, name: string, owner: { kind: 'team'; teamId: string } | { kind: 'account'; accountId: string }) {
    const result = ProjectSourcesReadOutputV1Schema.parse(await invoke(creator, 'projects.sources.create', {
      serverId: fixture.serverId, name, requestKey: randomUUID(), owner,
    }));
    if (!result.ok) throw new Error(`Source create refused: ${result.error}`);
    return result.source;
  }

  async function readSource(reader: Account, sourceId: string) {
    const result = ProjectSourcesReadOutputV1Schema.parse(await invoke(reader, 'projects.sources.read', {
      serverId: fixture.serverId, sourceId,
    }));
    if (!result.ok) throw new Error(`Source no longer readable: ${result.error}`);
    return result;
  }

  async function erase(account: Account) {
    expect(await manager.execute('home.accounts.delete', { accountId: accountId(account) }, {
      presentUserConfirmation: { actionId: 'home.accounts.delete' },
    })).toMatchObject({ ok: true, result: { status: 'deleted' } });
    const response = await fetch(new URL('/v1/account/settings', fixture.server.baseUrl), {
      headers: { Authorization: `Bearer ${account.auth.token}` },
    });
    expect(response.status).toBe(401);
  }

  async function createEnvironment(author: Account, sourceId: string, machineId: string) {
    const created = await author.executeAsPerson('deployments.environments.create', {
      serverId: fixture.serverId, projectSourceId: sourceId, requestKey: randomUUID(),
      name: 'Release review', retainPreviousDeployments: 1,
      definition: { from: 'compose', document: JSON.stringify({ services: { app: { image: 'example.invalid/review:latest' } } }),
        profiles: [], services: ['app'] },
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      controllerMachineId: machineId, buildMachineId: machineId,
    });
    if (!created.ok) throw new Error(`Environment creation refused: ${created.errorCode}`);
    const environment = DeploymentActionOutputSchemasV1['deployments.environments.create'].parse(created.result);
    if (!('ok' in environment) || !environment.ok) throw new Error('The Environment did not settle from its reviewed creation');
    return environment.environmentId;
  }

  async function readEnvironment(reader: Account, environmentId: string) {
    return DeploymentActionOutputSchemasV1['deployments.environments.get'].parse(
      await invoke(reader, 'deployments.environments.get', { serverId: fixture.serverId, environmentId }),
    );
  }

  it('admits private Source context and defaults into one native Session before Account erasure', async () => {
    const retiring = await fixture.createAccount('personal-source-control');
    const source = await createSource(retiring, 'Private checkout', { kind: 'account', accountId: accountId(retiring) });
    const markdown = 'Review the private release verification checklist.';
    const privateDoc = ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke(retiring, 'artifact.create', {
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Private release context' },
      body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }),
    }));
    const attachment = { purpose: 'context', entry: {
      id: 'private-release-context', ref: { kind: 'doc', artifactId: privateDoc.artifactId }, enabled: true, placement: 'system_append',
    } };
    expect(await invoke(retiring, 'projects.sources.update', {
      serverId: fixture.serverId, sourceId: source.id, expectedRevision: source.revision,
      patch: { attachment: { kind: 'attach', attachment }, sessionDefaults: { expectedRevision: 'absent', defaults } },
    })).toMatchObject({ ok: true, source: { owner: { kind: 'account', accountId: accountId(retiring) }, attachments: [attachment] } });
    expect(await readSource(retiring, source.id)).toMatchObject({ source: { attachments: [attachment] }, sessionDefaults: { defaults } });
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(retiring, 'artifact.get', {
      artifactId: privateDoc.artifactId,
    }))).toMatchObject({ artifact: { body: expect.stringContaining(markdown) } });

    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'private-source-native'),
      captureEnvironmentKeys: [], logFullStdin: true });
    const machine = await fixture.enrollDaemon(retiring, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const environmentId = await createEnvironment(retiring, source.id, machine.target.machineId);
    expect(await readEnvironment(retiring, environmentId)).toMatchObject({ ok: true,
      environment: { id: environmentId, projectSourceId: source.id } });
    const created = await retiring.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      projectContext: { sourceRef: { serverId: fixture.serverId, sourceId: source.id } },
    });
    if (!created.ok) throw new Error(`Private Source start refused: ${created.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(created.result);
    if (session.type !== 'success') throw new Error(`Private Source start settled ${session.type}`);
    expect(await retiring.readSessionMetadata(session.sessionId)).toMatchObject({ permissionMode: 'read-only' });
    const execute = await fixture.resolveSessionControlExecute(retiring, machine);
    const prompt = 'Check the release evidence in the private Project.';
    expect(await execute('session.message.send', { sessionId: session.sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForFakeClaudeUserText(native.logPath, text => text.includes(prompt));
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, retiring.auth.token, session.sessionId))
      .latestTurnStatus === 'completed', { context: 'the private Source Session completes its native turn', intervalMs: 1_000 });
    await erase(retiring);
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(manager, 'artifact.get', { artifactId })))
      .toMatchObject({ artifact: { header: { title: 'Release project context' } } });
  });

  it.fails.each(ownershipPaths)('reopens a %s Team Source and its context after creator erasure (Team U2)', async variant => {
    const retiring = retiringManagers.get(variant);
    if (!retiring) throw new Error('The creator must be a Team admin before the context document is shared');
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(retiring, 'artifact.get', { artifactId })))
      .toMatchObject({ artifact: { header: { title: 'Release project context' } } });
    const owner = { kind: 'team', teamId } as const;
    const made = await createSource(retiring, `Team project ${variant}`,
      variant === 'created' ? owner : { kind: 'account', accountId: accountId(retiring) });
    const source = variant === 'moved'
      ? await retiring.withPersonActionClient(async execute => {
          const response = await execute('projects.sources.moveToTeam', {
            serverId: fixture.serverId, sourceId: made.id, expectedRevision: made.revision, teamId, requestKey: randomUUID(),
          }, { presentUserConfirmation: { actionId: 'projects.sources.moveToTeam' } });
          if (!response.ok) throw new Error(`Source Move refused: ${response.errorCode}`);
          const moved = ProjectSourcesMoveToTeamOutputV1Schema.parse(response.result);
          if (!('kind' in moved) || moved.kind !== 'completed') throw new Error('Source Move did not complete');
          return moved.source;
        })
      : made;
    const attachment = { purpose: 'context', entry: {
      id: 'release-context', ref: { kind: 'doc', artifactId }, enabled: true, placement: 'system_append',
    } };
    const updated = ProjectSourcesReadOutputV1Schema.parse(await invoke(retiring, 'projects.sources.update', {
      serverId: fixture.serverId, sourceId: source.id, expectedRevision: source.revision,
      patch: { attachment: { kind: 'attach', attachment }, sessionDefaults: { expectedRevision: 'absent', defaults } },
    }));
    if (!updated.ok) throw new Error(`Source context and defaults update refused: ${updated.error}`);
    const before = await readSource(manager, source.id);
    expect(before).toMatchObject({ source: { owner, attachments: [attachment] }, sessionDefaults: { defaults } });

    await erase(retiring);
    fixture.takeRequestObservations();
    const reopened = await readSource(manager, source.id);
    expect(reopened).toMatchObject({
      source: { id: source.id, owner, attachments: [attachment] },
      sessionDefaults: before.sessionDefaults,
    });
    expect(fixture.takeRequestObservations().filter(({ method }) => ['PUT', 'PATCH', 'DELETE'].includes(method))).toEqual([]);
  });

  it.fails('retains the Team Source and its independently managed Environment after creator erasure (Team U2)', async () => {
    const retiring = await fixture.createAccount('team-deployment-source-creator');
    await invoke(manager, 'teams.members.add', { v: 1, teamId, role: 'admin', accountId: accountId(retiring), historyAccess: 'all_existing' });
    const owner = { kind: 'team', teamId } as const;
    const source = await createSource(retiring, 'Team release deployment', owner);
    const machine = await fixture.enrollDaemon(manager);
    expect(await manager.executeAsPerson('machines.access.grant.set', {
      ...machine.target, principal: owner, level: 'view',
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const environmentId = await createEnvironment(manager, source.id, machine.target.machineId);
    const before = await readEnvironment(manager, environmentId);
    expect(before).toMatchObject({ ok: true, environment: { id: environmentId, projectSourceId: source.id } });
    await erase(retiring);
    expect(await readSource(manager, source.id)).toMatchObject({ source: { id: source.id, owner } });
    expect(await readEnvironment(manager, environmentId)).toEqual(before);
  });

  describe('Team Project defaults on a shared Machine (F14)', () => {
    let creator: Account;
    let requester: Account;
    let outsider: Account;
    let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
    let nativeLog: string;
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const targetKey = buildBackendTargetKeyV2(agentTarget);
    const startOnMachine = () => ({
      executionTarget: machine.target, agentTarget,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
      connectedServices: { v: 2, bindingsByServiceId: {} },
    });

    beforeAll(async () => {
      creator = await fixture.createAccount('project-defaults-creator');
      requester = await fixture.createAccount('project-defaults-requester');
      outsider = await fixture.createAccount('project-defaults-outsider');
      for (const [member, role] of [[creator, 'admin'], [requester, 'member']] as const) {
        await invoke(manager, 'teams.members.add', { v: 1, teamId, role, accountId: accountId(member), historyAccess: 'all_existing' });
      }
      // The installed Account can share its Machine with the requester through a different Team.
      const machineTeam = TeamCreationResultV1Schema.parse(await invoke(manager, 'teams.create', {
        v: 1, name: 'Machine collaborators', requestKey: randomUUID(), initialOwnerAccountId: accountId(manager),
      }));
      for (const member of [outsider, requester]) {
        await invoke(manager, 'teams.members.add', { v: 1, teamId: machineTeam.id, role: 'member',
          accountId: accountId(member), historyAccess: 'all_existing' });
      }
      const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'team-project-defaults-native'),
        captureEnvironmentKeys: [], captureStartupInstructions: true, logFullStdin: true });
      nativeLog = native.logPath;
      machine = await fixture.enrollDaemon(outsider, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
      const granted = await outsider.executeAsPerson('machines.access.grant.set', {
        ...machine.target, principal: { kind: 'account', accountId: accountId(requester) }, level: 'view',
      });
      expect(granted, JSON.stringify(granted)).toMatchObject({ ok: true, result: { kind: 'saved' } });
      const readGrant = async () => MachineAccessGrantsListResponseV1Schema.parse(
        await invoke(requester, 'machines.access.grants.list', machine.target),
      );
      if ((await readGrant()).access.accessState === 'key_pending') {
        expect(await outsider.executeAsPerson('machines.access.prepareKeys', machine.target)).toMatchObject({ ok: true });
      }
      expect((await readGrant()).access.accessState).toBe('ready');
    }, 0);

    it('admits the outsider on the same Machine when no Project is requested', async () => {
      const result = await outsider.executeAsPerson('session.spawn_new', startOnMachine());
      if (!result.ok) throw new Error(`The independent Machine start refused: ${result.errorCode}`);
      const birth = SessionSpawnNewActionResultV1Schema.parse(result.result);
      if (birth.type !== 'success') throw new Error(`The independent Machine start settled ${birth.type}`);
      expect(await outsider.readSessionMetadata(birth.sessionId)).toMatchObject({ machineId: machine.target.machineId });
    });

    it.fails('starts with the selected Team Preset and delegates a native turn to the selected Crew after creator erasure (Team U2/U3 and Presets and Crews U1/U3/U5/U11)', async () => {
      const owner = { kind: 'team', teamId } as const;
      const source = await createSource(creator, 'Release shared Project', owner);
      const now = Date.now();
      const startAsPresetId = randomUUID();
      fixture.takeRequestObservations();
      expect(await invoke(creator, 'session_presets.create' as ActionId, { owner, expectedRevision: 'absent', profile: {
        v: 3, id: startAsPresetId, name: 'Release review', createdAt: now, updatedAt: now,
        startsAs: { kind: 'role', roleId: 'assistant' },
        defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
      } })).toMatchObject({ status: 'updated', id: startAsPresetId });
      const presetWrites = fixture.takeRequestObservations().filter(({ method }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method));
      expect(presetWrites.filter(({ path }) => path === '/v1/artifacts')).toHaveLength(1);
      expect(presetWrites.filter(({ path }) => path.startsWith('/v1/account/settings'))).toEqual([]);

      async function createCrew(name: string, job: string) {
        const row = { rowId: randomUUID(), as: 'subagent', label: name, job };
        const crew = await invoke(creator, 'crews.create' as ActionId, { owner, crew: { name, members: [row] } });
        if (!isRecord(crew) || typeof crew.crewId !== 'string') throw new Error('Crew creation omitted its identity');
        return { id: crew.crewId, row };
      }
      const projectCrew = await createCrew('Project implementers', 'Check the implementation');
      const defaultCrew = await createCrew('Release reviewers', 'Check the release evidence');
      const sourceDefaults = { permissionModeByAgentTargetKey: { [targetKey]: 'default' },
        startAsPresetId, subagentsCrewId: defaultCrew.id };
      let revision = source.revision;
      for (const crewId of [projectCrew.id, defaultCrew.id]) {
        const update = ProjectSourcesReadOutputV1Schema.parse(await invoke(creator, 'projects.sources.update', {
          serverId: fixture.serverId, sourceId: source.id, expectedRevision: revision,
          patch: { attachment: { kind: 'attach', attachment: { purpose: 'crew', ref: { kind: 'crew', artifactId: crewId } } },
            ...(crewId === defaultCrew.id ? { sessionDefaults: { expectedRevision: 'absent', defaults: sourceDefaults } } : {}) },
        }));
        if (!update.ok) throw new Error(`Attaching the Team Crew refused: ${update.error}`);
        revision = update.source.revision;
      }
      await erase(creator);
      const live = await readSource(requester, source.id);
      expect(live).toMatchObject({ source: { owner, revision, attachments: [projectCrew.id, defaultCrew.id].map(artifactId =>
        ({ purpose: 'crew', ref: { kind: 'crew', artifactId } })) }, sessionDefaults: { defaults: sourceDefaults } });

      const sourceRef = { serverId: fixture.serverId, sourceId: source.id };
      const start = { ...startOnMachine(), projectContext: { sourceRef } };
      expect(ProjectSourcesReadOutputV1Schema.parse(await invoke(outsider, 'projects.sources.read', sourceRef)))
        .toEqual({ ok: false, error: 'source_unavailable' });
      fixture.takeRequestObservations();
      expect(await outsider.executeAsPerson('session.spawn_new', start))
        .toMatchObject({ ok: false, errorCode: 'source_unavailable', effectAttempted: false });
      expect(fixture.takeRequestObservations().filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toEqual([]);
      expect(await readSource(requester, source.id)).toEqual(live);
      fixture.takeRequestObservations();
      const result = await requester.executeAsPerson('session.spawn_new', start);
      if (!result.ok) throw new Error(`Team Project start refused: ${result.errorCode}`);
      const session = SessionSpawnNewActionResultV1Schema.parse(result.result);
      if (session.type !== 'success') throw new Error(`Team Project start settled ${session.type}`);
      const metadata = await requester.readSessionMetadata(session.sessionId);
      expect(metadata).toMatchObject({ machineId: machine.target.machineId, permissionMode: 'read-only' });
      expect(readSessionCreationCorrespondence(metadata)?.recipe).toMatchObject({
        profileId: startAsPresetId, requestedPermissionMode: 'read-only',
      });
      const requests = fixture.takeRequestObservations();
      expect(requests.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions')).toHaveLength(1);
      expect(requests.filter(({ path }) => path.includes(`/accounts/${accountId(creator)}/`))).toEqual([]);
      const actionId = 'subagents.delegate.start';
      const outcome = await fixture.executeSessionMcpAction(requester, { sessionId: session.sessionId, logPath: nativeLog }, actionId, {
        sessionId: session.sessionId, crewRowId: defaultCrew.row.rowId, instructions: 'Summarize what you find.',
      });
      const completion = prepareActionCompletionV1(getActionSpec(actionId).completion, outcome);
      if (completion.kind !== 'awaiting') throw new Error(`The selected Crew did not admit its Run: ${JSON.stringify(outcome)}`);
      expect(completion.state.awaitedRuns).toEqual([expect.objectContaining({ runId: expect.any(String) })]);
      const [run] = completion.state.awaitedRuns ?? [];
      if (!run) throw new Error('The selected Crew did not retain a Run identity');
      expect(await requester.execute('execution.run.get', { sessionId: session.sessionId, runId: run.runId }))
        .toMatchObject({ ok: true, result: { run: { runId: run.runId } } });
      const startup = (await readFakeClaudeLogEvents(nativeLog)).filter(event => event.type === 'startup_instructions');
      expect(startup.some(event => typeof event.text === 'string'
        && event.text.includes(defaultCrew.row.rowId) && event.text.includes(defaultCrew.row.job)
        && !event.text.includes(projectCrew.row.rowId))).toBe(true);
      await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, requester.auth.token, session.sessionId))
        .latestTurnStatus === 'completed', { context: 'the Team Project completes a native turn for its requester', intervalMs: 1_000 });
    });
  });
});

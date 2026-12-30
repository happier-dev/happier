import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SessionSectionResultV1Schema,
  SessionSectionSetResultV1Schema,
  SessionSectionsArchiveResultV1Schema,
  SessionSectionsDeleteResultV1Schema,
  SessionSectionsListResultV1Schema,
} from '@happier-dev/protocol/actions/sessionFolders';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SESSION_FOLDER_MAX_DEPTH, type SessionFolderWorkspaceRefV1 } from '@happier-dev/protocol/sessions/folders/folderSettings';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 } from '@happier-dev/protocol/sessions/organization/batch';
import { readSessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'session-folders-tree' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
type Execute = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;

describe('Session Folders through the CLI and native Agent Actions', () => {
  let fixture: TeamSetupFFixture;
  let account: Account;
  let prepareSession: ReturnType<TeamSetupFFixture['prepareSessionControl']>;
  let agentLogPath: string;

  beforeAll(async () => {
    const testDir = run.testDir('signed-folder-actions');
    fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', observeActionRequests: true,
      advertiseRequestObservationEndpoint: true });
    const shim = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
      invocationId: 'native-folder-actions', captureEnvironmentKeys: [], logFullStdin: false });
    agentLogPath = shim.logPath;
    account = await fixture.createAccount('folder-owner');
    expect((await fixture.claimHomeOwner(account)).result.status).toBe('claimed');
    prepareSession = fixture.prepareSessionControl(account, { env: { HAPPIER_CLAUDE_PATH: shim.executablePath } });
  });

  beforeAll(async () => { await prepareSession(); });

  afterAll(async () => { await fixture?.stop(); });

  const createFolderSession = async () => {
    const machine = await prepareSession();
    return fixture.assertKnownGoodSessionControl(account, machine);
  };

  const person: Execute = (actionId, input) => account.executeReviewed(actionId, input);
  async function invoke(execute: Execute, actionId: ActionId, input: unknown) {
    const outcome = await execute(actionId, input);
    if (!outcome.ok) throw new Error(`${actionId} refused (${outcome.errorCode})`);
    return outcome.result;
  }

  const createFolder = async (execute: Execute, name: string, parentId?: string) => SessionSectionResultV1Schema.parse(
    await invoke(execute, 'session.folders.create', { name, ...(parentId ? { parentId } : {}) }),
  ).folder;
  const list = async (execute: Execute) => SessionSectionsListResultV1Schema.parse(
    await invoke(execute, 'session.folders.list', {}),
  ).folders;

  const organizationWrites = (observations = fixture.takeRequestObservations()) => observations.filter(({ method, path }) =>
    method !== 'GET' && path.startsWith('/v2/session-organization/'),
  );

  it('reopens the Section and two nested Folders with both Sessions filed by one write', async () => {
    const [first, second] = await Promise.all(
      Array.from({ length: 2 }, createFolderSession),
    );
    fixture.takeRequestObservations();
    const section = await createFolder(person, 'Release');
    const folder = await createFolder(person, 'Evidence', section.folderId);
    const child = await createFolder(person, 'Approved', folder.folderId);
    expect(organizationWrites()).toEqual(Array.from({ length: 3 }, () =>
      expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })));
    const sessionIds = [first.sessionId, second.sessionId];
    expect(await invoke(person, 'session.folder.set', { sessionIds, folderId: child.folderId })).toMatchObject({
      results: sessionIds.map(sessionId => ({ ok: true, sessionId, folderId: child.folderId })),
    });
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 })]);
    const savedTree = expect.arrayContaining([
      expect.objectContaining({ folderId: section.folderId, parentId: null,
        displayState: { status: 'available', value: { name: 'Release', icon: null } } }),
      expect.objectContaining({ folderId: folder.folderId, parentId: section.folderId }),
      expect.objectContaining({ folderId: child.folderId, parentId: folder.folderId }),
    ]);
    expect(await list(person)).toEqual(savedTree);
    expect(await list(person)).toEqual(savedTree);
    const snapshot = await fetch(`${fixture.server.baseUrl}/v2/session-organization?includeAllFolderAssignments=true`, {
      headers: { authorization: `Bearer ${account.auth.token}` },
    });
    expect(snapshot.status).toBe(200);
    expect(SessionOrganizationSnapshotResponseSchema.parse(await snapshot.json()).snapshot.folderAssignments)
      .toEqual(expect.arrayContaining(sessionIds.map(sessionId => ({ sessionId, folderId: child.folderId }))));
    expect(organizationWrites()).toEqual([]);
  });

  it('archives the selected subtree and moves its contents up when deleting a nested folder', async () => {
    const root = await createFolder(person, 'Archive requests');
    const nested = await createFolder(person, 'Completed work', root.folderId);
    const unaffected = await createFolder(person, 'Active work');
    const [rootSession, nestedSession, outsideSession] = await Promise.all(
      Array.from({ length: 3 }, createFolderSession),
    );
    for (const [{ sessionId }, folderId] of [
      [rootSession, root.folderId], [nestedSession, nested.folderId], [outsideSession, unaffected.folderId],
    ] as const) {
      expect(await invoke(person, 'session.folder.set', { sessionIds: [sessionId], folderId })).toMatchObject({
        results: [{ ok: true, sessionId, folderId }],
      });
    }

    fixture.takeRequestObservations();
    const archived = SessionSectionsArchiveResultV1Schema.parse(await invoke(person, 'session.folders.archive', {
      folderId: root.folderId,
    }));
    const sessionIds = [rootSession.sessionId, nestedSession.sessionId];
    expect(archived.failures).toEqual([]);
    expect(archived.unknownSessionIds).toEqual([]);
    expect(new Set(archived.archivedSessionIds)).toEqual(new Set(sessionIds));
    const archiveRequests = fixture.takeRequestObservations().filter(({ method, path }) =>
      method === 'POST' && /^\/v2\/sessions\/[^/]+\/archive$/.test(path),
    );
    const archivePaths = sessionIds.map(id => `/v2/sessions/${id}/archive`).sort();
    expect([...new Set(archiveRequests.map(({ path }) => path))].sort()).toEqual(archivePaths);
    // Active Sessions can refuse the first attempt while the CLI stops them.
    expect(archiveRequests.filter(({ statusCode }) => statusCode === 200).map(({ path }) => path).sort())
      .toEqual(archivePaths);
    for (const id of sessionIds) {
      expect(await fetchSessionV2(fixture.server.baseUrl, account.auth.token, id))
        .toMatchObject({ archivedAt: expect.any(Number) });
    }
    expect(await fetchSessionV2(fixture.server.baseUrl, account.auth.token, outsideSession.sessionId))
      .toMatchObject({ archivedAt: null });

    const retained = await createFolder(person, 'Retained history', nested.folderId);
    fixture.takeRequestObservations();
    expect(SessionSectionsDeleteResultV1Schema.parse(await invoke(person, 'session.folders.delete', {
      folderId: nested.folderId,
    }))).toEqual({ folderId: nested.folderId, removed: true, affectedAssignmentCount: 1 });
    expect(organizationWrites()).toEqual([expect.objectContaining({
      method: 'DELETE', path: `/v2/session-organization/folders/${encodeURIComponent(nested.folderId)}`,
    })]);
    const afterDelete = await list(person);
    expect(afterDelete).toContainEqual(expect.objectContaining({
      folderId: retained.folderId, parentId: root.folderId, displayState: retained.displayState,
    }));
    expect(afterDelete.find(({ folderId }) => folderId === nested.folderId)).toBeUndefined();
    const reopened = await fetch(`${fixture.server.baseUrl}/v2/session-organization?includeAllFolderAssignments=true`, {
      headers: { authorization: `Bearer ${account.auth.token}` },
    });
    expect(reopened.status).toBe(200);
    expect(SessionOrganizationSnapshotResponseSchema.parse(await reopened.json()).snapshot.folderAssignments)
      .toEqual(expect.arrayContaining([
        { sessionId: nestedSession.sessionId, folderId: root.folderId },
        { sessionId: outsideSession.sessionId, folderId: unaffected.folderId },
      ]));
    expect(organizationWrites()).toEqual([]);
  });

  it('opens the actual Folder parent chain from a native Agent without writing', async () => {
    const { sessionControl } = await prepareSession();
    const section = await createFolder(person, 'Native filing control');
    const child = await createFolder(person, 'Prepared for review', section.folderId);
    fixture.takeRequestObservations();
    const native: Execute = (actionId, input) => fixture.executeSessionMcpAction(account,
      { sessionId: sessionControl.sessionId, logPath: agentLogPath }, actionId, input);
    expect(await list(native)).toEqual(expect.arrayContaining([section, child]));
    const observations = fixture.takeRequestObservations();
    expect(observations.filter(({ path }) => path.split('?')[0] === '/v2/session-organization'))
      .toEqual([expect.objectContaining({ method: 'POST' })]);
    expect(organizationWrites(observations)).toEqual([]);
  });

  it('files only the requested Session through the native Agent and reopens its assignment', async () => {
    const machine = await prepareSession();
    const execute = await fixture.resolveSessionControlExecute(account, machine);
    const spawned = SessionSpawnNewActionResultV1Schema.parse(await invoke(execute, 'session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'default', approvalProfileId: null,
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    if (spawned.type !== 'success') throw new Error(`Native filing Session did not start (${spawned.type})`);
    const { sessionId } = spawned;
    const section = await createFolder(person, 'Native filing requests');
    const child = await createFolder(person, 'Requested folder', section.folderId);
    const neighbor = await createFolder(person, 'Other work', section.folderId);
    const target = await createFolderSession();
    const unaffected = await createFolderSession();
    await invoke(person, 'session.folder.set', { sessionIds: [unaffected.sessionId], folderId: neighbor.folderId });
    const native: Execute = (actionId, input) => fixture.executeSessionMcpAction(account,
      { sessionId, logPath: agentLogPath }, actionId, input);

    fixture.takeRequestObservations();
    expect(SessionSectionSetResultV1Schema.parse(await invoke(native, 'session.folder.set', {
      sessionIds: [target.sessionId], folderId: child.folderId,
    }))).toEqual({ results: [{ sessionId: target.sessionId, ok: true,
      folderId: child.folderId, previousFolderId: null }] });
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 })]);

    const reopened = await fetch(`${fixture.server.baseUrl}/v2/session-organization?includeAllFolderAssignments=true`, {
      headers: { authorization: `Bearer ${account.auth.token}` },
    });
    expect(reopened.status).toBe(200);
    const { folderAssignments } = SessionOrganizationSnapshotResponseSchema.parse(await reopened.json()).snapshot;
    expect(folderAssignments).toEqual(expect.arrayContaining([
      { sessionId: target.sessionId, folderId: child.folderId },
      { sessionId: unaffected.sessionId, folderId: neighbor.folderId },
    ]));
    expect(folderAssignments.some(assignment => assignment.sessionId === sessionId)).toBe(false);
    expect(organizationWrites()).toEqual([]);
  });

  it('creates and files a nested tree through successive native Agent Actions', async () => {
    const machine = await prepareSession();
    const second = machine.sessionControl;
    const first = await fixture.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });
    const readTurn = () => fetchSessionV2(fixture.server.baseUrl, account.auth.token, first.sessionId);
    const native: Execute = async (actionId, input) => {
      const previousTurn = await readTurn();
      try {
        const result = await fixture.executeSessionMcpAction(account,
          { sessionId: first.sessionId, logPath: agentLogPath }, actionId, input);
        // The vendor records the Action reply before emitting the final message.
        // Wait for that turn to finish before sending a new Action to the Agent.
        await waitFor(async () => {
          const current = await readTurn();
          return current.latestTurnId !== previousTurn.latestTurnId && current.latestTurnStatus === 'completed';
        }, { context: `${actionId} native filing turn completes` });
        return result;
      } catch (error) {
        const current = await readTurn().catch(() => undefined);
        const events = await readFakeClaudeLogEvents(agentLogPath).catch(() => []);
        const eventTypes = events.map(({ type }) => type);
        throw new Error(`${actionId} native filing failed (turn=${current?.latestTurnStatus}, pending=${current?.pendingCount}, events=${JSON.stringify(eventTypes)})`, { cause: error });
      }
    };

    const section = await createFolder(person, 'Agent files');
    fixture.takeRequestObservations();
    expect(await list(native)).toContainEqual(section);
    expect(organizationWrites()).toEqual([]);
    const folder = await createFolder(native, 'Current', section.folderId);
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })]);
    const child = await createFolder(native, 'Hotfixes', folder.folderId);
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })]);
    expect(child.parentId).toBe(folder.folderId);
    expect(folder.parentId).toBe(section.folderId);
    expect(await list(person)).toEqual(expect.arrayContaining([section, folder, child]));

    fixture.takeRequestObservations();
    const sessionIds = [first.sessionId, second.sessionId];
    const filed = SessionSectionSetResultV1Schema.parse(await invoke(native, 'session.folder.set', {
      sessionIds, folderId: child.folderId,
    }));
    expect(filed).toEqual({ results: sessionIds.map(sessionId => ({ sessionId, ok: true,
      folderId: child.folderId, previousFolderId: null })) });
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 })]);

    expect(await list(native)).toEqual(expect.arrayContaining([section, folder, child]));
    expect(organizationWrites()).toEqual([]);

    const neighbor = await createFolder(person, 'Trunk', section.folderId);
    fixture.takeRequestObservations();
    await invoke(native, 'session.folders.update', { folderId: child.folderId, parentId: neighbor.folderId, name: 'Ready' });
    expect(await list(person)).toContainEqual(expect.objectContaining({ folderId: child.folderId, parentId: neighbor.folderId,
      displayState: { status: 'available', value: { name: 'Ready', icon: null } } }));
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })]);

    await invoke(native, 'session.folders.reorder', { folderId: neighbor.folderId, beforeFolderId: folder.folderId });
    expect((await list(person)).filter(row => row.parentId === section.folderId).map(row => row.folderId))
      .toEqual([neighbor.folderId, folder.folderId]);

    const cleared = SessionSectionSetResultV1Schema.parse(await invoke(native, 'session.folder.set', {
      sessionIds: [first.sessionId], folderId: null,
    }));
    if (!('results' in cleared)) throw new Error('Expected native Session filing receipt');
    expect(cleared.results).toEqual([{ sessionId: first.sessionId, ok: true, folderId: null, previousFolderId: child.folderId }]);
    const receipt = cleared.results[0];
    if (!receipt?.ok) throw new Error('Missing native clear receipt');
    expect(await invoke(native, 'session.folder.set', { sessionIds: [receipt.sessionId], folderId: receipt.previousFolderId }))
      .toEqual({ results: [{ sessionId: first.sessionId, ok: true, folderId: child.folderId, previousFolderId: null }] });

    const beforeCycle = await list(person);
    expect(await native('session.folders.update', { folderId: neighbor.folderId, parentId: child.folderId }))
      .toMatchObject({ ok: false, errorCode: 'invalid-parent-folder' });
    expect(await list(person)).toEqual(beforeCycle);
    // Section, Trunk and Ready hold depths 1-3; fill the tree to the maximum depth.
    let parentId = child.folderId;
    for (let depth = 3; depth < SESSION_FOLDER_MAX_DEPTH; depth++) {
      parentId = (await createFolder(person, `Depth ${depth + 1}`, parentId)).folderId;
    }
    const beforeTooDeep = await list(person);
    expect(await native('session.folders.create', { name: 'Too deep', parentId }))
      .toMatchObject({ ok: false, errorCode: 'invalid-parent-folder' });
    expect(await list(person)).toEqual(beforeTooDeep);

    expect(await invoke(native, 'session.folders.delete', { folderId: neighbor.folderId }))
      .toMatchObject({ removed: true, folderId: neighbor.folderId });
    const reopenedFolders = await list(person);
    expect(reopenedFolders.some(row => row.folderId === neighbor.folderId)).toBe(false);
    expect(reopenedFolders).toContainEqual(expect.objectContaining({ folderId: child.folderId, parentId: section.folderId }));
    const readback = await fetch(`${fixture.server.baseUrl}/v2/session-organization?includeAllFolderAssignments=true`, {
      headers: { authorization: `Bearer ${account.auth.token}` },
    });
    expect(readback.status).toBe(200);
    const { folderAssignments } = SessionOrganizationSnapshotResponseSchema.parse(await readback.json()).snapshot;
    expect(folderAssignments).toEqual(expect.arrayContaining(sessionIds.map(sessionId => ({ sessionId, folderId: child.folderId }))));
  });

  it('accepts a Session only inside its own Project folder', async () => {
    const machine = await prepareSession();
    const { sessionId, metadata } = machine.sessionControl;
    const rootPath = normalizeWorkspaceRootPathV1(await realpath(machine.workspaceDir));
    if (!rootPath) throw new Error('The temporary checkout must have a qualified root path');
    const project: SessionFolderWorkspaceRefV1 = { t: 'workspaceScope', serverId: fixture.serverId,
      machineId: machine.target.machineId, rootPath };
    expect(readSessionFolderProjectFactsV1({ serverId: fixture.serverId, metadata }).workspace).toEqual(project);
    const makeProjectFolder = async (name: string, scope: SessionFolderWorkspaceRefV1) =>
      SessionSectionResultV1Schema.parse(await invoke(person, 'session.folders.create', { name, project: scope })).folder;
    fixture.takeRequestObservations();
    const folder = await makeProjectFolder('Here', project);
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })]);
    const child = await createFolder(person, 'Release', folder.folderId);
    expect(child.project).toEqual(project);
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: '/v2/session-organization/folders' })]);
    expect(await invoke(person, 'session.folder.set', { sessionIds: [sessionId], folderId: child.folderId }))
      .toMatchObject({ results: [{ ok: true, sessionId, folderId: child.folderId }] });
    expect(organizationWrites()).toEqual([expect.objectContaining({ method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 })]);

    const other = await makeProjectFolder('Elsewhere', { ...project, rootPath: join(rootPath, '..', 'other-project') });
    fixture.takeRequestObservations();
    expect(await person('session.folder.set', { sessionIds: [sessionId], folderId: other.folderId }))
      .toMatchObject({ ok: false, errorCode: 'folder_project_mismatch' });
    expect(organizationWrites()).toEqual([]);
  });

  it('files a started Session only inside a Folder of its own Project', async () => {
    const machine = await prepareSession();
    await promisify(execFile)('git', ['init', '--quiet', machine.workspaceDir]);
    const execute = await fixture.resolveSessionControlExecute(account, machine);
    const rootPath = normalizeWorkspaceRootPathV1(await realpath(machine.workspaceDir));
    if (!rootPath) throw new Error('The temporary checkout must have a qualified root path');
    const project: SessionFolderWorkspaceRefV1 = { t: 'workspaceScope', serverId: fixture.serverId,
      machineId: machine.target.machineId, rootPath };
    const makeProjectFolder = async (name: string, scope: SessionFolderWorkspaceRefV1) =>
      SessionSectionResultV1Schema.parse(await invoke(person, 'session.folders.create', { name, project: scope })).folder;
    // Both Folders belong to the same Account; only one belongs to the started checkout's Project.
    const own = await createFolder(person, 'Birth release', (await makeProjectFolder('Birth here', project)).folderId);
    const other = await makeProjectFolder('Birth elsewhere', { ...project, rootPath: join(rootPath, '..', 'other-project') });
    const start = (sectionId: string) => execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'default', approvalProfileId: null,
      connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      organizationPlacement: { sectionId, tagIds: [] },
    });
    const assignedTo = async (folderId: string) => {
      const response = await fetch(`${fixture.server.baseUrl}/v2/session-organization?includeAllFolderAssignments=true`, {
        headers: { authorization: `Bearer ${account.auth.token}` },
      });
      return SessionOrganizationSnapshotResponseSchema.parse(await response.json()).snapshot.folderAssignments
        .filter(assignment => assignment.folderId === folderId).map(assignment => assignment.sessionId);
    };

    expect(await start(other.folderId)).toMatchObject({ ok: false, errorCode: 'organization_invalid' });
    expect(await assignedTo(other.folderId)).toEqual([]);

    const started = await start(own.folderId);
    if (!started.ok) throw new Error(`Same-Project Session did not start (${started.errorCode})`);
    const accepted = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (accepted.type !== 'success') throw new Error(`Same-Project Session did not start (${accepted.type})`);
    expect(await assignedTo(own.folderId)).toEqual([accepted.sessionId]);

    // The first birth registers the checkout's Project. A Folder bound to that Project, not its path, accepts the next one.
    const readProjectKey = async () => (await fetchSessionV2(fixture.server.baseUrl, account.auth.token, accepted.sessionId)).projectKey;
    await waitFor(async () => typeof await readProjectKey() === 'string', { timeoutMs: 30_000 });
    const projectKey = String(await readProjectKey());
    const byProject = (workspaceRefId: string): SessionFolderWorkspaceRefV1 => ({ t: 'workspaceRef', serverId: fixture.serverId, workspaceRefId });
    const ownProject = await makeProjectFolder('Birth by Project', byProject(projectKey));
    const otherProject = await makeProjectFolder('Birth by another Project', byProject(`${projectKey}-other`));
    expect(await start(otherProject.folderId)).toMatchObject({ ok: false, errorCode: 'organization_invalid' });
    expect(await start(ownProject.folderId)).toMatchObject({ ok: true, result: { type: 'success' } });
    expect(await assignedTo(ownProject.folderId)).toHaveLength(1);
  });
});

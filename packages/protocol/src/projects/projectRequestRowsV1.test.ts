import { describe, expect, it } from 'vitest';

import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import type { ProjectAccountSnapshotV1 } from './projectAccountSnapshotV1.js';
import type { ProjectAccountWorkspaceRefV1 } from './projectAccountRowsV1.js';
import { saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from './projectRequestRowsV1.js';

const folder = (id: string, machineId: string, rootPath: string, extra: Partial<WorkspaceRefV1> = {}) => ({
  id, serverId: 'home', machineId, rootPath, projectKey: id, createdAtMs: 1, ...extra }) as WorkspaceRefV1;
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' };

async function save(refs: readonly WorkspaceRefV1[], accountRows: readonly WorkspaceRefV1[], approved = false, actionId = 'projects.open') {
  let snapshot: ProjectAccountSnapshotV1 = { workspaceRefs: refs, relationships: [] };
  const listed: string[] = [];
  const [first] = accountRows;
  const opened = { kind: 'opened', directory: '/work', setup: 'notRequired', accountRows,
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: first!.id, rootPath: '/work' } };
  const result = await saveProjectRequestRowsV1({ ok: true,
    result: approved ? { status: 'executed', execution: { ok: true, result: opened } } : opened }, { actionId, machineId: 'machine',
    write: async change => { snapshot = change(snapshot); }, list: async project => { listed.push(project.projectKey); } });
  return { refs: snapshot.workspaceRefs as readonly ProjectAccountWorkspaceRefV1[], listed, result };
}

describe('an encrypted guest\'s folders on another person\'s computer', () => {
  it('sends only that computer\'s folders and their saved setup, without names, pins or instructions', () => {
    const key = (projectKey: string) => ({ kind: 'project-organization' as const, serverId: 'home', projectKey });
    const environmentBindings = { v: 1 as const, bindings: { TOKEN: 'secret-ref' } } as never;
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a', { label: 'Secret name', lastOpenedAtMs: 9 }), folder('b', 'other', '/b')],
      organizations: [{ key: key('a'), value: { label: 'Secret name', pinned: true, environmentBindings } }, { key: key('b'), value: { environmentBindings } }] },
    'machine')).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')], setups: [{ key: key('a'), value: { environmentBindings } }] });
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a')],
      organizations: [{ key: key('a'), value: { pinned: true } }] }, 'machine')).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')] });
  });

  it.each([false, true])('saves and lists the opened folder in the Project its repository already has (approved: %s)', async approved => {
    const elsewhere = folder('b', 'other', '/b', { repositoryIdentity: repository } as Partial<WorkspaceRefV1>);
    const saved = await save([elsewhere], [folder('a', 'machine', '/work', { repositoryIdentity: repository } as Partial<WorkspaceRefV1>)], approved);
    expect(saved.refs).toEqual([elsewhere, expect.objectContaining({ id: 'a', projectKey: 'b' })]);
    expect(saved.listed).toEqual(['b']);
    expect(saved.result.ok).toBe(true);
  });

  it('keeps the name of a folder the person already has, and ignores rows about other computers', async () => {
    const own = folder('a', 'machine', '/work', { label: 'My app' });
    const other = folder('b', 'other', '/b');
    const saved = await save([own, other], [folder('a', 'machine', '/work'), folder('b', 'other', '/changed'), folder('c', 'other', '/c')]);
    expect(saved.refs).toEqual([own, other]);
  });

  it.each(['daemon.filesystem.readFile', 'machines.terminal.open', 'approval.request.decide'])('saves nothing when %s answers in the shape of an opened Project', async actionId => {
    const saved = await save([], [folder('a', 'machine', '/work')], false, actionId);
    expect(saved).toMatchObject({ refs: [], listed: [], result: { ok: true } });
  });

  it('says that the folder is ready but not saved when the Account can\'t be written', async () => {
    const opened = { kind: 'opened', directory: '/work', setup: 'notRequired', accountRows: [folder('a', 'machine', '/work')],
      workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'a', rootPath: '/work' } };
    expect(await saveProjectRequestRowsV1({ ok: true, result: opened }, { actionId: 'projects.open', machineId: 'machine',
      write: async () => { throw new Error('offline'); }, list: async () => {} }))
      .toMatchObject({ ok: false, errorCode: 'project_account_rows_unavailable', effectAttempted: true });
  });
});

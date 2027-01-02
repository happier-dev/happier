import { describe, expect, it, vi } from 'vitest';
import { projectSessionAllowedOutcome } from './executor/sessionAllowedOutcome.js';
import { getActionSpec } from './actionSpecs.js';
import { executeSessionSectionActionV1, isSessionStopChildV1, readSessionSectionActionHttpPurposeV1, type SessionSectionActionPortV1, type SessionSectionFolderV1 } from './sessionFolders.js';
import { SessionOrganizationFolderSchema, compareSessionSectionOrderV1, projectSessionSectionV1 } from '../sessions/organization/folders.js';
import { openSessionOrganizationDisplayEnvelopeV1 } from '../sessions/organization/content.js';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '../sessions/organization/constants.js';
import { SessionOrganizationSnapshotRequestSchema } from '../sessions/organization/snapshot.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

describe('Session section Actions', () => {
  it.each([[true, 'done'], [false, undefined]] as const)(
    'records Session Allow deletion for an existing folder only (removed: %s)', (removed, outcome) => {
      expect(projectSessionAllowedOutcome(getActionSpec('session.folders.delete'), {
        ok: true, allowedInSession: true,
        result: { folderId: 'folder', removed, affectedAssignmentCount: 0 },
      })).toBe(outcome);
    },
  );

  it('creates and reorders a Project folder among imported checkout siblings without crossing Projects', async () => {
    const checkout = { t: 'workspaceScope' as const, serverId: 'home', machineId: 'machine', rootPath: '/repo/a' };
    const project = { t: 'workspaceRef' as const, serverId: 'home', workspaceRefId: 'project-a' };
    const otherCheckout = { ...checkout, rootPath: '/repo/b' };
    const workspaceRefs = [checkout, otherCheckout].map(({ serverId, machineId, rootPath }, index) => ({
      id: `checkout-${index}`, serverId, machineId, rootPath, projectKey: index === 0 ? 'project-a' : 'project-b', createdAtMs: 1,
    }));
    const folders = ['imported', 'foreign'].map((folderId, index): SessionSectionFolderV1 => {
      const display = { t: 'plain' as const, v: { name: folderId, workspace: index === 0 ? checkout : otherCheckout } };
      return { folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null, sortKey: index === 0 ? 'a7' : 'a9',
        display, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: display }), archivedAt: null, createdAt: 1, updatedAt: 1 };
    });
    const upsertFolder: SessionSectionActionPortV1['upsertFolder'] = async request => {
      const folder = SessionOrganizationFolderSchema.parse({ ...request, archivedAt: null, createdAt: 1, updatedAt: 2 });
      const opened = { ...folder, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: folder.display }) };
      const index = folders.findIndex(row => row.folderId === folder.folderId);
      if (index < 0) folders.push(opened);
      else folders[index] = opened;
      return opened;
    };
    const port = {
      assertCurrent: () => {}, allocateFolderId: () => 'new-folder',
      readSnapshot: async () => ({ folders, folderAssignments: [] }), readWorkspaceRefs: async () => workspaceRefs,
      upsertFolder: vi.fn(upsertFolder),
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect.soft(await executeSessionSectionActionV1('session.folders.create', { name: 'New folder', project }, port))
      .toMatchObject({ folder: { folderId: 'new-folder', sortKey: 'a8' } });
    expect(port.upsertFolder).toHaveBeenNthCalledWith(1, expect.objectContaining({
      folderId: 'new-folder', folderKey: 'new-folder', sortKey: 'a8',
      display: { t: 'plain', v: { name: 'New folder', icon: null, workspace: project } },
    }));
    expect.soft(await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'new-folder', beforeFolderId: 'imported' }, port))
      .toMatchObject({ folderId: 'new-folder', sortKey: expect.any(String) });
    expect.soft(folders.find(folder => folder.folderId === 'new-folder')!.sortKey! < 'a7').toBe(true);
    expect(await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'new-folder', beforeFolderId: 'foreign' }, port))
      .toMatchObject({ ok: false, errorCode: 'folder_not_found' });
    expect(port.upsertFolder).toHaveBeenCalledTimes(2);
  });

  it('reorders managed-session roots without reading unrelated Project rows', async () => {
    const folders = ['before', 'moving', 'other-machine'].map((folderId, index): SessionSectionFolderV1 => {
      const display = { t: 'plain' as const, v: { name: folderId,
        workspace: { t: 'managedSessions', serverId: 'home', machineId: index === 2 ? 'foreign' : 'machine' } } };
      return { folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null, sortKey: ['a1', 'a2', 'a0'][index]!,
        display, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: display }), archivedAt: null, createdAt: 1, updatedAt: 1 };
    });
    const requests: string[] = [];
    const result = await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'moving', beforeFolderId: 'before' }, {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => { requests.push('folders'); return { folders, folderAssignments: [] }; },
      readWorkspaceRefs: async () => { requests.push('project-rows'); return []; },
      upsertFolder: async request => {
        requests.push('write');
        const index = folders.findIndex(folder => folder.folderId === request.folderId);
        const updated = { ...folders[index]!, sortKey: request.sortKey ?? null };
        folders[index] = updated;
        return updated;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    });
    expect(result).toEqual({ folderId: 'moving', sortKey: 'a0' });
    expect(folders.find(folder => folder.folderId === 'other-machine')?.sortKey).toBe('a0');
    expect(requests).toEqual(['folders', 'write']);
  });

  it('refuses another Project before writing to a child with inherited Project scope', async () => {
    const project = { t: 'workspaceRef' as const, serverId: 'home', workspaceRefId: 'project-a' };
    const display = { name: 'Root', workspace: project };
    const parent: SessionSectionFolderV1 = { folderId: 'root', folderKey: 'root', parentFolderId: null,
      parentFolderKey: null, sortKey: null, display: { t: 'plain', v: display }, displayState: { status: 'available', value: display },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    const child: SessionSectionFolderV1 = { ...parent, folderId: 'child', folderKey: 'child', parentFolderId: 'root',
      parentFolderKey: 'root', display: { t: 'plain', v: { name: 'Child' } }, displayState: { status: 'available', value: { name: 'Child' } } };
    const setAssignments = vi.fn(async () => ({ results: [{ sessionId: 's', ok: true as const, result: { sessionId: 's', folderId: 'child' } }] }));
    const port = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused', readSnapshot: async () => ({ folders: [parent, child], folderAssignments: [] }),
      readSessionProjects: async () => new Map([['s', { projectKey: { serverId: 'home', projectKey: 'project-b' } }]]),
      upsertFolder: async () => { throw new Error('unexpected_definition_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); }, setAssignments,
    };
    expect(await executeSessionSectionActionV1('session.folder.set', { sessionIds: ['s'], folderId: 'child' }, port))
      .toMatchObject({ ok: false, errorCode: 'folder_project_mismatch' });
    expect(setAssignments).not.toHaveBeenCalled();
  });

  it('files a Session of a checkout that joined the Project after the Session began, and still refuses another Project', async () => {
    const workspaceRefs = [['checkout-a', '/repo/a', 'checkout-a'], ['checkout-b', '/repo/b', 'checkout-a'], ['checkout-c', '/repo/c', 'checkout-c']]
      .map(([id, rootPath, projectKey]) => ({ id: id!, serverId: 'home', machineId: 'machine', rootPath: rootPath!, projectKey: projectKey!, createdAtMs: 1 }));
    const folder = (folderId: string, workspace: unknown): SessionSectionFolderV1 => {
      const value = { name: folderId, workspace };
      return { folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null, sortKey: null,
        display: { t: 'plain', v: value }, displayState: { status: 'available', value }, archivedAt: null, createdAt: 1, updatedAt: 1 };
    };
    const folders = [folder('by-project', { t: 'workspaceRef', serverId: 'home', workspaceRefId: 'checkout-a' }),
      folder('by-checkout', { t: 'workspaceScope', serverId: 'home', machineId: 'machine', rootPath: '/repo/a' })];
    const stamp = (projectKey: string) => ({ serverId: 'home', projectKey: { serverId: 'home', projectKey } });
    const readWorkspaceRefs = vi.fn(async () => workspaceRefs);
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused', readSnapshot: async () => ({ folders, folderAssignments: [] }),
      readWorkspaceRefs,
      readSessionProjects: async () => new Map([['own', stamp('checkout-a')], ['joined', stamp('checkout-b')], ['foreign', stamp('checkout-c')]]),
      upsertFolder: async () => { throw new Error('unexpected_definition_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async (sessionIds, folderId) => ({
        results: sessionIds.map(sessionId => ({ sessionId, ok: true as const, result: { sessionId, folderId } })) }),
    };
    const file = (folderId: string, ...sessionIds: string[]) =>
      executeSessionSectionActionV1('session.folder.set', { sessionIds, folderId }, port);
    expect(await file('by-project', 'own')).toMatchObject({ results: [{ ok: true }] });
    expect(readWorkspaceRefs).not.toHaveBeenCalled();
    expect.soft(await file('by-project', 'own', 'joined')).toMatchObject({ results: [{ ok: true }, { ok: true }] });
    expect.soft(await file('by-checkout', 'joined')).toMatchObject({ results: [{ ok: true }] });
    expect(await file('by-project', 'joined', 'foreign')).toMatchObject({ ok: false, errorCode: 'folder_project_mismatch' });
  });

  it('creates a child under its stored parent and projects its parent id', async () => {
    const parent: SessionSectionFolderV1 = {
      folderId: 'parent', folderKey: 'stored-parent-key', parentFolderId: null, parentFolderKey: null,
      sortKey: 'a7', display: { t: 'plain', v: { name: 'Release' } },
      displayState: { status: 'available', value: { name: 'Release' } },
      archivedAt: null, createdAt: 1, updatedAt: 1,
    };
    const folders = [parent];
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'child',
      readSnapshot: async () => ({ folders, folderAssignments: [] }),
      upsertFolder: async request => {
        const row: SessionSectionFolderV1 = {
          ...request, folderId: 'child', displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: request.display }),
          archivedAt: null, createdAt: 2, updatedAt: 2,
        };
        folders.push(row);
        return row;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.create', { name: 'Hotfixes', parentId: 'parent' }, port))
      .toMatchObject({ folder: { folderId: 'child', parentId: 'parent', sortKey: 'a0' } });
    expect(await executeSessionSectionActionV1('session.folders.list', {}, port))
      .toMatchObject({ folders: expect.arrayContaining([expect.objectContaining({ folderId: 'child', parentId: 'parent' })]) });
    expect(folders[1]?.parentFolderKey).toBe('stored-parent-key');
  });

  it('moves a folder by parent id and carries the Home parent refusal back to the caller', async () => {
    const root: SessionSectionFolderV1 = { folderId: 'root', folderKey: 'root-key', parentFolderId: null,
      parentFolderKey: null, sortKey: null, display: { t: 'plain', v: { name: 'Root' } },
      displayState: { status: 'available', value: { name: 'Root' } }, archivedAt: null, createdAt: 1, updatedAt: 1 };
    const child = { ...root, folderId: 'child', folderKey: 'child-key', parentFolderId: root.folderId, parentFolderKey: root.folderKey };
    let rows = [root, child];
    let refused = false;
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => ({ folders: rows, folderAssignments: [] }),
      upsertFolder: async request => {
        if (refused) return { ok: false, errorCode: 'invalid-parent-folder', error: 'invalid-parent-folder' };
        const row = { ...child, ...request, folderId: child.folderId, updatedAt: 2 };
        rows = [root, row];
        return row;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.update', { folderId: child.folderId, parentId: null }, port))
      .toMatchObject({ folder: { folderId: child.folderId, parentId: null } });
    refused = true;
    expect(await executeSessionSectionActionV1('session.folders.update', { folderId: child.folderId, parentId: root.folderId }, port))
      .toMatchObject({ ok: false, errorCode: 'invalid-parent-folder' });
    expect(rows[1]).toMatchObject({ parentFolderId: null, parentFolderKey: null });
  });
  it.each(['session.folders.archive', 'session.delete'])('admits only the captured signed Session operand of the %s Stop child', rootActionId => {
    const child = { rootActionId, effectActionId: 'session.stop', method: 'stop-session',
      target: { kind: 'session', sessionId: 'member' }, params: { sessionId: 'member' },
      rootInput: rootActionId === 'session.delete' ? { sessionId: 'member' } : { folderId: 'launch' } };
    expect(isSessionStopChildV1(child)).toBe(true);
    for (const changed of [
      { effectActionId: 'session.unarchive' }, { method: 'spawn-happy-session' },
      { params: { sessionId: 'foreign' } }, { target: { kind: 'machine', machineId: 'carrier' } },
      { rootInput: { folderId: 'launch', memberIds: ['forged'] } },
      { rootInput: { sessionId: 'another-owned-session' } },
    ]) expect(isSessionStopChildV1({ ...child, ...changed })).toBe(false);
  });
  it('loads the semantic owner before its catalog without losing the declared schemas', async () => {
    vi.resetModules();
    await import('./sessionFolders.js');
    const catalog = await import('./actionSpecs.js');
    expect(catalog.getActionSpec('session.folders.create').inputSchema.parse({ name: 'Launch' })).toEqual({ name: 'Launch' });
    expect(catalog.getActionSpec('session.folder.set').inputSchema.parse({ sessionIds: ['s'], folderId: null })).toEqual({ sessionIds: ['s'], folderId: null });
  });
  it('admits semantic section inputs and refuses storage authority or empty updates', () => {
    expect(getActionSpec('session.folders.create').inputSchema.parse({ name: 'Launch', icon: null })).toEqual({ name: 'Launch', icon: null });
    expect(getActionSpec('session.folders.create').inputSchema.safeParse({ name: 'Launch', folderKey: 'forged' }).success).toBe(false);
    expect(getActionSpec('session.folders.update').inputSchema.safeParse({ folderId: 'launch' }).success).toBe(false);
    expect(getActionSpec('session.folder.set').inputSchema.parse({ sessionIds: ['s'], folderId: null })).toEqual({ sessionIds: ['s'], folderId: null });
    expect(getActionSpec('session.folders.delete').safety).toBe('safe');
  });

  it('requires strict section results and publishes a captured inverse only after matching acknowledgement', async () => {
    const section = { folderId: 'launch', parentId: null, project: null, sortKey: null,
      displayState: { status: 'available', value: { name: 'Launch', icon: null } } };
    expect(getActionSpec('session.folders.list').outputSchema!.parse({ folders: [section] })).toEqual({ folders: [section] });
    expect(getActionSpec('session.folders.list').outputSchema!.safeParse({ folders: [{ ...section, accountId: 'forged' }] }).success).toBe(false);
    const sectionResult = getActionSpec('session.folder.set').outputSchema!;
    expect(sectionResult.safeParse({ results: [{ sessionId: 's', ok: true, folderId: 'launch' }] }).success).toBe(false);
    expect(sectionResult.parse({ results: [{ sessionId: 's', ok: true, folderId: 'launch', previousFolderId: null }] }))
      .toEqual({ results: [{ sessionId: 's', ok: true, folderId: 'launch', previousFolderId: null }] });
    let mode: 'matched' | 'mismatched' | 'unknown' = 'matched';
    const ids = ['s', ...Array.from({ length: SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS - 2 }, (_, index) => `extra-${index}`), 'gone', 't'];
    const stored = new Map(ids.filter(sessionId => sessionId !== 'gone')
      .map(sessionId => [sessionId, sessionId === 't' ? 'other' : 'captured']));
    const writes: Array<readonly string[]> = [];
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async input => {
        const request = SessionOrganizationSnapshotRequestSchema.parse(input);
        return { folders: request.includeFolders ? [{ folderId: 'launch', folderKey: 'launch',
        parentFolderId: null, parentFolderKey: null, sortKey: 'a0', display: { t: 'plain', v: { name: 'Launch' } },
        displayState: { status: 'available', value: { name: 'Launch' } }, archivedAt: null, createdAt: 1, updatedAt: 1 }] : [],
        folderAssignments: (request.assignmentSessionIds ?? [])
        .filter(sessionId => stored.has(sessionId)).map(sessionId => ({ sessionId, folderId: stored.get(sessionId)! })) };
      },
      upsertFolder: async () => { throw new Error('unexpected_definition_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async (sessionIds, folderId) => {
        // Another writer may act after the admitted read. The inverse stays the
        // captured value; the protocol does not promise a transactional rollback.
        writes.push(sessionIds);
        if (mode === 'unknown') return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
        return { results: sessionIds.map(sessionId => sessionId === 'gone'
          ? { sessionId, ok: false as const, error: 'session-not-found' as const }
          : { sessionId, ok: true as const, result: { sessionId: mode === 'matched' ? sessionId : 'different', folderId } }) };
      },
    };
    expect(await executeSessionSectionActionV1('session.folder.set', { sessionIds: ids, folderId: 'launch' }, port))
      .toEqual({ results: ids.map(sessionId => sessionId === 'gone'
        ? { sessionId, ok: false, error: 'session-not-found' }
        : { sessionId, ok: true, folderId: 'launch', previousFolderId: stored.get(sessionId) }) });
    expect(writes).toEqual([ids]);
    mode = 'mismatched';
    expect(await executeSessionSectionActionV1('session.folder.set', { sessionIds: ['s'], folderId: 'launch' }, port))
      .toEqual({ results: [{ sessionId: 's', ok: false, error: 'outcome_unknown' }] });
    mode = 'unknown';
    expect(await executeSessionSectionActionV1('session.folder.set', { sessionIds: ['s'], folderId: 'launch' }, port))
      .toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
  });
  it.each(['rename', 'reorder'] as const)('can %s a Folder displayed at the root after its parent disappeared', async operation => {
    const folders = ['peer', 'orphan'].map((folderId, index): SessionSectionFolderV1 => {
      const display = { t: 'plain' as const, v: { name: folderId } };
      return { folderId, folderKey: folderId, parentFolderId: index ? 'missing' : null,
        parentFolderKey: index ? 'missing' : null, sortKey: index ? 'a1' : 'a0', display,
        displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: display }), archivedAt: null, createdAt: 1, updatedAt: 1 };
    });
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => ({ folders, folderAssignments: [] }),
      upsertFolder: async request => {
        const index = folders.findIndex(folder => folder.folderId === request.folderId);
        if (request.parentFolderId !== null && !folders.some(folder => folder.folderId === request.parentFolderId)) {
          return { ok: false, errorCode: 'invalid-parent-folder', error: 'invalid-parent-folder' };
        }
        const { displayState: _openedDisplay, ...row } = folders[index]!;
        const stored = SessionOrganizationFolderSchema.parse({ ...row, ...request });
        const opened = { ...stored, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: stored.display }) };
        folders[index] = opened;
        return opened;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    if (operation === 'rename') {
      expect(await executeSessionSectionActionV1('session.folders.update', { folderId: 'orphan', name: 'Recovered' }, port))
        .toMatchObject({ folder: { parentId: null, displayState: { value: { name: 'Recovered' } } } });
    } else {
      expect(await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'orphan', beforeFolderId: 'peer' }, port))
        .toMatchObject({ folderId: 'orphan', sortKey: expect.any(String) });
      expect(await executeSessionSectionActionV1('session.folders.list', {}, port))
        .toMatchObject({ folders: [{ folderId: 'orphan', parentId: null }, { folderId: 'peer', parentId: null }] });
    }
  });

  it.each([
    { name: 'mixed retained keys', keys: [null, 'a0', 'a0', 'a1', 'a2', 'zzz'], expectedKey: 'a3' },
    { name: 'only null or invalid retained keys', keys: [null, '0001', 'zzz'], expectedKey: 'a0' },
  ])('creates exactly one section without repairing $name', async ({ keys, expectedKey }) => {
    // The predecessor folder schema permits null, duplicate and non-fractional
    // keys; opening an unreadable retained display must not block a new row.
    const folders: SessionSectionFolderV1[] = keys.map((sortKey, index) => ({
      folderId: index === keys.length - 2 ? 'qa-live-locked' : `legacy-${index}`,
      folderKey: `legacy-key-${index}`, parentFolderId: null, parentFolderKey: null,
      sortKey, display: { t: 'plain', v: { name: `Legacy ${index}` } },
      displayState: index === keys.length - 2
        ? { status: 'locked', reason: 'invalid_stored_display' }
        : { status: 'available', value: { name: `Legacy ${index}` } },
      archivedAt: null, createdAt: 1, updatedAt: 1,
    }));
    const originalFolders = structuredClone(folders);
    const writes: Parameters<SessionSectionActionPortV1['upsertFolder']>[0][] = [];
    let allocations = 0;
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => { allocations++; return 'new-section'; },
      readSnapshot: async () => ({ folders, folderAssignments: [] }),
      upsertFolder: async request => {
        writes.push(request);
        const stored: SessionSectionFolderV1 = { ...request, folderId: request.folderId!,
          displayState: { status: 'available', value: request.display?.t === 'plain' ? request.display.v : null },
          archivedAt: null, createdAt: 2, updatedAt: 2 };
        const index = folders.findIndex(folder => folder.folderId === stored.folderId);
        if (index === -1) folders.push(stored);
        else folders[index] = stored;
        return stored;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.create', { name: 'New' }, port)).toEqual({
      folder: { folderId: 'new-section', parentId: null, project: null, sortKey: expectedKey,
        displayState: { status: 'available', value: { name: 'New', icon: null } } },
    });
    expect(allocations).toBe(1);
    expect(writes).toEqual([{ folderId: 'new-section', folderKey: 'new-section', parentFolderId: null,
      parentFolderKey: null, sortKey: expectedKey, display: { t: 'plain', v: { name: 'New', icon: null } } }]);
    expect(folders.filter(folder => folder.folderId !== 'new-section')).toEqual(originalFolders);
  });
  it('reorders named sections beside retained 0.2 null displays without rewriting their content or rejecting stored extras', async () => {
    // ../0.2 8a8ddce845f4a5cf33403e44c5f671481060084f:
    // sessionOrganization/{folders,mutations}.ts admit null displays/keys; the
    // legacySessionOrganizationImport mapper writes {name,workspace} for named folders.
    const storedReader = createStoredReadSchema(SessionOrganizationFolderSchema);
    const folders: SessionSectionFolderV1[] = ['first', 'second', 'qa-live2-intake', 'qa-live2-questions',
      'qa-live3b-intake', 'qa-live3b-questions'].map((folderId, index) => {
      const row = storedReader.parse({ folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null,
        sortKey: index < 2 ? '00000001' : null, futureRecordField: true,
        display: index < 2 ? { t: 'plain', futureEnvelopeField: true, v: { name: folderId,
          workspace: { t: 'workspaceScope', serverId: 'home', machineId: 'machine', rootPath: '/repo' },
          futureDisplayField: true } } : null,
        archivedAt: null, createdAt: 1, updatedAt: 1 });
      return { ...row, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: row.display }) };
    });
    const original = structuredClone(folders);
    let writes = 0;
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => ({ folders, folderAssignments: [] }),
      // Genuine persistence boundary: run the real display/read/order owners above it.
      upsertFolder: async request => {
        writes++;
        const { sortKeyRepairs, ...moved } = request;
        const repairs = new Map(sortKeyRepairs?.map(row => [row.folderId, row.sortKey]));
        for (const [index, row] of folders.entries()) {
          if (row.folderId === moved.folderId) folders[index] = { ...row, ...moved, updatedAt: row.updatedAt + 1 };
          else if (repairs.has(row.folderId)) folders[index] = { ...row, sortKey: repairs.get(row.folderId)!, updatedAt: row.updatedAt + 1 };
        }
        return folders.find(row => row.folderId === moved.folderId)!;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(projectSessionSectionV1(folders[0]!).displayState).toEqual({ status: 'available', value: { name: 'first', icon: null } });
    expect(projectSessionSectionV1(folders[2]!).displayState).toEqual({ status: 'locked', reason: 'invalid_stored_display' });
    const result = await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'second', beforeFolderId: 'first' }, port);
    expect(result).toMatchObject({ folderId: 'second', sortKey: expect.any(String) });
    expect.soft(writes, 'the first retained-key reorder uses one persistence operation').toBe(1);
    expect(folders.map(projectSessionSectionV1).sort(compareSessionSectionOrderV1).map(section => section.sectionId))
      .toEqual(['second', 'first', 'qa-live2-intake', 'qa-live2-questions', 'qa-live3b-intake', 'qa-live3b-questions']);
    expect(folders.map(({ sortKey: _sortKey, updatedAt: _updatedAt, ...row }) => row))
      .toEqual(original.map(({ sortKey: _sortKey, updatedAt: _updatedAt, ...row }) => row));
  });

  it('refuses to move a locked definition, which would rewrite its unreadable display', async () => {
    const writes: unknown[] = [];
    const locked = { folderId: 'locked', folderKey: 'locked', parentFolderId: null, parentFolderKey: null,
      sortKey: null, display: null, displayState: { status: 'locked' as const, reason: 'invalid_stored_display' as const },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'new',
      readSnapshot: async () => ({ folders: [locked], folderAssignments: [] }),
      upsertFolder: async request => { writes.push(request); return { ...locked, ...request, folderId: request.folderId ?? 'new', displayState: locked.displayState }; },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'locked', beforeFolderId: null }, port)).toMatchObject({ ok: false, errorCode: 'invalid_stored_display' });
    expect(writes).toEqual([]);
  });
  it('repairs a locked nested sibling\'s retained key without rewriting its unreadable definition', async () => {
    const writes: Parameters<SessionSectionActionPortV1['upsertFolder']>[0][] = [];
    const locked: SessionSectionFolderV1 = { folderId: 'locked', folderKey: 'locked', parentFolderId: 'parent', parentFolderKey: 'parent',
      sortKey: null, display: null, displayState: { status: 'locked', reason: 'invalid_stored_display' },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    const named: SessionSectionFolderV1 = { ...locked, folderId: 'named', folderKey: 'named', sortKey: 'a0',
      display: { t: 'plain', v: { name: 'Named' } }, displayState: { status: 'available', value: { name: 'Named' } } };
    const parent: SessionSectionFolderV1 = { ...named, folderId: 'parent', folderKey: 'parent', parentFolderId: null, parentFolderKey: null };
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => ({ folders: [parent, named, locked], folderAssignments: [] }),
      upsertFolder: async request => { writes.push(request); return { ...named, sortKey: request.sortKey }; },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    // The repair carries only the locked sibling's key; its stored display bytes are never re-sent.
    const result = await executeSessionSectionActionV1('session.folders.reorder', { folderId: 'named', beforeFolderId: 'locked' }, port);
    expect(result).toMatchObject({ folderId: 'named', sortKey: expect.any(String) });
    expect(writes).toHaveLength(1);
    const [write] = writes;
    expect(write).toMatchObject({ folderId: 'named', display: named.display });
    expect(write?.sortKeyRepairs).toEqual([{ folderId: 'locked', sortKey: expect.any(String) }]);
    expect(write!.sortKey! < write!.sortKeyRepairs![0]!.sortKey).toBe(true);
  });
  it('keeps an unreadable root out of the unscoped Folder repair', async () => {
    const makeRoot = (folderId: string, sortKey: string | null, workspace?: { t: 'workspaceRef'; serverId: string; workspaceRefId: string }): SessionSectionFolderV1 => {
      const display = { t: 'plain' as const, v: { name: folderId, ...(workspace ? { workspace } : {}) } };
      return { folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null, sortKey, display,
        displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope: display }), archivedAt: null, createdAt: 1, updatedAt: 1 };
    };
    const first = makeRoot('general-first', 'a4');
    const retained = makeRoot('general-retained', null);
    const workspace = { t: 'workspaceRef' as const, serverId: 'home', workspaceRefId: 'project-a' };
    const projectPeer = makeRoot('project-peer', 'a7', workspace);
    const openedRoot = makeRoot('project-root', null, workspace);
    const opaqueDisplay = { t: 'encrypted' as const, c: 'opaque-stored-display' };
    const lockedRoot = { ...openedRoot, display: opaqueDisplay,
      displayState: { status: 'locked' as const, reason: 'content_unreadable' as const } };
    const folders = [first, retained, projectPeer, lockedRoot];
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => {}, allocateFolderId: () => 'unused',
      readSnapshot: async () => ({ folders, folderAssignments: [] }),
      upsertFolder: async request => {
        const keys = new Map(request.sortKeyRepairs?.map(row => [row.folderId, row.sortKey]));
        for (const [index, row] of folders.entries()) {
          if (row.folderId === request.folderId) folders[index] = { ...row, sortKey: request.sortKey };
          else if (keys.has(row.folderId)) folders[index] = { ...row, sortKey: keys.get(row.folderId)! };
        }
        return folders[0]!;
      },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.reorder', { folderId: first.folderId, beforeFolderId: null }, port))
      .toMatchObject({ folderId: first.folderId, sortKey: expect.any(String) });
    expect(folders.slice(0, 2).map(projectSessionSectionV1).sort(compareSessionSectionOrderV1).map(row => row.sectionId))
      .toEqual([retained.folderId, first.folderId]);
    const reopened = { ...openedRoot, sortKey: folders[3]!.sortKey };
    expect([reopened, folders[2]!].map(projectSessionSectionV1).sort(compareSessionSectionOrderV1).map(row => row.sectionId))
      .toEqual([projectPeer.folderId, openedRoot.folderId]);
  });
  it('does not report an unknown member outcome when currentness refused before archive admission', async () => {
    let reads = 0;
    const port: SessionSectionActionPortV1 = {
      assertCurrent: () => { if (reads) throw new Error('retired'); }, allocateFolderId: () => 'unused',
      readSnapshot: async () => { reads++; return { folders: [{ folderId: 'section', folderKey: 'section',
        parentFolderId: null, parentFolderKey: null, sortKey: 'a0', display: null,
        displayState: { status: 'available', value: { name: 'Launch', icon: null } },
        archivedAt: null, createdAt: 1, updatedAt: 1 }], folderAssignments: [{ sessionId: 'member', folderId: 'section' }] }; },
      upsertFolder: async () => { throw new Error('unexpected_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
      archiveSession: async () => { throw new Error('must_not_enter_archive'); },
    };
    expect(await executeSessionSectionActionV1('session.folders.archive', { folderId: 'section' }, port))
      .toEqual({ archivedSessionIds: [], failures: [{ sessionId: 'member', code: 'action_not_admitted' }], unknownSessionIds: [] });
  });

  it('admits an archive batch once before dispatching independent child Actions together', async () => {
    const section: SessionSectionFolderV1 = { folderId: 'section', folderKey: 'section', parentFolderId: null,
      parentFolderKey: null, sortKey: 'a0', display: null,
      displayState: { status: 'available', value: { name: 'Launch', icon: null } },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    let currentnessChecks = 0;
    let inFlight = 0;
    let maximumConcurrentArchives = 0;
    const gate = (() => {
      let release: (() => void) | undefined;
      const promise = new Promise<void>(resolve => { release = resolve; });
      return { promise, release: () => release!() };
    })();
    const resultPromise = executeSessionSectionActionV1('session.folders.archive', { folderId: section.folderId }, {
      assertCurrent: () => { currentnessChecks += 1; },
      allocateFolderId: () => 'unused',
      readSnapshot: async request => request.includeFolders
        ? { folders: [section], folderAssignments: [] }
        : { folders: [], folderAssignments: ['first', 'second', 'third'].map(sessionId => ({ sessionId, folderId: section.folderId })) },
      upsertFolder: async () => { throw new Error('unexpected_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
      archiveSession: async sessionId => {
        inFlight += 1;
        maximumConcurrentArchives = Math.max(maximumConcurrentArchives, inFlight);
        await gate.promise;
        inFlight -= 1;
        return { ok: true, result: { success: true, sessionId, archivedAt: 1 } };
      },
    });
    try {
      await vi.waitFor(() => expect(maximumConcurrentArchives).toBe(3));
    } finally {
      gate.release();
    }

    await expect(resultPromise).resolves.toEqual({
      archivedSessionIds: ['first', 'second', 'third'], failures: [], unknownSessionIds: [],
    });
    expect(currentnessChecks).toBe(2);
  });

  it('does not recheck currentness after an empty archive snapshot', async () => {
    const section: SessionSectionFolderV1 = { folderId: 'section', folderKey: 'section', parentFolderId: null,
      parentFolderKey: null, sortKey: 'a0', display: null,
      displayState: { status: 'available', value: { name: 'Launch', icon: null } },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    let currentnessChecks = 0;

    await expect(executeSessionSectionActionV1('session.folders.archive', { folderId: section.folderId }, {
      assertCurrent: () => { currentnessChecks += 1; },
      allocateFolderId: () => 'unused',
      readSnapshot: async request => request.includeFolders
        ? { folders: [section], folderAssignments: [] }
        : { folders: [], folderAssignments: [] },
      upsertFolder: async () => { throw new Error('unexpected_write'); },
      deleteFolder: async () => { throw new Error('unexpected_delete'); },
      setAssignments: async () => { throw new Error('unexpected_assignment'); },
      archiveSession: async () => { throw new Error('unexpected_archive'); },
    })).resolves.toEqual({ archivedSessionIds: [], failures: [], unknownSessionIds: [] });

    expect(currentnessChecks).toBe(1);
  });
});

describe('session.folder.set signed HTTP purpose', () => {
  const body = { sessionIds: ['a', 'b'], op: { kind: 'folder', request: { folderId: 'section' } } };
  const request = { method: 'POST', path: '/v2/session-organization/batch', body };

  it('admits the raw batch body bound to its first Session and the exact route input', () => {
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', { ...request, sessionRouteSessionId: 'a', routeInput: body }))
      .toEqual({ sessionIds: ['a', 'b'] });
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', request)).toEqual({ sessionIds: ['a', 'b'] });
  });

  it('refuses a route Session, route input or op that does not match the body', () => {
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', { ...request, sessionRouteSessionId: 'b' })).toBeNull();
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', { ...request,
      routeInput: { ...body, sessionIds: ['a'] } })).toBeNull();
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', { ...request,
      body: { ...body, op: { kind: 'tags', request: { tagIds: [] } } } })).toBeNull();
  });

  it('lets the signed Workflow filing through the Organization route without a Session operand', () => {
    const workflow = { ...request, body: { sessionIds: ['saved-workflow'],
      op: { kind: 'folder', request: { entityKind: 'workflow', folderId: 'section' } } } };
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', workflow)).toEqual({ sessionIds: [] });
    expect(readSessionSectionActionHttpPurposeV1('session.folder.set', { ...workflow, sessionRouteSessionId: 'saved-workflow' })).toBeNull();
  });
});

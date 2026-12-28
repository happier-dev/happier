import { describe, expect, it } from 'vitest';

import type { ActionExecuteResult } from '../actions/executor/types.js';
import type { ProjectAccountSnapshotV1 } from '../projects/projectAccountSnapshotV1.js';
import { computeWorkspaceSyncPolicyDigest } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { buildWorkspaceSyncDestinationOpenInputV1, buildWorkspaceSyncMaterializationOpenInputV1 } from './workspaceSyncAdmissionV1.js';
import { prepareWorkspaceSyncRequestV1, WorkspaceSyncRequestRowsV1Schema } from './workspaceSyncRequestRowsV1.js';
import { deriveWorkspaceSyncRelationshipId } from './workspaceSyncRelationshipIdentity.js';

const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
const source = { id: 'source', serverId: 'home', machineId: 'machine', rootPath: '/source', projectKey: 'source', createdAtMs: 1 };
const target = { id: 'target', serverId: 'home', machineId: 'other', rootPath: '/target', projectKey: 'target', createdAtMs: 1 };
const elsewhere = { id: 'elsewhere', serverId: 'home', machineId: 'third', rootPath: '/elsewhere', projectKey: 'elsewhere', createdAtMs: 1 };
const link = (relationshipId: string, beta = target.id, facts: Partial<{ enabled: boolean; updatedAtMs: number }> = {}) => ({
  v: 1 as const, relationshipId, controllerMachineId: 'machine', alphaWorkspaceRefId: source.id, betaWorkspaceRefId: beta,
  mode: 'keep_both_in_sync' as const, contentPolicy, enabled: true, createdAtMs: 1, updatedAtMs: 1, ...facts });
const createInput = { v: 1 as const, sourceWorkspaceRefId: source.id, targetMachineId: target.machineId, targetPath: target.rootPath,
  mode: 'keep_both_in_sync' as const, contentPolicy, destinationIntent: 'materialize_from_source_workspace' as const };
const refused: ActionExecuteResult = { ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false };
const unknown: ActionExecuteResult = { ok: false, errorCode: 'indeterminate', error: 'indeterminate' };
const created = (requestId: string): ActionExecuteResult => ({ ok: true,
  result: { v: 1, relationshipId: deriveWorkspaceSyncRelationshipId(requestId), created: true } });
const opened = ({ serverId, workspaceId, machineId, rootPath }: {
  serverId: string; workspaceId: string; machineId: string; rootPath: string;
}) => ({ ok: true, result: { kind: 'opened', setup: 'notRequired',
  workspace: { serverId, workspaceId, machineId, rootPath }, directory: rootPath } } as const);

function account(initial: ProjectAccountSnapshotV1, createId = () => 'new-folder') {
  let snapshot = initial;
  let now = 10;
  let connected = true;
  const prepare = (actionId: string, actionInput: unknown, requestId: string) => prepareWorkspaceSyncRequestV1({ actionId, actionInput, requestId,
    device: { read: async () => snapshot, write: async change => {
      if (!connected) throw new Error('offline');
      snapshot = change(snapshot);
    },
      createId, nowMs: () => ++now } });
  return { prepare, read: () => snapshot, loseConnection: () => { connected = false; }, reconnect: () => { connected = true; },
    create: (requestId: string) => prepare('workspace.sync.relationship.create', createInput, requestId) };
}

describe("an encrypted person's device in a Sync Action on another person's computer", () => {
  it('writes the link down first, sends its two folders only, and turns it on once it was created', async () => {
    const device = account({ workspaceRefs: [source, elsewhere], relationships: [link('private', elsewhere.id)] });
    const request = await device.create('press');
    const relationshipId = deriveWorkspaceSyncRelationshipId('press');
    expect(request.rows.relationship).toBeUndefined();
    expect(request.rows.workspaceRefs.map(ref => ref.id)).toEqual([source.id, 'new-folder']);
    expect(device.read().relationships).toContainEqual(expect.objectContaining({ relationshipId, enabled: false }));

    await request.settle(created('press'));
    expect(device.read().relationships).toEqual([link('private', elsewhere.id), expect.objectContaining({ relationshipId, enabled: true })]);
  });

  it.each([
    { label: 'a refusal', answer: refused },
    { label: 'a review still to answer', answer: { ok: true, result: { kind: 'approval_request_created', artifactId: 'ask' } } as ActionExecuteResult },
  ])('leaves neither a link nor a new folder after $label', async ({ answer }) => {
    const before = { workspaceRefs: [source], relationships: [] };
    const device = account(before);
    expect(await (await device.create('press')).settle(answer)).toEqual(answer);
    expect(device.read()).toEqual(before);
  });

  it.each([false, true])('stages Add Machine before Open and withdraws a rejected destination (effects attempted: %s)', async effectAttempted => {
    const before = { workspaceRefs: [source, elsewhere], relationships: [link('private', elsewhere.id)] };
    const device = account(before);
    const input = {
      serverId: source.serverId, machineId: target.machineId,
      source: { kind: 'workspace', workspaceId: source.id, checkout: {
        serverId: source.serverId, workspaceId: source.id, machineId: source.machineId, rootPath: source.rootPath,
      } },
      materialization: { kind: 'sync', targetPath: target.rootPath, workspaceAction: {
        kind: 'create_relationship', mode: 'keep_both_in_sync', contentPolicy, flushBeforeCommit: true,
      } },
    };
    const prepared = await device.prepare('projects.open', input, 'add-computer');
    expect(prepared.rows.workspaceRefs).toMatchObject([source,
      { id: 'new-folder', machineId: target.machineId, rootPath: target.rootPath }]);
    expect(prepared.rows.relationship).toBeUndefined();
    expect(device.read().relationships).toHaveLength(2);
    const refusal = { ok: true, result: { kind: 'refused', code: 'permission_denied', effectAttempted } } as const;
    expect(await prepared.settle(refusal)).toEqual(refusal);
    expect(device.read()).toEqual(before);

    const retry = await device.prepare('projects.open', input, 'add-computer');
    const result = opened({ ...target, workspaceId: 'new-folder' });
    expect(await retry.settle(result)).toEqual(result);
    expect(device.read().relationships).toEqual([before.relationships[0], expect.objectContaining({
      relationshipId: deriveWorkspaceSyncRelationshipId('add-computer'), enabled: true,
    })]);
  });

  it('settles Add Machine for two computers whose chosen folder is app', async () => {
    let id = 0;
    const device = account({ workspaceRefs: [source], relationships: [] }, () => `allocated-${++id}`);
    const checkout = { serverId: source.serverId, workspaceId: source.id, machineId: source.machineId, rootPath: source.rootPath };
    const destinations = [target, elsewhere].map(ref => ({ ...ref, rootPath: `/work/${ref.machineId}/app` }));
    const refs = [];
    for (const destination of destinations) {
      const requestId = `add-${destination.machineId}`;
      const request = await device.prepare('projects.open', buildWorkspaceSyncDestinationOpenInputV1({
        serverId: source.serverId, source: checkout,
        link: { ...createInput, targetMachineId: destination.machineId, targetPath: destination.rootPath },
      }), requestId);
      const ref = request.rows.workspaceRefs.find(ref => ref.machineId === destination.machineId);
      if (!ref) throw new Error('Add Machine did not stage the chosen checkout');
      refs.push(ref);
      await request.settle(opened({ ...ref, workspaceId: ref.id }));
    }

    expect(device.read().workspaceRefs).toEqual([source, ...destinations.map((destination, index) => expect.objectContaining({
      id: `allocated-${index + 1}`, machineId: destination.machineId, rootPath: destination.rootPath,
    }))]);
    expect(device.read().relationships).toEqual(refs.map(ref => expect.objectContaining({
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: ref.id, enabled: true,
    })));
  });

  it('stages Copy once when the source ID is app and leaves no link', async () => {
    const app = { ...source, id: 'app' };
    const device = account({ workspaceRefs: [app], relationships: [] });
    const targetPath = '/work/other/app';
    const request = await device.prepare('projects.open', buildWorkspaceSyncMaterializationOpenInputV1({
      serverId: app.serverId,
      source: { serverId: app.serverId, workspaceId: app.id, machineId: app.machineId, rootPath: app.rootPath },
      targetMachineId: target.machineId, targetPath, workspaceAction: { kind: 'copy_once', contentPolicy },
    }), 'copy');

    const ref = request.rows.workspaceRefs.find(ref => ref.machineId === target.machineId);
    expect(ref).toMatchObject({ id: 'new-folder', rootPath: targetPath });
    if (!ref) throw new Error('Copy once did not stage the chosen checkout');
    await request.settle(opened({ ...ref, workspaceId: ref.id }));
    expect(device.read().relationships).toEqual([]);
  });

  it('settles an unknown outcome with the next press, never with a second link', async () => {
    const same = account({ workspaceRefs: [source, target], relationships: [] });
    await (await same.create('press')).settle(unknown);
    expect(same.read().relationships).toHaveLength(1);
    const repeated = await same.create('press');
    expect(repeated.rows.relationship).toBeUndefined();
    await repeated.settle(created('press'));
    expect(same.read().relationships).toEqual([expect.objectContaining({ relationshipId: deriveWorkspaceSyncRelationshipId('press'), enabled: true })]);

    const again = account({ workspaceRefs: [source, target], relationships: [] });
    await (await again.create('press')).settle(unknown);
    await (await again.create('later')).settle(created('later'));
    expect(again.read().relationships).toEqual([expect.objectContaining({ relationshipId: deriveWorkspaceSyncRelationshipId('later'), enabled: true })]);
  });

  it('keeps a link of unknown outcome in the list when the next press is refused, so the person can stop it', async () => {
    const device = account({ workspaceRefs: [source, target], relationships: [] });
    await (await device.create('press')).settle(unknown);
    const listed = device.read();
    await (await device.create('later')).settle(refused);
    expect(device.read()).toEqual(listed);
  });

  it('keeps the link in the list when a proxy answered after the request was sent', async () => {
    const device = account({ workspaceRefs: [source, target], relationships: [link('previous')] });
    const request = await device.prepare('workspace.sync.relationship.replace', { ...createInput, destinationIntent: 'use_existing', replaceRelationshipId: 'previous' }, 'press');
    await request.settle({ ok: false, errorCode: 'project_transport_unavailable', error: 'project_transport_unavailable' });
    expect(device.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: deriveWorkspaceSyncRelationshipId('press'), enabled: false })]);
  });

  it('never takes the place of a link the person paused', async () => {
    const paused = { workspaceRefs: [source, target], relationships: [link('paused', target.id, { enabled: false, updatedAtMs: 2 })] };
    const device = account(paused);
    await expect(device.create('press')).rejects.toMatchObject({ code: 'relationship_replacement_required' });
    expect(device.read()).toEqual(paused);
  });

  it('puts the replaced link back when the replacement was refused', async () => {
    const before = { workspaceRefs: [source, target], relationships: [link('previous')] };
    const device = account(before);
    const request = await device.prepare('workspace.sync.relationship.replace', { ...createInput, destinationIntent: 'use_existing', replaceRelationshipId: 'previous' }, 'press');
    expect(request.rows.relationship?.relationshipId).toBe('previous');
    await request.settle(refused);
    expect(device.read()).toEqual(before);
  });

  it('sends one link and changes only that one, after the computer confirmed it', async () => {
    const other = link('other', elsewhere.id);
    const device = account({ workspaceRefs: [source, target, elsewhere], relationships: [link('named'), other] });
    const stop = await device.prepare('workspace.sync.relationship.terminate', { relationshipId: 'named', controllerMachineId: 'machine' }, 'stop');
    expect(stop.rows).toEqual({ workspaceRefs: [source, target], relationship: link('named') });
    await stop.settle(unknown);
    expect(device.read().relationships).toEqual([link('named'), other]);
    await stop.settle({ ok: true, result: { v: 1, relationshipId: 'named', terminated: true } });
    expect(device.read().relationships).toEqual([other]);
  });

  it('says what is missing when the computer stopped the link but the Account could not be saved, and the next Stop finishes it', async () => {
    const device = account({ workspaceRefs: [source, target], relationships: [link('named')] });
    const stopped: ActionExecuteResult = { ok: true, result: { v: 1, relationshipId: 'named', terminated: true } };
    const stop = () => device.prepare('workspace.sync.relationship.terminate', { relationshipId: 'named', controllerMachineId: 'machine' }, 'stop');
    const first = await stop();
    device.loseConnection();
    expect(await first.settle(stopped)).toMatchObject({ ok: false, errorCode: 'workspace_sync_settings_unavailable', effectAttempted: true });
    device.reconnect();
    expect(await (await stop()).settle(stopped)).toEqual(stopped);
    expect(device.read().relationships).toEqual([]);
  });

  it('admits two folders and at most the link between them', () => {
    const accepts = (rows: unknown) => WorkspaceSyncRequestRowsV1Schema.safeParse(rows).success;
    expect(accepts({ workspaceRefs: [source, target], relationship: link('named') })).toBe(true);
    expect(accepts({ workspaceRefs: [source, target, elsewhere] })).toBe(false);
    expect(accepts({ workspaceRefs: [source, target], relationship: link('other', elsewhere.id) })).toBe(false);
  });
});

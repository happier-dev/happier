import { describe, expect, it, vi } from 'vitest';
import { createArtifactAccessActionsV1 } from './artifactAccessActions.js';
import { normalizeActionExecutorThrownError, settleActionOutput } from './resultProjection.js';
import type { ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import type { ArtifactAccessGrantRowV1 } from '../../artifacts/artifactAccessV1.js';
import { createWorkBoardV1 } from '../../boards/workBoardV1.js';
import { buildWorkBoardArtifactHeaderV1 } from '../../boards/workBoardArtifactV1.js';
import { buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1, WidgetAreaLayoutV1Schema } from '../../widgets/widgetSurfaceArtifactV1.js';

it('lists the authenticated grant roster without reading private Artifact content', async () => {
  let bodyReads = 0;
  let available = true;
  const listed = { artifactId: 'workflow', ownerAccountId: 'owner', access: 'owner' as const, grants: [] };
  const owner = createArtifactAccessActionsV1({
    read: async () => {
      bodyReads++;
      throw Object.assign(new Error('artifact_read_unavailable'), { code: 'artifact_read_unavailable' });
    },
    transport: {
      list: async () => {
        if (!available) throw Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
        return listed;
      },
      set: async () => { throw new Error('unexpected mutation'); },
      remove: async () => { throw new Error('unexpected mutation'); },
    },
  });
  await expect(owner({ actionId: 'artifact.access.grants.list', input: { artifactId: listed.artifactId } }))
    .resolves.toEqual(listed);
  available = false;
  let failure: unknown;
  try {
    await owner({ actionId: 'artifact.access.grants.list', input: { artifactId: listed.artifactId } });
  } catch (error) { failure = error; }
  expect(failure).toMatchObject({ code: 'artifact_access_forbidden' });
  expect(settleActionOutput('artifact.access.grants.list', {
    ok: false, ...normalizeActionExecutorThrownError(failure),
  })).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
  expect(bodyReads).toBe(0);
});

const input = { artifactId: 'workflow', principal: { kind: 'team' as const, teamId: 'team' }, accessLevel: 'edit' as const };
const resource = { artifactId: 'workflow', access: 'owner' as const,
  header: { kind: 'workflow-definition.v1', definitionId: 'workflow', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } },
  revision: { headerVersion: 1, bodyVersion: 1 } };
const response = { artifactId: 'workflow', ownerAccountId: 'owner', access: 'owner' as const, grants: [], changed: true };

describe('Artifact grant host owner', () => {
  it('preserves the known mutation receipt when its invocation is canceled after commit', async () => {
    const cancellation = new AbortController();
    const owner = createArtifactAccessActionsV1({ read: async () => resource,
      transport: { list: async () => response, set: async () => { cancellation.abort(); return response; },
        remove: async () => response } });
    await expect(owner({ actionId: 'artifact.access.grants.set', input, signal: cancellation.signal })).resolves.toEqual(response);
  });
  it('lets owners inspect and revoke existing Home-layout grants without admitting new sharing', async () => {
    const principal = { kind: 'account' as const, accountId: 'recipient' };
    let grants: ArtifactAccessGrantRowV1[] = [{ principal, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1,
      display: { name: 'Recipient' } }];
    const { changed: _changed, ...listed } = response;
    const owner = createArtifactAccessActionsV1({ read: async () => ({ ...resource, header: { kind: 'home-hub-layout.v1' } }),
      transport: { list: async () => ({ ...listed, grants }), set: async () => response,
        remove: async () => { grants = []; return response; } } });
    await expect(owner({ actionId: 'artifact.access.grants.list', input: { artifactId: 'workflow' } }))
      .resolves.toMatchObject({ grants });
    await expect(owner({ actionId: 'artifact.access.grants.remove', input: { artifactId: 'workflow', principal } }))
      .resolves.toEqual(response);
    expect(grants).toEqual([]);
    await expect(owner({ actionId: 'artifact.access.grants.set', input: { ...input, principal } }))
      .rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
  });
  it('shares widget layouts with people, Teams and groups but refuses Home-layout grants', async () => {
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'project', projectId: 'project' } } as const;
    const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [] });
    const artifactId = buildWidgetSurfaceArtifactIdV1(surface);
    const widget = { ...resource, artifactId, header: buildWidgetSurfaceArtifactHeaderV1(layout), body: JSON.stringify(layout) };
    const widgetResponse = { ...response, artifactId };
    let opened: ArtifactSharingResourceV1 = widget;
    const write = vi.fn(async () => widgetResponse);
    const owner = createArtifactAccessActionsV1({ read: async () => opened,
      transport: { list: async () => widgetResponse, set: write, remove: write } });
    for (const principal of [{ kind: 'account', accountId: 'recipient' }, { kind: 'team', teamId: 'team' },
      { kind: 'group', teamId: 'team', groupId: 'group' }] as const) {
      await expect(owner({ actionId: 'artifact.access.grants.set', input: { ...input, artifactId, principal } })).resolves.toEqual(widgetResponse);
    }
    write.mockClear();
    const privateLayout = { ...layout, items: [{ kind: 'widget', instance: {
      v: 1, id: 'private-input', definition: { kind: 'artifact', artifactId: 'definition' },
      bindings: { cloud: { kind: 'value', value: { service: { pluginId: 'com.acme.test', localId: 'cloud' }, accountId: 'private' } } },
    } }] };
    expect(WidgetAreaLayoutV1Schema.safeParse(privateLayout).success).toBe(true);
    for (const body of ['{bad', JSON.stringify({ ...layout, surface: { ...surface, accountId: 'foreign' } }), JSON.stringify(privateLayout)]) {
      opened = { ...widget, body };
      await expect(owner({ actionId: 'artifact.access.grants.set', input: { ...input, artifactId } }))
        .rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    }
    opened = { ...widget, header: { kind: 'home-hub-layout.v1' } };
    await expect(owner({ actionId: 'artifact.access.grants.set', input: { ...input, artifactId } })).rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    expect(write).not.toHaveBeenCalled();
  });
  it.each(['owner', 'admin'] as const)('lets a locked %s revoke access using the Home response', async (access) => {
    const principal = { kind: 'account' as const, accountId: 'recipient' };
    let grants: ArtifactAccessGrantRowV1[] = [{ principal, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Recipient' } }];
    let authorized = true;
    const listed = () => ({ artifactId: 'workflow', ownerAccountId: 'owner', access, grants });
    const owner = createArtifactAccessActionsV1({
      read: async () => { throw Object.assign(new Error('artifact_read_unavailable'), { code: 'artifact_read_unavailable' }); },
      transport: {
        list: async () => listed(),
        set: async () => { throw new Error('unexpected grant'); },
        remove: async () => {
          if (!authorized) throw Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
          grants = [];
          return { ...listed(), changed: true };
        },
      },
    });
    const invocation = { actionId: 'artifact.access.grants.remove' as const, input: { artifactId: 'workflow', principal } };
    await expect(owner({ actionId: 'artifact.access.grants.list', input: { artifactId: 'workflow' } }))
      .resolves.toMatchObject({ grants: [{ principal }] });
    await expect(owner(invocation)).resolves.toMatchObject({ changed: true, grants: [] });
    authorized = false;
    await expect(owner(invocation)).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
  });

  it('returns a committed self-revocation and then preserves the Home refusal', async () => {
    const revoked = { ...response, access: null };
    let removed = false;
    const owner = createArtifactAccessActionsV1({ read: async () => ({ ...resource, access: 'admin' }),
      transport: { list: async () => response, set: async () => response,
        remove: async () => {
          if (removed) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
          removed = true;
          return revoked;
        } } });
    const invocation = { actionId: 'artifact.access.grants.remove' as const,
      input: { artifactId: input.artifactId, principal: input.principal } };
    await expect(owner(invocation)).resolves.toEqual(revoked);
    await expect(owner(invocation)).rejects.toMatchObject({ code: 'artifact_not_found' });
  });

  it('validates the opened kind and owner/admin authority before a storage mutation, while allowing grantees to list', async () => {
    const write = vi.fn(async () => response);
    const { changed: _changed, ...listed } = response;
    let opened: ArtifactSharingResourceV1 = resource;
    const owner = createArtifactAccessActionsV1({ read: async () => opened,
      transport: { list: async () => listed, set: write, remove: write } });
    // Which Project a share follows is settled against the person's record before this; the Home needs no more than the share.
    await expect(owner({ actionId: 'artifact.access.grants.set', input: { ...input, projectSourceId: 'project' } })).resolves.toEqual(response);
    expect(write.mock.calls.map(([sent]: unknown[]) => sent)).toEqual([input]);
    opened = { ...resource, access: 'admin' };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...resource, access: 'edit' };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    await expect(owner({ actionId: 'artifact.access.grants.list', input: { artifactId: 'workflow' } })).resolves.toEqual(listed);
    opened = { ...resource, header: { ...resource.header, revision: { headerVersion: 99, bodyVersion: 1 } } };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    const { access: _access, ...predecessor } = resource;
    opened = predecessor;
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_access_unavailable' });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('shares every ordinary opened document kind while retaining grant authority checks', async () => {
    let opened: ArtifactSharingResourceV1 = { ...resource, header: { kind: 'published.v1', title: 'Report' } };
    const owner = createArtifactAccessActionsV1({ read: async () => opened,
      transport: { list: async () => response, set: async () => response, remove: async () => response } });
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...opened, header: { title: 'Predecessor text document' } };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...opened, access: 'view' };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
  });

  it('uses canonical prompt and Board admission even when a client does not list their adapters', async () => {
    const board = createWorkBoardV1({ id: 'workflow', name: 'Work' });
    let opened: ArtifactSharingResourceV1 = { ...resource, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) };
    const owner = createArtifactAccessActionsV1({ read: async () => opened,
      transport: { list: async () => response, set: async () => response, remove: async () => response } });
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...opened, body: JSON.stringify({ ...board, id: 'other' }) };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    opened = { ...resource, header: { v: 1, kind: 'prompt_doc.v2', title: 'Prompt' },
      body: JSON.stringify({ v: 1, markdown: '# Prompt', createdAtMs: 0, updatedAtMs: 0 }) };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...opened, body: '{}' };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    opened = { ...resource, header: { v: 1, kind: 'prompt_bundle.v2', title: 'Bundle', bundleSchemaId: 'bundle.generic_v1' },
      body: JSON.stringify({ v: 1, entries: [{ path: 'notes.txt', contentBase64: 'bm90ZXM=', contentKind: 'utf8' }], createdAtMs: 0, updatedAtMs: 0 }) };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
    opened = { ...opened, header: { ...opened.header, bundleSchemaId: 'skills.skill_md_v1' } };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    opened = { ...opened, body: JSON.stringify({ v: 1, entries: [{ path: 'SKILL.md', contentBase64: 'IyBTa2lsbA==', contentKind: 'utf8' }], createdAtMs: 0, updatedAtMs: 0 }) };
    await expect(owner({ actionId: 'artifact.access.grants.set', input })).resolves.toEqual(response);
  });
});

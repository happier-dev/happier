import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ArtifactSharedFolderGrantRemoveInputV1Schema,
  ArtifactSharedFolderGrantSetInputV1Schema,
  type ArtifactSharedFolderGrantsV1,
  type ArtifactSharedFolderV1,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { ShareSheetModel } from '../shareSheetTypes';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const ownerAccountId = 'account-owner';
const principalA = { kind: 'account', accountId: 'account-a' } as const satisfies PrincipalRefV1;
const principalB = { kind: 'account', accountId: 'account-b' } as const satisfies PrincipalRefV1;
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

const grantLevel = (model: ShareSheetModel, accountId: string) => {
  const row = model.grants.find(candidate =>
    candidate.grant.kind === 'account' && candidate.grant.accountId === accountId,
  );
  return row?.level.kind === 'editable' ? row.level.value : undefined;
};

const grantOperation = (model: ShareSheetModel, accountId: string) =>
  model.grants.find(candidate =>
    candidate.grant.kind === 'account' && candidate.grant.accountId === accountId,
  )?.operation;

afterEach(async () => {
  await served?.dispose();
  served = null;
  await standardCleanup();
});

describe('useSharedFolderShareController', () => {
  it.each([
    { lateA: 'set' as const, expectedA: 'edit' as const },
    { lateA: 'remove' as const, expectedA: undefined },
    { lateA: 'refuse' as const, expectedA: 'view' as const },
  ])('keeps a later grant and current folder when an earlier $lateA answer arrives', async ({ lateA, expectedA }) => {
    let folder: ArtifactSharedFolderV1 = {
      id: 'folder-1',
      name: 'Team Docs',
      parentId: null,
      projectKey: null,
      ownerAccountId,
      access: 'owner',
    };
    let grants: ArtifactSharedFolderGrantsV1['grants'] = [
      {
        principal: principalA,
        accessLevel: 'view',
        createdByAccountId: ownerAccountId,
        createdAt: 1,
        display: { name: 'Avery A', username: null },
      },
      {
        principal: principalB,
        accessLevel: 'view',
        createdByAccountId: ownerAccountId,
        createdAt: 2,
        display: { name: 'Blair B', username: null },
      },
    ];
    const aStarted = createDeferred<void>();
    const releaseA = createDeferred<void>();

    served = await serveActionHomes({
      homes: [{
        key: 'home',
        serverUrl: 'https://folder-grant-order.test',
        accountId: ownerAccountId,
        currentAccount: true,
      }],
      route: async request => {
        if (request.path !== '/v1/artifact-folders/folder-1/access/grants') return undefined;
        if (request.method === 'GET') return Response.json({ folder, grants });

        const input = request.method === 'DELETE'
          ? ArtifactSharedFolderGrantRemoveInputV1Schema.parse(request.body)
          : ArtifactSharedFolderGrantSetInputV1Schema.parse(request.body);
        const accessLevel = 'accessLevel' in input ? input.accessLevel : null;
        const target = input.principal.kind === 'account' ? input.principal.accountId : null;
        if (target === principalA.accountId) {
          if (lateA === 'refuse') {
            aStarted.resolve(undefined);
            await releaseA.promise;
            return Response.json({ error: 'artifact_folder_access_forbidden' }, { status: 403 });
          }
          grants = accessLevel === null
            ? grants.filter(grant => grant.principal.kind !== 'account' || grant.principal.accountId !== target)
            : grants.map(grant => grant.principal.kind === 'account' && grant.principal.accountId === target
              ? { ...grant, accessLevel }
              : grant);
          // Serialize A's answer at its commit point, then hold only its network delivery.
          const response = Response.json({ folder, grants, prepare: [] });
          aStarted.resolve(undefined);
          await releaseA.promise;
          return response;
        }
        if (target === principalB.accountId && accessLevel !== null) {
          grants = grants.map(grant => grant.principal.kind === 'account' && grant.principal.accountId === target
            ? { ...grant, accessLevel }
            : grant);
          return Response.json({ folder, grants, prepare: [] });
        }
        return undefined;
      },
    });
    const { useSharedFolderShareController } = await import('./useSharedFolderShareController');
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };
    const hook = await renderHook(() => useSharedFolderShareController({
      scope,
      folderId: folder.id,
    }));

    await vi.waitFor(() => {
      expect(hook.getCurrent().loading).toBe(false);
      expect(grantLevel(hook.getCurrent().model, principalB.accountId)).toBe('view');
    });
    if (lateA === 'remove') {
      await act(async () => hook.getCurrent().actions.requestRemove(principalA));
      expect(hook.getCurrent().model.grants.find(row => row.grant.kind === 'account'
        && row.grant.accountId === principalA.accountId)?.removal.kind).toBe('confirming');
      await act(async () => hook.getCurrent().actions.confirmRemove(principalA));
    } else {
      await act(async () => hook.getCurrent().actions.setAccessLevel(principalA, 'edit'));
    }
    await aStarted.promise;

    // A separate reparent owner has already installed this newer folder value.
    folder = { ...folder, parentId: 'parent-current' };
    await act(async () => hook.getCurrent().replaceFolder(folder));
    await act(async () => hook.getCurrent().actions.setAccessLevel(principalB, 'admin'));
    await vi.waitFor(() => {
      expect(grantLevel(hook.getCurrent().model, principalB.accountId)).toBe('admin');
      expect(hook.getCurrent().folder?.parentId).toBe('parent-current');
    });

    releaseA.resolve(undefined);
    await vi.waitFor(() => {
      expect(grantLevel(hook.getCurrent().model, principalA.accountId)).toBe(expectedA);
      expect(grantLevel(hook.getCurrent().model, principalB.accountId)).toBe('admin');
      expect(hook.getCurrent().folder?.parentId).toBe('parent-current');
      if (lateA === 'refuse') {
        expect(grantOperation(hook.getCurrent().model, principalA.accountId)).toMatchObject({
          kind: 'error',
          error: { code: 'artifact_folder_access_forbidden' },
        });
      } else if (lateA === 'set') {
        expect(grantOperation(hook.getCurrent().model, principalA.accountId)).toEqual({ kind: 'idle' });
      } else {
        expect(grantOperation(hook.getCurrent().model, principalA.accountId)).toBeUndefined();
      }
    });

    await hook.unmount();
    const reopened = await renderHook(() => useSharedFolderShareController({
      scope,
      folderId: folder.id,
    }));
    await vi.waitFor(() => {
      expect(reopened.getCurrent().loading).toBe(false);
      expect(grantLevel(reopened.getCurrent().model, principalA.accountId)).toBe(expectedA);
      expect(grantLevel(reopened.getCurrent().model, principalB.accountId)).toBe('admin');
      expect(reopened.getCurrent().folder?.parentId).toBe('parent-current');
    });
    await reopened.unmount();
  });
});

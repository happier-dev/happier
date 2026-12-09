import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
const modal = vi.hoisted(() => ({ confirm: true, lastTitle: '', lastBody: '' }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({
    renderCustomModals: true,
    spies: {
      confirm: async (title: string, body?: string) => {
        modal.lastTitle = title;
        modal.lastBody = body ?? '';
        return modal.confirm;
      },
    },
  }).module;
});

const { DocumentSharedFolderSection } = await import('./DocumentSharedFolderSection');

const accountId = 'account-owner';
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
  await served?.dispose();
  served = null;
  modal.confirm = true;
  modal.lastTitle = '';
  modal.lastBody = '';
  await standardCleanup();
});

describe('DocumentSharedFolderSection', () => {
  it('renders reader-only Via folder visibility without move controls', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') {
          return Response.json({
            folder: {
              id: 'folder-1',
              name: 'Design Reviews',
              parentId: null,
              projectKey: null,
              ownerAccountId: 'other-owner',
              access: 'view',
            },
          });
        }
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
          return Response.json({ folders: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(
      <DocumentSharedFolderSection scope={scope} artifactId="art-1" editable={false} />,
    );
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('document-shared-folder.via')).not.toBeNull(),
      );
      expect(screen.getTextContent()).toContain('Design Reviews');
      expect(screen.findByTestId('document-shared-folder.remove')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('confirms named access loss before moving and offers Undo back to the previous folder', async () => {
    const writes: ServedHomeRequest[] = [];
    let currentFolder: Record<string, unknown> | null = {
      id: 'folder-1',
      name: 'Team Docs',
      parentId: null,
      projectKey: null,
      ownerAccountId: accountId,
      access: 'owner',
    };
    const folder2 = {
      id: 'folder-2',
      name: 'Private Archive',
      parentId: null,
      projectKey: null,
      ownerAccountId: accountId,
      access: 'owner',
    };

    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') {
          return Response.json({ folder: currentFolder });
        }
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
          return Response.json({ folders: [currentFolder ?? folder2, folder2].filter(Boolean) });
        }
        if (request.path === '/v1/artifacts/art-1/folder/preview' && request.method === 'POST') {
          const body = request.body as { folderId: string | null };
          return Response.json({
            currentFolderId: currentFolder ? String(currentFolder.id) : null,
            accessLost:
              body.folderId === 'folder-2'
                ? [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }]
                : [],
          });
        }
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'PUT') {
          writes.push(request);
          const body = request.body as { folderId: string | null };
          currentFolder = body.folderId === 'folder-2' ? folder2 : body.folderId === 'folder-1'
            ? {
                id: 'folder-1',
                name: 'Team Docs',
                parentId: null,
                projectKey: null,
                ownerAccountId: accountId,
                access: 'owner',
              }
            : null;
          return Response.json({ folder: currentFolder, prepare: [] });
        }
        return undefined;
      },
    });

    const scope = { serverId: served.homes.home!.id, accountId };
    modal.confirm = false;
    const screen = await renderScreen(
      <DocumentSharedFolderSection scope={scope} artifactId="art-1" editable />,
    );
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('document-shared-folder.option.folder-2')).not.toBeNull(),
      );
      // Declining access-loss confirmation makes zero PUT writes.
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      expect(modal.lastBody).toContain('Bob Rivera');
      expect(writes).toHaveLength(0);

      // Confirming executes the move and renders Undo.
      modal.confirm = true;
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.body).toEqual({ folderId: 'folder-2' });
      await vi.waitFor(() =>
        expect(screen.findByTestId('document-shared-folder.undo')).not.toBeNull(),
      );

      // Pressing Undo moves back to folder-1.
      await screen.pressByTestIdAsync('document-shared-folder.undo');
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]!.body).toEqual({ folderId: 'folder-1' });
    } finally {
      await screen.unmount();
    }
  });
});

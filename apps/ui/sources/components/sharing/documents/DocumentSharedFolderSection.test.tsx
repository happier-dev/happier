import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { editItemShareV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { makeClassicalAccountResourceRecipient, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { ArtifactSharedFolderGrantRemoveInputV1Schema, ArtifactSharedFolderGrantSetInputV1Schema, type ArtifactSharedFolderGrantsV1, type ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';

import { findAllHostTestInstances, renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from '@/dev/testkit/hooks/renderHook';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { namedArtifactHeadersResponse } from '@/dev/testkit/harness/artifactShareHome';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';
import { t } from '@/text';
import type { ConfirmModalPeople } from '@/modal/types';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
const modal = vi.hoisted(() => ({ confirm: true, lastTitle: '', lastBody: '',
  lastPeople: [] as readonly ConfirmModalPeople[], lastNote: '' as string | undefined }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({
    renderCustomModals: true,
    spies: {
      confirm: async (title: string, body?: string, options?: Readonly<{ people?: readonly ConfirmModalPeople[]; note?: string }>) => {
        modal.lastTitle = title;
        modal.lastPeople = options?.people ?? [];
        modal.lastNote = options?.note;
        modal.lastBody = [body ?? '', ...modal.lastPeople.flatMap(group => [group.label, ...group.people.map(person => `${person.name} ${person.detail ?? ''}`)])].join('\n');
        return modal.confirm;
      },
    },
  }).module;
});

// The virtualized renderer is a third-party boundary; the section and the sheet's list stay real.
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true });
});

const { useDocumentSharedFolderSections } = await import('./DocumentSharedFolderSection');
const { SharedFolderShareSheet } = await import('../folders/showSharedFolderShareSheet');
const { SelectionList } = await import('@/components/ui/selectionList');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');
const { retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { Modal, ModalProvider } = await import('@/modal');

/** The section as the share sheet draws it: rows of the sheet's own list. */
function DocumentSharedFolderSection(props: Parameters<typeof useDocumentSharedFolderSections>[0]) {
  const { sections } = useDocumentSharedFolderSections(props);
  return <>
    <SelectionList rootStep={{ id: 'shared-folder', sections }} onSelect={() => {}} onRequestClose={() => {}} />
    <PresentationNoticeHost />
  </>;
}

/** Who the last question listed under a heading. */
const namesUnder = (heading: Parameters<typeof t>[0]) =>
  modal.lastPeople.find(group => group.label === t(heading))?.people.map(person => person.name);
const detailOf = (name: string) => modal.lastPeople.flatMap(group => group.people).find(person => person.name === name)?.detail;

const accountId = 'account-owner';
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
  Modal.hideAll();
  await served?.dispose();
  served = null;
  modal.confirm = true;
  modal.lastTitle = '';
  modal.lastBody = '';
  modal.lastPeople = [];
  modal.lastNote = undefined;
  retirePresentationNotice();
  await standardCleanup();
});

describe('DocumentSharedFolderSection', () => {
  it.each([true, false])('uses the saved move audience when its list is present: %s', async (hasSavedAudience) => {
    const destination = { id: 'destination', name: 'Designs', parentId: null, projectKey: null,
      ownerAccountId: accountId, access: 'owner' };
    const ada = { accountId: 'ada', displayName: 'Ada' };
    const ben = { accountId: 'ben', displayName: 'Ben' };
    const path = '/v1/artifacts/art-1/folder';
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://share-folders.test', accountId, currentAccount: true, accountMode: 'plain' }],
      route: ({ method, path: requested }) => {
        if (method === 'GET' && requested === path) return Response.json({ folder: null });
        if (method === 'GET' && requested === '/v1/artifact-folders') return Response.json({ folders: [destination] });
        if (method === 'POST' && requested === `${path}/preview`) {
          return Response.json({ currentFolderId: null, accessLost: [], accessGained: [ada] });
        }
        if (method === 'PUT' && requested === path) {
          return Response.json({ folder: destination, prepare: [], ...(hasSavedAudience ? { accessGained: [ada, ben] } : {}) });
        }
        return undefined;
      },
    });

    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable />);
    try {
      const choice = 'document-shared-folder.option.destination';
      await vi.waitFor(() => expect(screen.findByTestId(choice)).not.toBeNull());
      await screen.pressByTestIdAsync(choice);
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.folders.movedInto', { name: destination.name })));
      const names = screen.getTextContent();
      if (hasSavedAudience) expect(names).toContain(t('shareSheet.folders.gained', { people: 'Ada, Ben' }));
      else expect(names).not.toContain('Ada');
    } finally { await screen.unmount(); }
  });

  it('only offers writable folders for a document move, with readable ancestors for the labels', async () => {
    const view = { id: 'view', name: 'Planning', parentId: null, projectKey: null,
      ownerAccountId: 'folder-owner', access: 'view' };
    const comment = { ...view, id: 'comment', name: 'Read through old grant', access: 'comment' };
    const destination = { ...view, id: 'edit', name: 'Designs', parentId: view.id, access: 'edit' };
    const other = { ...destination, id: 'other', parentId: null };
    const path = '/v1/artifacts/art-1/folder';
    const writes: unknown[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://share-folders.test', accountId, currentAccount: true, accountMode: 'plain' }],
      route: request => {
        if (request.path === '/v1/artifact-folders') return Response.json({ folders: [view, comment, destination, other] });
        if (request.path === path && request.method === 'GET') return Response.json({ folder: null });
        if (request.path === `${path}/preview`) return Response.json({ currentFolderId: null, accessLost: [] });
        if (request.path === path && request.method === 'PUT') {
          writes.push(request.body);
          return Response.json({ folder: writes.length === 1 ? destination : null, prepare: [] });
        }
        return undefined;
      },
    });
    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable />);
    try {
      const choice = 'document-shared-folder.option.edit';
      await vi.waitFor(() => expect(screen.findByTestId(choice)).not.toBeNull());
      expect(screen.getTextContent()).toContain('Planning / Designs');
      expect(screen.findByTestId('document-shared-folder.option.view')).toBeNull();
      expect(screen.findByTestId('document-shared-folder.option.comment')).toBeNull();
      await screen.pressByTestIdAsync(choice);
      const undo = 'current-session-presentation-notice-undo';
      await vi.waitFor(() => expect(screen.findByTestId(undo)).not.toBeNull());
      await screen.pressByTestIdAsync(undo);
      await vi.waitFor(() => expect(writes).toEqual([{ folderId: 'edit' }, { folderId: null }]));
    } finally { await screen.unmount(); }
  });

  it.each(['document', 'folder'] as const)('omits Undo when a %s moves out of a known View-only folder', async kind => {
    const origin = { id: 'origin', name: 'Planning', parentId: null, projectKey: null,
      ownerAccountId: 'folder-owner', access: 'view' };
    const child = { ...origin, id: 'child', name: 'Drafts', parentId: origin.id, ownerAccountId: accountId, access: 'owner' };
    const documentPath = '/v1/artifacts/art-1/folder';
    const folderPath = '/v1/artifact-folders/child/parent';
    const writes: unknown[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://share-folders.test', accountId, currentAccount: true, accountMode: 'plain' }],
      route: request => {
        if (request.path === '/v1/artifact-folders') return Response.json({ folders: [origin, child] });
        if (request.path === '/v1/artifact-folders/child/access/grants') return Response.json({ folder: child, grants: [] });
        if (request.path === documentPath && request.method === 'GET') return Response.json({ folder: origin });
        if (request.path === `${documentPath}/preview` || (request.path === folderPath && request.method === 'POST')) {
          return Response.json({ currentFolderId: origin.id, losesAccess: false, accessLost: [] });
        }
        if (request.method === 'PUT' && (request.path === documentPath || request.path === folderPath)) {
          writes.push(request.body);
          return Response.json({ folder: kind === 'document' ? null : { ...child, parentId: null }, prepare: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(kind === 'document' ? <DocumentSharedFolderSection scope={scope} artifactId="art-1" editable /> : <>
      <SharedFolderShareSheet scope={scope} folderId={child.id} />
      <PresentationNoticeHost />
    </>);
    try {
      const move = kind === 'document' ? 'document-shared-folder.remove' : 'shared-folder-share.parent.top';
      await vi.waitFor(() => expect(screen.findByTestId(move)).not.toBeNull());
      await screen.pressByTestIdAsync(move);
      await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull());
      expect(writes).toEqual([kind === 'document' ? { folderId: null } : { parentId: null }]);
      expect(screen.findByTestId('current-session-presentation-notice-undo')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each(['editable', 'hidden'] as const)('offers Undo for a source whose name is not loaded, not for one the person may not see (%s)', async (visibility) => {
    const origin = { id: 'origin', name: 'Planning', parentId: null, projectKey: null,
      ownerAccountId: 'folder-owner', access: 'edit' };
    let placement: string | null = origin.id;
    const path = '/v1/artifacts/art-1/folder';
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://share-folders.test', accountId, currentAccount: true, accountMode: 'plain' }],
      route: ({ method, path: requested, body }) => {
        if (method === 'GET' && requested === path) {
          // The placement and folder list were first read before the current folder's name was available.
          return Response.json({ folder: null });
        }
        if (method === 'GET' && requested === '/v1/artifact-folders') return Response.json({ folders: [] });
        if (method === 'POST' && requested === `${path}/preview`) {
          return Response.json({ ...(visibility === 'hidden' && placement === origin.id ? {} : { currentFolderId: placement }),
            losesAccess: placement === origin.id, accessLost: [] });
        }
        if (method === 'PUT' && requested === path) {
          placement = (body as { folderId: string | null }).folderId;
          return Response.json({ folder: placement === origin.id ? origin : null, prepare: [] });
        }
        return undefined;
      },
    });

    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable hasInheritedAudience />);
    try {
      const remove = 'document-shared-folder.remove';
      await vi.waitFor(() => expect(screen.findByTestId(remove)).not.toBeNull());
      await screen.pressByTestIdAsync(remove);
      await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull());
      expect(placement).toBeNull();
      expect(screen.getTextContent()).not.toContain(origin.name);
      const undo = 'current-session-presentation-notice-undo';
      if (visibility === 'editable') {
        await screen.pressByTestIdAsync(undo);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.folders.via', { name: origin.name })));
        expect(placement).toBe(origin.id);
      } else {
        expect(screen.findByTestId(undo)).toBeNull();
      }
    } finally { await screen.unmount(); }
  });

  it('lets a viewer retry the first placement read and see the folder audience', async () => {
    const viewer = 'view-only-account';
    const folder = { id: 'planning', name: 'Planning', parentId: null, projectKey: null,
      ownerAccountId: accountId, access: 'view' };
    let reads = 0;
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://view-folder.test', accountId: viewer, currentAccount: true }],
      route: request => {
        if (request.method !== 'GET' || request.path !== '/v1/artifacts/art-1/folder') return undefined;
        if (++reads === 1) return Response.json({}, { status: 503 });
        return Response.json({ folder, inheritedAudience: [{ folderId: folder.id, folderName: folder.name, grants: [] }] });
      },
    });
    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId: viewer }} artifactId="art-1" editable={false} />);
    try {
      const retry = 'document-shared-folder.error-action';
      await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull());
      expect(screen.findByTestId('document-shared-folder.via')).toBeNull();
      await screen.pressByTestIdAsync(retry);
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.via')).not.toBeNull());
      expect(screen.getTextContent()).toContain('Planning');
      expect(screen.findByTestId(retry)).toBeNull();
      expect(screen.findByTestId('document-shared-folder.remove')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('distinguishes empty, refused, and failed folder lists', async () => {
    served = await serveActionHomes({
      homes: [
        { key: 'empty', serverUrl: 'https://empty-folders.test', accountId, currentAccount: true },
        { key: 'refused', serverUrl: 'https://refused-folders.test', accountId: 'other-owner', currentAccount: true },
        { key: 'failed', serverUrl: 'https://failed-folders.test', accountId: 'failed-owner', currentAccount: true },
      ],
      route: request => {
        if (request.method !== 'GET') return undefined;
        if (request.path === '/v1/artifacts/art-1/folder') return Response.json({ folder: null });
        if (request.path === '/v1/artifact-folders') {
          if (request.accountId === 'failed-owner') return Response.json({}, { status: 500 });
          return request.accountId === accountId ? Response.json({ folders: [] })
            : Response.json({ error: 'artifact_folder_access_forbidden' }, { status: 403 });
        }
        return undefined;
      },
    });
    const mount = (key: 'empty' | 'refused' | 'failed', owner: string) => <DocumentSharedFolderSection
      key={key} scope={{ serverId: served!.homes[key]!.id, accountId: owner }} artifactId="art-1" editable />;
    const screen = await renderScreen(mount('empty', accountId));
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.create')).not.toBeNull());
      expect(screen.findByTestId('document-shared-folder.error')).toBeNull();

      await screen.update(mount('refused', 'other-owner'));
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('shareSheet.folders.errors.forbidden'));
      expect(screen.findByTestId('document-shared-folder.create')).not.toBeNull();

      await screen.update(mount('failed', 'failed-owner'));
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('shareSheet.folders.errors.listFailed'));
    } finally { await screen.unmount(); }
  });

  it('retries the destination list in place and moves to the chosen Project folder', async () => {
    const base = { parentId: null, ownerAccountId: accountId, access: 'owner' } as const;
    const origin = { ...base, id: 'notes', name: 'Notes', projectKey: null };
    const destination = { ...base, id: 'launch', name: 'Launch', projectKey: 'project-checkout' };
    const other = { ...base, id: 'archive', name: 'Archive', projectKey: null };
    let folderReads = 0;
    let selectedFolderId = origin.id;
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://share-folders.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
          return ++folderReads === 1 ? Response.json({}, { status: 503 })
            : Response.json({ folders: [origin, other, destination] });
        }
        if (request.path === '/v1/artifacts/art-1/folder/preview' && request.method === 'POST') {
          return Response.json({ currentFolderId: selectedFolderId, accessLost: [] });
        }
        if (request.path === '/v1/artifacts/art-1/folder') {
          if (request.method === 'GET') return Response.json({ folder: origin });
          if (request.method === 'PUT') {
            selectedFolderId = (request.body as { folderId: string }).folderId;
            return Response.json({ folder: [origin, other, destination].find(folder => folder.id === selectedFolderId), prepare: [] });
          }
        }
        return undefined;
      },
    });
    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
      expect(screen.findByTestId('document-shared-folder.current')).not.toBeNull();
      const retry = 'document-shared-folder.error-action';
      expect(screen.findByTestId(retry)).not.toBeNull();
      await screen.pressByTestIdAsync(retry);
      const option = `document-shared-folder.option.${destination.id}`;
      await vi.waitFor(() => expect(screen.findByTestId(option)).not.toBeNull());
      expect(screen.findByTestId('document-shared-folder.current')).not.toBeNull();
      expect(screen.findByTestId(retry)).toBeNull();
      await screen.pressByTestIdAsync(option);
      await vi.waitFor(() => expect(selectedFolderId).toBe(destination.id));
      await vi.waitFor(() => expect(screen.findByTestId(option)).toBeNull());
      expect(screen.findByTestId(`document-shared-folder.option.${origin.id}`)).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('honors the shared-folder Action setting before a mounted move writes to Home', async () => {
    let writes = 0;
    const folder = { id: 'destination', name: 'Designs', parentId: null, projectKey: null,
      ownerAccountId: accountId, access: 'owner' };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, actions: {
          'artifact.folders.shared.placement.set': { disabledSurfaces: ['ui'] },
        } } } }],
      route: request => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') return Response.json({ folder: null });
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') return Response.json({ folders: [folder] });
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview')) return Response.json({ currentFolderId: null, accessLost: [] });
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'PUT') {
          writes += 1;
          return Response.json({ folder, prepare: [] });
        }
        return undefined;
      },
    });
    const screen = await renderScreen(<DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable />);
    await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.option.destination')).not.toBeNull());
    await screen.pressByTestIdAsync('document-shared-folder.option.destination');
    expect(writes).toBe(0);
    await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
  });

  it('offers writable parents for a Project folder and excludes its own descendants', async () => {
    const base = { parentId: null, ownerAccountId: accountId, access: 'owner' } as const;
    const inProject = { ...base, id: 'launch', name: 'Launch', projectKey: 'project-checkout' };
    const studio = { ...base, id: 'studio', name: 'Studio', projectKey: null };
    const field = { ...base, id: 'field', name: 'Field', projectKey: null };
    const plain = { ...base, id: 'designs', name: 'Designs', parentId: studio.id, projectKey: null };
    const other = { ...plain, id: 'designs-other', parentId: field.id };
    const child = { ...inProject, id: 'notes', name: 'Notes', parentId: inProject.id };
    const grandchild = { ...child, id: 'drafts', name: 'Drafts', parentId: child.id };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.method !== 'GET') return undefined;
        if (request.path === '/v1/artifacts/art-1/folder') return Response.json({ folder: inProject });
        // The Home answers a Project query with that Project's folders only.
        if (request.path === '/v1/artifact-folders') return Response.json({ folders:
          request.url.searchParams.has('projectKey') ? [inProject, child, grandchild] : [inProject, child, grandchild, plain, other, studio, field] });
        if (request.path === '/v1/artifact-folders/launch/access/grants') return Response.json({ folder: inProject, grants: [] });
        return undefined;
      },
    });
    const screen = await renderScreen(<ModalProvider><DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable /></ModalProvider>);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.change-on-folder')).not.toBeNull());
      await vi.waitFor(() => {
        expect(screen.findHostByTestId('document-shared-folder.option.designs')).not.toBeNull();
        expect(screen.findHostByTestId('document-shared-folder.option.designs-other')).not.toBeNull();
        expect(screen.findHostByTestId('document-shared-folder.option.notes')).not.toBeNull();
        expect(screen.findHostByTestId('document-shared-folder.option.drafts')).not.toBeNull();
      });
      const documentPickerNames = screen.getTextContent();
      const control = { getBoundingClientRect: () => ({ left: 900, top: 320, width: 80, height: 32 }) };
      const manage = screen.tree.findAll(node => node.props?.testID === 'document-shared-folder.change-on-folder'
        && typeof node.props.onPress === 'function')[0]!;
      await act(async () => manage.props.onPress({ currentTarget: control }));
      await vi.waitFor(() => {
        expect(screen.findHostByTestId('shared-folder-share.parent.designs')).not.toBeNull();
        expect(screen.findHostByTestId('shared-folder-share.parent.designs-other')).not.toBeNull();
      });
      expect(screen.findHostByTestId('shared-folder-share.parent.launch')).toBeNull();
      expect(screen.findHostByTestId('shared-folder-share.parent.notes')).toBeNull();
      expect(screen.findHostByTestId('shared-folder-share.parent.drafts')).toBeNull();
      const names = ['Studio / Designs', 'Field / Designs'];
      for (const name of names) {
        expect.soft(documentPickerNames).toContain(name);
        expect.soft(screen.getTextContent()).toContain(name);
      }
      // The sheet hangs from the pressed control, as it does from a Project, and adds people as every share sheet does.
      const chrome = vi.mocked(Modal.show).mock.lastCall?.[0].chrome;
      expect(chrome?.kind === 'card' && chrome.anchor?.kind === 'view' ? chrome.anchor.ref.current : null).toBe(control);
      expect(screen.findByTestId('shared-folder-share:shared-folder-share-invite')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('shareSheet.folders.description'));
    } finally { await screen.unmount(); }
  });

  it('names the folders to choose from by their new path after the folder moved', async () => {
    const base = { projectKey: null, ownerAccountId: accountId, access: 'owner' } as const;
    const studio = { ...base, id: 'studio', name: 'Studio', parentId: null };
    const launch = { ...base, id: 'launch', name: 'Launch', parentId: null as string | null };
    const notes = { ...base, id: 'notes', name: 'Notes', parentId: launch.id };
    const otherNotes = { ...base, id: 'other-notes', name: 'Notes', parentId: null };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifacts/art-1/folder') return Response.json({ folder: launch });
        if (request.path === '/v1/artifact-folders') return Response.json({ folders: [studio, launch, notes, otherNotes] });
        if (request.path === '/v1/artifact-folders/launch/access/grants') return Response.json({ folder: launch, grants: [] });
        if (request.path !== '/v1/artifact-folders/launch/parent') return undefined;
        if (request.method === 'POST') return Response.json({ currentFolderId: launch.parentId, losesAccess: false, accessLost: [] });
        launch.parentId = (request.body as { parentId: string | null }).parentId;
        return Response.json({ folder: launch, prepare: [] });
      },
    });
    const screen = await renderScreen(<ModalProvider><DocumentSharedFolderSection
      scope={{ serverId: served.homes.home!.id, accountId }} artifactId="art-1" editable /></ModalProvider>);
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Launch / Notes'));
      expect(screen.getTextContent()).not.toContain('Studio / Launch / Notes');
      await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
      await vi.waitFor(() => expect(screen.findHostByTestId('shared-folder-share.parent.studio')).not.toBeNull());
      await screen.pressByTestIdAsync('shared-folder-share.parent.studio');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Studio / Launch / Notes'));
    } finally { await screen.unmount(); }
  });

  it.each([
    ['artifact_folder_access_forbidden', 'forbidden'],
    ['artifact_folder_item_sharing_restricted', 'itemSharingRestricted'],
  ] as const)('shows %s before any document placement write', async (error, messageKey) => {
    let writes = 0;
    const folder = { id: 'destination', name: 'Designs', parentId: null, projectKey: null,
      ownerAccountId: accountId, access: 'owner' };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') return Response.json({ folder: null });
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') return Response.json({ folders: [folder] });
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview')) {
          return Response.json({ error }, { status: 403 });
        }
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'PUT') {
          writes += 1;
          return Response.json({ folder, prepare: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const { previewArtifactSharedFolderPlacement } = await import('@/sync/api/artifacts/apiArtifactSharedFolders');
    expect(await previewArtifactSharedFolderPlacement(scope, 'art-1', folder.id)).toMatchObject({
      ok: false, code: error,
    });
    const screen = await renderScreen(<DocumentSharedFolderSection scope={scope} artifactId="art-1" editable />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.option.destination')).not.toBeNull());
      await screen.pressByTestIdAsync('document-shared-folder.option.destination');
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t(`shareSheet.folders.errors.${messageKey}`));
      expect(writes).toBe(0);
      expect(screen.findByTestId('current-session-presentation-notice-undo')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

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

  it.each([null, false, true])('previews an item move when Undo confirmation is %s', async (undoConfirmation) => {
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
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview') && request.method === 'POST') {
          const body = request.body as { folderId: string | null };
          return Response.json({
            currentFolderId: currentFolder ? String(currentFolder.id) : null,
            accessLost: body.folderId === 'folder-2' ? [{ accountId: 'acct-alice', displayName: 'Alice Chen' }] : undoConfirmation === null ? [] : [{ accountId: 'acct-new', displayName: 'New Reader' }],
            accessGained: body.folderId === 'folder-2' ? [{ accountId: 'acct-zoe', displayName: 'Zoe Lind' }] : [],
            // The Home lists everybody who still has some access, also the one whose access drops.
            accessRetained: body.folderId === 'folder-2' ? [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }, { accountId: 'acct-cleo', displayName: 'Cleo Ray' }] : [],
            accessDowngraded:
              body.folderId === 'folder-2'
                ? [{ accountId: 'acct-bob', displayName: 'Bob Rivera', fromAccess: 'edit', toAccess: 'view' }]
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
      expect(screen.findByTestId('document-shared-folder.current')).not.toBeNull();
      expect(screen.findByTestId('document-shared-folder.create')).toBeNull();
      // Declining the server-owned access downgrade confirmation makes zero PUT writes.
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      expect(modal.lastBody).toContain('Bob Rivera');
      expect(namesUnder('shareSheet.folders.moveOut.loses')).toContain('Alice Chen');
      expect(namesUnder('shareSheet.folders.moveOut.gains')).toEqual(['Zoe Lind']);
      // Bob drops from edit to view: named once, with what he loses, not again among those who keep access.
      expect(namesUnder('shareSheet.folders.moveOut.loses')).toContain('Bob Rivera');
      expect(namesUnder('shareSheet.folders.moveOut.retains')).toEqual(['Cleo Ray']);
      expect(detailOf('Alice Chen')).toBe(t('shareSheet.folders.moveOut.viaFolder'));
      expect(modal.lastNote).toBe(t('shareSheet.folders.moveOut.takesEffect'));
      expect(modal.lastBody).toContain('Can edit');
      expect(modal.lastBody).toContain('Can view');
      expect(modal.lastTitle).toContain('Team Docs');
      expect(writes).toHaveLength(0);

      // Confirming executes the move and offers Undo in the shared notice, without adding a list row.
      modal.confirm = true;
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.body).toEqual({ folderId: 'folder-2' });
      await vi.waitFor(() =>
        expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull(),
      );
      expect(screen.findByTestId('document-shared-folder.undo')).toBeNull();
      if (undoConfirmation === false) {
        // The document hasn't moved again, so the finished move can still be taken back.
        modal.confirm = false;
        await screen.pressByTestIdAsync('document-shared-folder.remove');
        await vi.waitFor(() => expect(modal.lastBody).toContain('New Reader'));
        expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull();
      }

      // A new reader appears only in the reverse preview.
      modal.lastBody = '';
      modal.confirm = undoConfirmation !== false;
      await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
      if (undoConfirmation !== null) await vi.waitFor(() => expect(modal.lastBody).toContain('New Reader'));
      if (undoConfirmation === false) {
        expect(writes).toHaveLength(1);
        expect(currentFolder?.id).toBe('folder-2');
        return;
      }
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      if (undoConfirmation === null) expect(modal.lastBody).toBe('');
      expect(writes[1]!.body).toEqual({ folderId: 'folder-1' });
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    ['POST', 'artifact_folder_item_sharing_restricted', 'An item’s sharing rules don’t allow this change.'],
    ['PUT', 'artifact_folder_item_sharing_restricted', 'An item’s sharing rules don’t allow this change.'],
    ['POST', 'artifact_folder_access_forbidden', 'Only the folder’s owner or an admin can change this.'],
    ['POST', 'future_folder_refusal', 'Couldn’t update the folder. Try again.'],
  ] as const)('shows the folder owner the %s refusal %s in the share sheet', async (refusedMethod, error, message) => {
    const folder = { id: 'folder-1', name: 'Drafts', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    const parent = { ...folder, id: 'folder-2', name: 'Team files' };
    const attempts: string[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifacts/art-1/folder') return Response.json({ folder });
        if (request.path === '/v1/artifact-folders') return Response.json({ folders: [folder, parent] });
        if (request.path === '/v1/artifact-folders/folder-1/access/grants') return Response.json({ folder, grants: [] });
        if (request.path !== '/v1/artifact-folders/folder-1/parent') return undefined;
        attempts.push(request.method);
        if (request.method === refusedMethod) return Response.json({ error }, { status: 403 });
        return Response.json({ currentFolderId: folder.parentId, losesAccess: false, accessLost: [] });
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(<ModalProvider><DocumentSharedFolderSection scope={scope} artifactId="art-1" editable /></ModalProvider>);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.change-on-folder')).not.toBeNull());
      await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
      const target = 'shared-folder-share.parent.folder-2';
      await vi.waitFor(() => expect(screen.findHostByTestId(target)).not.toBeNull());
      await screen.pressByTestIdAsync(target);
      const issue = 'shared-folder-share.parent.error';
      await vi.waitFor(() => expect(screen.findByTestId(issue)).not.toBeNull());
      expect(screen.getTextContent(screen.findByTestId(issue)!)).toContain(message);
      expect(attempts).toEqual(refusedMethod === 'POST' ? ['POST'] : ['POST', 'PUT']);
      expect(screen.findByTestId('shared-folder-share:shared-folder-share-done')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each(['known', 'hidden'] as const)('keeps Retry and the move notice when the folders to choose from could not be read (previous folder %s)', async (previous) => {
    const parent = { id: 'folder-2', name: 'Team files', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    const folder = { ...parent, id: 'folder-1', name: 'Drafts', parentId: parent.id as string | null };
    const writes: unknown[] = [];
    let listed = false;
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifact-folders') return listed ? Response.json({ folders: [folder, parent] }) : Response.json({}, { status: 503 });
        if (request.path === '/v1/artifact-folders/folder-1/access/grants') return Response.json({ folder, grants: [] });
        if (request.path !== '/v1/artifact-folders/folder-1/parent') return undefined;
        if (request.method === 'POST') return Response.json({
          ...(previous === 'hidden' ? {} : { currentFolderId: folder.parentId }), losesAccess: false, accessLost: [] });
        const { parentId } = request.body as { parentId: string | null };
        writes.push(parentId);
        folder.parentId = parentId;
        return Response.json({ folder, prepare: [] });
      },
    });
    const screen = await renderScreen(<>
      <SharedFolderShareSheet scope={{ serverId: served.homes.home!.id, accountId }} folderId={folder.id} />
      <PresentationNoticeHost />
    </>);
    try {
      const failure = 'shared-folder-share.parent.list-error';
      await vi.waitFor(() => expect(screen.findByTestId(failure)).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('shareSheet.folders.errors.listFailed'));

      await screen.pressByTestIdAsync('shared-folder-share.parent.top');
      await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull());
      expect(writes).toEqual([null]);
      const undo = 'current-session-presentation-notice-undo';
      if (previous === 'hidden') expect(screen.findByTestId(undo)).toBeNull();
      else {
        await screen.pressByTestIdAsync(undo);
        await vi.waitFor(() => expect(writes).toEqual([null, parent.id]));
      }

      listed = true;
      await screen.pressByTestIdAsync(`${failure}-action`);
      await vi.waitFor(() => expect(screen.findHostByTestId(`shared-folder-share.parent.${parent.id}`)).not.toBeNull());
      expect(screen.findByTestId(failure)).toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each([null, false, true])('previews a folder move when Undo confirmation is %s', async (undoConfirmation) => {
    const folder = { id: 'folder-1', name: 'Drafts', parentId: null as string | null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    const parent = { ...folder, id: 'folder-2', name: 'Team files' };
    const writes: unknown[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/artifacts/art-1/folder') return Response.json({ folder });
        if (request.path === '/v1/artifact-folders') return Response.json({ folders: [folder, parent] });
        if (request.path === '/v1/artifact-folders/folder-1/access/grants') return Response.json({ folder, grants: [] });
        if (request.path !== '/v1/artifact-folders/folder-1/parent') return undefined;
        const { parentId } = request.body as { parentId: string | null };
        if (request.method === 'POST') return Response.json({
          currentFolderId: folder.parentId, losesAccess: parentId === null && undoConfirmation !== null,
          accessLost: parentId === null && undoConfirmation !== null
            ? [{ accountId: 'acct-new', displayName: 'New Reader' }] : [],
        });
        writes.push(parentId);
        folder.parentId = parentId;
        return Response.json({ folder, prepare: [] });
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(<ModalProvider><DocumentSharedFolderSection scope={scope} artifactId="art-1" editable /></ModalProvider>);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.change-on-folder')).not.toBeNull());
      await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
      const target = 'shared-folder-share.parent.folder-2';
      await vi.waitFor(() => expect(screen.findHostByTestId(target)).not.toBeNull());
      await screen.pressByTestIdAsync(target);
      const undo = 'current-session-presentation-notice-undo';
      await vi.waitFor(() => expect(screen.findByTestId(undo)).not.toBeNull());
      expect(writes).toEqual(['folder-2']);
      if (undoConfirmation === false) {
        modal.confirm = false;
        await screen.pressByTestIdAsync('shared-folder-share.parent.top');
        await vi.waitFor(() => expect(modal.lastBody).toContain('New Reader'));
        expect(screen.findByTestId(undo)).not.toBeNull();
        modal.lastBody = '';
      }
      modal.confirm = undoConfirmation !== false;
      await screen.pressByTestIdAsync(undo);
      if (undoConfirmation !== null) await vi.waitFor(() => expect(modal.lastBody).toContain('New Reader'));
      if (undoConfirmation === false) {
        expect(writes).toEqual(['folder-2']);
        expect(folder.parentId).toBe('folder-2');
      } else {
        await vi.waitFor(() => expect(writes).toEqual(['folder-2', null]));
        if (undoConfirmation === null) expect(modal.lastBody).toBe('');
      }
    } finally { await screen.unmount(); }
  });

  it('retries E2EE key delivery after another grant changes without repeating a committed move or grant', async () => {
    const ownerSecret = new Uint8Array(32).fill(9);
    const ownerCredentials = {
      token: 'unused-override',
      secret: encodeBase64(ownerSecret, 'base64url'),
    };
    const ownerEncryption = await createEncryptionFromAuthCredentials(ownerCredentials);
    const dataKey = new Uint8Array(32).fill(42);
    const ownerEnvelope = encodeBase64(
      await ownerEncryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }),
      'base64',
    );
    const homeId = 'srv_artifact_shared_folder_placement';
    const bob = await makeSignedAccountResourceRecipient({
      homeId, accountId: 'acct-bob', recoverySecret: new Uint8Array(32).fill(63),
    });
    const bobKeys = nacl.box.keyPair();
    const bobBinding = makeClassicalAccountResourceRecipient(bobKeys.publicKey);

    // Placing and sharing writes the owner's record, which this Account seals to itself.
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: ownerSecret, homeId, accountId });
    let failKeyCommit = false;
    let placementWrites = 0;
    const grantWrites: ServedHomeRequest[] = [];
    let parentWrites = 0;
    const recipientReads: Record<string, number> = {};
    const committed: ServedHomeRequest[] = [];
    const recipient = { kind: 'account', accountId: 'acct-bob' } as const;
    const grant = { principal: recipient, accessLevel: 'view', createdByAccountId: accountId, createdAt: 1,
      display: { name: 'Bob', username: null } };
    const lena = { kind: 'account', accountId: 'acct-lena' } as const;
    let lenaGrant: ArtifactSharedFolderGrantsV1['grants'][number] = {
      principal: lena, accessLevel: 'view', createdByAccountId: accountId, createdAt: 1,
      display: { name: 'Lena Park', username: null },
    };
    let grantedToBob = false;
    const folderGrants = () => grantedToBob ? [grant, lenaGrant] : [lenaGrant];
    let accessGained = [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }];
    let accessLost: typeof accessGained = [];
    let insideOthersFolder: true | undefined = true;
    const folder2 = {
      id: 'folder-2',
      name: 'Shared Designs',
      parentId: null,
      projectKey: null,
      ownerAccountId: accountId,
      access: 'owner',
    };
    let folder3: ArtifactSharedFolderV1 = {
      id: 'folder-3',
      name: 'Restricted Designs',
      parentId: null,
      projectKey: null,
      ownerAccountId: accountId,
      access: 'owner',
    };
    let currentFolder: Record<string, unknown> | null = null;
    const shareRecord = createAccountKvHttpFixture();

    served = await serveActionHomes({
      homes: [{
        key: 'home',
        serverUrl: 'https://home.example.test',
        accountId,
        currentAccount: true,
        serverIdentityId: homeId,
        accountMode: 'e2ee',
        encryptionCurrentness: () => currentness,
        credentials: {
          token: `eyJhbGciOiJub25lIn0.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.sig`,
          secret: ownerCredentials.secret,
        },
      }, {
        // Keep a different Home focused so initial delivery and the later Retry must retain the addressed requester.
        key: 'installed', serverUrl: 'https://installed.example.test', accountId: 'installed-account', currentAccount: true,
      }],
      route: async (request) => {
        if (request.home === 'home' && request.path.startsWith('/v1/kv')) {
          return await shareRecord.handleFetch(request.url, { method: request.method, ...(request.body == null ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
        }
        if (request.path.startsWith('/v1/artifacts/') || request.path.startsWith('/v1/artifact-folders')) {
          if (request.home !== 'home' || request.accountId !== accountId) {
            return Response.json({ error: 'artifact_folder_access_forbidden' }, { status: 403 });
          }
        }
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') {
          return Response.json({ folder: currentFolder });
        }
        if (request.path === '/v1/artifacts/read') return await namedArtifactHeadersResponse({ body: request.body, dataKey, dataEncryptionKey: ownerEnvelope, ownerAccountId: accountId });
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') return Response.json({ folders: [folder2, folder3] });
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview') && request.method === 'POST') {
          return Response.json({ currentFolderId: currentFolder ? String(currentFolder.id) : null, accessLost, accessDowngraded: [], accessGained, insideOthersFolder });
        }
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'PUT') {
          placementWrites += 1;
          const body = request.body as { folderId: string | null };
          currentFolder = body.folderId === 'folder-2' ? folder2 : body.folderId === 'folder-3' ? folder3 : null;
          return Response.json({
            folder: currentFolder,
            prepare: [{ artifactId: 'art-1', recipientAccountIds: accessGained.map(person => person.accountId) }], accessGained, insideOthersFolder,
          });
        }
        if (request.path === '/v1/user/search' && request.home === 'home') {
          return Response.json({ users: [{ id: 'acct-bob', firstName: 'Bob', lastName: null,
            username: 'bob', avatar: null, bio: null, status: 'none', publicKey: null }], nextCursor: null });
        }
        if (request.path === '/v1/artifact-folders/folder-2/access/grants') {
          if (request.method === 'GET') return Response.json({ folder: folder2, grants: folderGrants() });
          if (request.method === 'DELETE') {
            const change = ArtifactSharedFolderGrantRemoveInputV1Schema.parse(request.body);
            expect(change.principal).toEqual(recipient);
            grantedToBob = false;
            return Response.json({ folder: folder2, grants: folderGrants(), prepare: [] });
          }
          if (request.method === 'PUT') {
            grantWrites.push(request);
            const change = ArtifactSharedFolderGrantSetInputV1Schema.parse(request.body);
            if (change.principal.kind === 'account' && change.principal.accountId === recipient.accountId && !grantedToBob) {
              grantedToBob = true;
              return Response.json({ folder: folder2, grants: folderGrants(), prepare: [
                { artifactId: 'art-granted-ready', recipientAccountIds: ['acct-bob'] },
                { artifactId: 'art-granted', recipientAccountIds: ['acct-bob'] },
              ] });
            }
            if (change.principal.kind === 'account' && change.principal.accountId === lena.accountId) {
              lenaGrant = { ...lenaGrant, accessLevel: change.accessLevel };
            }
            return Response.json({ folder: folder2, grants: folderGrants(), prepare: [] });
          }
        }
        if (request.path === '/v1/artifact-folders/folder-3/access/grants' && request.method === 'GET') {
          return Response.json({ folder: folder3, grants: [] });
        }
        if (request.path === '/v1/artifact-folders/folder-3/parent' && request.method === 'POST') {
          return Response.json({ currentFolderId: folder3.parentId, losesAccess: false, accessLost: [], accessGained, insideOthersFolder });
        }
        if (request.path === '/v1/artifact-folders/folder-3/parent' && request.method === 'PUT') {
          parentWrites += 1;
          const { parentId } = request.body as { parentId: string | null };
          folder3 = { ...folder3, parentId };
          return Response.json({ folder: folder3, prepare: [{ artifactId: 'art-reparented', recipientAccountIds: accessGained.map(person => person.accountId) }], accessGained, insideOthersFolder });
        }
        const censusArtifactId = /^\/v1\/artifacts\/(art-1|art-granted|art-granted-ready|art-reparented)\/access\/recipients$/u.exec(request.path)?.[1];
        if (censusArtifactId && request.method === 'GET') {
          recipientReads[censusArtifactId] = (recipientReads[censusArtifactId] ?? 0) + 1;
          return Response.json({
            artifactId: censusArtifactId,
            ownerAccountId: accountId,
            encryptionMode: 'e2ee',
            access: 'owner',
            dataEncryptionKey: ownerEnvelope,
            callerDataEncryptionKey: ownerEnvelope,
            provenanceDataEncryptionKey: null,
            recipients: [{
              recipientAccountId: 'acct-bob',
              contentKey: {
                status: 'available',
                accountSigningPublicKey: bobBinding.publicKey,
                contentPublicKey: encodeBase64(bobBinding.contentPublicKey, 'base64'),
                contentPublicKeySignature: encodeBase64(bobBinding.contentPublicKeySig, 'base64'),
              },
              ...bob?.projection,
              contentPublicKeyFingerprint: bob?.verified.bindingFingerprint ?? computeContentPublicKeyFingerprint(bobBinding.contentPublicKey),
              encryptedDataKey: null,
              recipientContentPublicKeyFingerprint: null,
            }],
          });
        }
        if (request.method === 'POST' && /^\/v1\/artifacts\/(art-1|art-granted|art-granted-ready|art-reparented)\/access\/key-envelopes$/u.test(request.path)) {
          if (failKeyCommit && !request.path.includes('/art-granted-ready/')) return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
          committed.push(request);
          return Response.json({ appliedRecipientAccountIds: ['acct-bob'], skippedRecipientAccountIds: [] });
        }
        return undefined;
      },
    });

    const scope = { serverId: served.homes.home!.id, accountId };
    // The other items were placed in these folders earlier.
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const record = await openItemShareRecord(account, 'artifact');
    if (record.mode !== 'e2ee') throw new Error('Expected the record of shared items');
    await record.store.edit(shares => ([['art-granted-ready', 'folder-2'], ['art-granted', 'folder-2'], ['art-reparented', 'folder-3']] as const)
      .reduce((current, [id, folderId]) => editItemShareV1(current, id, entry => ({ ...entry, folderId })), shares));
    account.dispose();
    const screen = await renderScreen(
      <ModalProvider><DocumentSharedFolderSection scope={scope} artifactId="art-1" editable /></ModalProvider>,
    );
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('document-shared-folder.option.folder-2')).not.toBeNull(),
      );

      // Moving into folder-2 opens the E2EE artifact key and commits Bob's wrapped key pair.
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      await vi.waitFor(() => expect(committed).toHaveLength(1));
      const body = committed[0]!.body as {
        artifactId: string;
        recipientKeyEnvelopes: Array<{ recipientAccountId: string; encryptedDataKey: string }>;
      };
      expect(body.artifactId).toBe('art-1');
      expect(body.recipientKeyEnvelopes.length).toBeGreaterThan(0);
      expect(body.recipientKeyEnvelopes.map((r) => r.recipientAccountId)).toEqual(['acct-bob']);
      const envelope = decodeBase64(body.recipientKeyEnvelopes[0]!.encryptedDataKey, 'base64');
      const opened = bob ? openEncryptedDataKeyEnvelopeV1({
        envelope, purpose: 'artifact', recipient: await createXWingDraft11Recipient(bob.xWingSeed), kem: await loadXWingDraft11(),
      }) : openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: bobKeys.secretKey });
      expect(opened).toEqual(dataKey);
      await vi.waitFor(() =>
        expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull(),
      );
      expect(screen.findByTestId('document-shared-folder.error')).toBeNull();
      // Nobody lost access, so nothing was asked; the notice names who can open the item now.
      expect(modal.lastTitle).toBe('');
      expect(screen.getTextContent()).toContain(t('shareSheet.folders.gained', { people: 'Bob Rivera' }));

      // The move has committed even though key delivery did not.
      failKeyCommit = true;
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-3');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.folders.via', { name: folder3.name })));
      expect(committed).toHaveLength(1);
      expect(screen.findByTestId('document-shared-folder.keys-pending-action')).not.toBeNull();
      failKeyCommit = false;
      await screen.pressByTestIdAsync('document-shared-folder.keys-pending-action');
      await vi.waitFor(() => expect(committed).toHaveLength(2));
      expect(placementWrites).toBe(2);
      expect(recipientReads['art-1']).toBe(3);
      expect(committed[1]).toMatchObject({ home: 'home', accountId, body: { artifactId: 'art-1' } });
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.keys-pending-action')).toBeNull());

      failKeyCommit = true;
      const share = await renderScreen(<ModalProvider><SharedFolderShareSheet scope={scope} folderId="folder-2" /></ModalProvider>);
      try {
        const lenaRole = 'shared-folder-share:shared-folder-share-level:account:acct-lena';
        const bobRole = 'shared-folder-share:shared-folder-share-level:account:acct-bob';
        await vi.waitFor(() => expect(share.findByTestId(lenaRole)).not.toBeNull());
        await act(async () => share.changeTextByTestId('shared-folder-share:shared-folder-share-search', 'bob'));
        const addBob = 'shared-folder-share:shared-folder-share-add:account:acct-bob';
        await vi.waitFor(() => expect(share.findByTestId(addBob)).not.toBeNull());
        await share.pressByTestIdAsync(addBob);
        const grantRetry = 'shared-folder-share.notice-action';
        await vi.waitFor(() => expect(share.findByTestId(grantRetry)).not.toBeNull());
        expect(share.findByTestId(bobRole)).not.toBeNull();
        expect(committed).toHaveLength(3);

        await share.pressByTestIdAsync(lenaRole);
        await share.pressByTestIdAsync(`${lenaRole}:edit`);
        await vi.waitFor(() => expect(share.findByTestId(lenaRole)?.props.accessibilityLabel).toContain('Can edit'));
        expect(committed).toHaveLength(3);
        expect(share.findByTestId(grantRetry)).not.toBeNull();

        failKeyCommit = false;
        await share.pressByTestIdAsync(grantRetry);
        await vi.waitFor(() => expect(committed).toHaveLength(4), { timeout: 5000 });
        expect(grantWrites.map(request => request.body)).toEqual([
          { principal: recipient, accessLevel: 'view' }, { principal: lena, accessLevel: 'edit' },
        ]);
        expect(committed.map(request => [request.home, request.accountId])).toEqual([
          ['home', accountId], ['home', accountId], ['home', accountId], ['home', accountId],
        ]);
        expect(recipientReads['art-granted-ready']).toBe(1);
        expect(recipientReads['art-granted']).toBe(2);
        await vi.waitFor(() => expect(share.findByTestId(grantRetry)).toBeNull(), { timeout: 5000 });
        const retried = committed[3]!.body as typeof body;
        expect(retried.artifactId).toBe('art-granted');
        expect(retried.recipientKeyEnvelopes.map(row => row.recipientAccountId)).toEqual(['acct-bob']);
        const sealed = decodeBase64(retried.recipientKeyEnvelopes[0]!.encryptedDataKey, 'base64');
        expect(bob ? openEncryptedDataKeyEnvelopeV1({ envelope: sealed, purpose: 'artifact',
          recipient: await createXWingDraft11Recipient(bob.xWingSeed), kem: await loadXWingDraft11(),
        }) : openEncryptedDataKeyEnvelopeV1({ envelope: sealed, recipientSecretKeyOrSeed: bobKeys.secretKey })).toEqual(dataKey);

        const removeBob = async () => {
          await share.pressByTestIdAsync(bobRole);
          await share.pressByTestIdAsync('shared-folder-share:shared-folder-share-remove:account:acct-bob');
          await share.pressByTestIdAsync('shared-folder-share:shared-folder-share-remove-confirm:account:acct-bob');
          await vi.waitFor(() => expect(share.findByTestId(bobRole)).toBeNull());
        };
        await removeBob();
        failKeyCommit = true;
        await act(async () => share.changeTextByTestId('shared-folder-share:shared-folder-share-search', 'bob'));
        await vi.waitFor(() => expect(share.findByTestId(addBob)).not.toBeNull());
        await share.pressByTestIdAsync(addBob);
        await vi.waitFor(() => expect(share.findByTestId(grantRetry)).not.toBeNull());
        await removeBob();
        expect(share.findByTestId(grantRetry)).toBeNull();
      } finally {
        await share.unmount();
      }

      const commitsBeforeParent = committed.length;
      failKeyCommit = true;
      await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
      const parentChoice = 'shared-folder-share.parent.folder-2';
      await vi.waitFor(() => expect(screen.findHostByTestId(parentChoice)).not.toBeNull());
      await screen.pressByTestIdAsync(parentChoice);
      const parentRetry = 'shared-folder-share.parent.keys-pending-action';
      await vi.waitFor(() => expect(screen.findByTestId(parentRetry)).not.toBeNull());
      expect(folder3.parentId).toBe('folder-2');
      expect(screen.findByTestId('shared-folder-share.parent.gained')).not.toBeNull();
      expect(committed).toHaveLength(commitsBeforeParent);
      failKeyCommit = false;
      await screen.pressByTestIdAsync(parentRetry);
      await vi.waitFor(() => expect(committed).toHaveLength(commitsBeforeParent + 1));
      await vi.waitFor(() => expect(screen.findByTestId(parentRetry)).toBeNull());
      expect(parentWrites).toBe(1);
      expect(recipientReads['art-reparented']).toBe(2);
      expect(committed.at(-1)).toMatchObject({ home: 'home', accountId, body: { artifactId: 'art-reparented' } });

      // In the owner's own folder, somebody only the Home lists there is named as waiting after the move. The question before it is about the folder it leaves.
      insideOthersFolder = undefined;
      accessGained = [{ accountId: 'acct-dana', displayName: 'Dana Fox' }];
      accessLost = [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }];
      const waiting = t('shareSheet.folders.errors.keysWaitingFor', { people: 'Dana Fox' });
      await screen.pressByTestIdAsync('shared-folder-share.parent.top');
      await vi.waitFor(() => expect(screen.findByTestId('shared-folder-share.parent.keys-pending')).not.toBeNull());
      expect(screen.getTextContent()).toContain(waiting);
      expect(screen.findByTestId('shared-folder-share.parent.gained')).toBeNull();
      await screen.pressByTestIdAsync('document-shared-folder.option.folder-2');
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.keys-pending')).not.toBeNull());
      expect(modal.lastBody).toContain('Bob Rivera');
      expect(modal.lastBody).not.toContain(waiting);
      expect(screen.getTextContent()).toContain(waiting);
      expect(modal.lastPeople.map(group => group.label)).not.toContain(t('shareSheet.folders.moveOut.gains'));
      expect(screen.getTextContent()).not.toContain(t('shareSheet.folders.gained', { people: 'Dana Fox' }));
    } finally {
      await screen.unmount();
    }
  });

  it('reads placement once when grants enable destinations and the parent re-renders with an equal scope', async () => {
    let placementReads = 0;
    let folderListReads = 0;
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') {
          placementReads += 1;
          return Response.json({
            folder: {
              id: 'folder-1',
              name: 'Design Reviews',
              parentId: null,
              projectKey: null,
              ownerAccountId: accountId,
              access: 'owner',
            },
          });
        }
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
          folderListReads += 1;
          return Response.json({
            folders: [
              {
                id: 'folder-2',
                name: 'Design Archive',
                parentId: null,
                projectKey: null,
                ownerAccountId: accountId,
                access: 'owner',
              },
            ],
          });
        }
        return undefined;
      },
    });
    const serverId = served.homes.home!.id;
    const screen = await renderScreen(
      <DocumentSharedFolderSection scope={{ serverId, accountId }} artifactId="art-1" editable={false} />,
    );
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.via')).not.toBeNull());
      expect(folderListReads).toBe(0);
      for (let i = 0; i < 3; i += 1) {
        await screen.update(
          <DocumentSharedFolderSection scope={{ serverId, accountId }} artifactId="art-1" editable />,
        );
      }
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.option.folder-2')).not.toBeNull());
      expect(placementReads).toBe(1);
      expect(folderListReads).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it('creates the first shared folder from an unfiled item and moves the item into it', async () => {
    const writes: ServedHomeRequest[] = [];
    let current: Record<string, unknown> | null = null;
    const created = { id: 'folder-q4', name: 'Q4 launch', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-empty/folder' && request.method === 'GET') return Response.json({ folder: current });
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') return Response.json({ folders: [] });
        if (request.path === '/v1/artifact-folders' && request.method === 'POST') {
          writes.push(request);
          return Response.json(created);
        }
        if (request.path.startsWith('/v1/artifacts/art-empty/folder/preview') && request.method === 'POST') {
          return Response.json({ currentFolderId: null, accessLost: [], accessDowngraded: [] });
        }
        if (request.path === '/v1/artifacts/art-empty/folder' && request.method === 'PUT') {
          writes.push(request);
          current = created;
          return Response.json({ folder: created, prepare: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(
      <DocumentSharedFolderSection scope={scope} artifactId="art-empty" editable />,
    );
    try {
      // First use: no folder exists yet, and the section still offers to make one.
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.create')).not.toBeNull());
      await screen.pressByTestIdAsync('document-shared-folder.create');
      // The name is asked in the panel, under the row; Cancel closes it and nothing is made.
      await act(async () => screen.changeTextByTestId('document-shared-folder.create.name', 'Draft'));
      await screen.pressByTestIdAsync('document-shared-folder.create.cancel');
      expect(screen.findByTestId('document-shared-folder.create.name')).toBeNull();
      await screen.pressByTestIdAsync('document-shared-folder.create');
      await act(async () => screen.changeTextByTestId('document-shared-folder.create.name', '  Q4 launch '));
      await screen.pressByTestIdAsync('document-shared-folder.create.save');
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[0]!.body).toEqual({ name: 'Q4 launch' });
      expect(writes[1]!.body).toEqual({ folderId: 'folder-q4' });
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.current')).not.toBeNull());
      expect(screen.getTextContent()).toContain('Q4 launch');
    } finally {
      await screen.unmount();
    }
  });

  it('shows an existing folder Comment grant as View, changes access and moves the folder into another', async () => {
    const writes: ServedHomeRequest[] = [];
    const folder = { id: 'folder-1', name: 'Team Docs', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    const parent = { id: 'folder-2', name: 'Launches', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
    let grant: ArtifactSharedFolderGrantsV1['grants'][number] = {
      principal: { kind: 'account', accountId: 'acct-lena' }, accessLevel: 'comment', createdByAccountId: accountId, createdAt: 1,
      display: { name: 'Lena Park', username: null },
    };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-1/folder' && request.method === 'GET') return Response.json({ folder });
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') return Response.json({ folders: [folder, parent] });
        if (request.path === '/v1/artifact-folders/folder-1/access/grants' && request.method === 'GET') {
          return Response.json({ folder, grants: [grant] });
        }
        if (request.path === '/v1/artifact-folders/folder-1/access/grants' && request.method === 'PUT') {
          writes.push(request);
          const change = ArtifactSharedFolderGrantSetInputV1Schema.parse(request.body);
          grant = { ...grant, accessLevel: change.accessLevel };
          return Response.json({ folder, grants: [grant], prepare: [] });
        }
        if (request.path === '/v1/artifact-folders/folder-1/parent' && request.method === 'POST') {
          return Response.json({ currentFolderId: folder.parentId, losesAccess: false, accessLost: [] });
        }
        if (request.path === '/v1/artifact-folders/folder-1/parent' && request.method === 'PUT') {
          writes.push(request);
          return Response.json({ folder: { ...folder, parentId: 'folder-2' }, prepare: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const screen = await renderScreen(
      <ModalProvider><DocumentSharedFolderSection scope={scope} artifactId="art-1" editable /></ModalProvider>,
    );
    try {
      await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.change-on-folder')).not.toBeNull());
      await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Lena Park'));
      const roleControl = 'shared-folder-share:shared-folder-share-level:account:acct-lena';
      expect(screen.findByTestId(roleControl)?.props.accessibilityLabel).toContain('Can view');
      expect(writes).toHaveLength(0);
      expect(screen.findByTestId(`${roleControl}:lock`)).toBeNull();
      await screen.pressByTestIdAsync(roleControl);
      expect(screen.findByTestId(`${roleControl}:comment`)).toBeNull();
      // Choosing a role applies it at once, so the open row says what each one allows.
      for (const role of ['view', 'edit', 'admin'] as const) {
        expect(screen.getTextContent()).toContain(` — ${t(`shareSheet.folders.help.${role}`)}`);
      }
      await screen.pressByTestIdAsync(`${roleControl}:edit`);
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.body).toEqual({ principal: grant.principal, accessLevel: 'edit' });
      await vi.waitFor(() => expect(screen.findByTestId(roleControl)?.props.accessibilityLabel).toContain('Can edit'));
      await screen.pressByTestIdAsync(`${roleControl}:view`);
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]!.body).toEqual({ principal: grant.principal, accessLevel: 'view' });
      await vi.waitFor(() => expect(screen.findByTestId(roleControl)?.props.accessibilityLabel).toContain('Can view'));
      const parentChoice = 'shared-folder-share.parent.folder-2';
      const done = 'shared-folder-share:shared-folder-share-done';
      await vi.waitFor(() => expect(screen.findHostByTestId(parentChoice)).not.toBeNull());
      const peopleList = screen.findHostByTestId('shared-folder-share:list');
      expect(peopleList && findAllHostTestInstances(peopleList, node =>
        (node.props.testID ?? node.props['data-testid']) === parentChoice,
      )).toHaveLength(1);
      const controlOrder = findAllHostTestInstances(screen, node => {
        const testId = node.props.testID ?? node.props['data-testid'];
        return testId === parentChoice || testId === done;
      }).map(node => node.props.testID ?? node.props['data-testid']);
      expect(controlOrder).toEqual([parentChoice, done]);
      await screen.pressByTestIdAsync(parentChoice);
      await vi.waitFor(() => expect(writes).toHaveLength(3));
      expect(writes[2]!.body).toEqual({ parentId: 'folder-2' });
    } finally {
      await screen.unmount();
    }
  });
});

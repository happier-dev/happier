import * as React from 'react';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactSharedFolderFailureV1Schema, ArtifactSharedFolderPlaceArtifactResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { db } from '../../../../../server/sources/storage/db';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }),
);
const modal = vi.hoisted(() => ({ confirm: true, facts: '' }));
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true,
    spies: { confirm: async (_title: string, _message?: string, options?: { facts?: unknown }) => {
      modal.facts = JSON.stringify(options?.facts ?? []);
      return modal.confirm;
    } },
  }).module,
);

const { SharedFolderShareSheet } = await import('../folders/showSharedFolderShareSheet');
const { useDocumentSharedFolderSections } = await import('./DocumentSharedFolderSection');
const { SelectionList } = await import('@/components/ui/selectionList');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');

function SharedFolderSection(props: Parameters<typeof useDocumentSharedFolderSections>[0]) {
  const { sections } = useDocumentSharedFolderSections(props);
  return <>
    <SelectionList rootStep={{ id: 'shared-folder', sections }} onSelect={() => {}} onRequestClose={() => {}} />
    <PresentationNoticeHost />
  </>;
}

describe('Document shared-folder Actions through the real folder route and SQLite', () => {
  let database: LightSqliteHarness;
  beforeAll(async () => {
    database = await createLightSqliteHarness({
      tempDirPrefix: 'happier-document-folder-ui-',
      initEncrypt: true,
      env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
    });
  }, 180_000);
  afterAll(async () => { if (database) await database.close(); });

  it('shows inherited roles from each readable folder and hides the audience when folder access is lost', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Ana' } });
    const allowed = await db.account.create({ data: { encryptionMode: 'plain' } });
    const itemReader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const parentReader = await db.account.create({ data: { encryptionMode: 'plain', name: 'Lena Park' } });
    const childReader = await db.account.create({ data: { encryptionMode: 'plain', name: 'Jo Reyes' } });
    const team = await db.team.create({ data: { name: 'Review Team' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Review group' } });
    const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: itemReader.id, role: 'member' } });
    await db.teamGroupMembership.create({ data: {
      teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true,
    } });
    const parent = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Team Docs' } });
    const child = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Planning', parentId: parent.id } });
    await db.artifactSharedFolderGrant.createMany({ data: [
      { folderId: parent.id, principalKind: 'account', accountId: allowed.id, accessLevel: 'view', createdByAccountId: owner.id },
      { folderId: parent.id, principalKind: 'account', accountId: parentReader.id, accessLevel: 'comment', createdByAccountId: owner.id },
      { folderId: child.id, principalKind: 'account', accountId: childReader.id, accessLevel: 'admin', createdByAccountId: owner.id },
      { folderId: child.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
      { folderId: child.id, principalKind: 'account', accountId: owner.id, accessLevel: 'view', createdByAccountId: owner.id },
    ] });
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: owner.id, sharedFolderId: child.id,
      kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
      header: plain({ title: 'Folder document', kind: 'markdown' }), body: plain({ body: 'Document' }),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
    } });
    await db.artifactGrant.create({ data: { artifactId: artifact.id, principalKind: 'account', accountId: itemReader.id,
      accessLevel: 'view', createdByAccountId: owner.id } });
    const headers = (id: string) => ({
      'x-test-user-id': id,
      'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
    });
    const itemPath = `/v1/artifacts/${artifact.id}`;
    const placementPath = `${itemPath}/folder`;
    const folderGrantsPath = (folderId: string) => `/v1/artifact-folders/${folderId}/access/grants`;
    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    await app.ready();
    const placementReads: string[] = [];
    const home = await serveActionHomes({
      homes: [{ key: 'allowed', serverUrl: 'https://inherited-folder-people.test', accountId: allowed.id, currentAccount: true }],
      route: async request => {
        if (request.path.startsWith('/v1/artifact-folders') || request.path.startsWith(itemPath)) {
          placementReads.push(request.path);
        }
        const response = await app.inject({ url: request.url.pathname + request.url.search, headers: headers(request.accountId ?? '') });
        return Response.json(response.json(), { status: response.statusCode });
      },
    });
    const read = (url: string, accountId: string) => app.inject({ url, headers: headers(accountId) });
    try {
      expect((await read(folderGrantsPath(parent.id), allowed.id)).statusCode).toBe(200);
      expect((await read(folderGrantsPath(child.id), allowed.id)).statusCode).toBe(200);
      expect((await read(folderGrantsPath(parent.id), itemReader.id)).statusCode).toBe(404);
      expect((await read(folderGrantsPath(child.id), itemReader.id)).statusCode).toBe(200);
      const screen = await renderScreen(<SharedFolderSection
        scope={{ serverId: home.homes.allowed!.id, accountId: allowed.id }} artifactId={artifact.id} editable={false} />);
      try {
        await vi.waitFor(() => {
          expect(screen.getTextContent()).toContain('Lena Park');
          expect(screen.getTextContent()).toContain('Jo Reyes');
        });
        const lena = screen.findByTestId(`document-shared-folder.inherited.${parent.id}.account:${parentReader.id}`);
        expect(lena?.props.accessibilityLabel).toContain('Via Team Docs');
        expect(lena?.props.accessibilityLabel).toContain('Can view');
        const jo = screen.findByTestId(`document-shared-folder.inherited.${child.id}.account:${childReader.id}`);
        expect(jo?.props.accessibilityLabel).toContain('Via Planning');
        expect(jo?.props.accessibilityLabel).toContain('Can edit');
        const ana = screen.findByTestId(`document-shared-folder.inherited.${child.id}.account:${owner.id}`);
        expect(ana?.props.accessibilityLabel).toBe('Ana, Via Planning, Can edit');
        expect(placementReads).toEqual([placementPath]);
      } finally {
        await screen.unmount();
      }

      const childScope = await read(placementPath, itemReader.id);
      expect(childScope.statusCode).toBe(200);
      expect(childScope.body).toContain(childReader.id);
      expect(childScope.body).not.toContain(parentReader.id);
      expect(childScope.body).not.toContain(parent.name);

      await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
      expect((await read(itemPath, itemReader.id)).statusCode).toBe(200);
      expect((await read(folderGrantsPath(child.id), itemReader.id)).statusCode).toBe(404);
      const restricted = await read(placementPath, itemReader.id);
      expect(restricted.statusCode).toBe(200);
      expect(restricted.json()).toEqual({ folder: null });

      const remaining = await read(placementPath, allowed.id);
      expect(remaining.statusCode).toBe(200);
      expect(remaining.body).toContain(parentReader.id);
      expect(remaining.body).toContain(childReader.id);
      expect(remaining.body).not.toContain(group.id);
    } finally {
      await home.dispose();
      await app.close();
      await standardCleanup();
    }
  });

  it.each(['remove', 'move', 'close', 'retry'] as const)('refreshes the item audience after folder Share %s', async (action) => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Item owner' } });
    const maria = await db.account.create({ data: { encryptionMode: 'plain', name: 'Maria Reader' } });
    const li = await db.account.create({ data: { encryptionMode: 'plain', name: 'Li Reviewer' } });
    const folder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Planning' } });
    const parent = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Design' } });
    for (const [folderId, accountId] of [[folder.id, maria.id], [parent.id, li.id], [folder.id, owner.id]]) {
      await db.artifactSharedFolderGrant.create({ data: {
        folderId, principalKind: 'account', accountId, accessLevel: 'view', createdByAccountId: owner.id,
      } });
    }
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: owner.id, sharedFolderId: folder.id,
      kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
      header: plain({ title: 'Folder document', kind: 'markdown' }), body: plain({ body: 'Document' }),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
    } });
    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    await app.ready();
    const headers = {
      'x-test-user-id': owner.id,
      'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
    };
    const grantsPath = `/v1/artifact-folders/${folder.id}/access/grants`;
    const placementPath = `/v1/artifacts/${artifact.id}/folder`;
    let failPlacementRead = false;
    const home = await serveActionHomes({
      homes: [{ key: 'owner', serverUrl: 'https://refresh-folder-people.test', accountId: owner.id, currentAccount: true }],
      route: async request => {
        if (!request.path.startsWith('/v1/artifact')) return undefined;
        if (failPlacementRead && request.method === 'GET' && request.path === placementPath) {
          return Response.json({}, { status: 503 });
        }
        const response = await app.inject({
          method: request.method, url: request.url.pathname + request.url.search, headers,
          ...(request.body === undefined ? {} : { payload: request.body }),
        });
        return Response.json(response.json(), { status: response.statusCode });
      },
    });
    try {
      const scope = { serverId: home.homes.owner!.id, accountId: owner.id };
      const screen = await renderScreen(<ModalProvider>
        <SharedFolderSection scope={scope} artifactId={artifact.id} editable />
      </ModalProvider>);
      try {
        const mariaRow = `document-shared-folder.inherited.${folder.id}.account:${maria.id}`;
        const liRow = `document-shared-folder.inherited.${parent.id}.account:${li.id}`;
        await vi.waitFor(() => expect(screen.findByTestId(mariaRow)).not.toBeNull());
        expect(screen.findByTestId(liRow)).toBeNull();
        await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
        if (action === 'move') {
          const destination = `shared-folder-share.parent.${parent.id}`;
          await vi.waitFor(() => expect(screen.findByTestId(destination)).not.toBeNull());
          await screen.pressByTestIdAsync(destination);
          await vi.waitFor(async () => expect((await db.artifactSharedFolder.findUniqueOrThrow({ where: { id: folder.id } })).parentId).toBe(parent.id));
          await vi.waitFor(() => expect(screen.findByTestId(liRow)).not.toBeNull());
          expect(screen.findByTestId(liRow)?.props.accessibilityLabel).toContain('Via Design');
        } else if (action === 'remove') {
          const prefix = 'shared-folder-share:shared-folder-share';
          await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-level:account:${maria.id}`)).not.toBeNull());
          await screen.pressByTestIdAsync(`${prefix}-level:account:${maria.id}`);
          await screen.pressByTestIdAsync(`${prefix}-remove:account:${maria.id}`);
          await screen.pressByTestIdAsync(`${prefix}-remove-confirm:account:${maria.id}`);
          await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-level:account:${maria.id}`)).toBeNull());
          await vi.waitFor(() => expect(screen.findByTestId(mariaRow)).toBeNull());
        } else {
          if (action === 'close') {
            const removed = await app.inject({ method: 'DELETE', url: grantsPath, headers,
              payload: { principal: { kind: 'account', accountId: maria.id } } });
            expect(removed.statusCode, removed.body).toBe(200);
          } else {
            failPlacementRead = true;
          }
          expect(screen.findByTestId(mariaRow)).not.toBeNull();
          const config = vi.mocked(Modal.show).mock.lastCall?.[0];
          const id = vi.mocked(Modal.show).mock.results.at(-1)?.value;
          await act(async () => {
            await config?.onDismissRequest?.('shared');
            config?.onRequestClose?.();
            Modal.hide(id);
          });
          if (action === 'retry') {
            await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
            expect(screen.findByTestId(mariaRow)).toBeNull();
            expect(screen.findByTestId('document-shared-folder.current')).not.toBeNull();
            expect(screen.findByTestId('document-shared-folder.change-on-folder')).not.toBeNull();
            expect(screen.findByTestId('document-shared-folder.remove')).not.toBeNull();
            failPlacementRead = false;
            await screen.pressByTestIdAsync('document-shared-folder.error-action');
            await vi.waitFor(() => expect(screen.findByTestId(mariaRow)).not.toBeNull());
            expect(screen.findByTestId('document-shared-folder.error')).toBeNull();
          } else {
            await vi.waitFor(() => expect(screen.findByTestId(mariaRow)).toBeNull());
          }
        }
        expect(screen.findByTestId(`document-shared-folder.inherited.${folder.id}.account:${owner.id}`)).toBeNull();
      } finally {
        await screen.unmount();
      }
    } finally {
      Modal.hideAll();
      await home.dispose();
      await app.close();
      await standardCleanup();
    }
  });

  it('names inherited access loss before moving a folder and restores it on Undo', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const pat = await db.account.create({ data: { encryptionMode: 'plain', name: 'Pat Viewer' } });
    const jo = await db.account.create({ data: { encryptionMode: 'plain', name: 'Jo Editor' } });
    const parent = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Team Docs' } });
    const child = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Planning', parentId: parent.id } });
    await db.artifactSharedFolderGrant.createMany({ data: [
      { folderId: parent.id, principalKind: 'account', accountId: pat.id, accessLevel: 'comment', createdByAccountId: owner.id },
      { folderId: parent.id, principalKind: 'account', accountId: jo.id, accessLevel: 'view', createdByAccountId: owner.id },
      { folderId: child.id, principalKind: 'account', accountId: jo.id, accessLevel: 'edit', createdByAccountId: owner.id },
    ] });
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: owner.id, sharedFolderId: child.id,
      kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
      header: plain({ title: 'Folder document', kind: 'markdown' }), body: plain({ body: 'Document' }),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
    } });
    const headersFor = (id: string) => ({
      'x-test-user-id': id,
      'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
    });
    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    await app.ready();
    const parentRoute = `/v1/artifact-folders/${child.id}/parent`;
    const exact = (id: string) => app.inject({ url: `/v1/artifacts/${artifact.id}`, headers: headersFor(id) });
    const home = await serveActionHomes({
      homes: [{ key: 'owner', serverUrl: 'https://folder-parent-owner.test', accountId: owner.id, currentAccount: true }],
      route: async request => {
        if (!request.path.startsWith('/v1/artifact-folders')) return undefined;
        const response = await app.inject({
          method: request.method, url: request.url.pathname + request.url.search,
          headers: headersFor(request.accountId ?? ''),
          ...(request.body === undefined ? {} : { payload: request.body }),
        });
        return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
      },
    });
    try {
      const currentParent = async () => (await db.artifactSharedFolder.findUniqueOrThrow({ where: { id: child.id } })).parentId;
      const readPatAccess = async () => {
        const response = await exact(pat.id);
        expect(response.statusCode).toBe(200);
        return response.json().access;
      };
      expect(await readPatAccess()).toBe('comment');
      const parentSheet = await renderScreen(
        <SharedFolderShareSheet scope={{ serverId: home.homes.owner!.id, accountId: owner.id }} folderId={parent.id} />,
      );
      try {
        const role = `shared-folder-share:shared-folder-share-level:account:${pat.id}`;
        await vi.waitFor(() => expect(parentSheet.findByTestId(role)?.props.accessibilityLabel).toContain('Can view'));
        expect(await readPatAccess()).toBe('comment');
      } finally {
        await parentSheet.unmount();
      }
      const preview = await app.inject({
        method: 'POST', url: parentRoute, headers: headersFor(owner.id), payload: { parentId: null },
      });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json()).toMatchObject({ currentFolderId: parent.id, losesAccess: true,
        accessLost: [{ accountId: pat.id, displayName: 'Pat Viewer' }],
      });
      const screen = await renderScreen(<>
        <SharedFolderShareSheet scope={{ serverId: home.homes.owner!.id, accountId: owner.id }} folderId={child.id} />
        <PresentationNoticeHost />
      </>);
      try {
        await vi.waitFor(() => expect(screen.findByTestId('shared-folder-share.parent.top')).not.toBeNull());
        modal.facts = '';
        modal.confirm = false;
        await screen.pressByTestIdAsync('shared-folder-share.parent.top');
        await vi.waitFor(() => expect(modal.facts).toContain('Pat Viewer'));
        expect(await currentParent()).toBe(parent.id);
        expect(modal.facts).toContain('Jo Editor');
        expect((await exact(pat.id)).statusCode).toBe(200);

        modal.confirm = true;
        await screen.pressByTestIdAsync('shared-folder-share.parent.top');
        await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull());
        expect(await currentParent()).toBeNull();
        expect((await exact(pat.id)).statusCode).toBe(404);
        expect((await exact(jo.id)).statusCode).toBe(200);

        const refused = await app.inject({
          method: 'POST', url: parentRoute, headers: headersFor(pat.id), payload: { parentId: parent.id },
        });
        expect(refused.statusCode).toBe(404);
        expect(refused.json()).toEqual({ error: 'artifact_folder_not_found' });
        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        await vi.waitFor(async () => expect(await currentParent()).toBe(parent.id));
        expect((await exact(pat.id)).statusCode).toBe(200);
      } finally {
        await screen.unmount();
      }
    } finally {
      modal.confirm = true;
      await home.dispose();
      await app.close();
      await standardCleanup();
    }
  });

  it.each(['hidden', 'outside'] as const)('offers placement Undo only for a known origin: %s', async origin => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
    const hidden = await db.artifactSharedFolder.create({ data: { accountId: colleague.id, name: 'Private origin' } });
    const destination = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Destination' } });
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: owner.id, sharedFolderId: origin === 'hidden' ? hidden.id : null,
      kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
      header: plain({ title: 'Document', kind: 'markdown' }), body: plain({ body: 'Document' }),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
    } });
    const headers = (id: string) => ({
      'x-test-user-id': id,
      'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
    });
    const itemPath = `/v1/artifacts/${artifact.id}`;
    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    await app.ready();
    const previews: unknown[] = [];
    const home = await serveActionHomes({
      homes: [{ key: 'owner', serverUrl: 'https://document-folder-origin.test', accountId: owner.id, currentAccount: true }],
      route: async request => {
        if (!request.path.startsWith('/v1/artifact-folders') && !request.path.startsWith('/v1/artifacts/')) return undefined;
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
          headers: headers(request.accountId ?? ''), ...(request.body === undefined ? {} : { payload: request.body }) });
        if (request.path === `${itemPath}/folder/preview`) previews.push(response.json());
        return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
      },
    });
    try {
      const colleagueAccess = () => app.inject({ url: itemPath, headers: headers(colleague.id) });
      const placement = async () => (await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId;
      expect((await colleagueAccess()).statusCode).toBe(origin === 'hidden' ? 200 : 404);
      const screen = await renderScreen(<SharedFolderSection
        scope={{ serverId: home.homes.owner!.id, accountId: owner.id }} artifactId={artifact.id} editable />);
      try {
        const option = `document-shared-folder.option.${destination.id}`;
        await vi.waitFor(() => expect(screen.findByTestId(option)).not.toBeNull());
        await screen.pressByTestIdAsync(option);
        await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull());
        expect(await placement()).toBe(destination.id);
        expect((await colleagueAccess()).statusCode).toBe(404);
        expect(previews).toHaveLength(1);
        expect(JSON.stringify(previews)).not.toContain(hidden.id);
        expect(JSON.stringify(previews)).not.toContain(hidden.name);
        const undo = 'current-session-presentation-notice-undo';
        if (origin === 'hidden') {
          expect(screen.findByTestId(undo)).toBeNull();
        } else {
          await screen.pressByTestIdAsync(undo);
          await vi.waitFor(async () => expect(await placement()).toBeNull());
          expect((await colleagueAccess()).statusCode).toBe(404);
        }
      } finally { await screen.unmount(); }
    } finally {
      modal.confirm = true;
      await home.dispose();
      await app.close();
      await standardCleanup();
    }
  });

  it('moves as the addressed requester and refuses cross-person Undo after its admin grant is withdrawn', async () => {
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const first = await db.artifactSharedFolder.create({ data: { accountId: installed.id, name: 'First folder' } });
    const origin = await db.artifactSharedFolder.create({ data: { accountId: installed.id, name: 'Actual origin' } });
    await db.artifactSharedFolderGrant.createMany({ data: [
      ...[first.id, origin.id].map(folderId => ({
        folderId, principalKind: 'account', accountId: requester.id, accessLevel: 'edit', createdByAccountId: installed.id,
      })),
      { folderId: origin.id, principalKind: 'account', accountId: reader.id, accessLevel: 'view', createdByAccountId: installed.id },
    ] });
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: installed.id, sharedFolderId: first.id,
      kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
      header: plain({ title: 'Shared document', kind: 'markdown' }), body: plain({ body: 'Document' }),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), headerVersion: 1, bodyVersion: 1,
    } });
    const folder = await db.artifactSharedFolder.create({ data: { accountId: installed.id, name: 'Shared destination' } });
    await db.artifactSharedFolderGrant.create({ data: {
      folderId: folder.id, principalKind: 'account', accountId: requester.id,
      accessLevel: 'edit', createdByAccountId: installed.id,
    } });
    await db.artifactGrant.create({ data: {
      artifactId: artifact.id, principalKind: 'account', accountId: requester.id,
      accessLevel: 'admin', createdByAccountId: installed.id,
    } });

    const app = createAuthenticatedTestApp();
    artifactsRoutes(app);
    await app.ready();
    type PlacementResponse = { accountId: string | null; status: number; body: unknown };
    const placements: PlacementResponse[] = [];
    const previews: PlacementResponse[] = [];
    let previewUnavailable = true;
    let unavailablePreviews = 0;
    // Substitute HTTP/authentication only, exactly as the existing machine-sharing composed test does.
    // Every folder read, preview, permission decision and mutation below is the real server owner.
    const home = await serveActionHomes({ homes: [
      { key: 'requester', serverUrl: 'https://document-folder-requester.test', accountId: requester.id, currentAccount: true },
      { key: 'installed', serverUrl: 'https://document-folder-installed.test', accountId: installed.id, currentAccount: true },
    ], route: async request => {
      if (!request.path.startsWith('/v1/artifact-folders') && !request.path.startsWith('/v1/artifacts/')) return undefined;
      if (previewUnavailable && request.method === 'POST' && request.path === `/v1/artifacts/${artifact.id}/folder/preview`) {
        unavailablePreviews += 1;
        return Response.json({}, { status: 404 });
      }
      const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
        headers: {
          'x-test-user-id': request.accountId ?? '',
          'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
        },
        ...(request.body === undefined ? {} : { payload: request.body }),
      });
      if (request.method === 'PUT' && request.path === `/v1/artifacts/${artifact.id}/folder`) {
        placements.push({ accountId: request.accountId, status: response.statusCode, body: response.json() });
      }
      if (request.method === 'POST' && request.path === `/v1/artifacts/${artifact.id}/folder/preview`) {
        previews.push({ accountId: request.accountId, status: response.statusCode, body: response.json() });
      }
      return new Response(response.body || null, { status: response.statusCode, headers: {
        'Content-Type': 'application/json',
        ...(typeof response.headers.etag === 'string' ? { ETag: response.headers.etag } : {}),
      } });
    } });
    try {
      const headers = (id: string) => ({
        'x-test-user-id': id,
        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
      });
      const readAsOriginReader = () => app.inject({ url: `/v1/artifacts/${artifact.id}`, headers: headers(reader.id) });
      const screen = await renderScreen(<SharedFolderSection
        scope={{ serverId: home.homes.requester!.id, accountId: requester.id }} artifactId={artifact.id} editable />);
      try {
        await vi.waitFor(() => expect(screen.findByTestId(`document-shared-folder.option.${folder.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`document-shared-folder.option.${folder.id}`);
        await vi.waitFor(() => {
          expect(unavailablePreviews).toBe(1);
          expect(screen.findByTestId('document-shared-folder.error')
            ?? screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull();
        });
        expect(placements).toHaveLength(0);
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId).toBe(first.id);
        expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull();

        const movedByOwner = await app.inject({
          method: 'PUT', url: `/v1/artifacts/${artifact.id}/folder`, headers: headers(installed.id),
          payload: { folderId: origin.id },
        });
        expect(movedByOwner.statusCode, movedByOwner.body).toBe(200);
        expect((await readAsOriginReader()).statusCode).toBe(200);
        previewUnavailable = false;
        await screen.pressByTestIdAsync(`document-shared-folder.option.${folder.id}`);
        await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull());
        expect(placements).toHaveLength(1);
        expect(placements[0]).toMatchObject({ accountId: requester.id, status: 200 });
        expect(ArtifactSharedFolderPlaceArtifactResponseV1Schema.parse(placements[0]!.body)).toMatchObject({
          folder: { id: folder.id },
          inheritedAudience: [{ folderId: folder.id, grants: [
            { principal: { kind: 'account', accountId: installed.id }, accessLevel: 'edit' },
            { principal: { kind: 'account', accountId: requester.id }, accessLevel: 'edit' },
          ] }],
        });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId).toBe(folder.id);

        expect((await readAsOriginReader()).statusCode).toBe(404);
        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        await vi.waitFor(() => expect(placements).toHaveLength(2));
        expect(placements[1]).toMatchObject({ accountId: requester.id, status: 200 });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId).toBe(origin.id);
        expect((await readAsOriginReader()).statusCode).toBe(200);

        await vi.waitFor(() => {
            const option = screen.findByTestId(`document-shared-folder.option.${folder.id}`);
            expect(option).not.toBeNull();
            expect(option?.props.disabled).not.toBe(true);
        });
        await screen.pressByTestIdAsync(`document-shared-folder.option.${folder.id}`);
        await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull());
        expect(placements).toHaveLength(3);

        // The owner withdraws the separate admin grant. Inherited folder edit still permits reading,
        // but the Undo preview must refuse management before a write; installed ownership cannot substitute.
        const revoked = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${artifact.id}/access/grants`,
          headers: { 'x-test-user-id': installed.id,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
          payload: { artifactId: artifact.id, principal: { kind: 'account', accountId: requester.id } },
        });
        expect(revoked.statusCode, revoked.body).toBe(200);
        const previewsBeforeUndo = previews.length;
        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
        expect(previews).toHaveLength(previewsBeforeUndo + 1);
        const refusal = previews[previewsBeforeUndo]!;
        expect(refusal).toMatchObject({ accountId: requester.id, status: 403 });
        expect(ArtifactSharedFolderFailureV1Schema.parse(refusal.body)).toEqual({ error: 'artifact_folder_access_forbidden' });
        expect(placements).toHaveLength(3);
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId).toBe(folder.id);
      } finally {
        await screen.unmount();
      }
    } finally {
      await home.dispose();
      await app.close();
      await standardCleanup();
    }
  });
});

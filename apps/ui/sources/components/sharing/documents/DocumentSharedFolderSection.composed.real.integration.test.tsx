import * as React from 'react';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactSharedFolderFailureV1Schema, ArtifactSharedFolderPlaceArtifactResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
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
        expect(ArtifactSharedFolderPlaceArtifactResponseV1Schema.parse(placements[0]!.body)).toMatchObject({ folder: { id: folder.id } });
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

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
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module,
);

const { useDocumentSharedFolderSections } = await import('./DocumentSharedFolderSection');
const { SelectionList } = await import('@/components/ui/selectionList');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');

function SharedFolderSection(props: Parameters<typeof useDocumentSharedFolderSections>[0]) {
  const sections = useDocumentSharedFolderSections(props);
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

  it('moves as the addressed requester and refuses cross-person Undo after its admin grant is withdrawn', async () => {
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
    const plain = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    const artifact = await db.artifact.create({ data: {
      id: randomUUID(), accountId: installed.id,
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
    const placements: Array<{ accountId: string | null; status: number; body: unknown }> = [];
    // Substitute HTTP/authentication only, exactly as the existing machine-sharing composed test does.
    // Every folder read, preview, permission decision and mutation below is the real server owner.
    const home = await serveActionHomes({ homes: [
      { key: 'requester', serverUrl: 'https://document-folder-requester.test', accountId: requester.id, currentAccount: true },
      { key: 'installed', serverUrl: 'https://document-folder-installed.test', accountId: installed.id, currentAccount: true },
    ], route: async request => {
      if (!request.path.startsWith('/v1/artifact-folders') && !request.path.startsWith('/v1/artifacts/')) return undefined;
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
      return new Response(response.body || null, { status: response.statusCode, headers: {
        'Content-Type': 'application/json',
        ...(typeof response.headers.etag === 'string' ? { ETag: response.headers.etag } : {}),
      } });
    } });
    try {
      const screen = await renderScreen(<SharedFolderSection
        scope={{ serverId: home.homes.requester!.id, accountId: requester.id }} artifactId={artifact.id} editable />);
      try {
        await vi.waitFor(() => expect(screen.findByTestId(`document-shared-folder.option.${folder.id}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`document-shared-folder.option.${folder.id}`);
        await vi.waitFor(() => expect(screen.findByTestId('current-session-presentation-notice-undo')).not.toBeNull());
        expect(placements).toHaveLength(1);
        expect(placements[0]).toMatchObject({ accountId: requester.id, status: 200 });
        expect(ArtifactSharedFolderPlaceArtifactResponseV1Schema.parse(placements[0]!.body)).toMatchObject({ folder: { id: folder.id } });
        expect((await db.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).sharedFolderId).toBe(folder.id);

        // The owner withdraws the separate admin grant. Inherited folder edit still permits reading,
        // but the next placement request must refuse management; ambient installed ownership cannot substitute.
        const revoked = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${artifact.id}/access/grants`,
          headers: { 'x-test-user-id': installed.id,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) },
          payload: { artifactId: artifact.id, principal: { kind: 'account', accountId: requester.id } },
        });
        expect(revoked.statusCode, revoked.body).toBe(200);
        await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
        await vi.waitFor(() => expect(screen.findByTestId('document-shared-folder.error')).not.toBeNull());
        expect(placements).toHaveLength(2);
        expect(placements[1]).toMatchObject({ accountId: requester.id, status: 403 });
        expect(ArtifactSharedFolderFailureV1Schema.parse(placements[1]!.body)).toEqual({ error: 'artifact_folder_access_forbidden' });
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

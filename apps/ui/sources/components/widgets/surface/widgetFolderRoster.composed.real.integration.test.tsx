import * as React from 'react';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { ChangesResponseSchema, CurrentCursorResponseSchema } from '@happier-dev/protocol/changes';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { WidgetDefinitionV1Schema, type WidgetDefinitionRefV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';

import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
import { allowRealServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { registerProjectAccountRowRoutes } from '../../../../../server/sources/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerSessionListingRoutes } from '../../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from '../../../../../server/sources/app/api/routes/session/registerSessionReadBatchRoute';
import { startSocket } from '../../../../../server/sources/app/api/socket';
import { createArtifact } from '../../../../../server/sources/app/artifacts/artifactWriteService';
import { getOrCreateServerIdentityId } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '../../../../../server/sources/testkit/shareEligibility.testkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();

let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let origin: string;
let realSocket: ReturnType<typeof allowRealServerSocketBoundary>;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-widget-folder-publication-', initAuth: true,
        initEncrypt: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    artifactsRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerAccountSettingsRoutes(app);
    registerProjectAccountRowRoutes(app);
    changesRoutes(app);
    registerSessionListingRoutes(app);
    registerSessionReadBatchRoute(app);
    startSocket(app);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    realSocket = allowRealServerSocketBoundary(origin);
}, 120_000);
afterAll(async () => { standardCleanup(); realSocket?.dispose(); await app?.close(); await database?.close(); });

it('refreshes an open owner widget once when the real folder grant downgrades its editor', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
    await makeShareEligibleForTest(owner.id, [editor.id]);
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const definition = WidgetDefinitionV1Schema.parse({
        v: 1, id: randomUUID(), name: 'Folder widget',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
        provenance: { source: { kind: 'authored' } },
        body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Folder widget</main>'),
            requestedCapabilities: { network: 'open', hostMethods: ['context'], actions: [] } },
    });
    const artifactId = definition.id;
    const header = buildWidgetDefinitionArtifactHeaderV1(definition);
    const encode = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
    expect(await createArtifact({ actorUserId: owner.id, artifactId,
        kind: deriveArtifactStoredKindV1(header), header: encode(header), body: encode({ body: JSON.stringify(definition) }),
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') })).toMatchObject({ ok: true });

    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    };
    const request = async (path: string, init?: RequestInit) => {
        const response = await fetch(origin + path, { ...init, headers });
        const result = await response.json();
        expect(response.status, JSON.stringify(result)).toBe(200);
        return result;
    };
    const write = (method: 'POST' | 'PUT', path: string, value: object) =>
        request(path, { method, body: JSON.stringify(value) });
    const folder = await write('POST', '/v1/artifact-folders', { name: 'Widgets' });
    await write('PUT', `/v1/artifacts/${artifactId}/folder`, { folderId: folder.id });
    const grant = (accessLevel: 'edit' | 'view') => write('PUT', `/v1/artifact-folders/${folder.id}/access/grants`, {
        principal: { kind: 'account', accountId: editor.id }, accessLevel,
    });
    await grant('edit');

    let rosterReads = 0;
    const fixture = await createSessionFilesViewFixture({ serverUrl: origin, accountId: owner.id, credentials: { token },
        serverIdentityId: await getOrCreateServerIdentityId(), machine: null,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === `/v1/artifacts/${artifactId}/access/grants` && (init?.method ?? 'GET') === 'GET') rosterReads++;
            if (path.startsWith('/v1/artifacts') || path.startsWith('/v1/account/encryption') ||
                path.startsWith('/v1/account/project-rows') || path === '/v2/account/settings' ||
                path.startsWith('/v2/sessions') || path === '/v2/cursor' || path === '/v2/changes') return fetch(url, init);
            return undefined;
        } });
    let screen: Awaited<ReturnType<typeof fixture.render>> | undefined;
    try {
        const { useWidgetDefinition } = await import('@/sync/domains/widgets/useWidgetDefinition');
        const { useWidgetDefinitionOthersCanWrite } = await import('./useWidgetDefinitionOthersCanWrite');
        const { sync } = await import('@/sync/syncEngine');
        const reference: WidgetDefinitionRefV1 = { kind: 'artifact', artifactId };
        const scope: WidgetSurfaceRefV1 = { serverId: fixture.scope.serverId, accountId: owner.id,
            owner: { kind: 'home' } };
        let observed: boolean | undefined;
        function WidgetRoster() {
            const opened = useWidgetDefinition(scope, reference);
            observed = useWidgetDefinitionOthersCanWrite(reference, opened.definition);
            return null;
        }
        screen = await fixture.render(<WidgetRoster />);
        const ioServer = app.machineDaemonPresence;
        if (!(ioServer instanceof Server)) throw new Error('Production socket server unavailable');
        await vi.waitFor(() => expect([...ioServer.sockets.sockets.values()].some(socket =>
            socket.rooms.has(`account-stored-content-v3:${owner.id}`))).toBe(true));
        await vi.waitFor(() => expect(sync.readAppliedAccountChangesCursor(scope.serverId, owner.id)).toBeDefined());
        await vi.waitFor(() => expect(observed, 'an inherited editor can write before downgrade').toBe(true));
        const beforeDowngrade = rosterReads;

        const { cursor } = CurrentCursorResponseSchema.parse(await request('/v2/cursor'));
        await grant('view');
        const changes = ChangesResponseSchema.parse(await request(`/v2/changes?after=${cursor}&kinds=artifact`));
        expect(changes.changes, 'the downgrade publishes an Artifact change to the owner').toEqual(
            expect.arrayContaining([expect.objectContaining({ kind: 'artifact', entityId: artifactId })]),
        );

        await vi.waitFor(() => expect(observed, 'the open widget sees the persisted inherited downgrade').toBe(false));
        expect(rosterReads - beforeDowngrade).toBe(1);
    } finally {
        try {
            await screen?.unmount();
        } finally {
            standardCleanup();
            await fixture.dispose();
        }
    }
});

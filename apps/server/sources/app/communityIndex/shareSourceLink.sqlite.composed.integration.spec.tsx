import * as React from 'react';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { deriveArtifactStoredKindV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { standardCleanup } from '../../../../ui/sources/dev/testkit/cleanup/standardCleanup';
import { createModalModuleMock } from '../../../../ui/sources/dev/testkit/mocks/modal';
import { renderScreen } from '../../../../ui/sources/dev/testkit/render/renderScreen';
import { createRootLayoutFeaturesResponse } from '../../../../ui/sources/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { stubBrowserEventWindowForTests } from '../../../../ui/sources/dev/testkit/harness/browserRuntimeHarness';
import { serveSessionActionHome } from '../../../../ui/sources/dev/testkit/harness/sessionActionHome';
import { primeServerFeaturesSnapshot } from '../../../../ui/sources/sync/api/capabilities/serverFeaturesClient';

vi.mock('react-native', async () =>
    (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async original =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('reattaches a real Store listing to its exact source after both sheets close', async () => {
    stubBrowserEventWindowForTests('https://store-share.test');
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-store-share-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' } });
    try {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const kind = DESIGN_SYSTEM_ARTIFACT_KIND_V1;
        const sourceBody = (designMarkdown: string) => Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify({
            v: 1, kind, designMarkdown, tokenModes: [], provenance: [], specimens: [], assets: [],
        }) }), 'base64');
        const makeSource = (accountId: string) => db.artifact.create({ data: {
            id: randomUUID(), accountId, kind: deriveArtifactStoredKindV1({ kind }),
            header: Buffer.from(encodePlainArtifactStoredContent({ kind, title: 'Release design' }), 'base64'),
            body: sourceBody('Use high contrast.'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'), headerVersion: 1, bodyVersion: 1,
        } });
        const source = await makeSource(owner.id);
        const sameTitle = await makeSource(owner.id);
        const otherSource = await makeSource(other.id);
        const sourcePath = `/v1/artifacts/${source.id}`;
        const { DocumentShareSheet } = await import('../../../../ui/sources/components/sharing/documents/DocumentShareSheet');
        const { t } = await import('../../../../ui/sources/text');
        const { Modal } = await import('../../../../ui/sources/modal');
        const dialogs = createModalModuleMock({ renderCustomModals: true });
        vi.spyOn(Modal, 'show').mockImplementation(dialogs.module.Modal.show);
        vi.spyOn(Modal, 'alert').mockImplementation(dialogs.module.Modal.alert);
        vi.spyOn(Modal, 'hide').mockImplementation(dialogs.module.Modal.hide);
        const { ModalProvider } = dialogs.module;
        await withAuthenticatedTestApp(app => { artifactsRoutes(app); registerCommunityIndexRoutes(app); }, async app => {
            let refuseLink = true;
            const sourceWrites: (string | null)[] = [];
            const storeWrites: string[] = [];
            const features = createRootLayoutFeaturesResponse();
            expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
            expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)).toBe(true);
            const home = await serveSessionActionHome({
                homes: [{ key: 'store', serverUrl: 'https://store-share.test', accountId: owner.id, currentAccount: true }],
                route: async request => {
                    if (request.path === '/v1/features') return Response.json(features);
                    if (request.path === sourcePath && request.method === 'POST') {
                        sourceWrites.push(request.accountId);
                        if (refuseLink) return Response.json({ error: 'forbidden' }, { status: 403 });
                    }
                    if (!request.path.startsWith('/v1/artifacts') && !request.path.startsWith('/v1/community-index')) return undefined;
                    if (request.method === 'POST' && request.path.startsWith('/v1/community-index/listings')) storeWrites.push(request.path);
                    const response = await app.inject({
                        method: request.method as 'GET' | 'POST',
                        url: request.url.pathname + request.url.search,
                        headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': request.accountId ?? '' },
                        ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }),
                    });
                    const headers = new Headers();
                    for (const [name, value] of Object.entries(response.headers)) {
                        if (typeof value === 'string') headers.set(name, value);
                    }
                    return new Response(response.body || null, { status: response.statusCode, headers });
                },
            });
            const serverId = home.homes.store.id;
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
            const open = (artifactId: string, accountId = owner.id) => renderScreen(<ModalProvider>
                <DocumentShareSheet artifactId={artifactId} kind={kind} scope={{ serverId, accountId }} />
            </ModalProvider>);
            const pressPublish = async (screen: Awaited<ReturnType<typeof open>>) => {
                await vi.waitFor(() => expect(screen.findByTestId('document-share-publish-to-store'), screen.getTextContent()).not.toBeNull());
                const publish = screen.findAll(node => node.props.testID === 'document-share-publish-to-store'
                    && typeof node.props.onPress === 'function');
                // Invoke the rendered navigation row's press handler at the host gesture boundary.
                expect(publish[0]?.props.onPress).toBeTypeOf('function');
                await React.act(async () => { await publish[0].props.onPress(); });
            };
            const openPublish = async (screen: Awaited<ReturnType<typeof open>>) => {
                await pressPublish(screen);
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary'), screen.getTextContent()).not.toBeNull());
            };
            const enabled = (screen: Awaited<ReturnType<typeof open>>) =>
                vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled, screen.getTextContent()).toBe(false));
            const readLink = async (id: string) => {
                const response = await app.inject({ url: `/v1/artifacts/${id}`, headers: { 'x-test-user-id': id === otherSource.id ? other.id : owner.id } });
                expect(response.statusCode, response.body).toBe(200);
                const { header } = response.json();
                const opened = decodePlainArtifactStoredContent(header);
                expect(opened, Buffer.from(header, 'base64').toString('utf8')).not.toBeNull();
                return opened;
            };
            let screen = await open(source.id);
            try {
                await openPublish(screen);
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.byline')?.props.editable, screen.getTextContent()).toBe(true));
                await React.act(async () => screen.changeTextByTestId('store.publish.byline', 'Local designer'));
                await enabled(screen);
                await screen.pressByTestIdAsync('store.publish.primary');
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.sourceLink.failed'), screen.getTextContent()).not.toBeNull());
                await screen.pressByTestIdAsync('store.publish.done');
                await screen.unmount();
                expect(sourceWrites).toEqual([owner.id]);
                expect(await readLink(source.id)).not.toHaveProperty('publishedAs');
                const listing = await db.communityIndexListing.findFirstOrThrow({ where: { publisherAccountId: owner.id } });

                screen = await open(sameTitle.id);
                await openPublish(screen);
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.title')).not.toBeNull());
                await screen.pressByTestIdAsync('store.publish.cancel');
                await screen.unmount();
                expect(await readLink(sameTitle.id)).not.toHaveProperty('publishedAs');

                await home.switchAccount('store', other.id);
                screen = await open(otherSource.id, other.id);
                await openPublish(screen);
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.title')).not.toBeNull());
                await screen.pressByTestIdAsync('store.publish.cancel');
                await screen.unmount();
                expect(await readLink(otherSource.id)).not.toHaveProperty('publishedAs');
                const otherMine = await app.inject({ url: '/v1/community-index/mine', headers: { 'x-test-user-id': other.id } });
                expect(otherMine.statusCode, otherMine.body).toBe(200);
                expect(otherMine.json()).toMatchObject({ listings: [] });

                await home.switchAccount('store', owner.id);
                await db.artifact.update({ where: { id: source.id }, data: {
                    body: sourceBody('Use high contrast and compact labels.'), bodyVersion: 2,
                } });
                screen = await open(source.id);
                await pressPublish(screen);
                const retry = dialogs.spies.alert.mock.lastCall?.[2]?.find(button => button.text === t('common.retry'));
                expect(retry?.onPress).toBeTypeOf('function');
                expect(screen.findByTestId('store.publish.primary') === null, screen.getTextContent()).toBe(true);
                expect(sourceWrites).toEqual([owner.id, owner.id]);
                expect(storeWrites).toEqual(['/v1/community-index/listings']);
                refuseLink = false;
                await React.act(async () => { retry?.onPress?.(); });
                await enabled(screen);
                expect(sourceWrites).toEqual([owner.id, owner.id, owner.id]);
                expect(storeWrites).toEqual(['/v1/community-index/listings']);
                expect(await readLink(source.id)).toHaveProperty('publishedAs.listingId', listing.slug);
                await screen.pressByTestIdAsync('store.publish.primary');
                await vi.waitFor(() => expect(screen.findByTestId('store.publish.done'), screen.getTextContent()).not.toBeNull());
                expect(storeWrites).toEqual(['/v1/community-index/listings', `/v1/community-index/listings/${listing.slug}/versions`]);
                expect(await db.communityIndexListing.findMany({ where: { publisherAccountId: owner.id }, include: { versions: true } }))
                    .toMatchObject([{ slug: listing.slug, versions: expect.arrayContaining([{ version: '1' }, { version: '2' }].map(value => expect.objectContaining(value))) }]);
            } finally {
                await screen.unmount();
                await home.dispose();
            }
        });
    } finally { await harness.close(); }
}, 120_000);

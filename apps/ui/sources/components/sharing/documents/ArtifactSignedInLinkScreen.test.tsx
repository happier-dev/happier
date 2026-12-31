import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createHash } from 'node:crypto';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { sealPublicShareDataKeyV1 } from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { resolveNativeAppLinkHref } from '@/utils/url/nativeAppLink';
import { ArtifactSignedInLinkScreen } from './ArtifactSignedInLinkScreen';
import { t } from '@/text';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const botFeatures = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

describe('authenticated template link opening', () => {
    it('serves the admitted Design package to its read-only frame without opening the document again', async () => {
        const [{ captureActiveServerAccountScopeLifetime }, { createHostedWebArtifactBinary },
            { retainSignedInArtifactBinaryRead }, { captureLazyActionAccountContext }, { createUiArtifactAction }] = await Promise.all([
            import('@/sync/domains/scope/activeServerAccountScope'),
            import('@/sync/api/plugins/data/hostedWebArtifactBinary'),
            import('@/sync/engine/artifacts/syncArtifacts'),
            import('@/sync/ops/actions/actionAccountContext'),
            import('@/sync/ops/actions/artifactActionDeps'),
        ]);
        const artifactId = 'shared-package';
        const bytes = Buffer.from('retained Design package');
        const body = { blobId: '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb', mime: 'application/octet-stream',
            sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length };
        const path = `/v1/artifacts/${artifactId}/blobs/${body.blobId}`;
        home = await createPlainArtifactHomeFixture('https://signed-design-packages.test', { currentAccount: true,
            handleRequest: async request => request === path
                ? Response.json({ blobId: body.blobId, content: { t: 'plain', v: bytes.toString('base64') } }) : null });
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Missing recipient Account lifetime');
        const pluginId = 'example.design';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const hostedArtifactBinary = createHostedWebArtifactBinary({ pluginId, accountLifetime, joinedArtifact: {
            scope: accountLifetime.scope,
            artifact: { artifactId, ownerAccountId: 'author', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body, revision },
            ownerDisplayName: 'Nora',
            readBinary: retainSignedInArtifactBinaryRead(artifactId, body, 'plain', null),
        } });
        const mounted = hostedArtifactBinary.mount();
        const account = await captureLazyActionAccountContext(home.home.id);
        const artifact = createUiArtifactAction(account, { hostedArtifactBinary });
        const context = {
            surface: 'plugin' as const, serverId: accountLifetime.scope.serverId, expectedAccountId: accountLifetime.scope.accountId,
            actionCaller: { kind: 'plugin' as const, pluginId, occurrenceId: 'installed', contributionLocalId: 'studio' },
        };
        try {
            await expect(artifact({ actionId: 'artifact.get', input: { artifactId }, context }))
                .resolves.toMatchObject({ artifact: { artifactId, access: 'view', ownerDisplayName: 'Nora', revision, body } });
            await expect(mounted.handle({
                kind: 'data', operation: 'artifact.blob.read', arguments: [{ artifactId, revision }],
            })).resolves.toBe(bytes.toString('base64'));
            expect(home.requests.filter(request => request.path.startsWith('/v1/artifacts/')).map(request => request.path))
                .toEqual([path]);
        } finally {
            account.dispose();
            mounted.dispose();
        }
    });

    it('tells whoever opens a shared Design link whose Design it is', async () => {
        const [{ captureLazyActionAccountContext }, { createUiArtifactAction }] = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/artifactActionDeps')]);
        const artifactId = '3f1c2f0a-6f0c-4b7e-9d43-0f6f2f3b8a11';
        const header = encodePlainArtifactStoredContent({ v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Shared design' });
        const content = { headerVersion: 1, bodyVersion: 1, header };
        home = await createPlainArtifactHomeFixture('https://signed-design-owner.test', { currentAccount: true,
            handleRequest: async (path, init) => {
                if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => ({
                    artifactId: id, ok: true, artifact: { id, ownerAccountId: 'author', access: 'view', ownerDisplayName: 'Nora', encryptionMode: 'plain',
                        kind: 'other', kindHint: DESIGN_WORK_ARTIFACT_KIND_V1, publicAudience: 'retained',
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...content, seq: 1, createdAt: 1, updatedAt: 1 } }));
                if (path !== '/v1/artifact-signed-in-links/design/join') return null;
                return init?.method === 'POST'
                    ? Response.json({ artifactId, ownerAccountId: 'author', access: 'view' })
                    : Response.json({ artifactId, authorAccountId: 'author', recipientAccountId: 'artifact-account',
                        recipientContentKey: { status: 'unavailable', reason: 'plain_account' },
                        subject: { kind: 'artifact', id: artifactId }, encryptionMode: 'plain', encryptedDataKey: null,
                        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
                        content: { kind: 'artifact', ...content, body: encodePlainArtifactStoredContent({ body: 'retained design bytes' }) } });
            } });
        const account = await captureLazyActionAccountContext(home.home.id);
        const names: (string | undefined)[] = [];
        try {
            await createUiArtifactAction(account, { consumeArtifactSignedInLinkSecret: async () => 'e'.repeat(43),
                onArtifactSignedInLinkOpened: async (_opened, _readBinary, readOwnerDisplayName) => { names.push(await readOwnerDisplayName()); },
            })({ actionId: 'artifact.public_link.join', input: { lookupId: 'design' }, context: { surface: 'ui' } });
        } finally { account.dispose(); }
        expect(names).toEqual(['Nora']);
    });

    it.each([
        [DESIGN_WORK_ARTIFACT_KIND_V1, 'author'], [DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'author'], [DESIGN_WORK_ARTIFACT_KIND_V1, 'artifact-account'],
    ])('opens an admitted Design link in Studio, and their own Design itself for its owner (%s of %s)', async (kind, owner) => {
        const { router } = await import('expo-router');
        const replace = vi.mocked(router.replace);
        replace.mockClear();
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const artifactId = 'shared-work';
        home = await createPlainArtifactHomeFixture('https://signed-design.test', { currentAccount: true,
            handleRequest: async (path, init) => {
                if (path !== '/v1/artifact-signed-in-links/design/join') return null;
                return init?.method === 'POST'
                    ? Response.json({ artifactId, ownerAccountId: owner, access: 'view' })
                    : Response.json({ artifactId, authorAccountId: owner, recipientAccountId: 'artifact-account',
                        recipientContentKey: { status: 'unavailable', reason: 'plain_account' },
                        subject: { kind: 'artifact', id: artifactId }, encryptionMode: 'plain', encryptedDataKey: null,
                        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
                        content: { kind: 'artifact', headerVersion: 1, bodyVersion: 1,
                            header: encodePlainArtifactStoredContent({ v: 1, kind, title: 'Shared design' }),
                            body: encodePlainArtifactStoredContent({ body: 'retained design bytes' }) } });
            } });
        resolveNativeAppLinkHref(`happier://share/artifact/design#k=${'e'.repeat(43)}`);
        const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current',
            interactionEnabled: true, machineId: null, serverId: home.home.id, platform: 'web',
            accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'establishing' },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
        }}><ArtifactSignedInLinkScreen lookupId="design" serverId={home.home.id} /></AppShellPluginUiProjectionValueProvider>);
        try {
            await screen.pressByTestIdAsync('artifact-signed-in-link-open');
            await vi.waitFor(() => expect(home?.requests.filter(request => request.path.includes('/artifact-signed-in-links/')).map(request => request.method))
                .toEqual(['GET', 'POST']));
            await vi.waitFor(() => expect(
                replace.mock.calls.length > 0 || screen.findByTestId('plugin-app-page-unavailable') !== null,
            ).toBe(true), { timeout: 5000 });
            if (owner === 'artifact-account') {
                expect(String(replace.mock.calls[0]?.[0])).toContain(artifactId);
                return;
            }
            expect(replace).not.toHaveBeenCalled();
            expect(screen.findByTestId('plugin-app-page-unavailable')).not.toBeNull();
            expect(home.requests.some(request => request.path === `/v1/artifacts/${artifactId}`)).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('joins through the original link again after a later release and refuses an unavailable link without showing stale content', async () => {
        const secret = 'e'.repeat(43);
        let version = '1.0.0';
        let refusal: 'artifact_not_found' | 'artifact_access_forbidden' | null = null;
        const commits: unknown[] = [];
        const releasedArtifact = () => ({ v: 1 as const, state: 'released' as const,
            release: BotTemplateReleaseV1Schema.parse({ v: 1, version, releasedAtMs: 1, changelog: '',
                content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' },
                    startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1(`Grow herbs ${version}`), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                    needs: { software: [], connectedAccounts: [], mcpServers: [] } } }) });
        home = await createPlainArtifactHomeFixture('https://signed-template-reread.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async (path, init) => {
                if (path !== '/v1/artifact-signed-in-links/reread/join') return null;
                if (refusal) return Response.json({ error: refusal }, { status: refusal === 'artifact_not_found' ? 404 : 403 });
                if (init?.method === 'POST') {
                    commits.push(JSON.parse(String(init.body)));
                    home!.boundary.seedAccountGrant('released-template', 'artifact-account', 'view');
                    return Response.json({ artifactId: 'released-template', ownerAccountId: 'author', access: 'view' });
                }
                const artifact = releasedArtifact();
                return Response.json({ artifactId: 'released-template', authorAccountId: 'author', recipientAccountId: 'artifact-account',
                    recipientContentKey: { status: 'unavailable', reason: 'plain_account' },
                    subject: { kind: 'artifact', id: 'released-template' }, encryptionMode: 'plain', encryptedDataKey: null,
                    keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
                    content: { kind: 'artifact', header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)),
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }),
                        headerVersion: version === '1.0.0' ? 1 : 2, bodyVersion: version === '1.0.0' ? 1 : 2 } });
            } });
        for (const nextVersion of ['1.0.0', '1.1.0']) {
            version = nextVersion;
            const artifact = releasedArtifact();
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'released-template', isDecrypted: true,
                title: 'Garden', header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact),
                access: 'owner', publicAudience: 'retained', headerVersion: version === '1.0.0' ? 1 : 2,
                bodyVersion: version === '1.0.0' ? 1 : 2, seq: 1, createdAt: 1, updatedAt: 1 }, 'author'));
            resolveNativeAppLinkHref(`happier://share/artifact/reread#k=${secret}`);
            const screen = await renderScreen(<ArtifactSignedInLinkScreen lookupId="reread" serverId={home.home.id} />,
                { wrapper: React.StrictMode });
            await screen.pressByTestIdAsync('artifact-signed-in-link-open');
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-instructions-disclosure')).not.toBeNull());
            await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Grow herbs ${version}`));
            expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
            await screen.unmount();
        }
        expect(commits).toEqual([{}, {}]);
        // Deleted and unshared read the same to the opener: gone from them, their copies kept.
        for (const [code, message] of [['artifact_not_found', 'botTemplates.noLongerShared'],
            ['artifact_access_forbidden', 'botTemplates.noLongerShared']] as const) {
            refusal = code;
            resolveNativeAppLinkHref(`happier://share/artifact/reread#k=${secret}`);
            const denied = await renderScreen(<ArtifactSignedInLinkScreen lookupId="reread" serverId={home.home.id} />,
                { wrapper: React.StrictMode });
            await denied.pressByTestIdAsync('artifact-signed-in-link-open');
            await vi.waitFor(() => expect(denied.getTextContent()).toContain(t(message)));
            expect(denied.getTextContent()).not.toContain('Grow herbs');
            expect(denied.findByTestId('bot-template-make-own')).toBeNull();
            expect(denied.findByTestId('artifact-signed-in-link-refusal-details-toggle')).toBeNull();
            await denied.unmount();
        }
        expect(commits).toHaveLength(2);
        expect(home.requests.filter(request => request.path.includes('/artifact-signed-in-links/')).map(request => request.method))
            .toEqual(['GET', 'POST', 'GET', 'POST', 'GET', 'GET']);
        expect(JSON.stringify(home.requests)).not.toContain(secret);
        expect(home.boundary.list().map(row => ({ id: row.id, owner: row.ownerAccountId })))
            .toEqual([{ id: 'released-template', owner: 'author' }]);
    });

    it('keeps the typed temporary refusal and the reopen step for a signed-in recipient', async () => {
        home = await createPlainArtifactHomeFixture('https://signed-link-temporary.example', { currentAccount: true,
            handleRequest: async path => path === '/v1/artifact-signed-in-links/temporary/join'
                ? Response.json({ error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' }, { status: 503 }) : null });
        resolveNativeAppLinkHref(`happier://share/artifact/temporary#k=${'e'.repeat(43)}`);
        const screen = await renderScreen(<ArtifactSignedInLinkScreen lookupId="temporary" serverId={home.home.id} />);
        await screen.pressByTestIdAsync('artifact-signed-in-link-open');
        await vi.waitFor(() => expect(screen.findByTestId('artifact-signed-in-link-open')).toBeNull());
        expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
        expect(screen.getTextContent()).toContain(t('botTemplates.reopenLink'));
        await screen.pressByTestIdAsync('artifact-signed-in-link-refusal-details-toggle');
        const detail = screen.findByTestId('artifact-signed-in-link-refusal-details-code')?.props.children;
        expect(detail).toContain('home.database.transaction');
        expect(detail).toContain(`${t('approvals.failureTechnicalLabels.effectAttempted')}: false`);
        expect(home.requests.filter(request => request.path === '/v1/artifact-signed-in-links/temporary/join').map(request => request.method))
            .toEqual(['GET']);
        await screen.unmount();
    });

    it('asks to reopen incomplete native Artifact links before offering sign-in or open', async () => {
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        for (const fragment of ['', '#k=invalid']) {
            const lookupId = 'incomplete';
            expect(resolveNativeAppLinkHref(`happier://share/artifact/incomplete${fragment}`))
                .toBe('/share/artifact/incomplete');
            const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <ArtifactSignedInLinkScreen lookupId={lookupId} />
            </InjectedAuthProvider>);
            try {
                expect(screen.getTextContent()).toContain(t('botTemplates.reopenLink'));
                expect(screen.findByTestId('artifact-signed-in-link-sign-in')).toBeNull();
                expect(screen.findByTestId('artifact-signed-in-link-open')).toBeNull();
            } finally { await screen.unmount(); }
        }
    });

    it('signs in from the link and opens it afterwards without reopening it', async () => {
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { router } = await import('expo-router');
        const replace = vi.mocked(router.replace);
        replace.mockClear();
        const secret = 'd'.repeat(43);
        resolveNativeAppLinkHref(`happier://share/artifact/later#k=${secret}`);
        const signedOut = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ArtifactSignedInLinkScreen lookupId="later" /></InjectedAuthProvider>, { wrapper: React.StrictMode });
        expect(signedOut.findByTestId('artifact-signed-in-link-open')).toBeNull();
        await signedOut.pressByTestIdAsync('artifact-signed-in-link-sign-in');
        await signedOut.pressByTestIdAsync('artifact-signed-in-link-sign-in');
        const route = String(replace.mock.calls.at(-1)?.[0]);
        expect(JSON.parse(new URL(route, 'https://app.test').searchParams.get('onboardingDestination')!))
            .toEqual(['/share/artifact/later', getActiveServerId() || null, false, null]);
        expect(route).not.toContain(secret);
        await signedOut.unmount();
        await Promise.resolve();

        home = await createPlainArtifactHomeFixture('https://signed-in-later.test', { currentAccount: true,
            handleRequest: async path => path === '/v1/artifact-signed-in-links/later/join'
                ? Response.json({ error: 'artifact_not_found' }, { status: 404 }) : null });
        const signedIn = await renderScreen(<ArtifactSignedInLinkScreen lookupId="later" serverId={home.home.id} />);
        await vi.waitFor(() => expect(signedIn.findByTestId('artifact-signed-in-link-open')?.props.disabled).toBe(false));
        await signedIn.pressByTestIdAsync('artifact-signed-in-link-open');
        await vi.waitFor(() => expect(home!.requests.filter(request => request.path.endsWith('/later/join')).length).toBeGreaterThan(0));
        await signedIn.unmount();
    });

    it.each([[false, false], [true, false], [false, true]] as const)(
        'shows the encrypted-Account reason to a Plain opener (effect replay: %s, ordinary Document: %s)', async (replay, document) => {
        const joinBodies: unknown[] = [];
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        const secret = 'c'.repeat(43);
        const dataKey = new Uint8Array(32).fill(9);
        const encryption = new ArtifactEncryption(dataKey);
        const header = await encryption.encryptHeader(document
            ? { v: 1, title: 'Garden notes', kind: 'markdown' }
            : projectBotTemplateArtifactHeaderV1(artifact));
        const body = await encryption.encryptBody({ body: JSON.stringify(artifact) });
        const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
        const destination = await upsertServerProfileOnly({ serverUrl: 'https://signed-template-recipient.test' });
        resolveNativeAppLinkHref(`happier://share/artifact/invite#k=${secret}`);
        const screen = await renderScreen(<ArtifactSignedInLinkScreen lookupId="invite" serverId={destination.id} />,
            replay ? { wrapper: React.StrictMode } : undefined);
        expect(screen.findByTestId('artifact-signed-in-link-open')?.props.disabled).toBe(true);
        home = await createPlainArtifactHomeFixture('https://signed-template-recipient.test', { currentAccount: true, serverFeatures: botFeatures,
            handleRequest: async (path, init) => {
                if (path !== '/v1/artifact-signed-in-links/invite/join') return null;
                joinBodies.push(init?.body);
                return init?.method === 'POST' ? Response.json({ artifactId: 'released-template', ownerAccountId: 'author', access: 'view' })
                    : Response.json({ artifactId: 'released-template', authorAccountId: 'author', recipientAccountId: 'artifact-account',
                        recipientContentKey: { status: 'unavailable', reason: 'plain_account' },
                        subject: { kind: 'artifact', id: 'released-template' }, encryptionMode: 'e2ee',
                        encryptedDataKey: sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: length => new Uint8Array(length).fill(2) }),
                        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
                        content: { kind: 'artifact', header, body, headerVersion: 1, bodyVersion: 1 } });
            } });
        const joins = () => home!.requests.filter(request => request.path.includes('/artifact-signed-in-links/'));
        expect(joins()).toEqual([]);
        await vi.waitFor(() => expect(screen.findByTestId('artifact-signed-in-link-open')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('artifact-signed-in-link-open');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainBody')));
        expect(joins().map(request => request.method)).toEqual(['GET']);
        expect(JSON.stringify(home.requests)).not.toContain(secret);
        expect(joinBodies).toEqual([undefined]);
        expect(screen.findByTestId('bot-template-make-own')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Grow herbs');
        expect(screen.findByTestId('artifact-signed-in-link-open')).toBeNull();
        expect(home.boundary.list()).toEqual([]);
        await screen.unmount();
    });
});

import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';

import { artifactViewRoute } from './artifactViewRoute';

const navigation = vi.hoisted(() => ({ push: vi.fn(), params: {} as Record<string, string> }));
// The device's save dialog is an OS boundary.
const saved = vi.hoisted(() => [] as Array<{ bytes: Uint8Array; fileName: string }>);
vi.mock('@/sync/runtime/files/saveFileBytes', () => ({
    saveFileBytes: async (input: { bytes: Uint8Array; fileName: string }) => { saved.push(input); return 'saved'; },
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation, params: () => navigation.params }).module;
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

import { ArtifactDetailScreen } from '@/app/(app)/artifacts/[id]';

const initialState = getStorage().getState();
const platform = Platform.OS;
let disposeHome: (() => Promise<void>) | undefined;
beforeEach(() => { Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' }); });
afterEach(async () => {
    await act(async () => {
        sync?.disconnectServer();
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        getStorage().setState(initialState, true);
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    navigation.params = {};
    navigation.push.mockReset();
    saved.length = 0;
});

const text = (value: string) => new TextEncoder().encode(value);
const reference = (blobId: string, bytes: Uint8Array) => ({ blobId, mime: 'application/zip', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) });

/** A Home holding version 3, with version 2 kept unless `keeps` says it was removed. */
async function openVersion(input: Readonly<{ v2: string | ReturnType<typeof reference>; v3: string | ReturnType<typeof reference>;
    blobs?: Readonly<Record<string, Uint8Array>>; keeps?: boolean; bodyVersion?: number; lost?: boolean; held?: boolean }>) {
    const head: Artifact = { id: 'report', ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3_000,
        header: encodePlainArtifactStoredContent({ kind: typeof input.v3 === 'string' ? 'markdown' : 'artifact.legacy', title: 'Customer update' }),
        body: encodePlainArtifactStoredContent({ body: input.v3 }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
    store.replaceStoredRow(head);
    const paths: string[] = [];
    const connection = { lost: input.lost === true };
    const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://kept-version.test', accountId: 'owner', currentAccount: true }],
        route: request => {
            paths.push(`${request.method} ${request.path}`);
            if (connection.lost && request.path.startsWith('/v1/artifacts/')) throw new TypeError('Failed to fetch');
            if (request.path === '/v1/artifacts/report') return Response.json(head);
            if (request.path === '/v1/artifacts/report/revisions/2' && input.keeps !== false) return Response.json({
                bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: input.v2 }), createdAt: 2_000, sizeBytes: 10 });
            if (request.path.startsWith('/v1/artifacts/report/revisions/')) return Response.json({ error: 'Artifact not found' }, { status: 404 });
            const blobId = request.path.split('/blobs/')[1];
            const bytes = blobId ? input.blobs?.[blobId] : undefined;
            if (bytes) return Response.json({ blobId, content: { t: 'plain', v: encodeBase64(bytes) } });
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return store.handle(request.url.pathname + request.url.search, init)
                ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
    disposeHome = served.dispose;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const serverId = served.homes.owner!.id;
    // The app's own list already names the row; the version itself is still to be read.
    if (input.held) act(() => getStorage().getState().applyArtifacts([{ ...head, header: { kind: 'html', mime: 'text/html', title: 'Summer sale' },
        title: 'Summer sale', body: undefined, isDecrypted: true, storageMode: 'plain' }]));
    const href = artifactViewRoute('report', { serverId, bodyVersion: input.bodyVersion ?? 2 });
    navigation.params = { id: 'report', ...Object.fromEntries(new URL(href, 'https://app').searchParams) };
    const titles: (string | null | undefined)[] = [];
    const publisher = { setTitle: (value: string | null | undefined) => { titles.push(value); }, setPageTitle: () => {} };
    return { screen: await renderScreen(<NavigationTitleChromeProvider showsTitle publisher={publisher}><ArtifactDetailScreen /></NavigationTitleChromeProvider>),
        paths, serverId, connection, titles };
}

describe('An Artifact opened at the version its link names', () => {
    it('shows and downloads version 2 while version 3 exists, and leads to the latest separately', async () => {
        const { screen, serverId } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        expect(screen.getTextContent()).not.toContain('Nine customers replied.');
        expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
        expect(screen.findByTestId('artifact:edit')).toBeNull();

        await screen.pressByTestIdAsync('artifact:download');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('Two customers replied.');

        await screen.pressByTestIdAsync('artifact:viewLatest');
        expect(navigation.push).toHaveBeenCalledWith(artifactViewRoute('report', { serverId }));
        await screen.unmount();
    });

    it('downloads the bytes of the older file, not of the current one', async () => {
        const older = text('older archive'), newer = text('newer archive, longer');
        const v2 = reference('e704b26f-9c31-4728-9590-858378e34ed2', older), v3 = reference('e704b26f-9c31-4728-9590-858378e34ed3', newer);
        const { screen } = await openVersion({ v2, v3, blobs: { [v2.blobId]: older, [v3.blobId]: newer } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:download')).not.toBeNull());
        await screen.pressByTestIdAsync('artifact:download');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('older archive');
        await screen.unmount();
    });

    it('says that a removed version is gone and never shows the newer text in its place', async () => {
        const { screen, paths } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', keeps: false });
        await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:versionUnavailable')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('Nine customers replied.');
        expect(screen.findByTestId('artifact:viewLatest')).not.toBeNull();
        expect(paths).not.toContain('GET /v1/artifacts/report/revisions');
        await screen.unmount();
    });

    it('keeps the opened version on screen while the connection is lost, and saves it once it is back', async () => {
        const { screen, serverId, connection, paths } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        connection.lost = true;
        const reads = paths.length;
        await act(async () => { publishHomeAccountChange(serverId, ['report'], { changeKinds: ['artifact'] }); });
        await waitForHomeGovernance(() => expect(paths.length).toBeGreaterThan(reads));
        await screen.pressByTestIdAsync('artifact:download');
        expect(screen.getTextContent()).toContain('Two customers replied.');
        expect(saved).toHaveLength(0);

        connection.lost = false;
        await waitForHomeGovernance(async () => {
            if (saved.length === 0) await screen.pressByTestIdAsync('artifact:download');
            expect(saved.length).toBeGreaterThan(0);
        });
        expect(new TextDecoder().decode(saved[0]!.bytes)).toBe('Two customers replied.');
        await screen.unmount();
    });

    it('names the page that was pressed and why it did not open, then opens it once the connection is back', async () => {
        const { screen, connection, titles } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', lost: true, held: true });
        await vi.waitFor(() => expect(titles.at(-1)).toBe('Summer sale'), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain('sessionWork.cameBack.couldNotOpen.page');
        expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.unreachableThisHome');
        connection.lost = false;
        await screen.pressByTestIdAsync('artifact:bodyFailed-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Two customers replied.'));
        await screen.unmount();
    });

    it('is the ordinary page while the named version is the newest', async () => {
        const { screen } = await openVersion({ v2: 'Two customers replied.', v3: 'Nine customers replied.', bodyVersion: 3 });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Nine customers replied.'));
        expect(screen.findByTestId('artifact:earlierVersion')).toBeNull();
        expect(screen.findByTestId('artifact:edit')).not.toBeNull();
        await screen.unmount();
    });
});

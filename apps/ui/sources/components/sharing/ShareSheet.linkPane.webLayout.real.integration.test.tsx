// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ShareSheetSectionContext } from '@happier-dev/plugin-ui/components';
import type { StoredContentPublicShareV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    const dimensions = () => ({ ...windowSize, scale: 1, fontScale: 1 });
    const { Dimensions } = native as Pick<typeof import('react-native'), 'Dimensions'>;
    return { ...native, Dimensions: { get: dimensions,
        addEventListener: Dimensions.addEventListener.bind(Dimensions) }, useWindowDimensions: dimensions };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Skia is a native drawing boundary; its web hosts keep the stage's canvases real DOM elements.
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-keyboard-controller', async () => ({
    KeyboardAvoidingView: (await import('react-native-web')).View,
}));
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-safe-area-context')),
    useSafeAreaInsets: () => (windowSize.width < 600 ? { top: 47, bottom: 34, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 }),
}));
installWebLayoutBridge();

const { ModalProvider } = await import('@/modal/ModalProvider');
const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
const { SHARE_SHEET_HOST } = await import('@/components/sharing/shareSheetHost');
const { presentShareSheet } = await import('@/components/sharing/presentShareSheet');
const { createDocumentShareAdapter } = await import('@/components/sharing/documents/documentShareAdapter');
const { DocumentPublicLinkSection } = await import('./documents/DocumentPublicLinkSection');
const { useDocumentPublicLinkController } = await import('./documents/useDocumentPublicLinkController');
const { t } = await import('@/text');

const noop = () => {};
/** The link the Home answers with; null while none is made. */
let publishedLink: StoredContentPublicShareV1 | null = null;
function DesignShare({ onClose }: { onClose: () => void }) {
    // Links are read and written on the Home, outside this test: the pane shows a link that isn't made yet.
    const link = { ...useDocumentPublicLinkController({ artifactId: 'poster', kind: 'design_preview.v1', enabled: false, canManage: true,
        scope: { serverId: 'home', accountId: 'owner' } }), publication: publishedLink, loaded: true, loading: false, canChoosePhotoDelivery: true };
    const adapter = { ...createDocumentShareAdapter({ artifactId: 'poster', kind: 'design_preview.v1', grants: [], loading: false,
        readOnly: false, retryContent: noop }), composition: 'people' as const,
        publishToStore: { label: t('capabilities.store.community.publish.destinationFile'),
            description: t('capabilities.store.community.publish.destinationFileHint'), onOpen: noop },
        publicLink: { placement: 'tab' as const, stateLabel: t('common.off'), tabDetail: t('common.off'),
            renderContent: (context: ShareSheetSectionContext) => <DocumentPublicLinkSection link={link} idPrefix={context.idPrefix} publishCommit={context.publishCommit} kind="design_preview.v1" /> } };
    return <ShareSheet host={SHARE_SHEET_HOST} adapter={adapter} presentation="full" onRequestClose={onClose} testID="document-share-editor"
        model={{ revision: 0, editable: true, stale: false, owner: null, grants: [], directory: { query: '', sections: [] } }}
        actions={{ setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop, setAccessLevel: noop,
            requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop }} />;
}

/** The Link tab opens on its action: Create stands in the footer with Cancel, under the Store row, and nothing covers it. */
it.each([{ width: 390, height: 844 }, { width: 1440, height: 900 }])('shows Create link the first time the Link tab opens at $width', async viewport => {
    Object.assign(windowSize, viewport);
    const options = { viewport, settle: (replay: () => Promise<void>) => act(replay) };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider>{null}</ModalProvider>));
        await act(async () => { presentShareSheet({ component: DesignShare, props: {}, title: 'Share Poster', subtitle: 'Design', testID: 'share-modal' }); });
        const people = await measureWebLayout(document.body, options);
        expect(people.rects.get('document-share-publish-to-store'), 'the People tab keeps the row').toHaveLength(1);
        expect(people.rect('document-share-publish-to-store').bottom).toBeLessThanOrEqual(people.rect('document-share-done').top);
        await act(async () => document.querySelector<HTMLElement>('[data-testid="document-share-public-link"]')!.click());
        const layout = await measureWebLayout(document.body, options);
        const create = layout.rect('session-public-link-options-create');
        const row = layout.rect('document-share-publish-to-store');
        const cancel = layout.rect('document-share-done');
        expect(create.height).toBeGreaterThan(0);
        expect(create.receivesPointer).toBe(true);
        expect(layout.rects.get('session-public-link-options-create'), 'Create is there once').toHaveLength(1);
        expect(layout.rect('document-share-pane:link').bottom, 'the options end above the row').toBeLessThanOrEqual(row.top);
        expect(row.bottom, 'which ends above the footer').toBeLessThanOrEqual(create.top);
        expect(cancel.right, 'with Cancel beside Create').toBeLessThanOrEqual(create.left);
        expect(create.left - cancel.right, 'and no wider gap between them').toBeLessThanOrEqual(12);
        expect(create.right, 'inside the window').toBeLessThanOrEqual(viewport.width);
        expect(layout.rects.get('document-share-publish-to-store'), 'the row is there once').toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** A link that is on says how often it was opened beside Done; a phone keeps the footer for Done alone. */
it.each([{ width: 390, height: 844, inFooter: false }, { width: 1440, height: 900, inFooter: true }])('says the uses of a live link beside Done at $width: $inFooter', async ({ inFooter, ...viewport }) => {
    Object.assign(windowSize, viewport);
    publishedLink = { id: 'poster-link', subject: { kind: 'artifact', id: 'poster' }, expiresAt: null, maxUses: 50, useCount: 3,
        isConsentRequired: false, networkOff: false, commentMode: 'open', commentVisibility: 'everyone', createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider>{null}</ModalProvider>));
        await act(async () => { presentShareSheet({ component: DesignShare, props: {}, title: 'Share Poster', subtitle: 'Design', testID: 'share-modal' }); });
        await act(async () => document.querySelector<HTMLElement>('[data-testid="document-share-public-link"]')!.click());
        const footer = document.querySelector('[data-testid="document-share-editor:footer"]')!;
        expect(footer.textContent?.includes(t('shareSheet.publicLink.usesOfMax', { used: 3, max: 50 }))).toBe(inFooter);
        expect(footer.querySelector('[data-testid="document-share-done"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="document-share-public-link-guest-comments"]')?.textContent)
            .toBe(t('shareSheet.publicLink.comments.everyoneDescription'));
        expect(document.querySelector('[data-testid="session-public-link-options-create"]')).toBeNull();
    } finally {
        publishedLink = null;
        await act(async () => root.unmount());
        host.remove();
    }
});

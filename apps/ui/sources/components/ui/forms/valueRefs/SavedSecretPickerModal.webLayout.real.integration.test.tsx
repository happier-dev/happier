// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
installWebLayoutBridge();
await vi.hoisted(async () => {
    const { installValueRefsCommonModuleMocks } = await import('./valueRefsTestHelpers');
    installValueRefsCommonModuleMocks({
        reactNative: () => vi.importActual('react-native-web'),
        storage: original => original(),
    });
});

const { SavedSecretPickerModal } = await import('./SavedSecretPickerModal');
const { Modal } = await import('@/modal');

it('fits and reaches the personal replacement by keyboard at 390 px while leaving shared rotation with its owner', async () => {
    const restoreLocks = installBrowserStorageLockBoundary();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
    const prompt = vi.mocked(Modal.prompt).mockResolvedValue(null);
    try {
        home = await createSecretSettingsTestHarness({ serverUrl: 'https://saved-secret-layout.test' });
        await home.addOwnerResource('plain', 'personal-layout');
        await home.addOwnerResource('plain', 'shared-layout');
        const [personal, shared] = home.resources;
        if (!personal || !shared || !('resourceId' in personal) || !('resourceId' in shared)) {
            throw new Error('Expected both Owner resources with material');
        }
        home.resources[0] = { ...personal, entry: { ...personal.entry, audience: { accounts: [], teams: [], groups: [] } } };
        home.resources[1] = { ...shared, entry: { ...shared.entry, audience: {
            accounts: [], teams: [{ kind: 'team', teamId: 'team-layout', name: 'Team' }], groups: [],
        } } };
        const scope = home.scope;
        await refreshSavedSecretCatalog(scope, { includeMaterial: false });
        const onSelect = vi.fn();
        const onClose = vi.fn();
        const renderSelection = (ref: string) => React.act(async () => root.render(
            <SavedSecretPickerModal scope={scope} onClose={onClose}
                referenceSelection={{ selected: { ref, resourceRevision: 3 }, onSelect }} />,
        ));
        const replaceId = 'saved-secret-picker:replace';
        const replaceButton = () => host.querySelector<HTMLElement>(`[data-testid="${replaceId}"]`);
        await renderSelection(personal.entry.ref);
        await vi.waitFor(() => expect(replaceButton()).not.toBeNull());
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 }, tabPresses: 8 });
        expect(layout.tabStops).toContain(replaceId);
        const box = layout.rect(replaceId);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(390);
        expect(box.receivesPointer).toBe(true);
        await React.act(async () => {
            const button = replaceButton()!;
            button.focus();
            const down = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
            button.dispatchEvent(down);
            button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
            // The browser clicks a focused native button on Enter; jsdom does not.
            if (button.tagName === 'BUTTON' && !down.defaultPrevented) button.click();
        });
        expect(prompt).toHaveBeenCalledWith(
            'secrets.prompts.replaceValueTitle', 'secrets.prompts.replaceValueDescription',
            expect.objectContaining({ inputType: 'secure-text' }),
        );
        expect(onSelect).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();

        await renderSelection(shared.entry.ref);
        const sharedRow = host.querySelector(`[data-testid="saved-secret-picker:saved:${shared.entry.ref}"]`);
        expect(sharedRow?.getAttribute('aria-checked')).toBe('true');
        expect(replaceButton()).toBeNull();
        expect(home.updates).toEqual([]);
    } finally {
        await React.act(async () => root.unmount());
        resetSavedSecretCatalogEngineForTests();
        resetSavedSecretCatalogSnapshotsForTests();
        await home?.dispose();
        prompt.mockReset();
        host.remove();
        restoreLocks();
    }
}, 300_000);

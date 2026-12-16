// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
// Window size, native styling and CJS adapters are the boundary; the dialog, the screen's popover host,
// the menu and its placement stay real, and Chromium decides which surface a pointer reaches.
vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createUseLocalSettingMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({ useLocalSetting: createUseLocalSettingMock() });
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

installWebLayoutBridge();

const { View } = await import('react-native');
const { BaseModal } = await import('@/modal/components/BaseModal');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { PopoverScope } = await import('./PopoverScope');

function DialogPane() {
    const boundary = React.useRef<React.ComponentRef<typeof View>>(null);
    const [open, setOpen] = React.useState(false);
    // A screen in a dialog (Review start's details pane in its modal card): its own popover scope, a select,
    // and the section under the select that the open menu hangs over.
    return <View ref={boundary} style={{ width: 800, height: 600 }}>
        <PopoverScope boundaryRef={boundary}>
            <DropdownMenu open={open} onOpenChange={setOpen} selectedId="codex" onSelect={() => undefined}
                itemTrigger={{ title: 'Agent', itemProps: { testID: 'agent-select' } }}
                items={[{ id: 'codex', title: 'Codex', testID: 'agent-option:codex' }, { id: 'claude', title: 'Claude', testID: 'agent-option:claude' }]} />
            <View testID="section-under-menu" style={{ height: 300 }} />
        </PopoverScope>
    </View>;
}

it('lets a menu opened from a screen inside a dialog take the pointer over that dialog (Review start Agent menu)', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const theme = document.createElement('style');
    theme.textContent = readFileSync(resolve(process.cwd(), 'sources/theme.css'), 'utf8');
    document.head.append(theme);
    try {
        await act(async () => root.render(<BaseModal visible showBackdrop closeOnBackdrop={false}><DialogPane /></BaseModal>));
        // Lay the dialog out first so the menu measures a placed trigger, as on screen.
        await measureWebLayout(document.body, { viewport, settle: replay => act(replay) });
        await act(async () => {
            document.querySelector<HTMLElement>('[data-testid="agent-select"]')!.click();
            await new Promise(done => setTimeout(done, 300));
        });
        const layout = await measureWebLayout(document.body, { viewport, settle: replay => act(async () => {
            await replay();
            await new Promise(done => setTimeout(done, 100));
        }) });
        const section = layout.rect('section-under-menu');
        for (const testId of ['agent-option:codex', 'agent-option:claude']) {
            const row = layout.rect(testId);
            // The rows hang over the section below the select, so the pointer must reach the menu, not the dialog.
            expect(row.bottom, testId).toBeGreaterThan(section.top);
            expect(row.receivesPointer, testId).toBe(true);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        theme.remove();
    }
});

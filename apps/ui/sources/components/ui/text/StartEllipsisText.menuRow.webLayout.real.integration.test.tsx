// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The in-app text size is device-local storage, outside the row.
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1 }));

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

it('shortens a long path to the menu row it stands in', { timeout: 300_000 }, async () => {
    const { SelectableRow } = await import('@/components/ui/lists/SelectableRow');
    const { StartEllipsisText } = await import('./StartEllipsisText');
    const path = '~/worktrees/a-very-long-folder-name/with-another-long-folder-name/and-one-more/feature-north';
    host = document.createElement('div');
    document.body.appendChild(host);
    installWebLayoutBridge();
    root = createRoot(host);
    await act(async () => {
        root!.render(
            <View testID="menu" style={{ width: 320 }}>
                <SelectableRow
                    presentation="menu"
                    title="feature-north"
                    left={<View style={{ width: 16, height: 16 }} />}
                    subtitle={<StartEllipsisText testID="path">{path}</StartEllipsisText>}
                    onPress={() => {}}
                />
            </View>,
        );
    });
    const layout = await measureWebLayout(host, { viewport: { width: 900, height: 300 } });
    const menu = layout.rect('menu');
    const line = layout.rect('path');
    expect(line.right).toBeLessThanOrEqual(menu.right);
    expect(line.right - line.left).toBeGreaterThan(200);
    expect(line.bottom - line.top).toBeLessThan(24);
});

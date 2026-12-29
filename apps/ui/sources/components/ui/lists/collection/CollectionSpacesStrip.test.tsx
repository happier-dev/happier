import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

import { CollectionSpacesStrip } from './CollectionSpacesStrip';

describe('CollectionSpacesStrip', () => {
    it('omits switching controls when only the default view exists', async () => {
        const screen = await renderScreen(<CollectionSpacesStrip testIDPrefix="single-space" accessibilityLabel="Spaces"
            items={[{ id: 'all', name: 'All workflows', icon: { kind: 'icon', name: 'list' } }]}
            selectedId="all" onSelect={() => {}} />);
        expect(screen.findHostByTestId('single-space')).toBeNull();
    });

    // Row 83 (VISUAL-CHECK 12-18 13:53): two Spaces wearing one glyph looked identical, including Spaces saved
    // before a new Space was given an unworn glyph. The strip names its tabs until every glyph is its own.
    it('names each Space beside its glyph while two Spaces wear the same one', async () => {
        const project = { kind: 'project', project: { serverId: 's1', projectKey: 'happier' } } as const;
        const words = async (items: React.ComponentProps<typeof CollectionSpacesStrip>['items']) => {
            const screen = await renderScreen(
                <CollectionSpacesStrip testIDPrefix="spaces" accessibilityLabel="Spaces" items={items} selectedId="mine" onSelect={() => {}} />,
            );
            return screen.getTextContent();
        };
        const alike = await words([
            { id: 'mine', name: 'My work', icon: { kind: 'icon', name: 'list' } },
            { id: 'release', name: 'Release', icon: { kind: 'icon', name: 'list' } },
            { id: 'mentions', name: 'Mentions', icon: { kind: 'icon', name: 'pin' } },
        ]);
        expect([alike.includes('My work'), alike.includes('Release'), alike.includes('Mentions')]).toEqual([true, true, true]);
        const sameProject = await words([
            { id: 'mine', name: 'My work', icon: project },
            { id: 'release', name: 'Release', icon: project },
        ]);
        expect(sameProject.includes('Release')).toBe(true);
        const distinct = await words([
            { id: 'mine', name: 'My work', icon: { kind: 'icon', name: 'list' } },
            { id: 'release', name: 'Release', icon: { kind: 'icon', name: 'pin' } },
            { id: 'project', name: 'Happier', icon: project },
        ]);
        expect([distinct.includes('My work'), distinct.includes('Release'), distinct.includes('Happier')]).toEqual([false, false, false]);
    });

    it('shows distinct labels for two Project spaces drawing the same folder fallback', async () => {
        const { settings } = storage.getState();
        storage.setState({ settings: { ...settings, workspaceFaviconsEnabled: false } });
        const screen = await renderScreen(<CollectionSpacesStrip testIDPrefix="spaces" accessibilityLabel="Spaces"
            items={[
                { id: 'release', name: 'Release project', icon: { kind: 'project', project: { serverId: 's1', projectKey: 'release' } } },
                { id: 'triage', name: 'Triage project', icon: { kind: 'project', project: { serverId: 's1', projectKey: 'triage' } } },
            ]} selectedId="release" onSelect={() => {}} />);
        try {
            expect(screen.getTextContent()).toContain('Release project');
            expect(screen.getTextContent()).toContain('Triage project');
        } finally {
            await screen.unmount();
            storage.setState({ settings });
        }
    });

    // P6 §7.1: a strip tab's context menu / long-press exposes Edit; selecting stays the press.
    it('opens Edit for the long-pressed space without selecting it', async () => {
        const onSelect = vi.fn();
        const onEditSpace = vi.fn();
        const screen = await renderScreen(
            <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <CollectionSpacesStrip
                    testIDPrefix="spaces"
                    accessibilityLabel="Spaces"
                    items={[
                        { id: 'a', name: 'Mine', icon: { kind: 'icon', name: 'list' } },
                        { id: 'b', name: 'Release', icon: { kind: 'icon', name: 'list' } },
                    ]}
                    selectedId="a"
                    onSelect={onSelect}
                    onEditSpace={onEditSpace}
                />
            </HappierUiPlatformProvider>,
        );
        expect(screen.findByTestId('spaces-menu-edit')).toBeNull();
        await act(async () => { screen.findHostByTestId('spaces:b')!.props.onLongPress(); });
        await screen.pressByTestIdAsync('spaces-menu-edit');
        // The menu runs its choice a frame after it closes.
        await vi.waitFor(() => expect(onEditSpace).toHaveBeenCalledWith('b'));
        expect(onSelect).not.toHaveBeenCalled();
        expect(screen.findByTestId('spaces-menu-edit')).toBeNull();
    });
});

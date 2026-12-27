import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SESSION_ACTION_EDIT_TAGS_ID } from '@/components/sessions/actions/sessionActionIds';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;


vi.mock('react-native-gesture-handler', () => ({
    Swipeable: (props: any) => React.createElement('Swipeable', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: 'Avatar',
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));


vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (fn: any) => [false, fn],
}));

const promptSpy = vi.fn(async () => 'new-tag');

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'ios',
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                prompt: promptSpy,
                alert: vi.fn(),
            },
        }).module;
    },
    storage: async (importOriginal) => importOriginal(),
});

vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');

// Configure the native boundary before runtime-bearing render/row consumers
// can cache the common helper's default web platform.
const { createSessionFixture, invokeTestInstanceHandler, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createModelBackedSessionItemTestComponent } = await import('./sessionItemRowViewModelTestFixture');

// Loaded once at collection: the module graph is heavy and must not count against a test's own timeout.
const { SessionItem: SessionItemModule } = await import('./SessionItem');

async function importSessionItem() {
    const SessionItem = SessionItemModule;
    return createModelBackedSessionItemTestComponent(SessionItem);
}

describe('SessionItem tags (new tag)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('removes and creates tags without overwriting an assignment made after the row loaded', async () => {
        promptSpy.mockClear();
        const assigned = new Set(['urgent', 'from-other-device']);
        const onSetTags = (labels: readonly string[], mode: 'add' | 'remove' | 'set' = 'set') => {
            if (mode === 'set') assigned.clear();
            for (const label of labels) {
                if (mode === 'remove') assigned.delete(label);
                else assigned.add(label);
            }
        };

        const SessionItem = await importSessionItem();

        const session = createSessionFixture({
            id: 'sess_1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        });

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_a"
                serverName="Server A"
                showServerBadge={true}
                selected={false}
                compact={false}
                tagsEnabled={true}
                tags={['urgent']}
                allKnownTags={['urgent', 'from-other-device']}
                onSetTags={onSetTags}
            />,
        );

        const stableItemLocator = screen.findAll((node: any) => {
            return node.type === 'Pressable' && node.props?.testID === 'session-list-item-sess_1';
        });
        expect(stableItemLocator).toHaveLength(1);

        await act(async () => {
            invokeTestInstanceHandler(stableItemLocator[0], 'onLongPress');
        });

        const dropdowns = screen.findAllByType('DropdownMenu');
        const contextMenu = dropdowns.find((d: any) => d.props.search !== true);
        expect(contextMenu).toBeTruthy();
        if (!contextMenu) {
            throw new Error('Context menu not found');
        }

        await act(async () => {
            invokeTestInstanceHandler(contextMenu, 'onSelect', SESSION_ACTION_EDIT_TAGS_ID);
        });

        const dropdown = screen.findAllByType('DropdownMenu').find((d: any) => d.props.search === true);
        expect(dropdown).toBeTruthy();
        if (!dropdown) {
            throw new Error('Tag dropdown not found');
        }
        expect(dropdown.props.emptyLabel).toBe(null);
        expect(dropdown.props.showCategoryTitles).toBe(false);
        expect(typeof dropdown.props.createItemDisplay).toBe('function');

        const createDisplay = dropdown.props.createItemDisplay('ddd');
        expect(createDisplay.leftGap).toBe(8);
        expect(createDisplay.titleStyle).toMatchObject({ fontSize: 14 });
        expect(createDisplay.rowContainerStyle).toMatchObject({ paddingVertical: 6 });

        await act(async () => {
            invokeTestInstanceHandler(dropdown, 'onSelect', 'urgent');
        });

        await act(async () => {
            invokeTestInstanceHandler(dropdown, 'onCreateItem', 'new-tag');
        });

        expect(promptSpy).not.toHaveBeenCalled();
        await act(async () => {});

        expect([...assigned].sort()).toEqual(['from-other-device', 'new-tag']);
    });
});

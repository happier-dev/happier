import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { AgentInputActionMenuPopoverContent } from './AgentInputActionMenuPopoverContent';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

describe('composer + menu', () => {
    // The real translations stay in place: the menu once drew this heading's key.
    it('titles the listing group in words', async () => {
        const screen = await renderScreen(<AgentInputActionMenuPopoverContent onCustomizeComposer={() => {}} actionMenuActions={[
            { id: 'attach', section: 'add', label: 'Attach', onPress: () => {} },
            { id: 'tags', section: 'listing', label: 'Tags', onPress: () => {} },
        ]} />);
        const text = screen.getTextContent();
        expect(text).toContain('Where it\u2019s listed');
        expect(text).not.toMatch(/navigationPlacement|agentInput\./);
        await screen.unmount();
    });

    it('announces its rows as one named group', async () => {
        const screen = await renderScreen(<AgentInputActionMenuPopoverContent actionMenuActions={[
            { id: 'attach', section: 'add', label: 'Attach', onPress: () => {} },
        ]} />);
        expect(screen.findHostByTestId('agent-input-action-menu-overlay')!.props)
            .toMatchObject({ role: 'group', accessibilityLabel: expect.stringMatching(/\S/) });
        await screen.unmount();
    });
});

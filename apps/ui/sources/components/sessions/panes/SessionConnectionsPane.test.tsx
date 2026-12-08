import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import {
    PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const { SessionConnectionAccountsContent } = await import('./SessionConnectionAccounts');
const { SessionConnectionsHeader, SessionConnectionsPaneContent } = await import('./SessionConnectionsPane');

afterEach(standardCleanup);

function PublishedSummary() {
    const content = usePublishedPaneHeaderContent('connections');
    return <Text>{content?.line?.segments.map(segment => typeof segment === 'string' ? segment : segment.text).join(' · ')}</Text>;
}

it('keeps the live conversation and sign-in actions in the same pane as its account rows and summary', async () => {
    const openLink = vi.fn();
    const reconnect = vi.fn();
    const openProvider = vi.fn();
    const screen = await renderScreen(<PaneHeaderSlotProvider>
        <PaneHeaderSlotScope slotKey="connections">
            <PublishedSummary />
            <SessionConnectionsHeader conversations={[{ text: '1 needs you', attention: true }, '2 conversations']} mcpCount={null} />
            <SessionConnectionsPaneContent
                linkAction={<TextLinkButton testID="link-conversation" label="Link" onPress={openLink} />}
                conversations={<Item title="#releases" subtitle="Slack" mode="info" />}
                mcp={null}
                accounts={<SessionConnectionAccountsContent accounts={[
                    { key: 'github', title: 'GitHub', onSignIn: reconnect },
                    { key: 'provider', title: 'Claude', onOpen: openProvider },
                ]} />} />
        </PaneHeaderSlotScope>
    </PaneHeaderSlotProvider>);
    const labels = screen.getTextContent();
    expect(labels).toContain('1 needs you · 2 conversations');
    expect(labels).toContain('#releases');
    expect(labels).toContain('GitHub');
    await screen.pressByTestIdAsync('link-conversation');
    await screen.pressByTestIdAsync('session-connections.sign-in:github');
    await screen.pressByTestIdAsync('session-connections.account:provider');
    expect(openLink).toHaveBeenCalledOnce();
    expect(reconnect).toHaveBeenCalledOnce();
    expect(openProvider).toHaveBeenCalledOnce();
});

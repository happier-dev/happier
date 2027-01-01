import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { renderWithSessionTranscriptSource as renderScreen, standardCleanup } from '@/dev/testkit';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'ios' },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => key,
        });
    },
    storage: async (importOriginal) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createPartialStorageModuleMock(importOriginal, {
            useSetting: () => null,
            useSession: () => null,
        });
    },
});

vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: (props: any) => React.createElement('MarkdownView', props),
}));

vi.mock('@/components/tools/shell/views/ToolView', () => ({
  ToolView: (props: any) => React.createElement('ToolView', props),
}));

vi.mock('@/components/tools/shell/views/ToolTimelineRow', () => ({
  ToolTimelineRow: (props: any) => React.createElement('ToolTimelineRow', props),
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextInput: (props: any) => React.createElement('TextInput', props, props.children),
}));

vi.mock('@/components/sessions/linkedFiles/extractWorkspaceFileMentions', () => ({
  extractWorkspaceFileMentions: () => [],
}));

vi.mock('@/components/sessions/transcript/references/StructuredReferencesRow', () => ({
  StructuredReferencesRow: () => null,
}));

vi.mock('@/utils/sessions/discardedCommittedMessages', () => ({
  isCommittedMessageDiscarded: () => true,
}));

vi.mock('expo-clipboard', () => ({
  setStringAsync: vi.fn(),
}));

vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
  Octicons: 'Octicons',
}));

vi.mock('@/sync/sync', () => ({
  sync: { submitMessage: vi.fn(), sendMessage: vi.fn() },
}));

await import('./MessageView');

describe('MessageView (discarded label)', () => {
  afterEach(() => {
    standardCleanup();
  });

  it('renders the discarded label as selectable', async () => {
    const { MessageView } = await import('./MessageView');

    const message: any = {
      kind: 'user-text',
      localId: 'local-1',
      id: 'm1',
      text: 'hello',
    };

    const screen = await renderScreen(<MessageView message={message} metadata={{} as any} sessionId="s1" />);

    const discarded = screen.findAll(
      (n: any) => n.type === 'Text' && n.props?.children === 'message.discarded',
    )[0]!;
    expect(discarded.props.selectable).toBe(true);
  });

  it('says under the message which choices its accepted start could not read', async () => {
    const { MessageView } = await import('./MessageView');
    const read = async (workStartPreferencesV1: unknown) => {
      // Reopened as the transcript stores it, so the reader only sees what the stored message keeps.
      const stored = normalizeRawMessage('m1', 'local-1', 1, { role: 'user', content: { type: 'text', text: 'Build the shop' },
        meta: { sentFrom: 'web', source: 'ui', workStartPreferencesV1 } });
      const message: any = { kind: 'user-text', localId: 'local-1', id: 'm1', text: 'Build the shop', meta: stored?.meta };
      const screen = await renderScreen(<MessageView message={message} metadata={{} as any} sessionId="s1" />);
      return screen.findAll((node: any) => node.type === 'Text' && String(node.props?.children).includes('leveledSettings.unread.usedInstead'))
        .map((node: any) => String(node.props.children));
    };
    const notice = { id: 'coordinationBigWork', status: 'repair_required', source: 'project' };
    expect(await read({ v: 1, saveAsTasks: 'always', saveAsTasksSource: 'member' })).toEqual([]);
    expect(await read({ v: 1, notices: [notice] })).toHaveLength(1);
    const both = await read({ v: 1, notices: [notice, { ...notice, id: 'coordinationSaveAsTasks', source: 'team' }] });
    expect(both).toHaveLength(1);
    expect(both[0]?.split('leveledSettings.unread.usedInstead')).toHaveLength(3);
  });
});

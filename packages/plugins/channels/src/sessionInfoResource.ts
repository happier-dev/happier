import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { definePluginDeclarativeDocumentV1 } from '@happier-dev/plugin-sdk/ui';

import {
  readChannelsSessionConversationsFacts,
  SESSION_CONVERSATIONS_RESOURCE_RUNTIME,
} from './sessionConversationsResource.js';

export const CHANNELS_SESSION_INFO_RESOURCE_ID = 'session-info-v1';
export const CHANNELS_SESSION_INFO_RESOURCE_MAX_BYTES = 64 * 1024;

export const SESSION_INFO_RESOURCE_RUNTIME: PluginDynamicResourceRuntime = {
  async read(options) {
    const { conversationCount, attentionCount } = await readChannelsSessionConversationsFacts(options);
    return JSON.stringify(definePluginDeclarativeDocumentV1({
      version: 1,
      root: {
        kind: 'group',
        title: { key: 'plugins.channels.session.title', fallback: 'External conversations' },
        description: { key: 'plugins.channels.session.emptyDescription', fallback: 'Conversations bound to this Session will appear here.' },
        children: [
          { kind: 'status', label: { key: 'plugins.channels.session.title', fallback: 'External conversations' }, value: String(conversationCount) },
          { kind: 'status', label: { key: 'plugins.channels.session.composerChipAttention', fallback: 'External delivery needs attention' }, value: String(attentionCount) },
        ],
      },
    }));
  },
  observe(invalidate, options) {
    return SESSION_CONVERSATIONS_RESOURCE_RUNTIME.observe?.(invalidate, options);
  },
};

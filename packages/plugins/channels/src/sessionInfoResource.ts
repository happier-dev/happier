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
      // Like the Composer's chips: nothing to say, nothing shown.
      root: conversationCount === 0 && attentionCount === 0 ? { kind: 'stack', children: [] } : {
        kind: 'metadata',
        entries: [
          { label: { key: 'plugins.channels.session.title', fallback: 'External conversations' }, value: String(conversationCount) },
          ...(attentionCount === 0 ? [] : [
            { label: { key: 'plugins.channels.session.composerChipAttention', fallback: 'External delivery needs attention' }, value: String(attentionCount) },
          ]),
        ],
      },
    }));
  },
  observe(invalidate, options) {
    return SESSION_CONVERSATIONS_RESOURCE_RUNTIME.observe?.(invalidate, options);
  },
};

import { defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const words = defineProtocolString({ minLength: 1, pattern: '\\S' });

/** Provider-authored words: plain text, or the plugin text form whose key names the provider plugin's own translation. */
export const ConversationProviderTextV1ProtocolSchema = defineProtocolUnion([
    words,
    defineProtocolObject({ key: words, fallback: words }, { policy: 'closed' }),
]);

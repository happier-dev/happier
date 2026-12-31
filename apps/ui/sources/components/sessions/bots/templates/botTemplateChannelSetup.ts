import { ConversationBindingManagementRowV1Schema, ConversationExternalConversationV1Schema } from '@happier-dev/channels-protocol/v1';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';

/** Use the Channels owner's committed Session Resource, with an exact binding join. */
export function readBoundChannelProviders(content: PluginUiResourceSnapshot['value'], sessionId: string): readonly string[] | null {
    if (content?.contentType !== 'application/json') return null;
    try {
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content.bytes));
        if (!value || typeof value !== 'object' || !('bindings' in value)
            || !Array.isArray(value.bindings) || !('externalConversations' in value) || !Array.isArray(value.externalConversations)) return null;
        const liveBindings = new Set<string>();
        for (const entry of value.bindings) {
            const binding = ConversationBindingManagementRowV1Schema.safeParse(entry);
            if (binding.success && binding.data.enabled && binding.data.deletionState === 'none'
                && binding.data.target.kind === 'session' && binding.data.target.sessionId === sessionId) {
                liveBindings.add(binding.data.bindingId);
            }
        }
        const providers = new Set<string>();
        for (const entry of value.externalConversations) {
            const conversation = ConversationExternalConversationV1Schema.safeParse(entry);
            if (conversation.success && liveBindings.has(conversation.data.bindingId)) providers.add(conversation.data.providerPluginId);
        }
        return [...providers].sort();
    } catch {
        return null;
    }
}

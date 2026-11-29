import { expect, it } from 'vitest';
import { readBoundChannelProviders } from './botTemplateChannelSetup';

it('uses connected Session channels and excludes disabled, deleting and orphaned bindings', () => {
    const row = (bindingId: string, options?: { enabled?: boolean; deletionState?: 'none' | 'finalizingDelete' }) => ({
        bindingId, connectionId: 'connection', revision: 1, enabled: options?.enabled ?? true,
        deletionState: options?.deletionState ?? 'none', endpoint: { audience: 'shared' },
        target: { kind: 'session', summary: 'Garden', sessionId: 'garden' }, inputMode: 'allAllowedMessages',
        deliveryMode: 'repliesOnly', approval: { kind: 'off' },
    });
    const external = (bindingId: string, providerPluginId: string) => ({ bindingId, providerPluginId, conversationDisplayName: bindingId });
    const value = { contentType: 'application/json', digest: 'sha256:channel-bindings', bytes: new TextEncoder().encode(JSON.stringify({
        bindings: [row('ready'), row('off', { enabled: false }), row('deleting', { deletionState: 'finalizingDelete' }),
            { ...row('other-session'), target: { kind: 'session', summary: 'Orchard', sessionId: 'orchard' } }],
        externalConversations: [external('ready', 'happier.channel.slack'), external('off', 'happier.channel.discord'),
            external('deleting', 'happier.channel.telegram'), external('missing', 'acme.channel.provider'),
            external('other-session', 'happier.channel.other')],
    })) };
    expect(readBoundChannelProviders(value, 'garden')).toEqual(['happier.channel.slack']);
});

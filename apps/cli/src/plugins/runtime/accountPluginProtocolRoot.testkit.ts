import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { encodeBase64 } from '@happier-dev/protocol';

export const protocolRootActionLocalId = 'encode';
const plugin = definePlugin({
    id: 'acme.account-protocol-root',
    version: '1.0.0',
    actions: {
        [protocolRootActionLocalId]: {
            title: 'Encode input',
            surfaces: ['cli'],
            placementBindings: [],
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
            inputSchema: defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' }),
            dangerLevel: 'safe',
            readOnly: true,
            run: async ({ key }) => ({ encoded: encodeBase64(new TextEncoder().encode(key), 'base64') }),
        },
    },
});

export const manifest = plugin.manifest;
export const activateAccount = plugin.activateAccount;

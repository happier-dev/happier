import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { GSC_SERVICE, SEO_PLUGIN_ID } from './seoActionIds.js';

export { GSC_SERVICE };
export const gscAccountRef = defineProtocolObject({
    service: defineProtocolObject({ pluginId: defineProtocolLiteral(SEO_PLUGIN_ID), localId: defineProtocolLiteral(GSC_SERVICE) }, { policy: 'closed' }),
    accountId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export const GSC_PURPOSE = 'gsc.read';
export const GSC_API_ORIGIN = 'https://www.googleapis.com';
export const GSC_INSPECT_ORIGIN = 'https://searchconsole.googleapis.com';
export const GSC_TOKEN_ORIGIN = 'https://oauth2.googleapis.com';

import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });

export const seoFinding = defineProtocolObject({
    code: text, kind: defineProtocolUnion([defineProtocolLiteral('fix'), defineProtocolLiteral('review')]),
    severity: defineProtocolUnion([defineProtocolLiteral('Critical'), defineProtocolLiteral('Warning'), defineProtocolLiteral('Info')]),
    message: text, urls: defineProtocolArray(text),
}, { policy: 'closed' });
export type Finding = ReturnType<typeof seoFinding.parse>;
export const seoChecksProtocol = defineContributionProtocol({
    id: 'happier.seo/checks', version: 1,
    operations: { audit: {
        required: true,
        input: { kind: 'protocolDefined', schema: defineProtocolObject({ siteId: text, baseUrl: text, crawlId: text }, { policy: 'closed' }) },
        resultSchema: defineProtocolObject({ findings: defineProtocolArray(seoFinding) }, { policy: 'closed' }),
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    } },
});

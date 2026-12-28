import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import {
    defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber,
    defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';

const closed = { policy: 'closed' } as const;
const text = defineProtocolString();
const flag = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const nullableNumber = defineProtocolUnion([defineProtocolNumber({ minimum: 0 }), defineProtocolLiteral(null)]);
const lengthUnit = defineProtocolUnion([defineProtocolLiteral('chars'), defineProtocolLiteral('graphemes'), defineProtocolLiteral('weighted')]);
export const providerDescriptor = defineProtocolObject({
    id: defineProtocolString({ minLength: 1 }), displayName: text, cloudEligible: flag,
    supportsThreads: flag, supportsVideo: flag, supportsReplies: flag, supportsMetrics: flag,
    maxLength: defineProtocolNumber({ integer: true, minimum: 1 }), lengthUnit,
}, closed);
export type ProviderDescriptor = ReturnType<typeof providerDescriptor.parse>;

const constraints = defineProtocolObject({
    maxLength: defineProtocolNumber({ integer: true, minimum: 1 }), lengthUnit, threadSupported: flag,
    replyReadSupported: flag, replyWriteSupported: flag.optional(), maxImages: defineProtocolNumber({ integer: true, minimum: 0 }),
    maxImageSizeBytes: nullableNumber, maxVideoSizeBytes: nullableNumber, mixedMediaSupported: flag.optional(),
}, closed);
const accountProfile = { handle: text, displayName: text, profileUrl: text, constraints };
const accountInfo = defineProtocolObject({ id: text, ...accountProfile }, closed);
export const postingAccountProfile = defineProtocolObject({ provider: text, ...accountProfile, constraints: constraints.optional() }, closed);
export const postingAccountProfiles = defineProtocolObject({ accounts: defineProtocolArray(defineProtocolObject({
    account: QualifiedConnectedAccountRefSchema, info: postingAccountProfile,
}, closed)) }, closed);
const post = defineProtocolObject({ id: text, url: text, cid: text.optional() }, closed);
const container = defineProtocolObject({ id: text, createdAt: defineProtocolNumber(), expiresAt: defineProtocolNumber().optional(), finalizing: flag.optional() }, closed);
const resultVariants = [
    defineProtocolObject({ status: defineProtocolLiteral('completed'), post }, closed),
    defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, closed),
    defineProtocolObject({ status: defineProtocolLiteral('failed'), cause: defineProtocolObject({
        code: text, details: defineProtocolJsonValue().optional(),
    }, closed) }, closed),
] as const;
const result = defineProtocolUnion(resultVariants);
const created = defineProtocolUnion([
    resultVariants[0],
    // A retained container describes an unfinalized attempt. Bare unknown results are terminal.
    defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown'), container: container.optional() }, closed),
    resultVariants[2],
] as const);
const article = defineProtocolObject({ title: text, canonicalUrl: text.optional(), tags: defineProtocolArray(text).optional() }, closed);
const part = defineProtocolObject({
    text, article: article.optional(),
    media: defineProtocolArray(defineProtocolObject({
        artifactId: text, revision: defineProtocolObject({
            bodyVersion: defineProtocolNumber(), headerVersion: defineProtocolNumber().optional(),
        }, closed), altText: text.optional(),
    }, closed)).optional(),
}, closed);
const account = QualifiedConnectedAccountRefSchema;
const surfaces = ['plugin'] as const;
const read = { surfaces, dangerLevel: 'safe' as const };
const write = { surfaces, dangerLevel: 'externalSideEffect' as const };
const protocolInput = <T>(schema: T) => ({ kind: 'protocolDefined' as const, schema });
export const replyPage = defineProtocolObject({
    items: defineProtocolArray(defineProtocolObject({ id: text, text, author: text, url: text.optional() }, closed)),
    nextCursor: defineProtocolUnion([text, defineProtocolLiteral(null)]),
}, closed);

/** Experimental development protocol. Contributors open credentials in their own admitted Actions. */
export const socialProviderProtocol = defineContributionProtocol({
    id: 'happier.social/providers', version: 1, descriptor: providerDescriptor,
    operations: {
        accountInfo: {
            required: true, input: protocolInput(defineProtocolObject({ account }, closed)), resultSchema: accountInfo, action: read,
        },
        createPublication: {
            required: true, input: protocolInput(defineProtocolObject({
                account, part, key: text.optional(), target: defineProtocolObject({ parent: post, root: post }, closed).optional(),
            }, closed)), resultSchema: created, action: write,
        },
        inspectPublication: {
            required: false, input: protocolInput(defineProtocolObject({ account, container }, closed)),
            resultSchema: defineProtocolUnion([...resultVariants,
                defineProtocolObject({ status: defineProtocolLiteral('processing'), retryAfterMs: defineProtocolNumber({ minimum: 1 }) }, closed),
                defineProtocolObject({ status: defineProtocolLiteral('ready') }, closed),
            ]), action: read,
        },
        finalizePublication: {
            required: false, input: protocolInput(defineProtocolObject({ account, container }, closed)), resultSchema: result, action: write,
        },
        lookupOutcome: {
            required: false, input: protocolInput(defineProtocolObject({ account, container }, closed)),
            resultSchema: defineProtocolUnion([
                defineProtocolObject({ status: defineProtocolLiteral('published'), post }, closed),
                defineProtocolObject({ status: defineProtocolLiteral('not_published') }, closed),
                defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, closed),
            ]), action: read,
        },
        listReplies: {
            required: false, input: protocolInput(defineProtocolObject({ account, postId: text, cursor: text.optional() }, closed)),
            resultSchema: replyPage, action: read,
        },
        reply: {
            required: false, input: protocolInput(defineProtocolObject({
                account, postId: text, part, rootPostId: text.optional(), key: text.optional(),
            }, closed)), resultSchema: post, action: write,
        },
        readPostMetrics: {
            required: false, input: protocolInput(defineProtocolObject({ account, postId: text }, closed)),
            resultSchema: defineProtocolObject({ asOf: defineProtocolNumber(), counts: defineProtocolArray(defineProtocolObject({ name: text, value: defineProtocolNumber() }, closed)) }, closed),
            action: read,
        },
    },
});

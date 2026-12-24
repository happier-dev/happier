import {
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { ConversationProviderSetupGuidanceV1ProtocolSchema } from './setup.js';
import { ConversationProviderTextV1ProtocolSchema } from './text.js';
import { ScmHostingProviderKindProtocolSchema } from '@happier-dev/plugin-sdk/scm';

/** Provider presentation, independent of the contributing plugin's brand. */
export const ConversationProviderDescriptorV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    displayName: defineProtocolString({ minLength: 1, pattern: '\\S' }),
    /** One sentence: what the provider connects and what a person needs first ("You need a bot token from @BotFather"). */
    description: ConversationProviderTextV1ProtocolSchema.optional(),
    /** Static, credential-free instructions available before setup invocation. */
    setupGuidance: ConversationProviderSetupGuidanceV1ProtocolSchema.optional(),
    /**
     * This provider can only answer a message somebody wrote (a mailbox has no addressee before that). Session text
     * without such a message stays in the App instead of ending as a failed delivery.
     */
    answersOnly: defineProtocolLiteral(true).optional(),
    /** Native PR facts; the host retains relation, watch and caller-origin policy. */
    pullRequests: defineProtocolObject({
        repositoryKind: ScmHostingProviderKindProtocolSchema,
        deployment: defineProtocolString({ minLength: 1 }),
        urlTemplate: defineProtocolString({ minLength: 1 }),
        repositoryConnectionKeyPrefix: defineProtocolString({ minLength: 1 }),
        publicationInstructions: defineProtocolString({ minLength: 1 }),
    }, { policy: 'closed' }).optional(),
}, { policy: 'additive-open/drop' });
export type ConversationProviderDescriptorV1 = ReturnType<typeof ConversationProviderDescriptorV1Schema.parse>;
export const ConversationProviderDescriptorV1JsonSchema: PluginJsonSchema = /* @__PURE__ */ (() => ConversationProviderDescriptorV1Schema.jsonSchema)();

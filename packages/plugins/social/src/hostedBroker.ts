import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { brokerScheduledPublicationInput, SOCIAL_BROKER_PUBLISH_ACTION_ID } from './brokerSchedule.js';
import { isDefinitelyUnsentSocialPublication, publishBrokerScheduledGroup, type BrokerSocialMediaSource } from './brokerScheduledPublication.js';
import { connectedAccounts, readHostedSocialCredentialLifecycle, socialHostedOAuth } from './accounts.js';
import { SOCIAL_PLUGIN_ID } from './actionIds.js';
import { closed, text } from './postRecords.js';
import { isHostedSocialProvider, nativeProvider, nativeProviders } from './providerRegistry.js';
import { openHostedSocialProvider } from './scheduledPostsHosted.js';
import { publishThread } from './providers.js';
import { refusal, type Transport } from './providers/contract.js';

export * from './scheduledPostsHosted.js';
export { readHostedSocialMediaDeliveryProvider } from './brokerScheduledPublication.js';

const publishTextInput = defineProtocolObject({
    parts: defineProtocolArray(defineProtocolObject({ text }, closed), { minItems: 1 }),
}, closed);

type HostedSocialOperationCredential = Readonly<{
    entryDigest: string;
    ref: QualifiedConnectedAccountRef | { savedSecret: string };
    grant: string;
}>;

const publishAuthenticationModes: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
    nativeProviders
        .filter(provider => provider.cloudEligible)
        .map(provider => [provider.id, [connectedAccounts[provider.id].declaration.authentication.defaultModeId]]),
);

const publishInput = defineProtocolUnion([publishTextInput, brokerScheduledPublicationInput]);

const socialHostedOperations = [{
    id: 'publish-text',
    actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID,
    inputSchema: publishInput,
    effect: 'write',
    authenticationModeIds: publishAuthenticationModes,
    isDefinitelyUnsent: isDefinitelyUnsentSocialPublication,
    async run({ credentials, input, http, signal, operationId, publishProgress, readRetainedResult, manualResults, media }: Readonly<{
        credentials: readonly HostedSocialOperationCredential[];
        input: ReturnType<typeof publishInput.parse>;
        operationId: string;
        media?: readonly BrokerSocialMediaSource[];
        publishProgress(result: JsonValue, entryDigest?: string): Promise<void>;
        readRetainedResult(operationId: string): Promise<unknown>;
        manualResults?: readonly unknown[];
        http: Transport['http'];
        signal: AbortSignal;
    }>): Promise<JsonValue> {
        if ('targets' in input) {
            const previous = input.continuationOperationId ? await readRetainedResult(input.continuationOperationId) : undefined;
            return publishBrokerScheduledGroup({ credentials, input, http, signal, operationId, publishProgress, previous, manualResults, media });
        }
        // The signed operation selects its destination with the admitted entry pin.
        const credential = credentials[0];
        if (!credential || !('service' in credential.ref) || credentials.length !== 1) throw refusal('invalid_input');
        const provider = credential.ref.service.localId;
        const descriptor = nativeProvider(provider);
        if (!isHostedSocialProvider(provider) || !descriptor || descriptor.requiresMedia || descriptor.requiresArticleTitle) {
            throw refusal('unsupported_by_provider');
        }
        const outcome = await publishThread(
            async () => openHostedSocialProvider(provider, credential.grant, { http, signal }),
            input.parts, [], { signal },
        );
        if (outcome.status === 'outcome_unknown' && outcome.posts.length === 0) throw refusal('outcome_unknown');
        return outcome;
    },
}] as const;

export const hostedBrokerContribution = {
    pluginId: SOCIAL_PLUGIN_ID,
    operations: socialHostedOperations.map(({ inputSchema, run, ...declaration }) => ({
        ...declaration,
        prepare(value: unknown) {
            const parsed = inputSchema.safeParse(value);
            if (parsed.success) return (params: Omit<Parameters<typeof run>[0], 'input'>) => run({ ...params, input: parsed.data });
        },
    })),
    readCredentialLifecycle: readHostedSocialCredentialLifecycle,
    oauthAuthenticationModeIds: Object.fromEntries(Object.entries(socialHostedOAuth)
        .flatMap(([service, oauth]) => oauth ? [[service, [oauth.authenticationModeId]] as const] : [])),
    readOAuth(service: string, authenticationModeId: string) {
        const contribution = Object.hasOwn(socialHostedOAuth, service) ? socialHostedOAuth[service] : undefined;
        return contribution?.authenticationModeId === authenticationModeId ? contribution : undefined;
    },
};

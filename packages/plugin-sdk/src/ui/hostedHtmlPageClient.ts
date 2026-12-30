/** @moduleRealm browser */
import { cloneNativeJsonValueForTransport } from '@happier-dev/protocol/plugins/contributions/strictJsonValue';
import { PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/hostApiVersions';
import type { PluginUiResourceContentV1 } from '@happier-dev/protocol/plugins/ui/resourceContent';
import type { PluginUiResourceSubscriptionEventV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';

import type { JsonValue } from '../identity.js';
import { PluginUiHostApiClientError } from './clientError.js';
import { connectPluginUiHostApiTransport, type HostApiConnectionDecoders, type SelectedActionInputCarrier } from './clientTransportConnection.js';
import { composeHostedHtmlHostApi, decodeBase64, type HostedHtmlHostApiDecoders } from './clientTransportHostedHtml.js';
import type { ResourceContent } from './hostApi.js';
import {
    awaitHostedWebPluginUiHostApiClientBootstrap,
    parseWireEnvelope,
    parseWireIdentity,
    type HostedWebPluginUiClientRealm,
} from './hostedWebClientBootstrapCore.js';

function isJsonRecord(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readResourceContent(value: JsonValue | undefined): ResourceContent {
    // The verified App peer owns the Resource schema. The page only changes
    // the representation of the bytes.
    if (!isJsonRecord(value) || typeof value.bytesBase64 !== 'string') {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned malformed resource bytes.');
    }
    const { contentType, digest, bytesBase64 } = value as PluginUiResourceContentV1;
    return Object.freeze({ contentType, digest, bytes: decodeBase64(bytesBase64) });
}

function readRequestJson(value: unknown, path: string, message: string): JsonValue {
    try {
        return cloneNativeJsonValueForTransport(value, path, { omitUndefinedObjectMembers: false }) as JsonValue;
    } catch {
        throw new PluginUiHostApiClientError('invalid_payload', message);
    }
}

const pageDecoders: HostApiConnectionDecoders & HostedHtmlHostApiDecoders = {
    readEnvelope: parseWireEnvelope,
    readIdentity: parseWireIdentity,
    // This App-injected client requests the current generation. Other SDK
    // clients can supply their own ranges to the shared connection.
    acceptsApiVersion: version => version === PLUGIN_UI_HOST_API_VERSION_V1,
    executeAction: value => readRequestJson(value, 'executeAction', 'executeAction request is invalid.'),
    selectedActionInput: value => value as SelectedActionInputCarrier | undefined,
    context: value => value as ReturnType<HostedHtmlHostApiDecoders['context']>,
    resourceReference: value => readRequestJson(value, 'resource', 'Resource reference is invalid.'),
    resourceContent: readResourceContent,
    resourceEvent(value) {
        const event = value as PluginUiResourceSubscriptionEventV1 | null;
        switch (event?.kind) {
            case 'pages':
            case 'invalidated':
            case 'complete':
            case 'error':
                return event;
            default:
                return null;
        }
    },
    watchAdmission(value, subscriptionId, selected) {
        if (!isJsonRecord(value) || value.subscriptionId !== subscriptionId || typeof value.digest !== 'string') return {};
        const admitted = { admittedDigest: value.digest,
            ...(selected && value.initialActionResult !== undefined ? { initialActionResult: value.initialActionResult } : {}),
        };
        if (value.initialContent === undefined) return admitted;
        const initialSnapshot = readResourceContent(value.initialContent);
        return initialSnapshot.digest === admitted.admittedDigest ? { ...admitted, initialSnapshot } : admitted;
    },
};

export function installHostedHtmlPageClient(realm: HostedWebPluginUiClientRealm): void {
    async function connect() {
        const { identity, transport } = await awaitHostedWebPluginUiHostApiClientBootstrap(realm);
        const connection = await connectPluginUiHostApiTransport({ identity, transport }, pageDecoders);
        return composeHostedHtmlHostApi(connection, pageDecoders);
    }
    let connection: ReturnType<typeof connect> | undefined;
    Object.defineProperty(realm, 'happier', {
        configurable: true,
        writable: true,
        value: { connect: () => connection ??= connect() },
    });
}

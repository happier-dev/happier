import { readBoundDesignCoverV1, type DesignCoverAddressV1, type DesignCoverPictureV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { PluginHostedWebBridgeEnvelopeV1Schema as canonicalPluginHostedWebBridgeEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import { PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1 } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import { buildArtifactHtmlDocumentV1 as canonicalBuildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { PluginHostedWebAccountDataBridgeOperationV1Schema as canonicalPluginHostedWebAccountDataBridgeOperationV1Schema, PluginHostedWebAccountDataBridgeResponseV1Schema as canonicalPluginHostedWebAccountDataBridgeResponseV1Schema } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PluginError } from '../errors.js';
import { PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY } from './privateCarrierKeys.js';
import type { RenderContext } from './hostApi.js';
import type {
    PluginHostedWebBridgeEnvelopeV1,
    PluginHostedWebAccountDataBridgeChangeV1,
    PluginHostedWebAccountDataBridgeOperationV1,
    PluginHostedWebAccountDataBridgeResponseV1,
    PluginHostedWebContributionV1,
    PluginUiJsonObjectV1,
    PluginUiJsonValueV1,
    PluginUiSchema,
} from './publicContract.js';

export type {
    PluginHostedWebBridgeEnvelopeV1,
    PluginHostedWebAccountDataBridgeChangeV1,
    PluginHostedWebAccountDataBridgeOperationV1,
    PluginHostedWebAccountDataBridgeResponseV1,
    PluginHostedWebContributionV1,
    PluginUiJsonObjectV1,
    PluginUiJsonValueV1,
} from './publicContract.js';

export function defineHostedWebBridgeMessage<const TMessage extends PluginHostedWebBridgeEnvelopeV1>(
    message: TMessage,
): TMessage;
export function defineHostedWebBridgeMessage(
    message: PluginHostedWebBridgeEnvelopeV1,
): PluginHostedWebBridgeEnvelopeV1 {
    const envelope = canonicalPluginHostedWebBridgeEnvelopeV1Schema.parse(message);
    const { kind } = envelope;
    if (kind === PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1) {
        throw new TypeError('Mounted rendering uses an internal hosted frame message.');
    }
    return { ...envelope, kind };
}

export const PluginHostedWebAccountDataBridgeOperationV1Schema:
    PluginUiSchema<PluginHostedWebAccountDataBridgeOperationV1> =
    canonicalPluginHostedWebAccountDataBridgeOperationV1Schema;
export const PluginHostedWebAccountDataBridgeResponseV1Schema:
    PluginUiSchema<PluginHostedWebAccountDataBridgeResponseV1> =
    canonicalPluginHostedWebAccountDataBridgeResponseV1Schema;

export type { PluginHostedWebArtifactBinaryOperationV1 };
type ReadArtifactBinary = Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.read' }>['arguments'][0];
type StageArtifactBinary = Omit<Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.stage' }>['arguments'][0], 'base64' | 'uploadHandle'> & {
    readonly bytes: Uint8Array;
};
type TransferOptions = Readonly<{ signal?: AbortSignal }>;
type ArtifactBinaryTransport = Readonly<{
    request(operation: PluginHostedWebArtifactBinaryOperationV1, options?: TransferOptions): Promise<PluginHostedWebAccountDataBridgeResponseV1>;
}>;
export type HostedWebArtifactBinaryClient = Readonly<{
    readDesignCover?(address: DesignCoverAddressV1, options?: TransferOptions): Promise<DesignCoverPictureV1 | null>;
    saveDesignCover?(picture: DesignCoverPictureV1, options?: TransferOptions): Promise<void>;
    read(input: ReadArtifactBinary, options?: TransferOptions): Promise<Uint8Array>;
    releaseRead(input: ReadArtifactBinary): Promise<void>;
    withStagedUpload<T>(input: StageArtifactBinary, save: (uploadHandle: string) => Promise<T>, options?: TransferOptions): Promise<T>;
}>;

/** JSON/native bridges keep the byte carrier outside Action input and approval records. */
export function createHostedWebArtifactBinaryClient(
    acquireTransport: (options?: TransferOptions) => Promise<ArtifactBinaryTransport>,
): HostedWebArtifactBinaryClient {
    const request = async (operation: PluginHostedWebArtifactBinaryOperationV1, options?: TransferOptions): Promise<string> => {
        const transport = await acquireTransport(options);
        const result = PluginHostedWebAccountDataBridgeResponseV1Schema.parse(await transport.request(operation, options));
        if (result.kind === 'error') throw new PluginError(result.error);
        if (result.kind !== 'data' || typeof result.value !== 'string') throw new PluginError({
            code: 'plugin_collection_protocol_invalid', message: 'Unexpected Artifact transfer response.',
        });
        return result.value;
    };
    const releaseRead = async (input: ReadArtifactBinary) => {
        await request({ kind: 'data', operation: 'artifact.blob.release', arguments: [input] });
    };
    return Object.freeze<HostedWebArtifactBinaryClient>({
        async readDesignCover(address, options) {
            const answer = await request({ kind: 'data', operation: 'artifact.designCover.read', arguments: [address] }, options);
            return answer ? readBoundDesignCoverV1(JSON.parse(answer), address) : null;
        },
        async saveDesignCover(picture, options) {
            await request({ kind: 'data', operation: 'artifact.designCover.save', arguments: [picture] }, options);
        },
        async read(input, options) {
            try {
                return decodeBase64(await request({ kind: 'data', operation: 'artifact.blob.read', arguments: [input] }, options));
            } catch (error) {
                void releaseRead(input).catch(() => undefined);
                throw error;
            }
        },
        releaseRead,
        async withStagedUpload({ bytes, ...input }, save, options) {
            const uploadHandle = globalThis.crypto.randomUUID();
            const release = () => {
                void request({ kind: 'data', operation: 'artifact.blob.release', arguments: [uploadHandle] }).catch(() => undefined);
            };
            const signal = options?.signal;
            signal?.throwIfAborted();
            signal?.addEventListener('abort', release, { once: true });
            try {
                const staged = await request({
                    kind: 'data', operation: 'artifact.blob.stage',
                    arguments: [{ ...input, uploadHandle, base64: encodeBase64(bytes) }],
                }, options);
                if (staged !== uploadHandle) throw new PluginError({ code: 'plugin_collection_protocol_invalid',
                    message: 'Unexpected staged Artifact upload handle.' });
                signal?.throwIfAborted();
                return await save(uploadHandle);
            } catch (error) {
                if (!signal?.aborted) release();
                throw error;
            } finally {
                signal?.removeEventListener('abort', release);
            }
        },
    });
}

/** Plain DOM surfaces consume the same ready and cancellation carrier as Plugin UI. */
export function readHostedWebArtifactBinaryClient(context: RenderContext): HostedWebArtifactBinaryClient | undefined {
    const carrier: unknown = Reflect.get(context, PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY);
    if (!carrier || typeof carrier !== 'object' || Reflect.get(carrier, 'kind') !== 'available') return undefined;
    const acquire = Reflect.get(carrier, 'acquireTransport');
    return typeof acquire === 'function' ? createHostedWebArtifactBinaryClient(acquire.bind(carrier)) : undefined;
}
export { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
export type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
// Mount bootstrap transport facts stay with the host adapters.
export const buildArtifactHtmlDocumentV1: (
    bundleInput: ArtifactHtmlBundleV1,
    options?: Readonly<{ externalHttpLinks?: boolean; networkOff?: boolean }>,
) => string = canonicalBuildArtifactHtmlDocumentV1;
export { ARTIFACT_HTML_SANDBOX_V1, ARTIFACT_HTML_CONTENT_CSP_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';

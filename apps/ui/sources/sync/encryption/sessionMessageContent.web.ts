import type { ContentValueResult } from '@happier-dev/protocol/crypto/contentByteCodec';
import { encodeContentValueWeb, decodeLegacyContentValueWeb } from '@happier-dev/protocol/crypto/contentByteCodecWeb';
import { createSessionDataKeyBundleWebCryptoOpener, openSessionDataKeyBundle, sealSessionMessageDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import type { SessionDataKeyOpenResult } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';

export async function encodeSessionMessageContent(value: unknown): Promise<Uint8Array> {
    return await encodeContentValueWeb(value);
}

export async function decodeSessionMessageContent(bytes: Uint8Array): Promise<ContentValueResult> {
    return await decodeLegacyContentValueWeb(bytes);
}

export async function sealSessionMessageContent(value: unknown, key: Uint8Array): Promise<Uint8Array> {
    return await sealSessionMessageDataKeyBundle(value, key);
}

export function createWebSessionDataKeyOpener(key: Uint8Array) {
    return createSessionDataKeyBundleWebCryptoOpener(key);
}

export async function openSessionMessageContent(bundle: Uint8Array, key: Uint8Array): Promise<SessionDataKeyOpenResult> {
    return await openSessionDataKeyBundle(bundle, key);
}

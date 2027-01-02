import { requireOptionalNativeModule } from 'expo-modules-core';

type NativeSha256 = Readonly<{
    update(chunk: Uint8Array): void;
    digestHex(): string;
}>;

export function createNativeSha256(): NativeSha256 | null {
    const Sha256 = requireOptionalNativeModule<{ Sha256?: new () => NativeSha256 }>('HappierCryptoWorker')?.Sha256;
    return typeof Sha256 === 'function' ? new Sha256() : null;
}

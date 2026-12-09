import { hmac_sha512 } from "./hmac_sha512";

export type KeyTreeState = {
    key: Uint8Array,
    chainCode: Uint8Array
};

export async function deriveSecretKeyTreeRoot(seed: Uint8Array, usage: string): Promise<KeyTreeState> {
    const I = await hmac_sha512(Buffer.from(`${usage} Master Seed`, 'utf8'), seed);
    return {
        key: I.subarray(0, 32),
        chainCode: I.subarray(32),
    };
}

export async function deriveSecretKeyTreeChild(chainCode: Uint8Array, index: string): Promise<KeyTreeState> {
    // Prepend 0x00 separator directly into one contiguous buffer without TextEncoder or array spread.
    const indexByteLength = Buffer.byteLength(index, 'utf8');
    const data = Buffer.allocUnsafe(1 + indexByteLength);
    data[0] = 0x0;
    data.write(index, 1, 'utf8');

    // Derive key
    const I = await hmac_sha512(chainCode, data);
    return {
        key: I.subarray(0, 32),
        chainCode: I.subarray(32),
    };
}

export async function deriveKey(master: Uint8Array, usage: string, path: string[]): Promise<Uint8Array> {
    let state = await deriveSecretKeyTreeRoot(master, usage);
    for (let i = 0; i < path.length; i += 1) {
        state = await deriveSecretKeyTreeChild(state.chainCode, path[i]!);
    }
    return state.key;
}
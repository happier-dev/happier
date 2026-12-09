import { hmac_sha512 } from "./hmac_sha512";
import { encodeUTF8 } from "./text";

export type KeyTreeState = {
    key: Uint8Array,
    chainCode: Uint8Array
};

export async function deriveSecretKeyTreeRoot(seed: Uint8Array, usage: string): Promise<KeyTreeState> {
    const I = await hmac_sha512(encodeUTF8(usage + ' Master Seed'), seed);
    return {
        key: I.slice(0, 32),
        chainCode: I.slice(32)
    };
}

export async function deriveSecretKeyTreeChild(chainCode: Uint8Array, index: string): Promise<KeyTreeState> {

    // Prepare data: prepend 0x00 separator directly into a single Uint8Array without intermediate JS array spread.
    const encoded = encodeUTF8(index);
    const data = new Uint8Array(1 + encoded.byteLength);
    data[0] = 0x0;
    data.set(encoded, 1);

    // Derive key
    const I = await hmac_sha512(chainCode, data);
    return {
        // NOTE:
        // Use `slice()` to force a compact copy. Some native crypto bindings are picky about
        // the underlying ArrayBuffer byte length (not just the view length) when validating keys.
        // Returning a `subarray()` view over a 64-byte HMAC output can cause "invalid key length"
        // errors even though `key.length === 32`.
        key: I.slice(0, 32),
        chainCode: I.slice(32),
    };
}

export async function deriveKey(master: Uint8Array, usage: string, path: string[]): Promise<Uint8Array> {
    let state = await deriveSecretKeyTreeRoot(master, usage);
    for (let i = 0; i < path.length; i += 1) {
        state = await deriveSecretKeyTreeChild(state.chainCode, path[i]!);
    }
    return state.key;
}

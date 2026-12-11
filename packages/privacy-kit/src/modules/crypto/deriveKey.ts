import * as crypto from 'crypto';
import { hmac_sha512 } from "./hmac_sha512";
import type { Bytes } from "../../types";

const CHILD_SEPARATOR = new Uint8Array([0x0]);

export type KeyTreeState = {
    key: Bytes,
    chainCode: Bytes
};

export function deriveSecretKeyTreeRoot(seed: string | Bytes | Buffer, usage: string): KeyTreeState {
    const I = hmac_sha512(usage + ' Master Seed', seed);
    return {
        key: I.subarray(0, 32),
        chainCode: I.subarray(32)
    };
}

export function deriveSecretKeyTreeChild(chainCode: Bytes, index: string): KeyTreeState {
    // Stream 0x00 separator + UTF-8 index directly into HMAC-SHA512 with zero intermediate buffers
    const digest = crypto.createHmac('sha512', chainCode)
        .update(CHILD_SEPARATOR)
        .update(index, 'utf8')
        .digest();
    const I = new Uint8Array(digest.byteLength);
    I.set(digest);
    return {
        key: I.subarray(0, 32),
        chainCode: I.subarray(32),
    };
}

export function deriveKey(master: Bytes, usage: string, path: string[]): Bytes {
    let state = deriveSecretKeyTreeRoot(master, usage);
    for (let i = 0; i < path.length; i += 1) {
        state = deriveSecretKeyTreeChild(state.chainCode, path[i]!);
    }
    return state.key;
}

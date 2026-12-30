import { constants, verify, type KeyObject } from 'node:crypto';

export type WopiProofKeys = Readonly<{ current: KeyObject; previous?: KeyObject }>;

const ticksPerMillisecond = 10_000n;
const unixEpochTicks = 621355968000000000n;
const maximumProofAge = 20n * 60n * 1000n * ticksPerMillisecond;

function lengthPrefix(bytes: Buffer): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return length;
}

export function verifyWopiProof(request: Request, token: string, keys: WopiProofKeys): boolean {
    const timestamp = request.headers.get('x-wopi-timestamp');
    const currentProof = request.headers.get('x-wopi-proof');
    const previousProof = request.headers.get('x-wopi-proofold');
    if (!timestamp || !/^\d{1,19}$/u.test(timestamp) || !currentProof) return false;
    const ticks = BigInt(timestamp);
    if (ticks > 0x7fff_ffff_ffff_ffffn || BigInt(Date.now()) * ticksPerMillisecond + unixEpochTicks - ticks > maximumProofAge) return false;

    const accessToken = Buffer.from(token, 'utf8');
    const address = Buffer.from(request.url.replace(/[a-z]/gu, letter => letter.toUpperCase()), 'ascii');
    const time = Buffer.alloc(8);
    time.writeBigInt64BE(ticks);
    const payload = Buffer.concat([lengthPrefix(accessToken), accessToken, lengthPrefix(address), address, lengthPrefix(time), time]);
    const validates = (key: KeyObject, proof: string) => verify('sha256', payload,
        { key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(proof, 'base64'));
    return validates(keys.current, currentProof)
        || (previousProof !== null && validates(keys.current, previousProof))
        || (keys.previous !== undefined && validates(keys.previous, currentProof));
}

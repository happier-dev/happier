import { sign, type KeyObject } from 'node:crypto';

/** What Collabora sends with a request: the framed token, address and time under its proof key. */
export function signWopiRequest(privateKey: KeyObject, accessToken: string, requestUrl: string, millis = Date.now()) {
    const ticks = BigInt(millis) * 10_000n + 621355968000000000n;
    const token = Buffer.from(accessToken);
    const url = Buffer.from(requestUrl.toUpperCase());
    const framed = Buffer.alloc(20 + token.length + url.length);
    framed.writeUInt32BE(token.length);
    token.copy(framed, 4);
    framed.writeUInt32BE(url.length, 4 + token.length);
    url.copy(framed, 8 + token.length);
    framed.writeUInt32BE(8, 8 + token.length + url.length);
    framed.writeBigInt64BE(ticks, 12 + token.length + url.length);
    return { 'x-wopi-timestamp': String(ticks), 'x-wopi-proof': sign('sha256', framed, privateKey).toString('base64') };
}

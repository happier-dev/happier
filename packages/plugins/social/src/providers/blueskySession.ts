import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { asObject, field, json, jsonBody, list, refusal, request, type Transport } from './contract.js';

export type BlueskyLogin = { serviceUrl: string; handle: string; appPassword: string };
export type BlueskySession = { did: string; handle: string; accessJwt: string; refreshJwt: string; pdsHost?: string };

export function xrpc(origin: string, method: string, query?: Record<string, string>) {
    const url = new URL('/xrpc/' + method, origin);
    if (query) url.search = new URLSearchParams(query).toString();
    return url.href;
}

function readSession(data: Record<string, unknown>, prior?: BlueskySession): BlueskySession {
    const did = field(data.did);
    if (prior && prior.did !== did) throw refusal('reconnect_required');
    const endpoint = list(asObject(data.didDoc).service).find(service => typeof service.id === 'string'
        && service.id.endsWith('#atproto_pds'))?.serviceEndpoint;
    const pdsHost = typeof endpoint === 'string' ? new URL(endpoint).host : prior?.pdsHost;
    return { did, handle: field(data.handle), accessJwt: field(data.accessJwt), refreshJwt: field(data.refreshJwt), pdsHost };
}

function isExpired(jwt: string) {
    const payload = jwt.split('.')[1];
    if (!payload) return false;
    try {
        const exp = asObject(JSON.parse(new TextDecoder().decode(decodeBase64(payload, 'base64url')))).exp;
        return typeof exp === 'number' && Date.now() >= exp * 1000;
    } catch { return false; }
}

export class BlueskySessions {
    private readonly sessions = new Map<string, BlueskySession>();

    private key(account: BlueskyLogin) {
        return computeSha256HexDigest(JSON.stringify([account.serviceUrl, account.handle, account.appPassword]));
    }

    async get(transport: Transport, account: BlueskyLogin) {
        const current = this.sessions.get(this.key(account));
        if (current) return isExpired(current.accessJwt) ? this.refresh(transport, account, current) : current;
        return this.signIn(transport, account);
    }

    async signIn(transport: Transport, account: BlueskyLogin) {
        const response = await request(transport, { url: xrpc(account.serviceUrl, 'com.atproto.server.createSession'),
            method: 'POST', ...json({ identifier: account.handle, password: account.appPassword }) });
        const session = readSession(jsonBody(response));
        this.sessions.set(this.key(account), session);
        return session;
    }

    async refresh(transport: Transport, account: BlueskyLogin, previous: BlueskySession) {
        const response = await request(transport, { url: xrpc(account.serviceUrl, 'com.atproto.server.refreshSession'), method: 'POST' },
            { token: previous.refreshJwt });
        const session = readSession(jsonBody(response), previous);
        this.sessions.set(this.key(account), session);
        return session;
    }

    delete(account: BlueskyLogin) {
        this.sessions.delete(this.key(account));
    }
}

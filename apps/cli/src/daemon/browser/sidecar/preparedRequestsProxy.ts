import { once } from 'node:events';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import type { PreparedBrowserRequests } from './preparedRequests';

function proxyHeaders(headers: IncomingHttpHeaders) {
    const { 'proxy-connection': _proxyConnection, 'proxy-authorization': _proxyAuthorization, ...forward } = headers;
    return forward;
}

function readUrl(value: string | undefined, protocol: string): URL | undefined {
    if (!value) return;
    try {
        const url = new URL(value);
        return url.protocol === protocol && !url.username && !url.password ? url : undefined;
    } catch {
        return;
    }
}

function relay(a: Duplex, b: Duplex) {
    a.once('error', () => b.destroy());
    b.once('error', () => a.destroy());
    a.once('close', () => b.destroy());
    b.once('close', () => a.destroy());
    a.pipe(b).pipe(a);
}

/** Chromium's only outbound HTTP route for a sealed Browser, including implicit loopback bypasses. */
export async function listenForPreparedBrowserRequests(policy: PreparedBrowserRequests) {
    const server = createServer((incoming, downstream) => {
        const url = readUrl(incoming.url, 'http:');
        const method = incoming.method;
        if (!url || !method) {
            downstream.writeHead(400).end();
            return;
        }
        // Chromium can send its CORS preflight below the target's Fetch agent.
        const decision = policy.answerRequest({ address: url.href, method, headers: incoming.headers });
        if (decision.kind === 'block') {
            downstream.writeHead(403).end();
            return;
        }
        if (decision.kind === 'answer') {
            const { status, headers, body } = decision.answer;
            const decodedHeaders = Object.fromEntries(Object.entries(headers)
                .filter(([name]) => !/^(?:content-length|content-encoding|transfer-encoding|connection)$/i.test(name)));
            downstream.writeHead(status, decodedHeaders).end(Buffer.from(body?.data ?? '', body?.encoding ?? 'utf8'));
            return;
        }
        const upstream = request(url, { method, headers: proxyHeaders(incoming.headers) }, response => {
            downstream.writeHead(response.statusCode ?? 502, response.headers);
            response.on('error', () => downstream.destroy());
            response.pipe(downstream);
        });
        upstream.on('error', () => {
            if (downstream.headersSent) downstream.destroy();
            else downstream.writeHead(502).end();
        });
        downstream.once('close', () => upstream.destroy());
        incoming.pipe(upstream);
    });
    server.on('connect', (incoming, client, head) => {
        const authority = incoming.url;
        if (!authority || !/^(?:\[[0-9a-f:.]+\]|[^:/?#@\s]+):[0-9]+$/i.test(authority)) {
            client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            return;
        }
        // Chromium also uses CONNECT for cleartext WebSockets. The initial bytes
        // distinguish a TLS ClientHello from an HTTP upgrade before dialing either.
        const connectToOrigin = (initial: Buffer) => {
            client.pause();
            const secure = initial[0] === 0x16;
            if (!secure && initial[0] !== 0x47) {
                client.destroy();
                return;
            }
            const protocol = secure ? 'https:' : 'http:';
            const path = secure ? '' : /^GET (\/[^ ]*) /u.exec(initial.toString('latin1'))?.[1] ?? '';
            const target = readUrl(protocol + '//' + authority + path, protocol);
            if (!target || policy.stopAtNetworkBoundary({ address: target.href, method: secure ? 'CONNECT' : 'GET' })) {
                client.destroy();
                return;
            }
            const upstream = connect({ host: target.hostname.replace(/^\[|\]$/g, ''), port: Number(target.port || (secure ? 443 : 80)) });
            upstream.write(initial);
            relay(client, upstream);
        };
        client.on('error', () => client.destroy());
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) connectToOrigin(head);
        else client.once('data', connectToOrigin);
    });
    server.on('upgrade', (incoming, client, head) => {
        const url = readUrl(incoming.url, 'http:') ?? readUrl(incoming.url, 'ws:');
        if (!url || policy.stopAtNetworkBoundary({ address: url.href, method: incoming.method ?? 'GET' })) {
            client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        const upstream = request(url.href.replace(/^ws:/, 'http:'), { method: incoming.method, headers: proxyHeaders(incoming.headers) });
        upstream.on('response', response => {
            response.resume();
            client.end(`HTTP/1.1 ${response.statusCode ?? 502} Upstream refused upgrade\r\nConnection: close\r\n\r\n`);
        });
        upstream.on('upgrade', (response, socket, upstreamHead) => {
            client.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`);
            for (let i = 0; i < response.rawHeaders.length; i += 2) {
                client.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`);
            }
            client.write('\r\n');
            if (upstreamHead.length) client.write(upstreamHead);
            if (head.length) socket.write(head);
            relay(client, socket);
        });
        client.once('close', () => upstream.destroy());
        client.once('error', () => upstream.destroy());
        upstream.once('error', () => client.destroy());
        upstream.end();
    });
    const sockets = new Set<Socket>();
    server.on('connection', socket => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
        server.close();
        throw new Error('browser_request_rules_unsupported');
    }
    return {
        args: [`--proxy-server=http://127.0.0.1:${address.port}`, '--proxy-bypass-list=<-loopback>', '--disable-quic'],
        close() {
            server.close();
            for (const socket of sockets) socket.destroy();
        },
    };
}

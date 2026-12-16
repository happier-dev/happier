import { once } from 'node:events';
import { createServer } from 'node:http';

const host = '127.0.0.1';
const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const method = request.method;
    const gatewayHeaderPresent = Object.hasOwn(request.headers, 'cf-aig-gateway-id');
    if (!request.url?.startsWith('/') || request.url.startsWith('//') || method !== 'POST' || !/\/messages(?:\/count_tokens)?$/u.test(path)) {
        request.resume();
        response.writeHead(404).end();
        return;
    }
    const redactedPath = path.replace(/(\/accounts\/)[^/]+/u, '$1<account>');
    console.log(JSON.stringify({ kind: 'messages_capture', method, path: redactedPath, gatewayHeaderPresent }));

    try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (path.endsWith('/count_tokens')) {
            response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
            return;
        }
        const text = 'Fixture reply';
        const message = {
            id: 'msg_e4_fixture', type: 'message', role: 'assistant', model: body.model,
            content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
        };
        if (body.stream !== true) {
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
                ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
            }));
            return;
        }
        const frames = [
            { type: 'message_start', message },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
            { type: 'message_stop' },
        ];
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
    } catch {
        response.writeHead(400).end();
    }
});

server.listen(0, host);
await once(server, 'listening');
console.log(JSON.stringify({ kind: 'listener_ready', origin: `http://${host}:${server.address().port}` }));

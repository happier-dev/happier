import { randomUUID } from 'node:crypto';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const modelId = 'grok-4';
if (process.argv.includes('--version')) {
    console.log('grok 2.0.15');
    process.exit(0);
}
if (process.argv.includes('models')) {
    console.log('Available models:\n- grok-4 (default)');
    process.exit(0);
}
if (!process.argv.includes('stdio')) process.exit(1);

const sessionId = randomUUID();
let workspace;
function send(value) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
}
function update(value) {
    send({ method: 'session/update', params: { sessionId, update: value } });
}

for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;

    switch (method) {
        case 'initialize':
            send({ id, result: {
                protocolVersion: 1,
                authMethods: [{ id: 'cached_token', name: 'Fixture sign-in' }, { id: 'xai.api_key', name: 'Fixture API key' }],
                agentInfo: { name: 'grok', version: '2.0.15' },
                agentCapabilities: { loadSession: false },
                _meta: { grokShell: true, agentVersion: '2.0.15', defaultAuthMethodId: 'cached_token' },
            } });
            break;
        case 'authenticate': {
            const ok = params.methodId === 'cached_token'
                || (params.methodId === 'xai.api_key' && process.env.XAI_API_KEY === 'synthetic-only');
            send(ok ? { id, result: {} } : { id, error: { code: -32602, message: 'Unexpected fixture authentication' } });
            break;
        }
        case 'session/new':
            workspace = params.cwd;
            send({ id, result: { sessionId } });
            break;
        case 'session/prompt': {
            if (params.sessionId !== sessionId || !workspace || await realpath(workspace) !== await realpath(process.cwd())) {
                send({ id, error: { code: -32602, message: 'Unexpected session or fixture directory' } });
                break;
            }
            const toolCallId = randomUUID();
            const file = join(workspace, 'release.txt');
            update({ sessionUpdate: 'tool_call', toolCallId, title: 'Write release.txt', kind: 'edit',
                status: 'in_progress', locations: [{ path: file }] });
            await writeFile(file, 'Written by the Work provider');
            update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Release report written.' } });
            if (params._meta?.promptId) {
                send({ method: '_x.ai/session/prompt_complete', params: {
                    sessionId, promptId: params._meta.promptId, stopReason: 'end_turn',
                } });
            }
            send({ id, result: {
                stopReason: 'end_turn',
                modelId,
                _meta: { usage: {
                    inputTokens: 19, outputTokens: 7, totalTokens: 26, cachedReadTokens: 5,
                    cacheCreationTokens: 3, reasoningTokens: 0, costUsdTicks: 12_500_000_000,
                } },
            } });
            break;
        }
        default:
            send({ id, result: {} });
    }
}

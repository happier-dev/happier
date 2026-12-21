import { createHash, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const acp = await import(pathToFileURL(process.argv[2]));
const [, , , mcpFixturePath, briefActionId, mcpPrompt] = process.argv;
const sessions = new Map();
const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const app = acp.agent({ name: 'dbw-capture-receipt-fixture' });
let host;
app.onConnect(({ client }) => { host = client; })
    .onRequest('initialize', () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} }))
    .onRequest('session/new', ({ params }) => {
        const sessionId = randomUUID();
        if (mcpFixturePath) sessions.set(sessionId, params);
        return { sessionId };
    })
    .onRequest('session/prompt', async ({ params }) => {
        const prompt = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n');
        const command = mcpPrompt && prompt.split('\n').find(line => line.startsWith(mcpPrompt));
        if (command) {
            const { actionId, input } = JSON.parse(command.slice(mcpPrompt.length));
            if (actionId !== briefActionId || input.captureSelection?.databaseTarget?.kind !== 'worktree') {
                throw new Error('Unexpected Capture Build fixture operand');
            }
            const session = sessions.get(params.sessionId);
            const server = session?.mcpServers.find(item => item.name === 'happier' && item.command);
            if (!server) throw new Error('Selected Session did not advertise Happier Action tools');
            const { connectStdioMcp } = await import(pathToFileURL(mcpFixturePath));
            const { client } = await connectStdioMcp({ command: server.command, args: server.args, cwd: session.cwd,
                env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) });
            try {
                const spec = await client.callTool({ name: 'action_spec_get', arguments: { id: actionId } });
                if (spec.isError) throw new Error('Capture Build Action spec refused');
                const title = 'action_execute';
                const toolCallId = `${title}-${randomUUID()}`;
                await host.notify('session/update', { sessionId: params.sessionId, update: {
                    sessionUpdate: 'tool_call', toolCallId, title, kind: 'other', status: 'pending', rawInput: { actionId, input },
                } });
                const result = await client.callTool({ name: title, arguments: { actionId, input } });
                await host.notify('session/update', { sessionId: params.sessionId, update: {
                    sessionUpdate: 'tool_call_update', toolCallId, title, kind: 'other',
                    status: result.isError ? 'failed' : 'completed', rawOutput: result,
                } });
                await host.notify('session/update', { sessionId: params.sessionId, update: {
                    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished the selected Capture Build Action.' },
                } });
            } finally {
                await client.close();
            }
            return { stopReason: 'end_turn' };
        }
        const frame = prompt.match(/<happier_forge_evidence v="1">[\s\S]*?<\/happier_forge_evidence>/u)?.[0];
        const digest = frame ? createHash('sha256').update(frame).digest('hex') : 'absent';
        await host.notify('session/update', { sessionId: params.sessionId, update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `DBW Capture brief received. Structured evidence digest: ${digest}.` },
        } });
        return { stopReason: 'end_turn' };
    });
await app.connect(stream).closed;

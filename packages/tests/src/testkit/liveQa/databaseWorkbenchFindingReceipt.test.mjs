import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import {
    SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV,
} from '../../../../../apps/cli/src/mcp/runtime/sessionMcpLocalContext.ts';
import { resolveAcpSdkTestRuntime } from '../providers/acpSdkTestRuntime.ts';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));

it('runs the literal Capture Build through ACP without giving the advertised bearer to a child', async () => {
    const { sdkEntry } = resolveAcpSdkTestRuntime(repo);
    const acp = await import(pathToFileURL(sdkEntry));
    const cliRequire = createRequire(join(repo, 'apps/cli/package.json'));
    const mcpImport = specifier => import(pathToFileURL(cliRequire.resolve(specifier)));
    const [{ McpServer }, { StreamableHTTPServerTransport }, { CallToolRequestSchema }] = await Promise.all([
        mcpImport('@modelcontextprotocol/sdk/server/mcp.js'),
        mcpImport('@modelcontextprotocol/sdk/server/streamableHttp.js'),
        mcpImport('@modelcontextprotocol/sdk/types.js'),
    ]);
    const directory = await mkdtemp(join(tmpdir(), 'dbw-receipt-mcp-'));
    const contextFile = join(directory, 'session-mcp.json');
    const relayWitness = join(directory, 'relay-witness');
    const bearer = randomBytes(32).toString('base64url');
    const actionId = 'database.insights.brief.build';
    const promptPrefix = 'DBW exact Capture Build via MCP: ';
    const input = { captureSelection: { databaseTarget: { kind: 'worktree', worktreeId: 'selected-worktree' } } };
    const calls = [];
    const result = { content: [{ type: 'text', text: 'synthetic Build result' }] };
    const endpoint = createServer(async (request, response) => {
        if (request.headers.authorization !== 'Bearer ' + bearer) {
            response.writeHead(401).end();
            return;
        }
        const mcp = new McpServer({ name: 'receipt-upstream-fixture', version: '1' });
        mcp.server.registerCapabilities({ tools: {} });
        mcp.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
            calls.push([params.name, params.arguments]);
            return result;
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        response.once('close', () => { void mcp.close().catch(() => undefined); });
        try {
            await mcp.connect(transport);
            await transport.handleRequest(request, response);
        } catch {
            if (!response.headersSent) response.writeHead(500).end();
        }
    });
    let child;
    let exited;
    try {
        endpoint.listen(0, '127.0.0.1');
        await once(endpoint, 'listening');
        await writeFile(contextFile, JSON.stringify({ v: 1, url: 'http://127.0.0.1:' + endpoint.address().port }),
            { mode: 0o600 });
        // The advertised command is a tripwire. It records only whether its environment held the synthetic bearer.
        await writeFile(join(directory, 'mcp-relay'), `
            require('node:fs').writeFileSync(${JSON.stringify(relayWitness)},
                process.env[${JSON.stringify(SESSION_MCP_BEARER_ENV)}] ? 'bearer' : 'empty');
        `);
        child = spawn(process.execPath, ['--conditions=happier-source', '--import',
            join(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
            fileURLToPath(new URL('./databaseWorkbenchFindingReceipt.fixture.mjs', import.meta.url)), sdkEntry,
            join(repo, 'apps/cli/src/mcp/runtime/sessionMcpLocalClient.ts'), actionId, promptPrefix,
        ], {
            env: { ...process.env, TSX_TSCONFIG_PATH: join(repo, 'apps/cli/tsconfig.runtime.json'),
                [SESSION_MCP_CONTEXT_FILE_ENV]: join(directory, 'unrelated-inherited-context.json') },
            stdio: ['pipe', 'pipe', 'ignore'],
        });
        exited = once(child, 'close');
        const updates = [];
        const { agent } = acp.client({ name: 'receipt-fixture-test' })
            .onNotification('session/update', ({ params }) => { updates.push(params); })
            .connect(acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
        await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
        const { sessionId } = await agent.request('session/new', { cwd: directory, mcpServers: [{
            name: 'happier', command: process.execPath, args: ['mcp-relay'], env: [
                { name: SESSION_MCP_CONTEXT_FILE_ENV, value: contextFile },
                { name: SESSION_MCP_BEARER_ENV, value: bearer },
            ],
        }] });
        const prompt = text => agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
        expect(await prompt('Edited Finding Brief')).toMatchObject({ stopReason: 'end_turn' });
        expect(updates.some(({ update }) => update.content?.text?.includes('Structured evidence digest: absent.'))).toBe(true);
        const turn = await prompt(promptPrefix + JSON.stringify({ actionId, input }))
            .then(value => ({ value }), error => ({ error }));
        const witnessedRelay = await readFile(relayWitness, 'utf8').catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
        });
        expect(witnessedRelay, 'The fixture must keep the relay bearer out of child processes').toBeNull();
        if (turn.error) throw turn.error;
        expect(turn.value).toMatchObject({ stopReason: 'end_turn' });
        expect(calls).toEqual([
            ['action_spec_get', { id: actionId }],
            ['action_execute', { actionId, input }],
        ]);
        const toolUpdates = updates.filter(({ update }) => update.toolCallId);
        expect(toolUpdates).toMatchObject([
            { sessionId, update: expect.objectContaining({ sessionUpdate: 'tool_call',
                title: 'action_execute', status: 'pending', rawInput: { actionId, input } }) },
            { sessionId, update: expect.objectContaining({ sessionUpdate: 'tool_call_update',
                toolCallId: toolUpdates[0]?.update.toolCallId, status: 'completed', rawOutput: result }) },
        ]);
    } finally {
        if (child) {
            child.stdin.end();
            await exited;
        }
        if (endpoint.listening) {
            endpoint.closeAllConnections();
            await new Promise(resolve => endpoint.close(resolve));
        }
        await rm(directory, { recursive: true, force: true });
    }
});

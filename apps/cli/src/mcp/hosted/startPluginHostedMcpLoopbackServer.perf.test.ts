import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as jsonSchemaValidation from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import * as hostedValidation from './validation';
import { startPluginHostedMcpLoopbackServer } from './startPluginHostedMcpLoopbackServer';
import type { PluginHostedMcpServerSpec } from './runtimeTypes';

describe('startPluginHostedMcpLoopbackServer cost contracts (CM2-B2)', () => {
    it('validates spec and compiles AJV tool schemas once at startup across repeated requests (compile 2*T*R -> <=2*T, assert R+1 -> 1)', async () => {
        const compileSpy = vi.spyOn(jsonSchemaValidation, 'compilePluginJsonSchema');
        const assertSpy = vi.spyOn(hostedValidation, 'assertHostedMcpServerRegistration');

        const spec: PluginHostedMcpServerSpec = {
            id: 'hosted-perf',
            name: 'hosted_perf',
            title: 'Hosted Perf',
            transport: { kind: 'hosted' },
            hosted: {
                tools: [
                    {
                        name: 'acme.hosted.tool_one',
                        title: 'Tool One',
                        description: 'First tool',
                        inputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
                        outputSchema: { type: 'object', properties: { doubled: { type: 'number' } }, required: ['doubled'] },
                        handler: async (args) => {
                            const n = (args as { n: number }).n;
                            return { content: [{ type: 'text', text: String(n * 2) }], structuredContent: { doubled: n * 2 } };
                        },
                    },
                    {
                        name: 'acme.hosted.tool_two',
                        title: 'Tool Two',
                        description: 'Second tool',
                        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
                        outputSchema: { type: 'object', properties: { len: { type: 'number' } }, required: ['len'] },
                        handler: async (args) => {
                            const text = (args as { text: string }).text;
                            return { content: [{ type: 'text', text: String(text.length) }], structuredContent: { len: text.length } };
                        },
                    },
                    {
                        name: 'acme.hosted.tool_three',
                        title: 'Tool Three',
                        description: 'Third tool',
                        inputSchema: { type: 'object', properties: { flag: { type: 'boolean' } }, required: ['flag'] },
                        outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
                        handler: async (args) => {
                            const flag = (args as { flag: boolean }).flag;
                            return { content: [{ type: 'text', text: String(flag) }], structuredContent: { ok: flag } };
                        },
                    },
                ],
            },
        };

        const server = await startPluginHostedMcpLoopbackServer({
            pluginId: 'acme.hosted',
            spec,
        });
        try {
            const transport = new StreamableHTTPClientTransport(new URL(server.endpoint.url), {
                requestInit: { headers: server.endpoint.headers },
            });
            const client = new Client({ name: 'hosted-perf-client', version: '1.0.0' });
            await client.connect(transport);
            try {
                // Issue R = 5 requests (2 listTools + 3 callTool including 1 invalid input validation check).
                const list1 = await client.listTools();
                expect(list1.tools.map((t) => t.name)).toEqual([
                    'acme.hosted.tool_one',
                    'acme.hosted.tool_two',
                    'acme.hosted.tool_three',
                ]);
                const list2 = await client.listTools();
                expect(list2.tools.map((t) => t.name)).toEqual([
                    'acme.hosted.tool_one',
                    'acme.hosted.tool_two',
                    'acme.hosted.tool_three',
                ]);

                const call1 = await client.callTool({ name: 'acme.hosted.tool_one', arguments: { n: 21 } });
                expect(call1.isError).not.toBe(true);
                expect(call1.structuredContent).toEqual({ doubled: 42 });

                const call2 = await client.callTool({ name: 'acme.hosted.tool_two', arguments: { text: 'hello' } });
                expect(call2.isError).not.toBe(true);
                expect(call2.structuredContent).toEqual({ len: 5 });

                const invalid = await client.callTool({ name: 'acme.hosted.tool_one', arguments: { n: 'not-a-number' } });
                expect(invalid.isError).toBe(true);

                // T = 3 tools (each with input + output JSON schemas => 6 compiles), R >= 5 requests:
                // assertHostedMcpServerRegistration: R+1 -> 1
                // compilePluginJsonSchema: 2*T*R -> <= 2*T (= 6)
                expect(assertSpy).toHaveBeenCalledTimes(1);
                expect(compileSpy.mock.calls.length).toBeLessThanOrEqual(6);
            } finally {
                await client.close();
            }
        } finally {
            compileSpy.mockRestore();
            assertSpy.mockRestore();
            await server.dispose();
        }
    });
});

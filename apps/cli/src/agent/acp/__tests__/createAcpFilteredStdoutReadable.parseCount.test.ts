import { describe, expect, it, vi } from 'vitest';

import { DefaultTransport } from '@/agent/transport/DefaultTransport';
import { createAcpTransportHandlerFromDefinition } from '../runtime/definition/transport';
import { createAcpFilteredStdoutReadable } from '../createAcpFilteredStdoutReadable';
import { createAcpNdJsonStream } from '../createAcpNdJsonStream';

function makeReadable(text: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(encoder.encode(text));
            controller.close();
        },
    });
}

describe('ACP stdout filter + ndJSON stream parse cost contract', () => {
    it('parses each single-line ACP message once across DefaultTransport and plugin definition transports', async () => {
        const messageCount = 50;
        const lines = Array.from({ length: messageCount }, (_, i) => JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `tok-${i}` } } },
        })).join('\n') + '\n';

        for (const transport of [
            new DefaultTransport('test-acp'),
            createAcpTransportHandlerFromDefinition({ backendId: 'test-plugin' }),
        ]) {
            const parseSpy = vi.spyOn(JSON, 'parse');
            try {
                const filtered = createAcpFilteredStdoutReadable({
                    readable: makeReadable(lines),
                    transport,
                });
                const stream = createAcpNdJsonStream(new WritableStream<Uint8Array>(), filtered);
                const reader = stream.readable.getReader();
                const received: unknown[] = [];
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    received.push(value);
                }
                expect(received).toHaveLength(messageCount);
                // Must parse each ACP JSON-RPC message exactly once (not 3x across filterStdout + DefaultTransport + ndJsonStream).
                const acpParseCalls = parseSpy.mock.calls.filter(
                    ([raw]) => typeof raw === 'string' && raw.includes('"jsonrpc"'),
                );
                expect(acpParseCalls).toHaveLength(messageCount);
            } finally {
                parseSpy.mockRestore();
            }
        }
    });

    it('parses a 40-line pretty-printed multiline JSON frame once instead of O(K) times per line', async () => {
        const prettyPayload = JSON.stringify({
            jsonrpc: '2.0',
            id: 42,
            result: {
                items: Array.from({ length: 35 }, (_, i) => ({ index: i, label: `brace } inside string { ${i}` })),
            },
        }, null, 2) + '\n';

        const parseSpy = vi.spyOn(JSON, 'parse');
        try {
            const filtered = createAcpFilteredStdoutReadable({
                readable: makeReadable(prettyPayload),
                transport: new DefaultTransport('test-acp'),
            });
            const stream = createAcpNdJsonStream(new WritableStream<Uint8Array>(), filtered);
            const reader = stream.readable.getReader();
            const first = await reader.read();
            expect(first.done).toBe(false);
            expect(first.value).toMatchObject({ jsonrpc: '2.0', id: 42 });
            expect((await reader.read()).done).toBe(true);
            // Incremental brace/bracket depth tracking waits until the outer object closes before calling JSON.parse once.
            const acpParseCalls = parseSpy.mock.calls.filter(
                ([raw]) => typeof raw === 'string' && raw.includes('"jsonrpc"'),
            );
            expect(acpParseCalls).toHaveLength(1);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('does not rebuild normalized tool pattern tables on repeated determineToolName calls', () => {
        const transport = createAcpTransportHandlerFromDefinition({
            backendId: 'test-plugin',
            toolNameInference: {
                patterns: [
                    { name: 'read', patterns: ['read_file', 'cat'] },
                    { name: 'edit', patterns: ['write_file', 'patch'] },
                ],
                unknownToolNames: ['generic'],
                investigationToolIdPatterns: ['search'],
                investigationToolKinds: ['search'],
            },
            stderrRules: {
                suppress: [{ includes: ['harmless warning'] }],
            },
        });

        const freezeSpy = vi.spyOn(Object, 'freeze');
        try {
            for (let i = 0; i < 100; i += 1) {
                expect(transport.determineToolName?.('read_file', `call-${i}`, {}, { recentPromptHadChangeTitle: false, toolCallCountSincePrompt: i })).toBe('read');
                expect(transport.extractToolNameFromId?.(`write_file-${i}`)).toBe('edit');
                expect(transport.isInvestigationTool?.(`search-${i}`, 'search')).toBe(true);
                expect(transport.handleStderr?.('harmless warning', { activeToolCalls: new Set(), hasActiveInvestigation: false })).toEqual({ message: null, suppress: true });
            }
            expect(freezeSpy).toHaveBeenCalledTimes(0);
        } finally {
            freezeSpy.mockRestore();
        }
    });
});

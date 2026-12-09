import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { AcpToolCallAccumulator } from './AcpToolCallAccumulator';
import * as identityModule from './identity';
import { LegacyAcpToolRuntime } from './legacy/runtime';
import { nodeToWebStreams } from '../nodeToWebStreams';
import { createAcpFilteredStdoutReadable } from '../createAcpFilteredStdoutReadable';
import { createAcpNdJsonStream } from '../createAcpNdJsonStream';
import { DefaultTransport } from '@/agent/transport/DefaultTransport';

describe('W52-E Pillar 1 & 3 cost contracts: ACP tool-call accumulator, legacy runtime & wire streaming', () => {
    it('avoids recomputing SHA-256 identity and closed-turn keys on updates to an existing tool call', () => {
        const accumulator = new AcpToolCallAccumulator();
        // Close a prior turn so closedTurns is non-empty
        accumulator.observe({
            sessionId: 'sess-w52e',
            turnId: 'turn-0',
            sidechainId: null,
            toolCallId: 'call-0',
            revision: 1,
            observedAtMs: 100,
            source: 'tool_call',
            patch: { title: 'Init', kind: 'execute', status: 'running' },
        });
        accumulator.terminalizeTurn({
            sessionId: 'sess-w52e',
            turnId: 'turn-0',
            status: 'completed',
            revision: 2,
            observedAtMs: 101,
        });

        // Create one active call in turn-1
        accumulator.observe({
            sessionId: 'sess-w52e',
            turnId: 'turn-1',
            sidechainId: null,
            toolCallId: 'call-1',
            revision: 3,
            observedAtMs: 200,
            source: 'tool_call',
            patch: { title: 'Run build', kind: 'execute', status: 'running', rawInput: { command: 'pnpm test' } },
        });

        const identitySpy = vi.spyOn(identityModule, 'createAcpToolIdentity');
        const turnIdentitySpy = vi.spyOn(identityModule, 'createAcpTurnIdentity');
        const jsonStringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (let i = 0; i < 50; i += 1) {
                const emission = accumulator.observe({
                    sessionId: 'sess-w52e',
                    turnId: 'turn-1',
                    sidechainId: null,
                    toolCallId: 'call-1',
                    revision: 4 + i,
                    observedAtMs: 201 + i,
                    source: 'tool_call_update',
                    patch: { status: 'in_progress', rawOutput: `chunk-${i}` },
                });
                expect(emission.kind).toBe('progress');
            }
            // Existing record updates must not recompute SHA-256 identity, closed-turn keys, or JSON.stringify provider keys.
            expect(identitySpy).toHaveBeenCalledTimes(0);
            expect(turnIdentitySpy).toHaveBeenCalledTimes(0);
            expect(jsonStringifySpy).toHaveBeenCalledTimes(0);
        } finally {
            identitySpy.mockRestore();
            turnIdentitySpy.mockRestore();
            jsonStringifySpy.mockRestore();
        }
    });

    it('keeps countActiveCalls O(1) across many active calls and preserves exact counts', () => {
        const accumulator = new AcpToolCallAccumulator();
        for (let c = 0; c < 40; c += 1) {
            accumulator.observe({
                sessionId: 'sess-o1',
                turnId: c < 25 ? 'turn-a' : 'turn-b',
                sidechainId: c % 2 === 0 ? null : 'side-1',
                toolCallId: `call-${c}`,
                revision: c + 1,
                observedAtMs: 1000 + c,
                source: 'tool_call',
                patch: { title: 'Work', status: 'running' },
            });
        }

        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a' })).toBe(25);
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a', sidechainId: null })).toBe(13);
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a', sidechainId: 'side-1' })).toBe(12);
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-b' })).toBe(15);

        // Spy on active Map iteration via Map.prototype.values on the internal active map
        const activeMap = (accumulator as unknown as { active: Map<string, unknown> }).active;
        const valuesSpy = vi.spyOn(activeMap, 'values');
        try {
            for (let i = 0; i < 100; i += 1) {
                expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a', sidechainId: null })).toBe(13);
            }
            expect(valuesSpy).toHaveBeenCalledTimes(0);
        } finally {
            valuesSpy.mockRestore();
        }

        // Terminalizing turn-a updates counts accurately
        accumulator.terminalizeTurn({ sessionId: 'sess-o1', turnId: 'turn-a', status: 'completed', revision: 100, observedAtMs: 2000 });
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a' })).toBe(0);
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-a', sidechainId: null })).toBe(0);
        expect(accumulator.countActiveCalls({ sessionId: 'sess-o1', turnId: 'turn-b' })).toBe(15);
    });

    it('peeks the accumulator at most once per LegacyAcpToolRuntime.handleRawUpdate', () => {
        const runtime = new LegacyAcpToolRuntime({
            sessionId: () => 'sess-leg',
            turnId: () => 'turn-leg',
            sidechainId: null,
            emit: () => {},
            transport: new DefaultTransport('claude'),
            onBecameActive: () => {},
            onBecameIdle: () => {},
        });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-1',
            title: 'Run tests',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { command: 'vitest' },
        });

        const acc = (runtime as unknown as { accumulator: AcpToolCallAccumulator }).accumulator;
        const peekSpy = vi.spyOn(acc, 'peek');
        try {
            for (let i = 0; i < 20; i += 1) {
                runtime.handleRawUpdate({
                    sessionUpdate: 'tool_call_update',
                    toolCallId: 'tc-1',
                    status: 'in_progress',
                    rawOutput: `line-${i}`,
                });
            }
            // Previously called peek() 3x per handleRawUpdate (60 calls); must be <= 1x per update (20 calls).
            expect(peekSpy.mock.calls.length).toBeLessThanOrEqual(20);
        } finally {
            peekSpy.mockRestore();
        }
    });

    it('avoids per-write stdin drain listener churn and avoids byte-copying stdout chunks in nodeToWebStreams', async () => {
        class CountingStdin extends EventEmitter {
            drainOnceCalls = 0;
            override once(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
                if (eventName === 'drain') this.drainOnceCalls += 1;
                return super.once(eventName, listener);
            }
            write(_chunk: Uint8Array, cb: (err?: Error | null) => void): boolean {
                cb(null);
                return true;
            }
            end(cb?: () => void): void { cb?.(); }
            destroy(): void {}
        }

        const stdin = new CountingStdin();
        const sourceBuf = Buffer.from('{"jsonrpc":"2.0","method":"ping"}\n', 'utf8');
        const stdout = new Readable({
            read() {
                this.push(sourceBuf);
                this.push(null);
            },
        });

        const { writable, readable } = nodeToWebStreams(stdin as never, stdout);
        const writer = writable.getWriter();
        const payload = new Uint8Array([1, 2, 3, 4]);
        for (let i = 0; i < 100; i += 1) {
            await writer.write(payload);
        }
        expect(stdin.drainOnceCalls).toBe(0);

        const reader = readable.getReader();
        const first = await reader.read();
        expect(first.done).toBe(false);
        // Zero-copy view shares the backing ArrayBuffer with sourceBuf.
        expect(first.value?.buffer).toBe(sourceBuf.buffer);
        expect(first.value?.byteOffset).toBe(sourceBuf.byteOffset);
        expect(first.value?.byteLength).toBe(sourceBuf.byteLength);
        await writer.close();
    });

    it('avoids Buffer.concat for single-chunk packed NDJSON lines in createAcpFilteredStdoutReadable', async () => {
        const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `tok-${i}` } } },
        })).join('\n') + '\n';
        const chunk = Buffer.from(lines, 'utf8');
        const readable = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(chunk);
                controller.close();
            },
        });

        const concatSpy = vi.spyOn(Buffer, 'concat');
        try {
            const filtered = createAcpFilteredStdoutReadable({
                readable,
                transport: new DefaultTransport('claude'),
            });
            const ndjson = createAcpNdJsonStream(new WritableStream<Uint8Array>(), filtered);
            const reader = ndjson.readable.getReader();
            const out: unknown[] = [];
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                out.push(value);
            }
            expect(out).toHaveLength(40);
            expect(concatSpy).toHaveBeenCalledTimes(0);
        } finally {
            concatSpy.mockRestore();
        }
    });
});

import { describe, expect, it, vi } from 'vitest';
import { formatExecutionRunTranscriptCallId } from '@happier-dev/protocol/execution/runs/index';

import { readTranscriptForExport } from './readTranscriptForExport';

function row(seq: number, text: string, sidechainId: string | null = null) {
    return {
        id: `m${seq}`,
        seq,
        localId: null,
        sidechainId,
        createdAt: 1000 + seq,
        updatedAt: 1000 + seq,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
    };
}

describe('readTranscriptForExport', () => {
    it('uses the supplied provider to export a shell command for an unopened Claude session', async () => {
        const exported = await readTranscriptForExport({
            sessionId: 'unopened-claude-session',
            agentId: 'claude',
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => Response.json({
                messages: [row(1, '<bash-input>pwd</bash-input>')],
                hasMore: false,
            }),
        });
        expect(JSON.parse(exported.text)).toEqual([expect.objectContaining({ text: '!pwd' })]);
    });

    it('requests only selected sequences and omits a selection the Home reports missing', async () => {
        const requested: string[] = [];
        const json = await readTranscriptForExport({
            sessionId: 'session',
            seqs: [7, 23, 7],
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async path => {
                const { search } = new URL(path, 'https://home.example');
                requested.push(search);
                if (search === '?scope=all&includeToolOutput=true&messageSeq=7') {
                    return Response.json({ selectedMessageSeq: 7, messages: [row(7, 'selected')] });
                }
                if (search === '?scope=all&includeToolOutput=true&messageSeq=23') {
                    return Response.json({ error: 'session_message_not_found' }, { status: 404 });
                }
                return Response.json({
                    messages: [row(100, 'unrelated'), row(7, 'selected')],
                    hasMore: false,
                });
            },
        });
        expect(requested).toEqual(['?scope=all&includeToolOutput=true&messageSeq=7', '?scope=all&includeToolOutput=true&messageSeq=23']);
        expect(JSON.parse(json.text)).toEqual([expect.objectContaining({ seq: 7, text: 'selected' })]);
    });

    it('projects a selected promoted answer with the exact result’s marker', async () => {
        const sidechainId = formatExecutionRunTranscriptCallId('side_question', 'selected');
        const marker = {
            ...row(1, ''),
            localId: sidechainId,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'tool-call', id: 'selection-marker', callId: sidechainId, name: 'SubAgentRun',
                input: { runId: 'run_selected', intent: 'side_question', sidechainId },
            } } } },
        };
        const requested: string[] = [];
        const json = await readTranscriptForExport({
            sessionId: 'session',
            seqs: [3],
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async path => {
                const { search } = new URL(path, 'https://home.example');
                requested.push(search);
                return Response.json({
                    selectedMessageSeq: 3,
                    messages: [row(3, 'promoted answer', sidechainId), marker],
                });
            },
        });
        expect(requested).toEqual(['?scope=all&includeToolOutput=true&messageSeq=3']);
        expect(JSON.parse(json.text)).toEqual([expect.objectContaining({ seq: 3, text: 'promoted answer' })]);
    });

    it('keeps ordinary standalone sidechains and omits unpromoted side questions from exports', async () => {
        const json = await readTranscriptForExport({
            sessionId: 'session',
            format: 'json',
            encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => Response.json({ messages: [
                row(4, 'side question answer', 'subagent_run_side_question_0a5'),
                row(3, 'ordinary sidechain', 'subagent_run_0a4'),
                row(2, 'main chat'),
            ], nextBeforeSeq: null, hasMore: false }),
        });
        expect(JSON.parse(json.text)).toEqual([
            expect.objectContaining({ text: 'main chat' }),
            expect.objectContaining({ text: 'ordinary sidechain' }),
        ]);
    });

    it('saves an indexed encrypted Side Question marker without reading historical Tool pages', async () => {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const sessionId = 'session';
        await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));
        const reader = encryption.getSessionEncryption(sessionId)!;
        const markerId = formatExecutionRunTranscriptCallId('side_question', 'selected');
        const marker = {
            ...row(1, ''),
            localId: markerId,
            content: { t: 'encrypted', c: await reader.encryptRaw({
                role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                    type: 'tool-call', id: markerId, callId: markerId, name: 'SubAgentRun',
                    input: { runId: 'run_selected', intent: 'side_question', sidechainId: markerId },
                } },
            }) },
        };
        const requested: string[] = [];
        const projection = await readTranscriptForExport({
            sessionId, seqs: [1], format: 'json', encryptionMode: 'e2ee',
            getSessionEncryption: () => reader,
            request: async path => {
                const { search } = new URL(path, 'https://home.example');
                requested.push(search);
                if (search !== '?scope=all&includeToolOutput=true&messageSeq=1') return new Response(null, { status: 409 });
                return Response.json({ selectedMessageSeq: 1, messages: [marker] });
            },
        }).catch(error => ({ error: String(error) }));
        expect(requested).toEqual(['?scope=all&includeToolOutput=true&messageSeq=1']);
        expect(projection).not.toHaveProperty('historicalToolFallbackUsed');
        expect(projection).not.toHaveProperty('selectedToolContextIncomplete');
        expect(projection).toHaveProperty('text');
        if ('text' in projection) expect(JSON.parse(projection.text)).toMatchObject([
            { seq: 1, role: 'tool', tool: { name: 'SubAgentRun' } },
        ]);
    });

    it('opens a whole encrypted page in one batch, because each batch can cost one key history read', async () => {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const sessionId = 'session';
        await encryption.initializeSessions(new Map([[sessionId, null]]));
        const reader = encryption.getSessionEncryption(sessionId)!;
        const messages = await Promise.all(Array.from({ length: 20 }, async (_, index) => ({
            ...row(20 - index, ''),
            content: { t: 'encrypted', c: await reader.encryptRaw({ role: 'user', content: { type: 'text', text: `text ${20 - index}` } }) },
        })));
        const openPage = vi.spyOn(reader, 'decryptMessages');
        const json = await readTranscriptForExport({
            sessionId, format: 'json', encryptionMode: 'e2ee', getSessionEncryption: () => reader,
            request: async () => Response.json({ messages, nextBeforeSeq: null, hasMore: false }),
        });
        expect(JSON.parse(json.text)).toHaveLength(20);
        expect(openPage.mock.calls.map(([page]) => page.length)).toEqual([20]);
    });

    it('opens a historical encrypted Tool call and its opaque result from different pages', async () => {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const sessionId = 'session';
        await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(8)]]));
        const reader = encryption.getSessionEncryption(sessionId)!;
        const callId = 'verifiable-tool-pair';
        const encryptedRow = async (seq: number, localId: string, data: object, version = 1000 + seq, stream?: object) => ({
            ...row(seq, ''), localId, updatedAt: version,
            content: { t: 'encrypted', c: await reader.encryptRaw({
                role: 'agent', content: { type: 'acp', agentId: 'claude', data }, ...(stream && { meta: { happierStreamSegmentV1: stream } }),
            }) },
        });
        // Produced by createAcpToolIdentity for session / historical-turn / no sidechain / callId.
        const callLocalId = 'acp-call-v1:6SCPxJBjSZyKsKr2nRuTigqpJ-IWhAECPdhpw7GOJSo';
        const resultLocalId = 'acp-result-v1:Zfi4qcUlrS6LvLrb5H--SqSSlqkwcwPF-62LEWlbvSA';
        const call = await encryptedRow(7, callLocalId, {
            type: 'tool-call', id: callLocalId, callId, name: 'Read', input: { file_path: 'history.txt' },
        });
        const result = await encryptedRow(5000, resultLocalId, {
            type: 'tool-result', id: resultLocalId, callId, output: 'historical Tool output',
        });
        // An exact absence remains authoritative even if history includes the row later.
        const between = await encryptedRow(4000, 'later-visible', { type: 'message', message: 'outside the admitted selection' });
        const stream = (text: string, updatedAtMs: number) => encryptedRow(4500, 'selected-stream', {
            type: 'message', message: text,
        }, updatedAtMs, {
            v: 1, segmentKind: 'assistant', segmentLocalId: 'selected-stream',
            segmentState: 'streaming', startedAtMs: 5500, updatedAtMs,
        });
        const selectedText = await stream('Exact selected text', 5500);
        const laterText = await stream('Exact selected text with later content', 5501);
        const cursors: Array<string | null> = [];
        const json = await readTranscriptForExport({
            sessionId, seqs: [7, 4000, 4500], format: 'json', encryptionMode: 'e2ee',
            getSessionEncryption: () => reader,
            request: async path => {
                const { searchParams } = new URL(path, 'https://home.example');
                const selection = searchParams.get('messageSeq');
                if (selection !== null) {
                    cursors.push(`exact:${selection}`);
                    if (selection === '4000') {
                        return Response.json({ error: 'session_message_not_found' }, { status: 404 });
                    }
                    if (selection === '4500') {
                        return Response.json({ selectedMessageSeq: 4500, messages: [selectedText] });
                    }
                    expect(selection).toBe('7');
                    return Response.json({ selectedMessageSeq: 7, messages: [call] });
                }
                const cursor = searchParams.get('beforeSeq');
                cursors.push(cursor);
                if (cursor === null) return Response.json({ messages: [result], nextBeforeSeq: 5000, hasMore: true });
                if (cursor === '5000') return Response.json({ messages: [laterText, between], nextBeforeSeq: 4000, hasMore: true });
                expect(cursor).toBe('4000');
                return Response.json({ messages: [call], nextBeforeSeq: null, hasMore: false });
            },
        });
        expect(cursors).toEqual(['exact:7', 'exact:4000', 'exact:4500', null, '5000', '4000']);
        expect(json).toMatchObject({ historicalToolFallbackUsed: true });
        expect(json.selectedToolContextIncomplete).toBeUndefined();
        expect(JSON.parse(json.text)).toMatchObject([{
            seq: 7, role: 'tool', tool: { name: 'Read', result: 'historical Tool output' },
        }, { seq: 4500, text: 'Exact selected text' }]);
    });

    it('refuses a predecessor Home’s regular page without an exact selection echo', async () => {
        const paths: string[] = [];
        await expect(readTranscriptForExport({
            sessionId: 'session', seqs: [7], format: 'json', encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async path => {
                paths.push(path);
                return Response.json({ messages: [row(100, 'unrelated'), row(7, 'selected')], hasMore: true });
            },
        })).rejects.toThrow('This Home cannot read exact transcript selections');
        expect(paths).toEqual(['/v1/sessions/session/messages?scope=all&includeToolOutput=true&messageSeq=7']);
    });

    it('fails the transcript when an older page is rate limited', async () => {
        const requested: string[] = [];
        await expect(readTranscriptForExport({
            sessionId: 'session', format: 'json', encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async path => {
                const { search } = new URL(path, 'https://home.example');
                requested.push(search);
                if (requested.length === 1) return Response.json({ messages: [row(3, 'newest')], nextBeforeSeq: 3, hasMore: true });
                return new Response(null, { status: 429 });
            },
        })).rejects.toThrow('Could not read transcript (HTTP 429)');
        expect(requested).toEqual([
            '?scope=all&includeToolOutput=true',
            '?scope=all&includeToolOutput=true&beforeSeq=3',
        ]);
    });

    it('reports an incomplete plaintext Tool projection without paging unrelated history', async () => {
        const requested: string[] = [];
        const toolCall = {
            ...row(7, ''),
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'tool-call', id: 'tool-call', callId: 'tool-call', name: 'Read', input: { file_path: 'history.txt' },
            } } } },
        };
        const selection = await readTranscriptForExport({
            sessionId: 'session', seqs: [7], format: 'json', encryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async path => {
                requested.push(new URL(path, 'https://home.example').search);
                return Response.json({ selectedMessageSeq: 7, messages: [toolCall] });
            },
        });
        expect(requested).toEqual(['?scope=all&includeToolOutput=true&messageSeq=7']);
        expect(selection).toMatchObject({ selectedToolContextIncomplete: true });
        expect(selection.historicalToolFallbackUsed).toBeUndefined();
        expect(JSON.parse(selection.text)).toMatchObject([{ seq: 7, role: 'tool', tool: { name: 'Read' } }]);
    });
});

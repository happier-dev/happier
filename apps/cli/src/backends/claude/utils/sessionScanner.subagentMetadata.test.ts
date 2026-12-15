import { readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createSessionScanner } from './sessionScanner';
import type { RawJSONLines } from '../types';

// Count filesystem payload reads while retaining the actual scanner, resolver, and disk contents.
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        readFileSync: vi.fn(actual.readFileSync),
        readdirSync: vi.fn(actual.readdirSync),
        statSync: vi.fn(actual.statSync),
    };
});

it('reads each changed subagent metadata file once across pending misses and imports late matches before filename guesses', async () => {
    const project = await mkdtemp(join(tmpdir(), 'claude-scanner-meta-'));
    const sessionId = '55555555-5555-4555-8555-555555555555';
    const transcriptPath = join(project, sessionId + '.jsonl');
    const dir = join(project, sessionId, 'subagents');
    const metadata = (id: string) => join(dir, 'agent-' + id + '.meta.json');
    const transcript = (id: string) => writeFile(join(dir, 'agent-' + id + '.jsonl'), JSON.stringify({
        type: 'assistant', uuid: 'row-' + id, isSidechain: true, agentId: id,
        message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
    }) + '\n');
    const messages: RawJSONLines[] = [];
    const readPaths = () => vi.mocked(readFileSync).mock.calls
        .map(([path]) => String(path)).filter(path => path.startsWith(dir) && path.endsWith('.meta.json')).sort();
    const clearMeasurements = () => {
        vi.mocked(readFileSync).mockClear();
        vi.mocked(readdirSync).mockClear();
        vi.mocked(statSync).mockClear();
    };
    const expectOnePassAtMost = () => {
        const listings = vi.mocked(readdirSync).mock.calls.filter(([path]) => String(path) === dir);
        expect(listings.length).toBeLessThanOrEqual(1);
        const stats = vi.mocked(statSync).mock.calls.map(([path]) => String(path))
            .filter(path => path.startsWith(dir) && path.endsWith('.meta.json'));
        expect(stats).toHaveLength(new Set(stats).size);
    };
    const ids = Array.from({ length: 23 }, (_, i) => 'pending-' + i);
    const siblings = Array.from({ length: 12 }, (_, i) => 'other-' + i);
    let scanner: Awaited<ReturnType<typeof createSessionScanner>> | undefined;
    try {
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '');
        scanner = await createSessionScanner({
            sessionId, transcriptPath, workingDirectory: project, claudeConfigDir: project,
            onMessage: message => { messages.push(message); },
        });
        const collector = scanner.subagentFileCollector;
        clearMeasurements();
        collector.observe({
            type: 'assistant', session_id: sessionId,
            message: { role: 'assistant', content: ids.map(id => ({ type: 'tool_use', name: 'Agent', id, input: {} })) },
        });
        expectOnePassAtMost();
        await Promise.all(siblings.map(id => writeFile(metadata(id), JSON.stringify({ toolUseId: id }))));
        await writeFile(metadata('partial'), '{"toolUseId":');
        await writeFile(metadata('rewrite'), JSON.stringify({ toolUseId: 'missing-2' }));
        // Give the original an unambiguous old timestamp even on coarse filesystems.
        await utimes(metadata('rewrite'), 100, 100);
        clearMeasurements();
        await collector.syncAll();
        expect(readPaths()).toEqual([...siblings, 'partial', 'rewrite'].map(metadata).sort());
        expectOnePassAtMost();
        clearMeasurements();
        await collector.syncAll();
        expect(readPaths()).toEqual([]);
        expectOnePassAtMost();
        expect(messages).toEqual([]);

        await transcript('partial');
        await transcript('pending-0');
        await writeFile(metadata('partial'), JSON.stringify({ toolUseId: 'pending-0' }));
        await writeFile(metadata('late'), JSON.stringify({ toolUseId: 'pending-1' }));
        await collector.syncAll();
        expect(readPaths()).toEqual([metadata('late'), metadata('partial')]);
        expect(messages).toMatchObject([{ uuid: 'row-partial', sidechainId: 'pending-0' }]);

        clearMeasurements();
        await transcript('late');
        await collector.syncAll();
        expect(readPaths()).toEqual([]);
        expect(messages).toMatchObject([
            { uuid: 'row-partial', sidechainId: 'pending-0' },
            { uuid: 'row-late', sidechainId: 'pending-1' },
        ]);

        await transcript('rewrite');
        await collector.syncAll();
        expect(readPaths()).toEqual([]);
        await writeFile(metadata('rewrite'), JSON.stringify({ toolUseId: 'pending-2' }));
        await collector.syncAll();
        expect(readPaths()).toEqual([metadata('rewrite')]);
        expect(messages.at(-1)).toMatchObject({ uuid: 'row-rewrite', sidechainId: 'pending-2' });
    } finally {
        await scanner?.cleanup();
        await rm(project, { recursive: true, force: true });
    }
});

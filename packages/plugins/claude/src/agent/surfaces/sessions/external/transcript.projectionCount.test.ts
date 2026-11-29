import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const counters = vi.hoisted(() => ({ classify: 0, correlate: 0 }));

vi.mock('../../../transcripts/nativeSemanticProjection.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../transcripts/nativeSemanticProjection.js')>();
    return {
        ...actual,
        classifyClaudeNativeTranscriptRow: (...args: Parameters<typeof actual.classifyClaudeNativeTranscriptRow>) => {
            counters.classify += 1;
            return actual.classifyClaudeNativeTranscriptRow(...args);
        },
    };
});

vi.mock('../../../transcripts/toolUseNames.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../transcripts/toolUseNames.js')>();
    return {
        ...actual,
        correlateClaudeCodeModeTranscriptRow: ((...args: Parameters<typeof actual.correlateClaudeCodeModeTranscriptRow>) => {
            counters.correlate += 1;
            return actual.correlateClaudeCodeModeTranscriptRow(...args);
        }) as typeof actual.correlateClaudeCodeModeTranscriptRow,
    };
});

const { pageClaudeExternalSessionTranscript } = await import('./transcript.js');

const roots: string[] = [];

afterEach(async () => {
    while (roots.length > 0) {
        const root = roots.pop();
        if (root) await rm(root, { recursive: true, force: true });
    }
    counters.classify = 0;
    counters.correlate = 0;
});

describe('Claude external terminal transcript projection cost contract', () => {
    it('classifies and correlates each streamed terminal JSONL row once while preserving REPL attribution', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-claude-projection-count-'));
        roots.push(root);
        const configDir = join(root, '.claude');
        const projectId = 'count-project';
        const remoteSessionId = 'count-session';
        const projectDir = join(configDir, 'projects', projectId);
        await mkdir(projectDir, { recursive: true });

        const rows = [
            {
                type: 'assistant',
                uuid: 'u-1',
                timestamp: '2026-06-08T00:00:01.000Z',
                message: {
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'toolu_repl_1', name: 'REPL', input: { code: 'console.log(1)' } }],
                },
            },
            {
                type: 'assistant',
                uuid: 'u-2',
                timestamp: '2026-06-08T00:00:02.000Z',
                message: {
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'repl_inner_1', name: 'Read', input: { file_path: '/tmp/a.txt' } }],
                },
            },
            {
                type: 'user',
                uuid: 'u-3',
                timestamp: '2026-06-08T00:00:03.000Z',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_repl_1', content: '1' }],
                },
            },
            {
                type: 'assistant',
                uuid: 'u-4',
                timestamp: '2026-06-08T00:00:04.000Z',
                message: {
                    role: 'assistant',
                    content: [{ type: 'text', text: 'Done.' }],
                },
            },
        ];
        await writeFile(join(projectDir, `${remoteSessionId}.jsonl`), `${rows.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf8');

        counters.classify = 0;
        counters.correlate = 0;
        const page = await pageClaudeExternalSessionTranscript({
            source: { kind: 'claudeConfig', configDir, projectId },
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } as NodeJS.ProcessEnv,
            providerSessionId: remoteSessionId,
            direction: 'newer',
            projection: 'terminal',
            maxBytes: 64 * 1024,
            maxItems: 20,
        });

        expect(page.truncated ?? false).toBe(false);
        const acpData = page.items
            .map(item => (item.raw.role === 'agent' && item.raw.content.type === 'acp' ? item.raw.content.data : null))
            .filter(Boolean);
        expect(acpData).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'tool-call', callId: 'toolu_repl_1', name: 'Script' }),
            expect.objectContaining({ type: 'tool-call', callId: 'repl_inner_1', name: 'Read', sidechainId: 'toolu_repl_1' }),
            expect.objectContaining({ type: 'tool-result', callId: 'toolu_repl_1', output: { output: '1' } }),
            expect.objectContaining({ type: 'message', message: 'Done.' }),
        ]));

        // Each streamed terminal row must be classified once (not 2x) and REPL-correlated once (not 3x).
        expect(counters.classify).toBe(rows.length);
        expect(counters.correlate).toBe(rows.length);
    });
});

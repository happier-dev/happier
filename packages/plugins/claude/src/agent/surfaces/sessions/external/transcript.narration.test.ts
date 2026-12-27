import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { pageClaudeExternalSessionTranscript, readAfterClaudeExternalSessionTranscript } from './transcript.js';

it('requires the assistant row to mark progress even when its matching API request says updates', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-narration-'));
    try {
        const projectId = 'progress';
        const providerSessionId = 'local-session';
        const directory = join(configDir, 'projects', projectId);
        await mkdir(directory, { recursive: true });
        const file = join(directory, `${providerSessionId}.jsonl`);
        const opts = { source: { kind: 'claudeConfig' as const, configDir, projectId },
            env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir }, providerSessionId, maxBytes: 64 * 1024, maxItems: 10 };
        const line = (row: unknown) => JSON.stringify(row) + '\n';
        // Shape recorded from Claude Code 2.1.358 against the loopback API.
        await writeFile(file, line({ type: 'api-request', id: 'updates-request', sessionId: providerSessionId,
            params: { thinking: { display: 'updates' } } }));
        const initial = await pageClaudeExternalSessionTranscript({ ...opts, direction: 'newer', projection: 'terminal' });
        expect(initial.tailCursor).toBeTruthy();
        await appendFile(file, line({
            type: 'assistant', uuid: 'progress-block', thinkingDisplay: 'updates', sessionId: providerSessionId,
            message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [
                { type: 'thinking', thinking: 'Checking the configuration.', signature: '' },
            ] },
        }) + line({
            type: 'assistant', uuid: 'unmarked-block', requestRef: 'updates-request', sessionId: providerSessionId,
            message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [
                { type: 'thinking', thinking: 'Unmarked fixture thought.', signature: '' },
            ] },
        }) + line({
            type: 'assistant', uuid: 'tool', sessionId: providerSessionId,
            message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [
                { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/fixture' } },
            ] },
        }));
        const followed = await readAfterClaudeExternalSessionTranscript({ ...opts, cursor: initial.tailCursor!, projection: 'terminal' });
        const reopened = await pageClaudeExternalSessionTranscript({ ...opts, direction: 'older' });
        for (const page of [followed, reopened]) {
            const rows = page.items.flatMap(item => item.raw.role === 'agent' && item.raw.content.type === 'acp'
                ? [item.raw.content.data] : []);
            expect(rows).toEqual([
                expect.objectContaining({ type: 'message', message: 'Checking the configuration.', phase: 'commentary' }),
                expect.objectContaining({ type: 'thinking', text: 'Unmarked fixture thought.' }),
                expect.objectContaining({ type: 'tool-call', callId: 'read' }),
            ]);
        }
    } finally { await rm(configDir, { recursive: true, force: true }); }
});

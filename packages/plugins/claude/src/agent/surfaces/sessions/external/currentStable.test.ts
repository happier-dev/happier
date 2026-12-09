import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it } from 'vitest';

import { CLAUDE_PLUGIN } from '../../../../manifest.js';

it('pages and follows Claude Code 2.1.339 turns without publishing native route records', async () => {
    // Both chunks come from the same CLI session. Preserve routing records,
    // conversation rows and the attachment chain with private text removed.
    const initial = await readFile(new URL('./__fixtures__/claude-2.1.339-initial.jsonl', import.meta.url), 'utf8');
    const append = await readFile(new URL('./__fixtures__/claude-2.1.339-append.jsonl', import.meta.url), 'utf8');
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-2.1.339-'));
    const projectId = '-workspace';
    const remoteSessionId = '149ed0c6-4f55-40b9-8df8-cbdf7e172f91';
    const projectDir = join(configDir, 'projects', projectId);
    const file = join(projectDir, `${remoteSessionId}.jsonl`);
    const kit = await createPluginTestkit({ manifest: CLAUDE_PLUGIN.manifest, module: { activate: CLAUDE_PLUGIN.activate } });
    try {
        await mkdir(projectDir, { recursive: true });
        await writeFile(file, initial);
        const reader = kit.registration('agents', 'claude')?.externalSessions;
        if (!reader) throw new Error('Claude External Sessions contribution is missing');
        const request = {
            source: { kind: 'claudeConfig', configDir, projectId },
            signal: new AbortController().signal,
            deadlineAtMs: Date.now() + 30_000,
            maxItems: 40,
            maxSerializedBytes: 64 * 1024,
        };
        const browse = await reader.listCandidates(request);
        const candidate = browse.ok && browse.value.candidates.find(item => item.remoteSessionId === remoteSessionId);
        if (!candidate) throw new Error('Claude did not discover the native fixture');
        const link = await reader.resolveLinkIdentity?.({ ...request, ...candidate });
        if (!link?.ok) throw new Error('Claude did not link the native fixture');
        const transcript = { ...request, remoteSessionId, source: link.value.source, linkData: link.value.linkData };
        const page = await reader.pageTranscript({ ...transcript, direction: 'older' });
        if (!page.ok || !page.value.tailCursor) throw new Error('Claude did not page the native fixture');
        expect(page.value.items).toHaveLength(2);
        expect(page.value.diagnostics ?? []).toEqual([]);
        expect(JSON.stringify(page.value.items)).toContain('EXTERNAL_READER_REPLY_FIRST');
        expect(JSON.stringify(page.value.items)).toContain('EXTERNAL_READER_CAPTURE_FIRST');

        await appendFile(file, append);
        const follow = await reader.readAfterTranscript?.({ ...transcript, cursor: page.value.tailCursor });
        if (!follow?.ok || follow.value.outcome !== 'advanced') throw new Error('Claude did not follow the native append');
        expect(follow.value.items).toHaveLength(2);
        expect(follow.value.diagnostics).toEqual([
            expect.objectContaining({ code: 'non_transcript_record_skipped', severity: 'benign' }),
        ]);
        expect(JSON.stringify(follow.value.items)).toContain('EXTERNAL_READER_REPLY_SECOND');
        expect(JSON.stringify(follow.value.items)).toContain('EXTERNAL_READER_CAPTURE_SECOND');
    } finally {
        await kit.dispose();
        await rm(configDir, { recursive: true, force: true });
    }
});

import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { expect, it } from 'vitest';

import { PI_PLUGIN } from '../../manifest.js';

it('imports and follows Pi 1.8.0 native turns without publishing the saved system context', async () => {
  // The installed CLI wrote both turns and resumed the same file. The workspace
  // and system context text were redacted, preserving the original row shape.
  const initial = await readFile(new URL('./__fixtures__/pi-1.8.0-initial.jsonl', import.meta.url), 'utf8');
  const append = await readFile(new URL('./__fixtures__/pi-1.8.0-append.jsonl', import.meta.url), 'utf8');
  const id = '01a25a3c-9c34-7255-82c0-e768bcea8211';
  const agentDir = await mkdtemp(join(tmpdir(), 'happier-pi-1.8.0-'));
  const sessionRoot = join(agentDir, 'sessions', '--workspace--');
  const file = join(sessionRoot, `2026-12-09T09-57-31-316Z_${id}.jsonl`);
  const kit = await createPluginTestkit({ manifest: PI_PLUGIN.manifest, module: { activate: PI_PLUGIN.activate } });
  try {
    await mkdir(sessionRoot, { recursive: true });
    await writeFile(file, initial);
    const contribution = kit.registration('agents', 'pi')?.externalSessions;
    if (!contribution) throw new Error('Pi External Sessions contribution is missing');
    const request = {
      source: { kind: 'piAgentDir', agentDir },
      signal: new AbortController().signal,
      deadlineAtMs: Date.now() + 30_000,
      maxItems: 40,
      maxSerializedBytes: 64 * 1024,
    };
    const browse = await contribution.listCandidates(request);
    const selected = browse.ok && browse.value.candidates.find(candidate => candidate.remoteSessionId === id);
    if (!selected) throw new Error('Pi did not discover the native fixture');
    const link = await contribution.resolveLinkIdentity?.({ ...request, ...selected });
    if (!link?.ok) throw new Error('Pi did not resolve the selected fixture');
    const transcript = { ...request, source: link.value.source, linkData: link.value.linkData, remoteSessionId: id };
    const page = await contribution.pageTranscript({ ...transcript, direction: 'older' });
    if (!page.ok || !page.value.tailCursor) throw new Error('Pi did not read the initial transcript');
    expect(page.value.items).toHaveLength(2);
    expect(page.value.diagnostics ?? []).toEqual([]);
    expect(JSON.stringify(page.value.items)).toContain('EXTERNAL_READER_REPLY_FIRST');
    expect(JSON.stringify(page.value.items)).not.toContain('REDACTED_CONTEXT');

    await appendFile(file, append);
    const follow = await contribution.readAfterTranscript?.({ ...transcript, cursor: page.value.tailCursor });
    if (!follow?.ok || follow.value.outcome !== 'advanced') throw new Error('Pi did not follow the native append');
    expect(follow.value.items).toHaveLength(2);
    expect(JSON.stringify(follow.value.items)).toContain('EXTERNAL_READER_REPLY_SECOND');
    expect(follow.value.diagnostics ?? []).toEqual([]);
  } finally {
    await kit.dispose();
    await rm(agentDir, { recursive: true, force: true });
  }
});

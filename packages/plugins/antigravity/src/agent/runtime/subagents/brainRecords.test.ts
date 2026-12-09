import { appendFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { createAntigravityTranscriptModelReader, resolveAntigravityConversationRecordsDir } from './brainRecords.js';

const CONVERSATION = '84c22f3a-6377-480c-a1e2-3891dbeceaa0';

it('reads a transcript step whose multi-byte text was appended across two reads', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'agy-transcript-'));
  try {
    const dir = join(resolveAntigravityConversationRecordsDir(profile, CONVERSATION)!, 'logs');
    await mkdir(dir, { recursive: true });
    const transcript = join(dir, 'transcript.jsonl');
    await appendFile(transcript, `${JSON.stringify({ type: 'USER_INPUT', content: 'hi' })}\n`);
    const reader = createAntigravityTranscriptModelReader(profile, CONVERSATION);
    expect(reader.read()).toBeNull();

    const step = Buffer.from(`${JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'café', model: 'model-é' })}\n`, 'utf8');
    // agy is still writing the step: the first read ends inside the two bytes of the model's 'é'.
    const cut = step.lastIndexOf(Buffer.from('é', 'utf8')) + 1;
    await appendFile(transcript, step.subarray(0, cut));
    expect(reader.read()).toBeNull();
    await appendFile(transcript, step.subarray(cut));
    expect(reader.read()).toBe('model-é');
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

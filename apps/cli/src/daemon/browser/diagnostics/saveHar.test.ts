import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { writeReviewedHar } from './saveHar';

it('replaces a reviewed recording only when the file still matches the press-time hash', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-har-'));
    const recordingFile = 'answers.har';
    const path = join(rootPath, recordingFile);
    try {
        const first = await writeReviewedHar({ rootPath, recordingFile, bytes: 'old recording' });
        if (!('hash' in first)) throw new Error('Expected the first recording to be created');

        await writeFile(path, 'someone else’s recording');
        await expect(writeReviewedHar({ rootPath, recordingFile, bytes: 'new recording', expectedHash: first.hash }))
            .resolves.toMatchObject({ ok: false, errorCode: 'hash_mismatch' });
        expect(await readFile(path, 'utf8')).toBe('someone else’s recording');

        await writeFile(path, 'old recording');
        await expect(writeReviewedHar({ rootPath, recordingFile, bytes: 'new recording', expectedHash: first.hash }))
            .resolves.toMatchObject({ recordingFile });
        expect(await readFile(path, 'utf8')).toBe('new recording');
    } finally { await rm(rootPath, { recursive: true, force: true }); }
});

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { commitGuardedFileReplace } from '../../../../apps/cli/src/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { bindAdmittedDocument } from '../src/admittedDocument';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

it('reopens accepted bytes and refuses retrying an earlier edit over a newer workspace file', async () => {
    const directory = await mkdtemp(join(import.meta.dirname, '.editor-fixture-'));
    try {
        const path = join(directory, 'Draft.docx');
        const original = Buffer.from('original edition');
        const edited = Buffer.from('accepted edit');
        const newer = Buffer.from('a newer workspace edit');
        const readHead = async () => {
            const hash = sha256(await readFile(path));
            return { revision: hash, sha256: hash };
        };
        await writeFile(path, original);
        const document = bindAdmittedDocument({
            openedBytes: await readFile(path),
            openedHead: await readHead(),
            signal: new AbortController().signal,
            isRequesterCurrent: () => true,
            async write(bytes, expected) {
                const result = await commitGuardedFileReplace({ destPath: path, expectation: expected.sha256, source: { kind: 'bytes', bytes } });
                if (!result.success) return { ok: false, reason: result.errorCode };
                return { ok: true, head: { revision: result.hash, sha256: result.hash } };
            },
        });
        expect(await document.save(edited)).toEqual({ ok: true, head: { revision: sha256(edited), sha256: sha256(edited) } });
        expect(await readFile(path)).toEqual(edited);
        expect((await document.save(edited)).ok).toBe(true);

        await writeFile(path, newer);
        await expect(document.save(edited)).resolves.toEqual({ ok: false, reason: 'hash_mismatch' });
        expect(await readFile(path)).toEqual(newer);
    } finally {
        await rm(directory, { recursive: true });
    }
});

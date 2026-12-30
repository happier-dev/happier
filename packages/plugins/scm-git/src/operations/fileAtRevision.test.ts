import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScmFileAtRevisionRequest } from '@happier-dev/plugin-sdk/scm';
import { ScmDiffFileRequestSchema, ScmFileAtRevisionRequestSchema } from '@happier-dev/protocol/scm';
import { resolveBackendCommandMaxOutputBytes } from '@happier-dev/plugin-sdk/scm/backend';

import { createGitScmBackendRuntimeRegistration } from '../backend.js';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
let root: string;
const roots: string[] = [];
const expected = (bytes: Buffer) => ({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') });

async function read(request: Omit<ScmFileAtRevisionRequest, 'cwd'>, cwd = root, options?: { repoRoot: string; fetchMissingCommit?: true }) {
    const handler = createGitScmBackendRuntimeRegistration().handlers.read?.fileAtRevision;
    expect(handler, 'Git must register a real base-revision byte reader').toBeTypeOf('function');
    if (!handler) throw new Error('Missing base-revision byte reader');
    return runWithRealGitScmRuntime(() => handler({ context: { cwd, projectKey: root,
        detection: { isRepo: true, rootPath: options?.repoRoot ?? root, mode: '.git' } }, request: { ...request, cwd }, fetchMissingCommit: options?.fetchMissingCommit, signal: new AbortController().signal }));
}

describe('Git file-at-revision bytes through backend registration and the real process boundary', () => {
    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-file-at-revision-'));
        roots.push(root);
        git(root, ['init', '--quiet']);
        git(root, ['config', 'user.name', 'Blob Fixture']);
        git(root, ['config', 'user.email', 'blob@example.test']);
        git(root, ['config', 'core.autocrlf', 'false']);
    });
    afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

    it.each(['included', 'both', 'pending'] as const)('preserves both sides of a renamed file in the %s layer', async (area) => {
        const before = Array.from({ length: 30 }, (_, i) => `Fixture line ${i + 1}\n`).join('');
        await writeFile(join(root, 'a.txt'), before);
        git(root, ['add', 'a.txt']);
        git(root, ['commit', '--quiet', '-m', 'before rename']);
        git(root, ['mv', 'a.txt', 'renamed.txt']);
        await writeFile(join(root, 'renamed.txt'), before.replace('Fixture line 11\n', 'Fixture edited rename line\n'));
        if (area !== 'pending') git(root, ['add', 'renamed.txt']);
        const handler = createGitScmBackendRuntimeRegistration().handlers.read?.diffFile;
        if (!handler) throw new Error('Missing registered file diff reader');
        const request = ScmDiffFileRequestSchema.parse({ path: 'renamed.txt', previousPath: 'a.txt', area });
        const result = await runWithRealGitScmRuntime(() => handler({ context: { cwd: root, projectKey: root,
            detection: { isRepo: true, rootPath: root, mode: '.git' } }, request }));
        expect(result.success).toBe(true);
        const beforePath = area === 'pending' ? 'renamed.txt' : 'a.txt';
        expect(result.diff).toContain(`--- a/${beforePath}\n+++ b/renamed.txt`);
        expect(result.diff).toContain('-Fixture line 11\n+Fixture edited rename line');
        expect(result.diff).not.toContain('+Fixture line 1\n');
        expect(await read({ path: beforePath, selector: { side: 'before', area } })).toEqual(expected(Buffer.from(before)));
    });

    it('distinguishes HEAD, index and working-tree bytes, preserving binary bytes and full SHA256', async () => {
        const path = 'photo.bin';
        const committed = Buffer.from([0, 255, 128, 13, 10, 1]);
        const staged = Buffer.from([0, 254, 129, 10, 2]);
        await writeFile(join(root, path), committed);
        git(root, ['add', '--', path]);
        git(root, ['commit', '--quiet', '-m', 'before']);
        const blobId = git(root, ['rev-parse', 'HEAD:photo.bin']);
        await writeFile(join(root, path), staged);
        git(root, ['add', '--', path]);
        await writeFile(join(root, path), 'working tree differs');
        expect(await read({ path, selector: { side: 'before', area: 'pending' } })).toEqual(expected(staged));
        for (const area of ['included', 'both'] as const) {
            expect(await read({ path, selector: { side: 'before', area } })).toEqual(expected(committed));
        }
        expect(await read({ path, selector: { blobId } })).toEqual(expected(committed));
    });

    it('reads a pinned commit after HEAD advances and ignores replacement refs', async () => {
        await writeFile(join(root, 'file.bin'), 'first');
        git(root, ['add', 'file.bin']);
        git(root, ['commit', '--quiet', '-m', 'first']);
        const commit = git(root, ['rev-parse', 'HEAD']);
        await writeFile(join(root, 'file.bin'), 'second');
        git(root, ['add', 'file.bin']);
        git(root, ['commit', '--quiet', '-m', 'second']);
        git(root, ['replace', commit, git(root, ['rev-parse', 'HEAD'])]);
        await writeFile(join(root, 'file.bin'), 'working tree');
        const request = ScmFileAtRevisionRequestSchema.parse({ path: 'file.bin', selector: { commit } });
        expect(await read(request)).toEqual(expected(Buffer.from('first')));
    });

    it('can fetch a newer base commit without moving the clone HEAD or remote-tracking ref', async () => {
        await writeFile(join(root, 'suite.yaml'), 'old');
        git(root, ['add', 'suite.yaml']);
        git(root, ['commit', '--quiet', '-m', 'old']);
        const old = git(root, ['rev-parse', 'HEAD']);
        const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
        const cloneParent = await mkdtemp(join(tmpdir(), 'happier-file-at-revision-clone-'));
        roots.push(cloneParent);
        const clone = join(cloneParent, 'checkout');
        git(cloneParent, ['clone', '--quiet', '--no-local', root, clone]);

        await writeFile(join(root, 'suite.yaml'), 'newer base');
        git(root, ['add', 'suite.yaml']);
        git(root, ['commit', '--quiet', '-m', 'newer base']);
        const commit = git(root, ['rev-parse', 'HEAD']);
        const request = { path: 'suite.yaml', selector: { commit } };

        expect(await read(request, clone, { repoRoot: clone })).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
        expect(await read(request, clone, { repoRoot: clone, fetchMissingCommit: true })).toEqual(expected(Buffer.from('newer base')));
        expect(git(clone, ['rev-parse', 'HEAD'])).toBe(old);
        expect(git(clone, ['rev-parse', `refs/remotes/origin/${branch}`])).toBe(old);
    });

    it('keeps HEAD replacement selection separate from a pinned immutable blob read', async () => {
        const original = Buffer.from('original A');
        const current = Buffer.from('current B');
        await writeFile(join(root, 'file.bin'), original);
        git(root, ['add', 'file.bin']);
        git(root, ['commit', '--quiet', '-m', 'A']);
        const firstCommit = git(root, ['rev-parse', 'HEAD']);
        await writeFile(join(root, 'file.bin'), current);
        git(root, ['add', 'file.bin']);
        git(root, ['commit', '--quiet', '-m', 'B']);
        const currentCommit = git(root, ['rev-parse', 'HEAD']);
        const currentBlob = git(root, ['rev-parse', 'HEAD:file.bin']);
        git(root, ['replace', currentCommit, firstCommit]);
        expect(await read({ path: 'file.bin', selector: { side: 'before', area: 'included' } })).toEqual(expected(original));
        expect(await read({ path: 'file.bin', selector: { blobId: currentBlob } })).toEqual(expected(current));
    });

    it('uses literal repository-root paths, including magic, whitespace and leading dashes', async () => {
        await mkdir(join(root, 'sub'));
        const paths = ['[one].bin', '-dash.bin', 'space .bin', 'sub/nested.bin',
            ...(process.platform === 'win32' ? [] : ['[one]*?.bin', 'colon:name.bin', ':(glob)*', 'line\nbreak.bin'])];
        for (const [index, path] of paths.entries()) {
            await writeFile(join(root, path), Buffer.from([0, 255, index]));
            git(root, ['--literal-pathspecs', 'add', '--', path]);
        }
        git(root, ['commit', '--quiet', '-m', 'literal paths']);
        if (process.platform === 'win32') {
            expect(await read({ path: join('sub', 'nested.bin'), selector: { side: 'before', area: 'included' } })).toEqual(expected(Buffer.from([0, 255, paths.indexOf('sub/nested.bin')])));
        }
        for (const [index, path] of paths.entries()) {
            for (const area of ['pending', 'included'] as const) {
                expect(await read({ path, selector: { side: 'before', area } }, join(root, 'sub'))).toEqual(expected(Buffer.from([0, 255, index])));
            }
        }
    });

    it('returns typed absence for unborn, untracked, staged addition and rename source identities', async () => {
        await writeFile(join(root, 'old.bin'), 'before');
        git(root, ['add', 'old.bin']);
        expect(await read({ path: 'old.bin', selector: { side: 'before', area: 'included' } })).toMatchObject({ success: false, errorCode: 'not_found' });
        expect(await read({ path: 'old.bin', selector: { side: 'before', area: 'pending' } })).toEqual(expected(Buffer.from('before')));
        git(root, ['commit', '--quiet', '-m', 'initial']);
        await rename(join(root, 'old.bin'), join(root, 'new.bin'));
        git(root, ['add', '-A']);
        expect(await read({ path: 'old.bin', selector: { side: 'before', area: 'included' } })).toEqual(expected(Buffer.from('before')));
        expect(await read({ path: 'new.bin', selector: { side: 'before', area: 'included' } })).toMatchObject({ success: false, errorCode: 'not_found' });
        expect(await read({ path: 'new.bin', selector: { side: 'before', area: 'pending' } })).toEqual(expected(Buffer.from('before')));
        await writeFile(join(root, 'untracked.bin'), 'untracked');
        expect(await read({ path: 'untracked.bin', selector: { side: 'before', area: 'pending' } })).toMatchObject({ success: false, errorCode: 'not_found' });
        expect(await read({ path: 'missing.bin', selector: { blobId: 'f'.repeat(40) } })).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
        expect(await read({ path: 'old.bin', selector: { blobId: git(root, ['rev-parse', 'HEAD']) } })).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
    });

    it('honors only the caller admission budget and reads objects beyond the ordinary SCM command cap', async () => {
        const bytes = Buffer.alloc(resolveBackendCommandMaxOutputBytes({ defaultMaxOutputBytes: 4 * 1024 * 1024 }) + 17, 255);
        await writeFile(join(root, 'large.bin'), bytes);
        git(root, ['add', 'large.bin']);
        const selector = { side: 'before', area: 'pending' } as const;
        expect(await read({ path: 'large.bin', selector, maxBytes: bytes.length - 1 })).toMatchObject({ success: false, errorCode: 'too_large' });
        expect(await read({ path: 'large.bin', selector, maxBytes: bytes.length })).toEqual(expected(bytes));
        expect(await read({ path: 'large.bin', selector })).toEqual(expected(bytes));
        await writeFile(join(root, 'empty.bin'), '');
        git(root, ['add', 'empty.bin']);
        expect(await read({ path: 'empty.bin', selector, maxBytes: 0 })).toEqual(expected(Buffer.alloc(0)));
    });

    it('does not choose a conflict stage or report unavailable HEAD objects as absent files', async () => {
        await writeFile(join(root, 'conflict.bin'), 'before');
        git(root, ['add', 'conflict.bin']);
        git(root, ['commit', '--quiet', '-m', 'initial']);
        const blobId = git(root, ['rev-parse', 'HEAD:conflict.bin']);
        execFileSync('git', ['update-index', '--index-info'], { cwd: root,
            input: `0 ${'0'.repeat(blobId.length)}\tconflict.bin\n100644 ${blobId} 1\tconflict.bin\n100644 ${blobId} 2\tconflict.bin\n` });
        expect(await read({ path: 'conflict.bin', selector: { side: 'before', area: 'pending' } })).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
        await writeFile(join(root, '.git', 'HEAD'), `${'f'.repeat(40)}\n`);
        expect(await read({ path: 'conflict.bin', selector: { side: 'before', area: 'both' } })).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
    });

    it('discards partial bytes when the caller cancels the real streamed process', async () => {
        const bytes = Buffer.alloc(256 * 1024, 255);
        await writeFile(join(root, 'cancel.bin'), bytes);
        git(root, ['add', 'cancel.bin']);
        const handler = createGitScmBackendRuntimeRegistration().handlers.read?.fileAtRevision;
        expect(handler).toBeTypeOf('function');
        if (!handler) return;
        const services = createRealGitScmBackendRuntimeServices();
        const controller = new AbortController();
        let observedBytes = 0;
        const result = await runWithGitScmCommandRunner(input => {
            if (!('stdoutConsumer' in input)) return services.runCommand(input);
            return services.runCommandStreaming!({ ...input, stdoutConsumer(chunk) {
                observedBytes += chunk.byteLength;
                const disposition = input.stdoutConsumer(chunk);
                controller.abort();
                return disposition;
            } });
        }, () => handler({ context: { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' } },
            request: { path: 'cancel.bin', selector: { side: 'before', area: 'pending' } }, signal: controller.signal }));
        expect(observedBytes).toBeGreaterThan(0);
        expect(result).toMatchObject({ success: false, errorCode: 'blob_unavailable' });
        expect(result).not.toHaveProperty('contentBase64');
    });

    it('enforces the host filesystem authority for both path and pinned-object selections', async () => {
        await writeFile(join(root, 'outside.bin'), 'private sibling');
        await mkdir(join(root, 'allowed'));
        git(root, ['add', 'outside.bin']);
        const blobId = git(root, ['rev-parse', ':outside.bin']);
        const handler = createGitScmBackendRuntimeRegistration().handlers.read?.fileAtRevision;
        expect(handler).toBeTypeOf('function');
        if (!handler) return;
        for (const selector of [{ side: 'before', area: 'pending' } as const, { blobId }]) {
            await expect(runWithRealGitScmRuntime(() => handler({
                context: { cwd: join(root, 'allowed'), projectKey: root,
                    detection: { isRepo: true, rootPath: root, mode: '.git' },
                    assertFilesystemPathAuthorized(path) { if (path !== join(root, 'allowed', 'file.bin')) throw new Error('Access denied'); } },
                request: { path: 'outside.bin', selector },
                signal: new AbortController().signal,
            }))).rejects.toThrow('Access denied');
        }
    });

    it('reads immutable blobs in a SHA256-format Git repository', async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-file-at-revision-sha256-'));
        roots.push(root);
        git(root, ['init', '--quiet', '--object-format=sha256']);
        const bytes = Buffer.from([0, 255, 128, 10]);
        await writeFile(join(root, 'object.bin'), bytes);
        git(root, ['add', 'object.bin']);
        const blobId = git(root, ['rev-parse', ':object.bin']);
        expect(blobId).toHaveLength(64);
        expect(await read({ path: 'object.bin', selector: { blobId } })).toEqual(expected(bytes));
    });

    it('requires repository authority for an arbitrary blob even when its claimed path is allowed', async () => {
        await mkdir(join(root, 'allowed'));
        const allowedPath = join(root, 'allowed', 'file.bin');
        const allowedBytes = Buffer.from('permitted file');
        await writeFile(allowedPath, allowedBytes);
        await writeFile(join(root, 'sibling.bin'), 'private sibling');
        git(root, ['add', 'allowed/file.bin', 'sibling.bin']);
        const blobId = git(root, ['rev-parse', ':sibling.bin']);
        const handler = createGitScmBackendRuntimeRegistration().handlers.read?.fileAtRevision;
        expect(handler).toBeTypeOf('function');
        if (!handler) return;
        const context = { cwd: join(root, 'allowed'), projectKey: root,
            detection: { isRepo: true, rootPath: root, mode: '.git' as const },
            assertFilesystemPathAuthorized(path: string) { if (path !== allowedPath) throw new Error('Access denied'); } };
        const signal = new AbortController().signal;
        expect(await runWithRealGitScmRuntime(() => handler({ context, signal,
            request: { path: 'allowed/file.bin', selector: { side: 'before', area: 'pending' } } }))).toEqual(expected(allowedBytes));
        await expect(runWithRealGitScmRuntime(() => handler({ context, signal,
            request: { path: 'allowed/file.bin', selector: { blobId } } }))).rejects.toThrow('Access denied');
    });
});

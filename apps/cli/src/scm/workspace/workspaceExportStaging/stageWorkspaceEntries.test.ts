import { access, lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WorkspaceManifest } from '@happier-dev/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { hashWorkspaceFile } from '../workspaceExportPackaging/hashWorkspaceFile';
import { createWorkspaceStagingRoot } from './createWorkspaceStagingRoot';
import type { StagedWorkspaceDirectory } from './stageWorkspaceDirectory';
import { stageWorkspaceEntries } from './stageWorkspaceEntries';
import type { StagedWorkspaceFileBlob } from './stageWorkspaceFileBlob';
import type { StagedWorkspaceSymlink } from './stageWorkspaceSymlink';

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    tempRoots.push(directory);
    return directory;
}

async function createFileEntryFixture(): Promise<Readonly<{
    manifest: WorkspaceManifest;
    digest: string;
    content: Uint8Array;
    filePath: string;
}>> {
    const fixtureDirectory = await makeTempDir('workspace-stage-entries-fixture-');
    const filePath = join(fixtureDirectory, 'README.md');
    const content = Buffer.from('# staged workspace\n', 'utf8');

    await writeFile(filePath, content);

    const digest = await hashWorkspaceFile({ filePath });

    return {
        manifest: {
            entries: [
                {
                    relativePath: 'README.md',
                    kind: 'file',
                    digest,
                    sizeBytes: content.byteLength,
                    executable: false,
                },
                {
                    relativePath: 'docs',
                    kind: 'directory',
                },
                {
                    relativePath: 'docs/readme-link',
                    kind: 'symlink',
                    target: '../README.md',
                },
            ],
        },
        digest,
        content,
        filePath,
    };
}

describe('stageWorkspaceEntries', () => {
    afterEach(async () => {
        await Promise.all(tempRoots.splice(0, tempRoots.length).map(async (directory) => await rm(directory, { recursive: true, force: true })));
    });

    it('stages directories, files, symlinks, and blobs', async () => {
        const stagingRoot = await createWorkspaceStagingRoot({
            parentDirectory: await makeTempDir('workspace-stage-entries-pass-'),
            stagingId: 'stage_entries_pass',
        });
        const fixture = await createFileEntryFixture();

        const result = await stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: fixture.manifest,
            blobProvider: {
                getBlobFilePath: (digest: string) => (digest === fixture.digest ? fixture.filePath : null),
            },
        });

        expect(result.stagedDirectories.map((entry: StagedWorkspaceDirectory) => entry.relativePath)).toEqual(['docs']);
        expect(result.stagedSymlinks.map((entry: StagedWorkspaceSymlink) => entry.relativePath)).toEqual(['docs/readme-link']);
        expect(result.stagedBlobs.map((entry: StagedWorkspaceFileBlob) => entry.digest)).toEqual([fixture.digest]);
        await expect(readFile(join(stagingRoot.workspaceDirectory, 'README.md'))).resolves.toEqual(fixture.content);
        await expect(readlink(join(stagingRoot.workspaceDirectory, 'docs', 'readme-link'))).resolves.toBe('../README.md');
    });

    it('never writes a regular file through a staged link chain', async () => {
        const fixtureDirectory = await makeTempDir('workspace-stage-entries-link-chain-');
        const stagingRoot = await createWorkspaceStagingRoot({ parentDirectory: fixtureDirectory, stagingId: 'stage_link_chain' });
        const fixture = await createFileEntryFixture();
        const outside = join(fixtureDirectory, 'outside');
        await mkdir(outside);
        await expect(stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: { entries: [
                { relativePath: 'dir', kind: 'directory' },
                { relativePath: 'dir/up', kind: 'symlink', target: '..' },
                { relativePath: 'top', kind: 'symlink', target: 'dir/up/../../outside' },
                { relativePath: 'top/new.txt', kind: 'file', digest: fixture.digest, sizeBytes: fixture.content.byteLength, executable: false },
            ] },
            blobProvider: { getBlobFilePath: digest => digest === fixture.digest ? fixture.filePath : null },
        })).rejects.toThrow();
        await expect(access(join(outside, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('never installs a link through a previously staged escaping link parent', async () => {
        const fixtureDirectory = await makeTempDir('workspace-stage-entries-link-parent-');
        const stagingRoot = await createWorkspaceStagingRoot({ parentDirectory: fixtureDirectory, stagingId: 'stage_link_parent' });
        const failure: unknown = await stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: { entries: [
                { relativePath: 'dir', kind: 'directory' },
                { relativePath: 'dir/up', kind: 'symlink', target: '..' },
                { relativePath: 'top', kind: 'symlink', target: 'dir/up/../..' },
                { relativePath: 'top/new', kind: 'symlink', target: 'safe' },
            ] },
            blobProvider: { getBlobFilePath: () => null },
        }).then(() => undefined, (error: unknown) => error);
        await expect(lstat(join(fixtureDirectory, 'new'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(failure).toBeInstanceOf(Error);
    });

    it('fails closed before staging anything when a manifest file digest is missing blob contents', async () => {
        const stagingRoot = await createWorkspaceStagingRoot({
            parentDirectory: await makeTempDir('workspace-stage-entries-missing-blob-'),
            stagingId: 'stage_entries_missing_blob',
        });
        const fixture = await createFileEntryFixture();

        await expect(stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: fixture.manifest,
            blobProvider: {
                getBlobFilePath: () => null,
            },
        })).rejects.toThrow(fixture.digest);
        await expect(access(join(stagingRoot.workspaceDirectory, 'docs'))).rejects.toThrow();
        await expect(access(join(stagingRoot.blobsDirectory, 'sha256'))).rejects.toThrow();
    });

    it('requires a file-backed blobProvider', async () => {
        const stagingRoot = await createWorkspaceStagingRoot({
            parentDirectory: await makeTempDir('workspace-stage-entries-require-provider-'),
            stagingId: 'stage_entries_require_provider',
        });
        const fixture = await createFileEntryFixture();
        await expect(stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: fixture.manifest,
        })).rejects.toThrow(/blobProvider/i);

        await expect(access(join(stagingRoot.workspaceDirectory, 'docs'))).rejects.toThrow();
        await expect(access(join(stagingRoot.blobsDirectory, 'sha256'))).rejects.toThrow();
    });

    it('stops staging at the next phase when assertCanContinue rejects', async () => {
        const stagingRoot = await createWorkspaceStagingRoot({
            parentDirectory: await makeTempDir('workspace-stage-entries-assert-continue-'),
            stagingId: 'stage_entries_assert_continue',
        });
        const fixture = await createFileEntryFixture();
        let calls = 0;
        const assertCanContinue = async () => {
            calls += 1;
            if (calls === 3) throw new Error('staging lease lost');
        };

        await expect(stageWorkspaceEntries({
            stagingRoot,
            expectedManifest: fixture.manifest,
            blobProvider: {
                getBlobFilePath: (digest: string) => (digest === fixture.digest ? fixture.filePath : null),
            },
            assertCanContinue,
        })).rejects.toThrow('staging lease lost');

        await expect(readFile(join(stagingRoot.workspaceDirectory, 'README.md'))).resolves.toEqual(fixture.content);
        await expect(lstat(join(stagingRoot.workspaceDirectory, 'docs', 'readme-link'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
});

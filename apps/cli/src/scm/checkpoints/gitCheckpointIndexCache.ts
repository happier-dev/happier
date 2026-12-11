import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { currentWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import {
    createScmTemporaryIndex,
    runGitCheckpointCommand,
    type GitCheckpointTemporaryIndex,
} from './gitCheckpointCommands';

const CACHE_INDEX_FILENAME = 'happier-checkpoint-index';
const CACHE_META_FILENAME = 'happier-checkpoint-index.meta.json';

type FileStatFingerprint = Readonly<{
    ino: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
}>;

type CacheFileIdentity = Readonly<{
    ino: number;
    size: number;
    mtimeMs: number;
}>;

type CheckpointIndexCacheMetaV1 = Readonly<{
    v: 1;
    sourceIndex: FileStatFingerprint | null;
    cacheIndex: CacheFileIdentity;
    watchedFiles: Readonly<Record<string, FileStatFingerprint | null>>;
    anchorRef: string;
    anchorCommitSha: string;
    anchorTreeSha: string;
}>;

export type CheckpointIndexCacheSeed = Readonly<{
    tempIndex: GitCheckpointTemporaryIndex;
    anchorTreeSha: string;
}>;

function isEnoent(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT');
}

async function statFingerprint(source: WorkspaceSource, filePath: string): Promise<FileStatFingerprint | null> {
    try {
        const stats = await source.stat(filePath);
        return {
            ino: stats.ino,
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            ctimeMs: stats.ctimeMs,
        };
    } catch (error) {
        if (isEnoent(error)) return null;
        throw error;
    }
}

function fingerprintsEqual(left: FileStatFingerprint | null, right: FileStatFingerprint | null): boolean {
    if (left === null || right === null) return left === right;
    return left.ino === right.ino
        && left.size === right.size
        && left.mtimeMs === right.mtimeMs
        && left.ctimeMs === right.ctimeMs;
}

function cacheIdentitiesEqual(left: CacheFileIdentity, right: CacheFileIdentity): boolean {
    return left.ino === right.ino
        && left.size === right.size
        && left.mtimeMs === right.mtimeMs;
}

function isValidCacheIdentity(value: unknown): value is CacheFileIdentity {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return typeof record.ino === 'number' && Number.isFinite(record.ino)
        && typeof record.size === 'number' && Number.isFinite(record.size)
        && typeof record.mtimeMs === 'number' && Number.isFinite(record.mtimeMs);
}

function isValidFingerprint(value: unknown): value is FileStatFingerprint {
    if (!isValidCacheIdentity(value)) return false;
    const record = value as Record<string, unknown>;
    return typeof record.ctimeMs === 'number' && Number.isFinite(record.ctimeMs);
}

function parseCacheMeta(raw: string): CheckpointIndexCacheMetaV1 | null {
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.v !== 1) return null;
        if (parsed.sourceIndex !== null && !isValidFingerprint(parsed.sourceIndex)) return null;
        if (!isValidCacheIdentity(parsed.cacheIndex)) return null;
        if (typeof parsed.anchorRef !== 'string' || !parsed.anchorRef.startsWith('refs/happier/checkpoints/')) return null;
        if (typeof parsed.anchorCommitSha !== 'string' || !/^[a-f0-9]{40,64}$/.test(parsed.anchorCommitSha)) return null;
        if (typeof parsed.anchorTreeSha !== 'string' || !/^[a-f0-9]{40,64}$/.test(parsed.anchorTreeSha)) return null;
        if (!parsed.watchedFiles || typeof parsed.watchedFiles !== 'object' || Array.isArray(parsed.watchedFiles)) return null;
        const watchedEntries = Object.entries(parsed.watchedFiles as Record<string, unknown>);
        const watchedFiles: Record<string, FileStatFingerprint | null> = {};
        for (const [filePath, fp] of watchedEntries) {
            if (fp !== null && !isValidFingerprint(fp)) return null;
            watchedFiles[filePath] = fp;
        }
        return {
            v: 1,
            sourceIndex: parsed.sourceIndex as FileStatFingerprint | null,
            cacheIndex: parsed.cacheIndex,
            watchedFiles,
            anchorRef: parsed.anchorRef,
            anchorCommitSha: parsed.anchorCommitSha,
            anchorTreeSha: parsed.anchorTreeSha,
        };
    } catch {
        return null;
    }
}

async function resolveCommonGitDir(source: WorkspaceSource, gitDir: string): Promise<string> {
    try {
        const raw = (await source.readFile(join(gitDir, 'commondir'))).toString('utf8').trim();
        return raw ? resolve(gitDir, raw) : gitDir;
    } catch {
        return gitDir;
    }
}

function listWatchedIgnoreAndConfigPaths(repoRoot: string, gitDir: string, commonGitDir: string): readonly string[] {
    const paths = new Set<string>([
        join(gitDir, 'info', 'exclude'),
        join(gitDir, 'info', 'attributes'),
        join(gitDir, 'config'),
        join(commonGitDir, 'info', 'exclude'),
        join(commonGitDir, 'info', 'attributes'),
        join(commonGitDir, 'config'),
        join(repoRoot, '.gitignore'),
        join(repoRoot, '.gitattributes'),
    ]);
    return [...paths];
}

async function readWatchedFingerprints(
    source: WorkspaceSource,
    paths: readonly string[],
): Promise<Readonly<Record<string, FileStatFingerprint | null>>> {
    const entries = await Promise.all(paths.map(async (filePath) => [filePath, await statFingerprint(source, filePath)] as const));
    return Object.fromEntries(entries);
}

async function verifyAnchorRefMatchesCommit(input: Readonly<{
    source: WorkspaceSource;
    repoRoot: string;
    gitDir: string;
    commonGitDir: string;
    anchorRef: string;
    anchorCommitSha: string;
}>): Promise<boolean> {
    // Fast path: check loose ref file directly without spawning Git.
    const candidateDirs = input.commonGitDir === input.gitDir ? [input.gitDir] : [input.gitDir, input.commonGitDir];
    for (const dir of candidateDirs) {
        try {
            const raw = (await input.source.readFile(join(dir, input.anchorRef))).toString('utf8').trim();
            if (raw === input.anchorCommitSha) return true;
            if (raw.length > 0 && !raw.startsWith('ref:')) return false;
        } catch (error) {
            if (!isEnoent(error)) return false;
        }
    }
    // Fallback for packed refs (`packed-refs`).
    const verified = await runGitCheckpointCommand({
        cwd: input.repoRoot,
        args: ['rev-parse', '--verify', `${input.anchorRef}^{commit}`],
    });
    return verified.success && verified.stdout.trim() === input.anchorCommitSha;
}

/**
 * Attempts to seed a temporary checkpoint index from this worktree's validated
 * cached checkpoint index (`happier-checkpoint-index`). Returns `null` on any
 * cache miss, stale `.git/index`, changed ignore/config file, or pruned anchor.
 */
export async function trySeedTemporaryIndexFromCheckpointCache(input: Readonly<{
    repoRoot: string;
    sourceIndexPath: string;
}>): Promise<CheckpointIndexCacheSeed | null> {
    const source = currentWorkspaceSource();
    if (!source.filePublication) return null;
    const gitDir = dirname(input.sourceIndexPath);
    const cacheIndexPath = join(gitDir, CACHE_INDEX_FILENAME);
    const cacheMetaPath = join(gitDir, CACHE_META_FILENAME);

    let metaRaw: string;
    try {
        metaRaw = (await source.readFile(cacheMetaPath)).toString('utf8');
    } catch {
        return null;
    }
    const meta = parseCacheMeta(metaRaw);
    if (!meta) return null;

    try {
        const commonGitDir = await resolveCommonGitDir(source, gitDir);
        const expectedWatchedPaths = listWatchedIgnoreAndConfigPaths(input.repoRoot, gitDir, commonGitDir);
        const metaWatchedKeys = Object.keys(meta.watchedFiles);
        if (metaWatchedKeys.length !== expectedWatchedPaths.length
            || expectedWatchedPaths.some((filePath) => !(filePath in meta.watchedFiles))) {
            return null;
        }

        const [currentSourceIndex, currentCacheIndex, currentWatched] = await Promise.all([
            statFingerprint(source, input.sourceIndexPath),
            statFingerprint(source, cacheIndexPath),
            readWatchedFingerprints(source, expectedWatchedPaths),
        ]);

        if (!currentCacheIndex) return null;
        if (!fingerprintsEqual(currentSourceIndex, meta.sourceIndex)) return null;
        if (!cacheIdentitiesEqual(currentCacheIndex, meta.cacheIndex)) return null;
        for (const filePath of expectedWatchedPaths) {
            if (!fingerprintsEqual(currentWatched[filePath] ?? null, meta.watchedFiles[filePath] ?? null)) {
                return null;
            }
        }

        const anchorValid = await verifyAnchorRefMatchesCommit({
            source,
            repoRoot: input.repoRoot,
            gitDir,
            commonGitDir,
            anchorRef: meta.anchorRef,
            anchorCommitSha: meta.anchorCommitSha,
        });
        if (!anchorValid) return null;

        const seeded = await createScmTemporaryIndex({
            cwd: input.repoRoot,
            seed: { kind: 'current-index', expandSplitIndex: false },
            indexPath: cacheIndexPath,
        });
        if (!seeded.success) return null;

        return {
            tempIndex: seeded.tempIndex,
            anchorTreeSha: meta.anchorTreeSha,
        };
    } catch {
        return null;
    }
}

/**
 * Checks whether any `.gitignore` or `.gitattributes` file changed between two
 * checkpoint trees. `git diff-tree` skips unchanged subtrees in O(changed dirs).
 * Returns `true` if a rule file changed (or if inspection failed, failing closed).
 */
export async function hasIgnoreOrAttributeRuleChangeBetweenTrees(input: Readonly<{
    repoRoot: string;
    previousTreeSha: string;
    nextTreeSha: string;
}>): Promise<boolean> {
    if (input.previousTreeSha === input.nextTreeSha) return false;
    const diff = await runGitCheckpointCommand({
        cwd: input.repoRoot,
        args: ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', input.previousTreeSha, input.nextTreeSha],
    });
    if (!diff.success) return true;
    for (const entry of diff.stdout.split('\0')) {
        if (!entry) continue;
        if (
            entry === '.gitignore'
            || entry.endsWith('/.gitignore')
            || entry === '.gitattributes'
            || entry.endsWith('/.gitattributes')
        ) {
            return true;
        }
    }
    return false;
}

export type TempIndexStatIdentity = FileStatFingerprint;

export async function readTempIndexStatIdentity(indexPath: string): Promise<TempIndexStatIdentity | null> {
    try {
        return await statFingerprint(currentWorkspaceSource(), indexPath);
    } catch {
        return null;
    }
}

export function isTempIndexStatUnchanged(
    before: TempIndexStatIdentity | null,
    after: TempIndexStatIdentity | null,
): boolean {
    if (!before || !after || before.ino <= 0) return false;
    return fingerprintsEqual(before, after);
}

const SHA1_OID_PATTERN = /^[a-f0-9]{40}$/;
const NON_STANDARD_GIT_STORAGE_CONFIG_PATTERN = /\b(?:sharedrepository|objectformat|refstorage)\s*=/i;
const BARE_OR_CUSTOM_WORKTREE_CONFIG_PATTERN = /\b(?:bare\s*=\s*true|worktree\s*=)/i;
const GIT_LOOSE_READ_OVERRIDE_ENV_KEYS = [
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_DIR',
    'GIT_COMMON_DIR',
] as const;
const GIT_LOOSE_WRITE_OVERRIDE_ENV_KEYS = [
    ...GIT_LOOSE_READ_OVERRIDE_ENV_KEYS,
    'GIT_AUTHOR_DATE',
    'GIT_COMMITTER_DATE',
] as const;
const GIT_DISCOVERY_OVERRIDE_ENV_KEYS = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_CEILING_DIRECTORIES',
    'GIT_DISCOVERY_ACROSS_FILESYSTEM',
] as const;

function hasNonEmptyEnvKey(env: Readonly<Record<string, string | undefined>>, keys: readonly string[]): boolean {
    for (const key of keys) {
        const value = env[key];
        if (typeof value === 'string' && value.trim().length > 0) return true;
    }
    return false;
}

function isSafeCheckpointLooseRef(ref: string): boolean {
    return ref.startsWith('refs/happier/checkpoints/')
        && !ref.includes('..')
        && !ref.includes('\0')
        && !ref.includes('\\');
}

type StandardLocalGitStorage = Readonly<{
    gitDir: string;
    commonGitDir: string;
    objectsDir: string;
}>;

async function resolveStandardLocalGitStorage(input: Readonly<{
    source: WorkspaceSource;
    sourceIndexPath: string;
    requireWriteAccess: boolean;
    overrideEnvKeys: readonly string[];
}>): Promise<StandardLocalGitStorage | null> {
    if (input.source.kind !== 'local') return null;
    if (input.requireWriteAccess && !input.source.filePublication) return null;
    if (hasNonEmptyEnvKey(sessionProcessEnvironment(), input.overrideEnvKeys)) return null;

    const gitDir = dirname(input.sourceIndexPath);
    const commonGitDir = await resolveCommonGitDir(input.source, gitDir);
    const objectsDir = join(commonGitDir, 'objects');
    const [objectsStat, reftableStat, commonConfigRaw, gitDirConfigRaw] = await Promise.all([
        statFingerprint(input.source, objectsDir),
        statFingerprint(input.source, join(commonGitDir, 'reftable')),
        input.source.readFile(join(commonGitDir, 'config')).then((buf) => buf.toString('utf8')).catch(() => null),
        commonGitDir === gitDir
            ? Promise.resolve<string | null>(null)
            : input.source.readFile(join(gitDir, 'config')).then((buf) => buf.toString('utf8')).catch(() => null),
    ]);
    if (!objectsStat || reftableStat !== null || commonConfigRaw === null) return null;
    if (NON_STANDARD_GIT_STORAGE_CONFIG_PATTERN.test(commonConfigRaw)) return null;
    if (gitDirConfigRaw !== null && NON_STANDARD_GIT_STORAGE_CONFIG_PATTERN.test(gitDirConfigRaw)) return null;
    return { gitDir, commonGitDir, objectsDir };
}

function parseLooseCommitTreeSha(inflated: Buffer): string | null {
    const nulIdx = inflated.indexOf(0);
    if (nulIdx < 8) return null;
    const header = inflated.subarray(0, nulIdx).toString('utf8');
    if (!header.startsWith('commit ')) return null;
    const declaredLen = Number(header.slice('commit '.length));
    const body = inflated.subarray(nulIdx + 1);
    if (!Number.isInteger(declaredLen) || declaredLen !== body.length) return null;
    const firstNewline = body.indexOf(0x0a);
    const firstLine = (firstNewline === -1 ? body : body.subarray(0, firstNewline)).toString('utf8');
    if (!firstLine.startsWith('tree ')) return null;
    const treeSha = firstLine.slice('tree '.length);
    return SHA1_OID_PATTERN.test(treeSha) ? treeSha : null;
}

/**
 * Reads the exact `tree <sha1>` OID from a standard local loose Git commit object
 * without spawning Git. Fails closed (`null`) for packed objects, non-commit objects,
 * non-standard Git storage, custom env overrides, non-local workspaces, or any fs error.
 */
export async function tryReadLooseCommitTreeSha(input: Readonly<{
    sourceIndexPath: string;
    commitSha: string;
}>): Promise<string | null> {
    if (!SHA1_OID_PATTERN.test(input.commitSha)) return null;
    const source = currentWorkspaceSource();
    try {
        const storage = await resolveStandardLocalGitStorage({
            source,
            sourceIndexPath: input.sourceIndexPath,
            requireWriteAccess: false,
            overrideEnvKeys: GIT_LOOSE_READ_OVERRIDE_ENV_KEYS,
        });
        if (!storage) return null;
        const objPath = join(storage.objectsDir, input.commitSha.slice(0, 2), input.commitSha.slice(2));
        const compressed = await source.readFile(objPath);
        return parseLooseCommitTreeSha(inflateSync(compressed));
    } catch {
        return null;
    }
}

/**
 * Reads a standard local loose checkpoint ref (`refs/happier/checkpoints/...`) and verifies
 * that its target is a real loose commit object (`^{commit}` parity) without spawning Git.
 * Fails closed (`null`) for packed refs, missing refs, non-standard repos, or any fs error.
 */
export async function tryReadLooseCheckpointRefCommitSha(input: Readonly<{
    sourceIndexPath: string;
    ref: string;
}>): Promise<string | null> {
    if (!isSafeCheckpointLooseRef(input.ref)) return null;
    const source = currentWorkspaceSource();
    try {
        const storage = await resolveStandardLocalGitStorage({
            source,
            sourceIndexPath: input.sourceIndexPath,
            requireWriteAccess: false,
            overrideEnvKeys: GIT_LOOSE_READ_OVERRIDE_ENV_KEYS,
        });
        if (!storage) return null;
        const candidateDirs = storage.commonGitDir === storage.gitDir
            ? [storage.gitDir]
            : [storage.gitDir, storage.commonGitDir];
        let commitSha: string | null = null;
        for (const dir of candidateDirs) {
            try {
                const raw = (await source.readFile(join(dir, ...input.ref.split('/')))).toString('utf8').trim();
                if (SHA1_OID_PATTERN.test(raw)) {
                    commitSha = raw;
                    break;
                }
                if (raw.length > 0) return null;
            } catch (error) {
                if (!isEnoent(error)) return null;
            }
        }
        if (!commitSha) return null;
        const objPath = join(storage.objectsDir, commitSha.slice(0, 2), commitSha.slice(2));
        const compressed = await source.readFile(objPath);
        return parseLooseCommitTreeSha(inflateSync(compressed)) ? commitSha : null;
    } catch {
        return null;
    }
}

/**
 * Atomically writes a standard local loose checkpoint ref (`refs/happier/checkpoints/...`)
 * without spawning `git update-ref`. Fails closed (`false`) on any non-standard layout,
 * env override, remote workspace, or fs error so callers fall back to Git subprocesses.
 */
export async function tryWriteLooseCheckpointRef(input: Readonly<{
    sourceIndexPath: string;
    ref: string;
    commitSha: string;
}>): Promise<boolean> {
    if (!SHA1_OID_PATTERN.test(input.commitSha) || !isSafeCheckpointLooseRef(input.ref)) return false;
    const source = currentWorkspaceSource();
    let tmpRefPath: string | null = null;
    try {
        const storage = await resolveStandardLocalGitStorage({
            source,
            sourceIndexPath: input.sourceIndexPath,
            requireWriteAccess: true,
            overrideEnvKeys: GIT_LOOSE_READ_OVERRIDE_ENV_KEYS,
        });
        if (!storage) return false;
        const refPath = join(storage.commonGitDir, ...input.ref.split('/'));
        await source.mkdir(dirname(refPath), { recursive: true });
        tmpRefPath = `${refPath}.${randomUUID()}.tmp`;
        await source.writeFile(tmpRefPath, Buffer.from(`${input.commitSha}\n`, 'utf8'));
        await source.rename(tmpRefPath, refPath);
        tmpRefPath = null;
        return true;
    } catch {
        if (tmpRefPath) {
            try {
                await source.rm(tmpRefPath, { force: true });
            } catch {
                // Best-effort cleanup.
            }
        }
        return false;
    }
}

export type DirectLocalGitCheckpointContextResult =
    | Readonly<{ kind: 'not_repo' }>
    | Readonly<{ kind: 'repo'; rootPath: string; indexPath: string; checkpointEvidencePath: string }>
    | Readonly<{ kind: 'fallback' }>;

/**
 * Fast-path local repository discovery for `resolveGitCheckpointBackendContext` when no
 * external `scmCommandRunner` is bound. Avoids spawning `git rev-parse` for both non-git
 * directories and standard local `.git/` repositories; fails closed (`fallback`) for linked
 * worktrees/submodules (`.git` files), symlinks, bare repos, custom `GIT_*` env overrides,
 * remote workspaces, or any fs error.
 */
export async function tryResolveDirectLocalGitCheckpointContext(
    cwd: string,
): Promise<DirectLocalGitCheckpointContextResult> {
    const source = currentWorkspaceSource();
    if (source.kind !== 'local') return { kind: 'fallback' };
    if (hasNonEmptyEnvKey(sessionProcessEnvironment(), GIT_DISCOVERY_OVERRIDE_ENV_KEYS)) {
        return { kind: 'fallback' };
    }
    let dir: string;
    try {
        dir = await realpath(cwd);
        const cwdStat = await source.stat(dir);
        if (!cwdStat.isDirectory()) return { kind: 'fallback' };
    } catch {
        return { kind: 'fallback' };
    }

    for (;;) {
        const gitPath = join(dir, '.git');
        let gitStat: Awaited<ReturnType<WorkspaceSource['lstat']>> | null = null;
        try {
            gitStat = await source.lstat(gitPath);
        } catch (error) {
            if (!isEnoent(error)) return { kind: 'fallback' };
        }
        if (gitStat) {
            // Linked worktrees/submodules use a `.git` file; symlinks may redirect outside `dir`.
            if (!gitStat.isDirectory() || gitStat.isSymbolicLink()) return { kind: 'fallback' };
            try {
                const [headStat, objectsStat, reftableStat, configRaw] = await Promise.all([
                    source.lstat(join(gitPath, 'HEAD')),
                    source.lstat(join(gitPath, 'objects')),
                    source.lstat(join(gitPath, 'reftable')).catch((error: unknown) => {
                        if (isEnoent(error)) return null;
                        throw error;
                    }),
                    source.readFile(join(gitPath, 'config')).then((buf) => buf.toString('utf8')),
                ]);
                if (
                    !headStat.isFile()
                    || !objectsStat.isDirectory()
                    || reftableStat !== null
                    || BARE_OR_CUSTOM_WORKTREE_CONFIG_PATTERN.test(configRaw)
                ) {
                    return { kind: 'fallback' };
                }
                return {
                    kind: 'repo',
                    rootPath: dir,
                    indexPath: join(gitPath, 'index'),
                    checkpointEvidencePath: join(gitPath, 'happier', 'checkpoint-evidence'),
                };
            } catch {
                return { kind: 'fallback' };
            }
        }
        const parent = dirname(dir);
        if (parent === dir) return { kind: 'not_repo' };
        dir = parent;
    }
}

/**
 * Fast-path writer for standard local SHA-1 + `files`-ref-storage repositories.
 * Produces a byte-identical root commit object and atomic loose ref update without
 * spawning `git commit-tree` + `git update-ref`. Fails closed (`null`) on any
 * non-standard Git layout, extension, env override, remote workspace, or fs error
 * so callers fall back transparently to Git subprocesses.
 */
export async function tryPublishLooseCheckpointCommitAndRef(input: Readonly<{
    sourceIndexPath: string;
    treeSha: string;
    message: string;
    ref: string;
    authorName: string;
    authorEmail: string;
    committerName: string;
    committerEmail: string;
}>): Promise<string | null> {
    const source = currentWorkspaceSource();
    if (!SHA1_OID_PATTERN.test(input.treeSha) || !isSafeCheckpointLooseRef(input.ref)) return null;

    let tmpObjPath: string | null = null;
    let tmpRefPath: string | null = null;
    try {
        const storage = await resolveStandardLocalGitStorage({
            source,
            sourceIndexPath: input.sourceIndexPath,
            requireWriteAccess: true,
            overrideEnvKeys: GIT_LOOSE_WRITE_OVERRIDE_ENV_KEYS,
        });
        if (!storage) return null;
        const { commonGitDir, objectsDir } = storage;

        const timestampSec = Math.floor(Date.now() / 1000);
        const commitBody = Buffer.from(
            `tree ${input.treeSha}\n`
            + `author ${input.authorName} <${input.authorEmail}> ${timestampSec} +0000\n`
            + `committer ${input.committerName} <${input.committerEmail}> ${timestampSec} +0000\n`
            + '\n'
            + input.message,
            'utf8',
        );
        const commitHeader = Buffer.from(`commit ${commitBody.length}\0`, 'utf8');
        const store = Buffer.concat([commitHeader, commitBody]);
        const commitSha = createHash('sha1').update(store).digest('hex');

        const objDir = join(objectsDir, commitSha.slice(0, 2));
        const objPath = join(objDir, commitSha.slice(2));
        const existingObj = await statFingerprint(source, objPath);
        if (!existingObj) {
            const compressed = deflateSync(store, { level: 1 });
            await source.mkdir(objDir, { recursive: true });
            tmpObjPath = join(objDir, `tmp_obj_${randomUUID()}`);
            await source.writeFile(tmpObjPath, compressed);
            await source.rename(tmpObjPath, objPath);
            tmpObjPath = null;
        }

        const refPath = join(commonGitDir, ...input.ref.split('/'));
        await source.mkdir(dirname(refPath), { recursive: true });
        tmpRefPath = `${refPath}.${randomUUID()}.tmp`;
        await source.writeFile(tmpRefPath, Buffer.from(`${commitSha}\n`, 'utf8'));
        await source.rename(tmpRefPath, refPath);
        tmpRefPath = null;

        return commitSha;
    } catch {
        for (const leftover of [tmpObjPath, tmpRefPath]) {
            if (!leftover) continue;
            try {
                await source.rm(leftover, { force: true });
            } catch {
                // Best-effort cleanup.
            }
        }
        return null;
    }
}

/**
 * Best-effort atomic persistence of the expanded temporary checkpoint index
 * and its validation stamp beside `.git/index`. Never throws or alters capture outcome.
 */
export async function persistCheckpointIndexCacheBestEffort(input: Readonly<{
    repoRoot: string;
    sourceIndexPath: string;
    tempIndexPath: string;
    addStartedAtMs: number;
    anchorRef: string;
    anchorCommitSha: string;
    anchorTreeSha: string;
    reuseUnchangedCacheIndex?: boolean;
}>): Promise<void> {
    const source = currentWorkspaceSource();
    if (!source.filePublication) return;
    const gitDir = dirname(input.sourceIndexPath);
    const cacheIndexPath = join(gitDir, CACHE_INDEX_FILENAME);
    const cacheMetaPath = join(gitDir, CACHE_META_FILENAME);
    const metaTempPath = join(gitDir, `${CACHE_META_FILENAME}.${randomUUID()}.tmp`);

    try {
        const commonGitDir = await resolveCommonGitDir(source, gitDir);
        const watchedPaths = listWatchedIgnoreAndConfigPaths(input.repoRoot, gitDir, commonGitDir);
        let cacheIndexFp: FileStatFingerprint | null = null;
        let sourceIndexFp: FileStatFingerprint | null = null;
        let watchedFiles: Readonly<Record<string, FileStatFingerprint | null>> = {};

        if (input.reuseUnchangedCacheIndex) {
            const [srcFp, existingCacheFp, watched] = await Promise.all([
                statFingerprint(source, input.sourceIndexPath),
                statFingerprint(source, cacheIndexPath),
                readWatchedFingerprints(source, watchedPaths),
            ]);
            sourceIndexFp = srcFp;
            watchedFiles = watched;
            cacheIndexFp = existingCacheFp;
        }

        if (!cacheIndexFp) {
            const [srcFp, tempStat, watched] = await Promise.all([
                statFingerprint(source, input.sourceIndexPath),
                source.stat(input.tempIndexPath),
                readWatchedFingerprints(source, watchedPaths),
            ]);
            sourceIndexFp = srcFp;
            watchedFiles = watched;

            // Clamp the cached index mtime to no newer than when `git add` started so any file
            // edited during or in the same second as staging stays racy-clean on the next capture.
            const clampedMs = Math.min(input.addStartedAtMs, tempStat.mtimeMs);
            const clampedDate = new Date(clampedMs);
            await source.filePublication.setFileTimes(input.tempIndexPath, clampedDate, clampedDate);

            // Re-stat after clamping to capture the exact persisted fingerprint paired with the renamed file.
            cacheIndexFp = await statFingerprint(source, input.tempIndexPath);
            if (!cacheIndexFp) return;
            await source.rename(input.tempIndexPath, cacheIndexPath);
        }

        const meta: CheckpointIndexCacheMetaV1 = {
            v: 1,
            sourceIndex: sourceIndexFp,
            cacheIndex: {
                ino: cacheIndexFp.ino,
                size: cacheIndexFp.size,
                mtimeMs: cacheIndexFp.mtimeMs,
            },
            watchedFiles,
            anchorRef: input.anchorRef,
            anchorCommitSha: input.anchorCommitSha,
            anchorTreeSha: input.anchorTreeSha,
        };

        const serializedMeta = JSON.stringify(meta);
        if (input.reuseUnchangedCacheIndex) {
            const existingMetaRaw = await source
                .readFile(cacheMetaPath)
                .then((buf) => buf.toString('utf8'))
                .catch(() => null);
            if (existingMetaRaw === serializedMeta) {
                return;
            }
        }

        await source.writeFile(metaTempPath, Buffer.from(serializedMeta, 'utf8'));
        await source.rename(metaTempPath, cacheMetaPath);
    } catch {
        try {
            await source.rm(metaTempPath, { force: true });
        } catch {
            // Best-effort cleanup.
        }
    }
}

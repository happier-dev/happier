import { createTwoFilesPatch, diffLines } from 'diff';
import {
    FILESYSTEM_BROWSER_ACTION_IDS_V1, FilesystemGetDirectoryTreeInputSchema, FilesystemListDirectoryInputSchema,
    FilesystemReadFileInputSchema, type FilesystemTreeNode,
} from '@happier-dev/protocol/actions/filesystemActionFamily';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { DaemonFilesystemListDirectoryRequestSchema } from '@happier-dev/protocol/machines/fileBrowser';
import { DaemonWorkspaceFileListRequestSchema } from '@happier-dev/protocol/machines/workspaceFiles';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { z } from 'zod';
import {
    SCM_OPERATION_ERROR_CODES, ScmBackendDescribeRequestSchema, ScmDiffCommitRequestSchema,
    ScmDiffFileActionRequestSchema, ScmStatusSnapshotRequestSchema, type ScmCapabilities,
} from '@happier-dev/protocol/scm';
import { digest } from '@/platform/digest';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';

const statRequestSchema = z.object({ path: z.string(), rootPath: z.string().optional(), includeContentHash: z.boolean().optional() });

export function createDemoCheckout(checkout: DemoStory['checkout']) {
    const files = new Map(Object.entries(checkout.files));
    const textEncoder = new TextEncoder();
    const relative = (path: string) => path === checkout.root ? ''
        : path.startsWith(checkout.root + '/') ? path.slice(checkout.root.length + 1)
            : path === '.' ? '' : path.replace(/^\.\//, '').replace(/\/$/, '');
    const contents = (path: string) => files.get(relative(path));
    const directory = (path: string): FilesystemTreeNode[] | undefined => {
        const rel = relative(path);
        const prefix = rel ? rel + '/' : '';
        const entries = new Map<string, FilesystemTreeNode>();
        for (const [file, text] of files) {
            if (!file.startsWith(prefix)) continue;
            const [name, child] = file.slice(prefix.length).split('/');
            const entryPath = prefix + name;
            entries.set(name, child === undefined
                ? { name, path: entryPath, type: 'file', size: textEncoder.encode(text).length }
                : { name, path: entryPath, type: 'directory' });
        }
        return entries.size || !rel ? [...entries.values()] : undefined;
    };
    const { path, before, after } = checkout.diff;
    const patch = createTwoFilesPatch('a/' + path, 'b/' + path, before, after);
    const changes = diffLines(before, after);
    const added = changes.filter(change => change.added).reduce((sum, change) => sum + (change.count ?? 0), 0);
    const removed = changes.filter(change => change.removed).reduce((sum, change) => sum + (change.count ?? 0), 0);
    const branch = 'main';
    return { checkout, files, contents, directory, patch, added, removed, branch };
}

export function registerDemoFiles(backend: DemoBackend, repository: ReturnType<typeof createDemoCheckout>, now: number) {
    const { checkout, files, contents, directory, patch, added, removed, branch } = repository;
    const missing = { error: 'ENOENT', errorCode: 'ENOENT' };
    const roots = () => ({ ok: true, roots: [{ id: checkout.root, label: checkout.root.split('/').at(-1), path: checkout.root }] });
    const browse = (input: unknown) => {
        const { path, includeFiles, maxEntries } = DaemonFilesystemListDirectoryRequestSchema.parse(input);
        const entries = directory(typeof path === 'string' ? path : path.directory)
            ?.filter(entry => includeFiles || entry.type === 'directory');
        if (!entries) return { ok: false, ...missing };
        const selected = maxEntries ? entries.slice(0, maxEntries) : entries;
        const absolute = typeof path === 'string' && path.startsWith('/');
        return { ok: true, path: typeof path === 'string' ? path : path.directory,
            entries: selected.map(entry => ({ ...entry, path: absolute ? checkout.root + '/' + entry.path : entry.path })),
            truncated: selected.length < entries.length };
    };
    const readFile = (input: unknown) => {
        const { path, offset = 0, length } = FilesystemReadFileInputSchema.parse(input);
        const text = contents(path);
        if (text === undefined) return { success: false, ...missing };
        const bytes = new TextEncoder().encode(text);
        const end = length === undefined ? bytes.length : offset + length;
        return { success: true, content: encodeBase64(bytes.subarray(offset, end)), sizeBytes: bytes.length, eof: end >= bytes.length };
    };
    const list = (input: unknown) => {
        const { path } = FilesystemListDirectoryInputSchema.parse(input);
        const entries = directory(path);
        return entries ? { success: true, entries: entries.map(({ path: _path, ...entry }) => entry) } : { success: false, ...missing };
    };
    const tree = (input: unknown) => {
        const { path, maxDepth } = FilesystemGetDirectoryTreeInputSchema.parse(input);
        if (!directory(path)) return { success: false, ...missing };
        const node = (entry: FilesystemTreeNode, depth: number): FilesystemTreeNode => entry.type === 'directory' && depth > 0
            ? { ...entry, children: directory(entry.path)?.map(child => node(child, depth - 1)) }
            : entry;
        return { success: true, tree: node({ name: path.split('/').at(-1) || path, path, type: 'directory' }, maxDepth) };
    };
    const listFiles = (input: unknown) => {
        const args = DaemonWorkspaceFileListRequestSchema.parse(input);
        const paths = [...files.keys()].filter(path => !args.query || path.toLowerCase().includes(args.query.toLowerCase()));
        const selected = paths.slice(0, args.limit ?? paths.length);
        return { ok: true, paths: selected, truncated: paths.length > selected.length };
    };
    const reads = {
        [FILESYSTEM_BROWSER_ACTION_IDS_V1.listRoots]: roots,
        [FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory]: browse,
        [FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles]: listFiles,
        'daemon.filesystem.readFile': readFile,
        'daemon.filesystem.listDirectory': list,
        'daemon.filesystem.getDirectoryTree': tree,
    } as const;
    for (const [id, read] of Object.entries(reads) as [keyof typeof reads, (input: unknown) => unknown][]) {
        const { bindings } = getActionSpec(id);
        backend.registerAction(id, input => ({ ok: true, result: read(input) }));
        if (bindings?.rpcMethod) backend.registerRpc(bindings.rpcMethod, ({ payload }) => read(payload));
        for (const alias of bindings?.rpcMethodAliases ?? []) backend.registerRpc(alias, ({ payload }) => read(payload));
    }

    backend.registerRpc(RPC_METHODS.STAT_FILE, async ({ payload }) => {
        const request = statRequestSchema.safeParse(payload);
        if (!request.success || (request.data.rootPath !== undefined && request.data.rootPath !== checkout.root)) {
            throw demoUnavailableError(RPC_METHODS.STAT_FILE);
        }
        const { path, includeContentHash } = request.data;
        const text = contents(path);
        if (text === undefined) {
            return directory(path)
                ? { success: true, exists: true, kind: 'directory', modifiedMs: now }
                : { success: true, exists: false };
        }
        const bytes = new TextEncoder().encode(text);
        const hash = includeContentHash ? await digest('SHA-256', bytes) : undefined;
        return { success: true, exists: true, kind: 'file', sizeBytes: bytes.byteLength, modifiedMs: now,
            ...(hash ? { contentHash: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') } : {}) };
    });

    const capabilities = {
        capabilityScope: 'local-backend', readStatus: true, readDiffFile: true, readDiffCommit: false, readLog: false,
        writeInclude: false, writeExclude: false, writeCommit: false, writeCommitPathSelection: false,
        writeCommitLineSelection: false, writeBackout: false, writeRemoteFetch: false, writeRemotePull: false,
        writeRemotePush: false, worktreeCreate: false, changeSetModel: 'index', supportedDiffAreas: ['pending', 'both'],
    } satisfies ScmCapabilities;
    const isCheckout = (cwd?: string) => cwd === undefined || cwd === checkout.root || cwd.startsWith(checkout.root + '/');
    const status = (input: unknown) => {
        const { cwd, detail, entriesPage, knownListRevision } = ScmStatusSnapshotRequestSchema.parse(input);
        const isRepo = isCheckout(cwd);
        const revision = 'demo-checkout';
        if (isRepo && !detail && !entriesPage && knownListRevision === revision) return { success: true, unchanged: true };
        const path = checkout.diff.path;
        const entry = { path, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true,
            stats: { pendingAdded: added, pendingRemoved: removed } };
        const candidates = isRepo && (!entriesPage?.path || path === entriesPage.path || path.startsWith(entriesPage.path + '/')) ? [entry] : [];
        const totals = { includedFiles: 0, pendingFiles: Number(isRepo), untrackedFiles: 0, includedAdded: 0,
            includedRemoved: 0, pendingAdded: isRepo ? added : 0, pendingRemoved: isRepo ? removed : 0 };
        return { success: true, snapshot: { projectKey: checkout.root, fetchedAt: now,
            repo: { isRepo, rootPath: isRepo ? checkout.root : null, backendId: isRepo ? 'git' : null, mode: isRepo ? '.git' : null },
            branch: { head: isRepo ? branch : null, upstream: null, ahead: 0, behind: 0, detached: false },
            capabilities, entries: detail ? [] : candidates.slice(entriesPage?.cursor ?? 0), totals, hasConflicts: false,
            operationStateVersion: 1, operationState: null,
            ...(detail ? { detail, ...(detail === 'summary' ? { summary: { ...totals, changedFiles: Number(isRepo) } } : {}) }
                : entriesPage ? { entriesPage: { totalFiles: candidates.length, nextCursor: null } } : { listRevision: revision }),
        } };
    };
    const describe = (input: unknown) => {
        const { cwd } = ScmBackendDescribeRequestSchema.parse(input);
        return isCheckout(cwd) ? { success: true, isRepo: true, backendId: 'git', repoMode: '.git', capabilities }
            : { success: true, isRepo: false };
    };
    const diff = (input: unknown) => {
        const args = ScmDiffFileActionRequestSchema.safeParse(input);
        if (!args.success || !('path' in args.data) || !isCheckout(args.data.cwd)) return { success: true, diff: '' };
        return { success: true, diff: args.data.path === checkout.diff.path && args.data.area !== 'included' ? patch : '' };
    };
    const diffCommit = (input: unknown) => {
        ScmDiffCommitRequestSchema.parse(input);
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED };
    };
    backend.registerRpc(RPC_METHODS.SCM_BACKEND_DESCRIBE, ({ payload }) => describe(payload));
    backend.registerRpc(RPC_METHODS.SCM_STATUS_SNAPSHOT, ({ payload }) => status(payload));
    backend.registerRpc(RPC_METHODS.SCM_DIFF_FILE, ({ payload }) => diff(payload));
    backend.registerRpc(RPC_METHODS.SCM_DIFF_COMMIT, ({ payload }) => diffCommit(payload));
    backend.registerAction('scm.status.snapshot', input => ({ ok: true, result: status(input) }));
    backend.registerAction('scm.diff.file', input => ({ ok: true, result: diff(input) }));
    backend.registerAction('scm.diff.commit', input => ({ ok: true, result: diffCommit(input) }));
}

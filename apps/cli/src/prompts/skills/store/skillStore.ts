import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { z } from 'zod/mini';
import { z as zMini } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PromptBundleEntryV1Schema, validatePromptBundleBodyV1AgainstSchemaId, validateStoredPromptBundleBodyV1AgainstSchemaId, type PromptBundleEntryV1 } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { SkillSourceFolderNameV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { AgentSessionSkillDeliveryV1Schema } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { linkDirectoryChildren } from '@happier-dev/plugin-sdk/fs';
import { logger } from '@/ui/logger';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

const SKILL_STORE_FS_CONCURRENCY = 16;

const segment = z.string().check(z.minLength(1), z.refine(value => value !== '.' && value !== '..' && !/[\\/\0]/u.test(value)));
const digestSchema = z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/u));
export const SkillOwnerKeySchema = z.string().check(z.refine(value => {
    const parts = value.split('/');
    return (parts.length === 1
        || parts.length === 2 && parts[0] === 'runs'
        || parts.length === 3 && parts[1] === 'runs')
        && parts.every(part => segment.safeParse(part).success);
}));
export type SkillOwnerKind = 'session' | 'detached_run' | 'session_run';
/** The owner-key grammar is the one authority for folder lifecycle and custody. */
export function skillOwnerKind(ownerKey: string): SkillOwnerKind {
    const parts = SkillOwnerKeySchema.parse(ownerKey).split('/');
    if (parts.length === 1) return 'session';
    return parts.length === 2 ? 'detached_run' : 'session_run';
}
export const EnsureSkillSessionDirInputSchema = z.strictObject({
    ownerKey: SkillOwnerKeySchema,
    materialization: z.optional(z.literal('copy')),
    items: z.array(z.strictObject({ skillId: z.string().check(z.minLength(1)), name: segment, sourceFolderName: z.optional(SkillSourceFolderNameV1Schema), digest: digestSchema,
        files: z.array((<T extends z.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptBundleEntryV1Schema)) })),
    nativeDisables: z.array(z.strictObject({ name: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)) })),
}).check(z.refine(input => new Set(input.items.map(item => item.name)).size === input.items.length
    && new Set(input.items.map(item => (item.sourceFolderName ?? item.name).toLowerCase())).size === input.items.length,
    { message: 'Delivered skill names and folders must be unique' }));
export type SkillSessionDirItem = Readonly<{ skillId: string; name: string; sourceFolderName?: string; digest: string; files: PromptBundleEntryV1[] }>;
export type SkillSessionItem = Readonly<{ skillId: string; name: string; sourceFolderName?: string; digest: string }>;
export type EnsureSkillSessionDirInput = Readonly<{ ownerKey: string; materialization?: 'copy'; items: readonly SkillSessionDirItem[];
    nativeDisables: readonly Readonly<{ name: string; path: string }>[] }>;
export const EnsureSkillSessionDirResultSchema = z.strictObject({ pluginRoot: z.string().check(z.minLength(1)), skillsRoot: z.string().check(z.minLength(1)),
    items: AgentSessionSkillDeliveryV1Schema.shape.items,
    failed: z.array(z.strictObject({ skillId: z.string().check(z.minLength(1)), reason: z.literal('materialize_failed'), detail: z.optional(z.string()) })) });
export type EnsureSkillSessionDirResult = z.infer<typeof EnsureSkillSessionDirResultSchema>;
export type SkillCachePaths = Readonly<{ reliable: boolean; paths: ReadonlySet<string> }>;
const sessionManifestSchema = createStoredReadSchema(z.strictObject({ items: z.array(z.strictObject({ skillId: z.string().check(z.minLength(1)), name: segment,
    digest: digestSchema, sourceFolderName: z.optional(SkillSourceFolderNameV1Schema) })) }));
type CollectionInput = Readonly<{ libraryDigests?: readonly string[] | null }>;

function errorCode(error: unknown): string {
    return error && typeof error === 'object' && typeof Reflect.get(error, 'code') === 'string'
        ? Reflect.get(error, 'code') : 'materialize_failed';
}
async function exists(path: string): Promise<boolean> {
    try { await lstat(path); return true; }
    catch (error) { if (errorCode(error) === 'ENOENT') return false; throw error; }
}
async function directoryEntries(path: string): Promise<string[]> {
    try { return await readdir(path); }
    catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
}
/** The single writer makes its immutable trees writable for retirement; never follows links. */
async function removeOwnedTree(path: string): Promise<void> {
    let info: Stats;
    try { info = await lstat(path); }
    catch (error) { if (errorCode(error) === 'ENOENT') return; throw error; }
    if (!info.isSymbolicLink()) {
        await chmod(path, info.isDirectory() ? 0o700 : 0o600);
        if (info.isDirectory()) {
            const entries = await readdir(path);
            await Promise.all(entries.map(name => removeOwnedTree(join(path, name))));
        }
    }
    await rm(path, { recursive: true, force: true });
}
async function makeReadOnly(path: string): Promise<void> {
    const info = await lstat(path);
    if (info.isDirectory()) {
        const entries = await readdir(path);
        await Promise.all(entries.map(name => makeReadOnly(join(path, name))));
        await chmod(path, 0o555);
    } else if (!info.isSymbolicLink()) await chmod(path, info.mode & 0o111 ? 0o555 : 0o444);
}
async function readManifest(path: string): Promise<readonly SkillSessionItem[] | null> {
    try {
        const parsed = sessionManifestSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
        return parsed.success ? parsed.data.items : null;
    } catch { return null; }
}

/**
 * Daemons of several Homes share this store on one computer. Skill contents are common to all of them;
 * `scopeId` names the daemon whose Session and Run folders this store creates and retires.
 */
export function createSkillStore(input: Readonly<{ happyHomeDir: string; scopeId?: string; platform?: NodeJS.Platform;
    readLibraryDigests?: () => Promise<readonly string[] | null> }>) {
    const root = join(input.happyHomeDir, 'skills'); const cache = join(root, 'cache'); const scopes = join(root, 'scopes');
    const ownScope = segment.parse(input.scopeId ?? 'default');
    const platform = input.platform ?? process.platform;
    let pending: Promise<unknown> = Promise.resolve();
    const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
        const result = pending.then(operation); pending = result.catch(() => {}); return result;
    };
    const ownerDirectory = (ownerKey: string, scope = ownScope) => {
        const parts = SkillOwnerKeySchema.parse(ownerKey).split('/');
        return skillOwnerKind(ownerKey) === 'detached_run' ? join(scopes, scope, ...parts) : join(scopes, scope, 'sessions', ...parts);
    };
    const cacheDirectory = (digest: string) => join(cache, digestSchema.parse(digest).slice(7));

    /** Every scope's folders keep the shared contents alive. */
    const ownersOfKind = async (kind: 'sessions' | 'runs') => (await mapWithConcurrency(await directoryEntries(scopes), SKILL_STORE_FS_CONCURRENCY,
        async scope => (await directoryEntries(join(scopes, scope, kind))).map(id => ({ scope, id })))).flat();
    const readRoots = async (): Promise<SkillCachePaths> => {
        const paths = new Set<string>();
        try {
            const sessionResults = await mapWithConcurrency(await ownersOfKind('sessions'), SKILL_STORE_FS_CONCURRENCY, async ({ scope, id: sessionId }) => {
                const sessionRoot = ownerDirectory(sessionId, scope);
                const manifests = [join(sessionRoot, 'session.json')];
                const runs = join(sessionRoot, 'runs');
                for (const runId of await directoryEntries(runs)) {
                    manifests.push(join(ownerDirectory(`${sessionId}/runs/${runId}`, scope), 'session.json'));
                }
                const manifestResults = await mapWithConcurrency(manifests, SKILL_STORE_FS_CONCURRENCY, async (path, index) => {
                    // A Run can be admitted before its parent's first skill plan exists.
                    if (index === 0 && manifests.length > 1 && !await exists(path)) return { skipped: true as const };
                    const items = await readManifest(path);
                    if (!items) return { reliable: false as const };
                    return { reliable: true as const, items };
                });
                const digests: string[] = [];
                let hasMarked = false;
                for (const outcome of manifestResults) {
                    if ('skipped' in outcome) continue;
                    if (!outcome.reliable) return { reliable: false as const };
                    hasMarked = true;
                    for (const item of outcome.items) digests.push(cacheDirectory(item.digest));
                }
                return { reliable: true as const, sessionRoot, hasMarked, digests };
            });
            const detachedRunResults = await mapWithConcurrency(await ownersOfKind('runs'), SKILL_STORE_FS_CONCURRENCY, async ({ scope, id: runId }) => {
                const runRoot = ownerDirectory(`runs/${runId}`, scope);
                const items = await readManifest(join(runRoot, 'session.json'));
                if (!items) return { reliable: false as const };
                return { reliable: true as const, runRoot, digests: items.map(item => cacheDirectory(item.digest)) };
            });
            for (const owner of [...sessionResults, ...detachedRunResults]) {
                if (!owner.reliable) return { reliable: false, paths };
                if ('sessionRoot' in owner && owner.hasMarked) paths.add(owner.sessionRoot);
                if ('runRoot' in owner) paths.add(owner.runRoot);
                for (const digestPath of owner.digests) paths.add(digestPath);
            }
            return { reliable: true, paths };
        } catch { return { reliable: false, paths }; }
    };
    const readLibraryDigests = async (request: CollectionInput): Promise<readonly string[] | null> => {
        let digests: readonly string[] | null;
        try { digests = request.libraryDigests !== undefined ? request.libraryDigests : await input.readLibraryDigests?.() ?? null; }
        catch { digests = null; }
        if (digests === null) logger.warnLocalFile('[SKILLS] Skill cache collection skipped', { reason: 'library_inventory_unavailable' });
        return digests;
    };
    const collect = async (libraryDigests: readonly string[]): Promise<void> => {
        const roots = await readRoots();
        if (!roots.reliable) return;
        // Artifact-library and first-party marks augment every live Session/Run pin.
        // Plugin delivery rereads canonical content; no plugin inventory is needed here.
        const marked = new Set(roots.paths);
        try { for (const digest of libraryDigests) marked.add(cacheDirectory(digest)); }
        catch { return; }
        const stalePaths: string[] = [];
        for (const name of await directoryEntries(cache)) {
            const path = join(cache, name);
            if ((name.startsWith('.staging-') || /^[a-f0-9]{64}$/u.test(name)) && !marked.has(path)) stalePaths.push(path);
        }
        if (stalePaths.length > 0) {
            await mapWithConcurrency(stalePaths, SKILL_STORE_FS_CONCURRENCY, removeOwnedTree);
        }
    };
    const materialize = async (item: SkillSessionDirItem): Promise<string> => {
        const body = { v: 1 as const, entries: item.files, createdAtMs: 0, updatedAtMs: 0 };
        const validate = platform === 'win32' ? validatePromptBundleBodyV1AgainstSchemaId : validateStoredPromptBundleBodyV1AgainstSchemaId;
        const valid = validate({ bundleSchemaId: 'skills.skill_md_v1', body });
        if (!valid.ok) throw Object.assign(new Error(valid.message), { code: valid.errorCode });
        if (computePromptBundleDigestV1(body) !== item.digest) throw Object.assign(new Error('Digest mismatch'), { code: 'digest_mismatch' });
        const target = cacheDirectory(item.digest);
        if (await exists(target)) return target;
        await mkdir(cache, { recursive: true, mode: 0o700 });
        const staging = await mkdtemp(join(cache, '.staging-'));
        try {
            const uniqueDirs = new Set<string>();
            for (const entry of item.files) {
                const parentDir = dirname(join(staging, entry.path));
                if (parentDir !== staging) uniqueDirs.add(parentDir);
            }
            if (uniqueDirs.size > 0) {
                await mapWithConcurrency([...uniqueDirs], SKILL_STORE_FS_CONCURRENCY, async dir => {
                    await mkdir(dir, { recursive: true, mode: 0o700 });
                });
            }
            await mapWithConcurrency(item.files, SKILL_STORE_FS_CONCURRENCY, async entry => {
                const path = join(staging, entry.path);
                await writeFile(path, Buffer.from(entry.contentBase64, 'base64'), { flag: 'wx', mode: entry.unixMode && entry.unixMode & 0o111 ? 0o755 : 0o644 });
            });
            await makeReadOnly(staging);
            await rename(staging, target);
            return target;
        } catch (error) {
            await removeOwnedTree(staging);
            throw error;
        }
    };
    return {
        ensureSkillSessionDir(request: EnsureSkillSessionDirInput): Promise<EnsureSkillSessionDirResult> {
            return serialize(async () => {
                const admitted = EnsureSkillSessionDirInputSchema.parse(request);
                const pluginRoot = ownerDirectory(admitted.ownerKey); const skillsRoot = join(pluginRoot, 'skills');
                const failed: EnsureSkillSessionDirResult['failed'] = [];
                const items: SkillSessionItem[] = [];
                const result = (): EnsureSkillSessionDirResult => ({ pluginRoot, skillsRoot, failed,
                    items: items.map(({ skillId, name, digest, sourceFolderName }) => ({ skillId, name, digest,
                        directory: join(skillsRoot, sourceFolderName ?? name) })) });
                const materialized = new Map<string, string>();
                const pendingMaterializeByDigest = new Map<string, Promise<string>>();
                const materializedOutcomes = await mapWithConcurrency(admitted.items, SKILL_STORE_FS_CONCURRENCY, async item => {
                    try {
                        let pending = pendingMaterializeByDigest.get(item.digest);
                        if (!pending) {
                            pending = materialize(item);
                            pending.catch(() => {});
                            pendingMaterializeByDigest.set(item.digest, pending);
                        }
                        return { ok: true as const, item, path: await pending };
                    }
                    catch (error) { return { ok: false as const, item, detail: errorCode(error) }; }
                });
                for (const outcome of materializedOutcomes) {
                    if (outcome.ok) {
                        materialized.set(outcome.item.name, outcome.path);
                        items.push({ skillId: outcome.item.skillId, name: outcome.item.name, digest: outcome.item.digest,
                            ...(outcome.item.sourceFolderName ? { sourceFolderName: outcome.item.sourceFolderName } : {}) });
                    } else {
                        failed.push({ skillId: outcome.item.skillId, reason: 'materialize_failed', detail: outcome.detail });
                    }
                }
                const manifestPath = join(pluginRoot, 'session.json');
                const previous = await readManifest(manifestPath);
                const unchanged = previous && JSON.stringify(previous) === JSON.stringify(items);
                const copy = platform === 'win32' || admitted.materialization === 'copy';
                const previousByFolder = new Map(previous?.map(item => [item.sourceFolderName ?? item.name, item]));
                const reusable = new Set<string>();
                const reusableChecks = await mapWithConcurrency(admitted.items, SKILL_STORE_FS_CONCURRENCY, async item => {
                    if (!materialized.has(item.name)) return null;
                    const folder = item.sourceFolderName ?? item.name;
                    const prior = previousByFolder.get(folder);
                    if (!prior || prior.skillId !== item.skillId || prior.name !== item.name || prior.digest !== item.digest) return null;
                    const directory = join(skillsRoot, folder);
                    let entrypoint: Stats;
                    try { entrypoint = await lstat(join(directory, 'SKILL.md')); }
                    catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
                    if (!entrypoint.isFile()) return null;
                    const otherEntries = item.files.filter(entry => entry.path !== 'SKILL.md');
                    const entryChecks = await mapWithConcurrency(otherEntries, SKILL_STORE_FS_CONCURRENCY, async entry => {
                        let info: Stats;
                        try { info = await lstat(join(directory, entry.path)); }
                        catch (error) {
                            if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
                            return false;
                        }
                        return info.isFile() || (!copy && info.isSymbolicLink());
                    });
                    if (!entryChecks.every(Boolean)) return null;
                    if (copy && !(await Promise.all((await readdir(directory)).map(async name =>
                        !(await lstat(join(directory, name))).isSymbolicLink()))).every(Boolean)) return null;
                    return folder;
                });
                for (const folder of reusableChecks) if (folder !== null) reusable.add(folder);
                const marketplaceManifest = join(pluginRoot, '.augment-plugin', 'marketplace.json');
                if (unchanged && reusable.size === items.length && await exists(skillsRoot)
                    && (await readdir(skillsRoot)).length === items.length && await exists(marketplaceManifest)) return result();
                await mkdir(pluginRoot, { recursive: true, mode: 0o700 });
                await mkdir(skillsRoot, { recursive: true, mode: 0o700 });
                await chmod(skillsRoot, 0o700);
                const linkOutcomes = await mapWithConcurrency(items, SKILL_STORE_FS_CONCURRENCY, async item => {
                    if (reusable.has(item.sourceFolderName ?? item.name)) return { ok: true as const, item };
                    const destination = join(skillsRoot, item.sourceFolderName ?? item.name);
                    const temporary = join(skillsRoot, `.staging-${randomUUID()}`);
                    try {
                        const source = materialized.get(item.name)!;
                        // Keep source folders for sibling links and a real entrypoint for native scanners
                        // (including Codex 0.162.1), which skip file-symlink SKILL.md entries.
                        if (copy) await cp(source, temporary, { recursive: true });
                        else {
                            await linkDirectoryChildren({ source, destination: temporary, exclude: ['SKILL.md'] });
                            await cp(join(source, 'SKILL.md'), join(temporary, 'SKILL.md'));
                        }
                        await makeReadOnly(temporary);
                        await removeOwnedTree(destination);
                        await rename(temporary, destination);
                        return { ok: true as const, item };
                    } catch (error) {
                        await removeOwnedTree(temporary);
                        return { ok: false as const, item, detail: errorCode(error) };
                    }
                });
                items.length = 0;
                for (const outcome of linkOutcomes) {
                    if (outcome.ok) items.push(outcome.item);
                    else failed.push({ skillId: outcome.item.skillId, reason: 'materialize_failed', detail: outcome.detail });
                }
                const kept = new Set(items.map(item => item.sourceFolderName ?? item.name));
                const staleNames = (await readdir(skillsRoot)).filter(name => !kept.has(name));
                await mapWithConcurrency(staleNames, SKILL_STORE_FS_CONCURRENCY, name => removeOwnedTree(join(skillsRoot, name)));
                await chmod(skillsRoot, 0o555);
                const pluginManifest = join(pluginRoot, '.claude-plugin', 'plugin.json');
                if (!await exists(pluginManifest)) {
                    await mkdir(dirname(pluginManifest), { recursive: true, mode: 0o700 });
                    await writeFile(pluginManifest, JSON.stringify({ name: 'happier', version: '1.0.0', description: 'Your Happier skills' }), { mode: 0o444 });
                }
                // Both vendor formats reference this same daemon-owned tree; no plugin stages a second copy.
                if (!await exists(marketplaceManifest)) {
                    await mkdir(dirname(marketplaceManifest), { recursive: true, mode: 0o700 });
                    await writeFile(marketplaceManifest, JSON.stringify({ name: 'happier', plugins: [{ name: 'happier', source: '.' }] }), { mode: 0o444 });
                }
                const temporaryManifest = join(pluginRoot, `.session-${randomUUID()}.json`);
                try {
                    await writeFile(temporaryManifest, JSON.stringify({ items }), { mode: 0o444 });
                    if (platform === 'win32' && await exists(manifestPath)) await chmod(manifestPath, 0o600);
                    await rename(temporaryManifest, manifestPath);
                } finally { await rm(temporaryManifest, { force: true }); }
                return result();
            });
        },
        /** Full local-data removal follows confirmed shutdown, rather than cache collection. */
        retire(): Promise<void> {
            return serialize(() => removeOwnedTree(root));
        },
        releaseSkillSessionDirs(ownerKey: string): Promise<void> {
            return serialize(() => removeOwnedTree(ownerDirectory(ownerKey)));
        },
        async collectSkillCache(request: CollectionInput = {}): Promise<void> {
            // Remote inventory must not hold up unrelated Session materialization.
            const libraryDigests = await readLibraryDigests(request);
            if (libraryDigests !== null) await serialize(() => collect(libraryDigests));
        },
        readLiveSkillCachePaths(): Promise<SkillCachePaths> { return serialize(readRoots); },
        async reconcileSkillSessionDirs(request: Readonly<{ liveSessionIds: readonly string[] | null; libraryDigests?: readonly string[] | null }>): Promise<void> {
            // Detached Runs never resume through daemon re-adoption. Retire their
            // private scratch root before inspecting manifests: a crash may have
            // happened between creating its directory and publishing session.json.
            await serialize(() => removeOwnedTree(join(scopes, ownScope, 'runs')));
            if (request.liveSessionIds === null) return;
            const libraryDigests = await readLibraryDigests(request);
            if (libraryDigests === null) return;
            // The daemon's only caller awaits this after re-adoption and before
            // admitting Session control. Its live census stays a startup input.
            const liveSessionIds = request.liveSessionIds;
            return serialize(async () => {
                const live = new Set(liveSessionIds.map(id => segment.parse(id)));
                // Inventory uncertainty prevents both folder deletion and the subsequent cache sweep.
                if (!(await readRoots()).reliable) return;
                const staleSessionDirs = (await directoryEntries(join(scopes, ownScope, 'sessions')))
                    .filter(sessionId => !live.has(sessionId))
                    .map(sessionId => ownerDirectory(sessionId));
                if (staleSessionDirs.length > 0) {
                    await mapWithConcurrency(staleSessionDirs, SKILL_STORE_FS_CONCURRENCY, removeOwnedTree);
                }
                await collect(libraryDigests);
            });
        },
    };
}
export type SkillStore = ReturnType<typeof createSkillStore>;

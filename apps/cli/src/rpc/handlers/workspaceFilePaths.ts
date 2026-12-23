import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import {
    filesystemPathComparisonKey,
    normalizeFilesystemPathForPolicy,
    type FilesystemAccessPolicy,
} from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from './fileSystem/accessPolicy/filesystemPathAuthorization';

/** Shared admission and exclusions for the two workspace-file ripgrep operations. */
/** Folders no workspace-file operation walks into. */
export const WORKSPACE_FILE_EXCLUDED_DIRECTORY_NAMES: ReadonlySet<string> = new Set(['.git', 'node_modules']);

export function workspaceFileExclusionArguments(globFlag: '--glob' | '--iglob' = '--glob'): string[] {
    return [...WORKSPACE_FILE_EXCLUDED_DIRECTORY_NAMES].flatMap((name) => [globFlag, `!**/${name}/**`]);
}

export function isSafeRelativeWorkspacePath(value: string): boolean {
    if (!value || value.includes('\0')) return false;
    if (value.startsWith('/') || value.startsWith('\\')) return false;
    if (/^[A-Za-z]:[\\/]/u.test(value)) return false;
    return !value.replace(/\\/g, '/').split('/').some((segment) => segment === '..');
}

async function defaultHasGitMarker(dirPath: string): Promise<boolean> {
    try {
        await currentWorkspaceSource().stat(join(dirPath, '.git'));
        return true;
    } catch {
        return false;
    }
}

function collectHomeComparisonKeys(homeRaw: string, platform: NodeJS.Platform): ReadonlySet<string> {
    const keys = new Set<string>();
    const trimmed = homeRaw.trim();
    if (!trimmed) return keys;
    keys.add(filesystemPathComparisonKey(normalizeFilesystemPathForPolicy(trimmed, platform), platform));
    if (platform === process.platform && currentWorkspaceSource().kind === 'local') {
        try {
            keys.add(filesystemPathComparisonKey(normalizeFilesystemPathForPolicy(realpathSync(trimmed), platform), platform));
        } catch {
            // Unresolvable home path keeps its normalized comparison key.
        }
    }
    return keys;
}

/**
 * Content search and replace refuse a whole disk root or a non-Git OS home
 * folder so a misplaced root cannot saturate disk I/O. Any subfolder of home
 * is allowed, and a home folder that is itself a Git repository (dotfiles)
 * counts as a project and is searched with its ignore rules.
 */
export async function isBroadContentSearchRoot(
    resolvedPath: string,
    options?: Readonly<{
        homeDir?: string;
        platform?: NodeJS.Platform;
        hasGitDirectory?: (dirPath: string) => Promise<boolean>;
    }>,
): Promise<boolean> {
    const platform = options?.platform ?? process.platform;
    const api = platform === 'win32' ? win32 : posix;
    const normalized = normalizeFilesystemPathForPolicy(resolvedPath, platform);
    if (api.parse(normalized).root === normalized) return true;

    const homeRaw = options?.homeDir ?? homedir();
    const homeKeys = collectHomeComparisonKeys(homeRaw, platform);
    if (homeKeys.size === 0) return false;
    const targetKey = filesystemPathComparisonKey(normalized, platform);
    if (!homeKeys.has(targetKey)) return false;

    const hasGit = await (options?.hasGitDirectory ?? defaultHasGitMarker)(resolvedPath);
    return !hasGit;
}

const MAX_SUGGESTED_PROJECT_ROOTS = 5;

/**
 * Filter already-known in-memory project folders (zero filesystem scan) for
 * non-broad, policy-allowed suggestions when refusing a broad content root.
 */
export async function selectSuggestedKnownProjectRoots(input: Readonly<{
    candidates: readonly string[];
    refusedRootPath: string;
    defaultDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    max?: number;
    homeDir?: string;
    platform?: NodeJS.Platform;
    hasGitDirectory?: (dirPath: string) => Promise<boolean>;
}>): Promise<string[]> {
    const limit = Math.max(0, Math.min(input.max ?? MAX_SUGGESTED_PROJECT_ROOTS, MAX_SUGGESTED_PROJECT_ROOTS));
    if (limit === 0 || input.candidates.length === 0) return [];
    const platform = input.platform ?? process.platform;
    const seen = new Set<string>([filesystemPathComparisonKey(normalizeFilesystemPathForPolicy(input.refusedRootPath, platform), platform)]);
    const suggested: string[] = [];
    for (const candidate of input.candidates) {
        if (suggested.length >= limit) break;
        const trimmed = candidate.trim();
        if (!trimmed) continue;
        const auth = authorizeFilesystemPath({
            targetPath: trimmed,
            defaultDirectory: input.defaultDirectory,
            accessPolicy: input.accessPolicy,
            platform,
        });
        if (!auth.valid) continue;
        const key = filesystemPathComparisonKey(normalizeFilesystemPathForPolicy(auth.resolvedPath, platform), platform);
        if (seen.has(key)) continue;
        seen.add(key);
        if (await isBroadContentSearchRoot(auth.resolvedPath, {
            ...(input.homeDir === undefined ? {} : { homeDir: input.homeDir }),
            platform,
            ...(input.hasGitDirectory ? { hasGitDirectory: input.hasGitDirectory } : {}),
        })) continue;
        suggested.push(auth.resolvedPath);
    }
    return suggested;
}

export function formatBroadContentSearchRootMessage(resolvedPath: string, suggestedRoots?: readonly string[]): string {
    const base = `Cannot search file contents across "${resolvedPath}" because it is a whole disk or home folder. Specify a project folder path.`;
    if (!suggestedRoots || suggestedRoots.length === 0) return base;
    const bounded = suggestedRoots.slice(0, MAX_SUGGESTED_PROJECT_ROOTS);
    return `${base} Known project folders on this Machine: ${bounded.join(', ')}.`;
}

import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { resolveWindowsCommandOnPath } from '../process/index.js';
import { resolveDirectJavaScriptRuntimeCommand, resolveExplicitJavaScriptRuntimeCommand } from './managedJavaScriptRuntime.js';
import { resolveBunRuntimeCommandWithDeps } from './runtimeResolution.js';

export type InstalledJavaScriptTool = Readonly<{
    executablePath: string;
    args: readonly string[];
    version?: string;
    environmentOverlay?: Readonly<Record<string, string>>;
}>;

const packages: Readonly<Record<string, readonly string[]>> = {
    npm: ['npm'], yarn: ['yarn', '@yarnpkg/cli-dist'], pnpm: ['pnpm', '@pnpm/exe'],
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Corepack 0.36 installed receipts; read its existing selected package, never invoke the downloader. */
async function readInstalledCorepackEntrypoint(tool: string, processEnv: NodeJS.ProcessEnv, requestedVersion?: string): Promise<Readonly<{ path: string; version?: string }> | null> {
    const home = processEnv.COREPACK_HOME ?? join(processEnv.XDG_CACHE_HOME ?? processEnv.LOCALAPPDATA
        ?? join(homedir(), process.platform === 'win32' ? 'AppData/Local' : '.cache'), 'node/corepack');
    try {
        let reference = requestedVersion;
        if (reference === undefined) {
            const selected: unknown = JSON.parse(await readFile(join(home, 'lastKnownGood.json'), 'utf8'));
            if (!record(selected) || typeof selected[tool] !== 'string') return null;
            reference = selected[tool];
        }
        const version = reference.split('+')[0];
        if (!version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) return null;
        const directory = join(home, 'v1', tool, version);
        const receipt: unknown = JSON.parse(await readFile(join(directory, '.corepack'), 'utf8'));
        if (!record(receipt) || !record(receipt.locator) || receipt.locator.name !== tool
            || typeof receipt.locator.reference !== 'string' || receipt.locator.reference.split('+')[0] !== version) return null;
        if (Array.isArray(receipt.bin)) {
            // Corepack 0.36's single-file Yarn distribution has no package.json.
            // Its completed receipt owns the installed version, not the request.
            if (tool !== 'yarn' || !receipt.bin.every(name => typeof name === 'string') || !receipt.bin.includes(tool)) return null;
            return { path: join(directory, 'yarn.js'), version: receipt.locator.reference.split('+')[0] };
        }
        if (!record(receipt.bin) || typeof receipt.bin[tool] !== 'string') return null;
        const entrypoint = resolve(directory, receipt.bin[tool]);
        const within = relative(directory, entrypoint);
        if (isAbsolute(within) || within === '..' || within.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) return null;
        return { path: entrypoint };
    } catch { return null; }
}

async function isDirectExecutable(entrypoint: string, windows: boolean): Promise<boolean> {
    if (windows && !/\.exe$/i.test(entrypoint)) return false;
    try {
        await access(entrypoint, windows ? constants.F_OK : constants.X_OK);
        return (await stat(entrypoint)).isFile();
    } catch { return false; }
}

/** Resolves from installed files only, without invoking a version probe or the Corepack downloader. */
export async function resolveInstalledJavaScriptTool(tool: string, processEnv: NodeJS.ProcessEnv = process.env, requestedVersion?: string): Promise<InstalledJavaScriptTool | null> {
    const windows = process.platform === 'win32';
    if (tool === 'bun') {
        const runtime = resolveBunRuntimeCommandWithDeps(null, processEnv, {}, { resolveExplicitJavaScriptRuntimeCommand });
        if (!runtime || !isAbsolute(runtime) || !await isDirectExecutable(runtime, windows)) return null;
        const version = runtime === process.execPath ? process.versions.bun : undefined;
        return { executablePath: runtime, args: [], ...(version ? { version } : {}) };
    }
    if (tool !== 'node' && !Object.hasOwn(packages, tool)) return null;
    const runtime = resolveDirectJavaScriptRuntimeCommand({ isBunRuntime: false, processEnv });
    const node = runtime && isAbsolute(runtime) && /^node(?:\.exe)?$/i.test(basename(runtime)) ? runtime : null;
    const runtimeVersion = node === process.execPath ? process.versions.node : undefined;
    if (tool === 'node') return node ? { executablePath: node, args: [], ...(runtimeVersion ? { version: runtimeVersion } : {}) } : null;
    const candidates: { path: string; version?: string; fromPath?: true }[] = [];
    const pin = requestedVersion?.replace(/\+sha(?:1|224|256|384|512)\.[0-9a-f]+$/i, '');
    const hostPath = processEnv.PATH ?? (windows
        ? Object.entries(processEnv).find(([key]) => key.toLowerCase() === 'path')?.[1]
        : undefined) ?? '';
    const pathDirectories = hostPath.split(delimiter).filter(Boolean);
    if (windows) {
        for (const directory of pathDirectories) {
            const searchEnvironment = { ...processEnv, PATH: directory };
            const command = resolveWindowsCommandOnPath(tool, searchEnvironment);
            if (!command) continue;
            candidates.push({ path: command, fromPath: true });
            // npm's Windows shims are siblings of the installed node_modules.
            for (const name of [...packages[tool], 'corepack']) {
                const packageRoot = join(dirname(command), 'node_modules', name);
                try {
                    const pkg: unknown = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
                    if (record(pkg) && record(pkg.bin) && typeof pkg.bin[tool] === 'string') candidates.push({ path: resolve(packageRoot, pkg.bin[tool]) });
                } catch { /* An absent package is not installation authority. */ }
            }
            const executable = resolveWindowsCommandOnPath(tool, searchEnvironment, path => /\.exe$/i.test(path));
            if (executable && executable !== command) candidates.push({ path: executable, fromPath: true });
        }
    } else {
        for (const directory of pathDirectories) {
            const candidate = join(directory, tool);
            try {
                await access(candidate, constants.X_OK);
                candidates.push({ path: candidate, fromPath: true });
            } catch { /* Keep the host PATH selection order. */ }
        }
    }
    let fallback: InstalledJavaScriptTool | null = null;
    let versionless: InstalledJavaScriptTool | null = null;
    const resolveJavaScript = (entrypoint: string, version: string): InstalledJavaScriptTool | null => node ? {
        executablePath: node, args: [entrypoint], version,
        environmentOverlay: { PATH: [dirname(node), hostPath].filter(Boolean).join(delimiter) },
    } : null;
    let checkedCorepack = false;
    for (const [index, candidate] of candidates.entries()) {
        const entrypoint = await realpath(candidate.path).catch(() => null);
        if (!entrypoint) continue;
        const javaScript = /\.(?:c?js|mjs)$/i.test(entrypoint);
        if (candidate.version) {
            const installed = resolveJavaScript(entrypoint, candidate.version);
            if (installed && (!pin || candidate.version === pin)) return installed;
            fallback ??= installed;
            continue;
        }
        let corepack = false;
        for (let directory = dirname(entrypoint);;) {
            let pkg: unknown;
            try { pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); }
            catch { pkg = undefined; }
            if (pkg !== undefined) {
                corepack = record(pkg) && pkg.name === 'corepack';
                if (!record(pkg) || typeof pkg.name !== 'string' || (!packages[tool].includes(pkg.name) && !corepack)
                    || typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version)) break;
                const bin = typeof pkg.bin === 'string' ? pkg.bin : record(pkg.bin) ? pkg.bin[tool] : undefined;
                if (typeof bin !== 'string') break;
                const declared = resolve(directory, bin);
                const within = relative(directory, declared);
                if (isAbsolute(within) || within === '..' || within.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
                    || await realpath(declared).catch(() => null) !== entrypoint) break;
                if (corepack) {
                    if (!checkedCorepack) {
                        checkedCorepack = true;
                        const exact = pin ? await readInstalledCorepackEntrypoint(tool, processEnv, requestedVersion) : null;
                        const selected = await readInstalledCorepackEntrypoint(tool, processEnv);
                        const receipts = [exact, selected?.path === exact?.path ? null : selected]
                            .filter(receipt => receipt !== null);
                        candidates.splice(index + 1, 0, ...receipts);
                    }
                    break;
                }
                const installed = javaScript ? resolveJavaScript(entrypoint, pkg.version)
                    : await isDirectExecutable(entrypoint, windows) ? { executablePath: entrypoint, args: [], version: pkg.version } : null;
                if (installed && (!pin || pkg.version === pin)) return installed;
                fallback ??= installed;
                break;
            }
            const parent = dirname(directory);
            if (parent === directory) break;
            directory = parent;
        }
        if (!versionless && candidate.fromPath && !javaScript && !corepack && await isDirectExecutable(entrypoint, windows)) {
            versionless = { executablePath: entrypoint, args: [] };
        }
    }
    return fallback ?? versionless;
}

import { open, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve, win32 } from 'node:path';

import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';

import { logger } from '@/ui/logger';

export type CliVersionProbeResult = Readonly<{ version: string | null; successful: boolean; timedOut?: true }>;
type ProbeLauncher = 'imageShim' | 'packageRunner';

type VersionFact = Readonly<{ identity: string; probeKey: string; version: string }>;
type FailedProbe = Readonly<{ identity: string; probeKey: string }>;

/**
 * Inventory reuse only; launch/install verification continues to own its fresh probes.
 *
 * A version is a fact about the executable that answered it, so it is held until that
 * executable changes on disk, not for a period of time. Native binaries are keyed on their
 * real path and stat identity. A script launcher (npm/node bin, shell or `.cmd` wrapper) is
 * keyed on its real path and stat, the stat of every file it names (its resolved target),
 * and the nearest `package.json` of each, so `npm i -g`, a vendor update or a reinstall
 * changes the key and the next read probes again. An unchanged CLI needs only file observations.
 */
export class CliVersionCache {
    // One current executable fact per Agent, rather than one entry per historical fingerprint.
    #caches = new Map<string, AsyncTtlCache<VersionFact>>();
    #failures = new Map<string, FailedProbe>();

    clear(): void {
        // Pending probes may finish, but can publish only into their retired cache instance.
        this.#caches = new Map<string, AsyncTtlCache<VersionFact>>();
        this.#failures = new Map<string, FailedProbe>();
    }

    async read(params: Readonly<{
        name: string;
        resolvedPath: string;
        fresh: boolean;
        identity?: string | null;
        /** The admitted environment projection; a different one is a different observation. */
        probeKey: string;
        /** Resolves a bare command a wrapper launcher execs (PATH lookup, no process). */
        resolveCommand?: (command: string) => string | null;
        probe: () => Promise<CliVersionProbeResult>;
    }>): Promise<string | null> {
        let cache = this.#caches.get(params.name);
        if (!cache || params.fresh) {
            cache = new AsyncTtlCache<VersionFact>({ successTtlMs: Infinity, errorTtlMs: 0 });
            this.#caches.set(params.name, cache);
            this.#failures.delete(params.name);
        }
        const identity = params.identity === undefined
            ? await readExecutableIdentity(params.resolvedPath, params.resolveCommand)
            : params.identity;
        const cached = cache.get(params.name);
        if (!params.fresh && identity && cached?.kind === 'success'
            && cached.value.identity === identity && cached.value.probeKey === params.probeKey) {
            return cached.value.version;
        }
        const failures = this.#failures;
        const failed = failures.get(params.name);
        // A probe that yielded no version (no answer or a failed process) is remembered
        // under the same executable identity as a success, so it runs again only when the CLI
        // changes on disk or on an explicit refresh. A failed process's banner is never held.
        if (!params.fresh && identity && failed && failed.identity === identity && failed.probeKey === params.probeKey) {
            return null;
        }
        const run = async () => {
            const { version, successful, timedOut } = await params.probe();
            // The same executable can answer on a warm start after a cold-start deadline.
            // The in-flight promise is still shared, but that deadline says nothing about the next read.
            if (timedOut) return null;
            if (this.#caches.get(params.name) === cache) {
                if (!(successful && version) && identity) {
                    failures.set(params.name, { identity, probeKey: params.probeKey });
                } else failures.delete(params.name);
            }
            // Updates may retarget a launcher while the bounded process probe is running.
            // Admit only an observation bracketed by the same executable identity.
            if (successful && identity && version
                && await readExecutableIdentity(params.resolvedPath, params.resolveCommand) === identity) {
                cache.setSuccess(params.name, { identity, probeKey: params.probeKey, version });
            }
            return version;
        };
        // Explicit recovery never waits on an older ordinary observation. Only the existing
        // bounded process probe is coalesced; filesystem identity reads happen beforehand.
        return params.fresh ? await run() : await cache.runDedupe(
            JSON.stringify([params.name, params.resolvedPath, identity, params.probeKey]), run,
        );
    }
}

const NATIVE_MAGICS = [0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca];
// A launcher is a small wrapper; a larger script is the program itself (e.g. a bundled cli.js)
// and is fully keyed by its own stat and package.json without reading its text for version identity.
const LAUNCHER_TEXT_MAX_BYTES = 64 * 1024;

function statIdentity(path: string, info: Readonly<{ dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }>): unknown[] {
    return [path, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs];
}

function isInstallOnLaunchCommand(command: string, args: readonly string[]): boolean {
    let name = win32.basename(command).toLowerCase().replace(/\.(?:cmd|bat|exe|com)$/, '');
    if ((name === 'node' || name === 'nodejs') && args[0]) {
        name = win32.basename(args[0]).toLowerCase();
        if (name !== 'npx-cli.js' && name !== 'npm-cli.js') return false;
        args = args.slice(1);
    }
    if (/^(?:npx(?:-cli\.js)?|uvx|bunx)$/.test(name)) return true;
    if (name === 'npm' || name === 'npm-cli.js') {
        // These npm options take no following operand. A value for another flag
        // must not be mistaken for the exec subcommand.
        const firstCommand = args.find(arg => !/^(?:--\w[\w-]*=|-s$|--silent$|-y$|--yes$)/.test(arg));
        return firstCommand?.toLowerCase() === 'exec' || firstCommand?.toLowerCase() === 'x';
    }
    const subcommand = args[0]?.toLowerCase();
    return ((name === 'pnpm' || name === 'yarn' || name === 'yarnpkg') && subcommand === 'dlx')
        || (name === 'uv' && subcommand === 'tool' && args[1]?.toLowerCase() === 'run')
        || (name === 'bun' && subcommand === 'x');
}

function scriptLauncher(text: string): ProbeLauncher | null {
    // The Boat marker takes precedence even when that shim delegates to a package runner.
    if (/^\s*(?:#|@?rem\s)\s*ascii-harness-shim\s*$/im.test(text)) return 'imageShim';
    for (const line of text.split(/\r?\n/)) {
        // Match a command at the start of a shell statement, including common Windows shims
        // and env shebangs. A package runner named in a comment or an argument is only text.
        const invocation = line.match(/^\s*(?:#!\s*(?:\S+[/\\])?env\s+(?:-S\s+)?|@?(?:(?:exec|call|command)\s+|&\s*)?(?:env\s+)?)(?:"([^"]+)"|'([^']+)'|([^\s"'#;&|]+))(?=\s|$)\s*(.*)$/i);
        if (!invocation) continue;
        const command = invocation[1] ?? invocation[2] ?? invocation[3];
        const args = invocation[4].match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
        if (isInstallOnLaunchCommand(command, args.map(arg => arg.replace(/^["']|["']$/g, '')))) return 'packageRunner';
    }
    return null;
}

/** One filesystem observation supplies the passive-probe decision and optional version identity. */
export async function inspectAgentProbeExecutable(path: string, options: Readonly<{
    command?: string;
    args?: readonly string[];
    resolveCommand?: (command: string) => string | null;
    includeIdentity?: boolean;
}> = {}): Promise<Readonly<{ launcher: ProbeLauncher | null; identity: string | null }>> {
    const args = options.args ?? [];
    let launcher: ProbeLauncher | null = isInstallOnLaunchCommand(options.command ?? path, args)
        || isInstallOnLaunchCommand(path, args) ? 'packageRunner' : null;
    try {
        const resolved = await realpath(path);
        if (isInstallOnLaunchCommand(resolved, args)) launcher = 'packageRunner';
        const file = await open(resolved, 'r');
        try {
            const info = await file.stat();
            const header = Buffer.alloc(4);
            const { bytesRead } = await file.read(header, 0, header.length, 0);
            const native = bytesRead >= 4 && (header.readUInt32BE(0) === 0x7f454c46 // ELF
                || header.subarray(0, 2).toString('ascii') === 'MZ' // PE
                || NATIVE_MAGICS.includes(header.readUInt32BE(0))); // Mach-O
            if (native) return { launcher, identity: options.includeIdentity ? JSON.stringify(statIdentity(resolved, info)) : null };
            const text = (await file.read(Buffer.alloc(Math.min(info.size, LAUNCHER_TEXT_MAX_BYTES)), 0,
                Math.min(info.size, LAUNCHER_TEXT_MAX_BYTES), 0)).buffer.toString('utf8');
            launcher = scriptLauncher(text) ?? launcher;
            if (launcher === 'imageShim' || !options.includeIdentity) return { launcher, identity: null };
            const targets = await readLauncherTargets(resolved, info.size <= LAUNCHER_TEXT_MAX_BYTES ? text : '', options.resolveCommand);
            const packages = await Promise.all([resolved, ...targets.map(target => target[0] as string)].map(readNearestPackageJsonIdentity));
            return { launcher,
                identity: JSON.stringify(['launcher', statIdentity(resolved, info), targets, [...new Set(packages.map(p => JSON.stringify(p)))]]),
            };
        } finally { await file.close(); }
    } catch (error) {
        logger.warn('[capabilities] Executable observation unavailable', { error });
        return { launcher, identity: null };
    }
}

export async function readExecutableIdentity(path: string, resolveCommand?: (command: string) => string | null): Promise<string | null> {
    return (await inspectAgentProbeExecutable(path, { resolveCommand, includeIdentity: true })).identity;
}

/** Files a wrapper names: quoted or bare path tokens (relative to the launcher), and the command it execs. */
async function readLauncherTargets(launcher: string, text: string, resolveCommand?: (command: string) => string | null): Promise<unknown[][]> {
    if (!text) return [];
    const base = dirname(launcher);
    const candidates = new Set<string>();
    const normalized = text
        .replace(/%~?dp0%?\\?/gi, `${base}/`)
        .replace(/\$\{?basedir\}?\/?/g, `${base}/`)
        .replace(/\$\(\s*dirname\s+"?\$0"?\s*\)\/?/g, `${base}/`);
    for (const match of normalized.matchAll(/["'`]([^"'`\r\n]+)["'`]|([^\s"'`;|&()<>]+)/g)) {
        const token = (match[1] ?? match[2] ?? '').trim();
        if (!token || /^[a-z]+:\/\//i.test(token)) continue;
        if (token.includes('/') || token.includes('\\') || token.startsWith('.')) {
            candidates.add(isAbsolute(token) ? token : resolve(base, token));
        }
    }
    const exec = /(?:^|\n)\s*exec\s+("?)([^\s"]+)\1/.exec(normalized)?.[2];
    if (exec && !exec.includes('/') && !exec.includes('\\')) {
        const command = resolveCommand?.(exec);
        if (command) candidates.add(command);
    }
    const targets: unknown[][] = [];
    for (const candidate of [...candidates].sort()) {
        try {
            const real = await realpath(candidate);
            if (real === launcher) continue;
            const info = await stat(real);
            if (info.isFile()) targets.push(statIdentity(real, info));
        } catch { /* Not a file this launcher can reach; not part of its identity. */ }
    }
    return targets;
}

async function readNearestPackageJsonIdentity(file: string): Promise<unknown[] | null> {
    const root = parse(file).root;
    for (let directory = dirname(file); ; directory = dirname(directory)) {
        const candidate = join(directory, 'package.json');
        const info = await stat(candidate).catch(() => null);
        if (info?.isFile()) return statIdentity(candidate, info);
        if (directory === root || dirname(directory) === directory) return null;
    }
}

import { lstat, readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { MachineSetupEffectError, readMachineSetupStepExecutionUserV1, type MachineRecipeStepV1, type MachineSetupStepObservationV1 } from './index.js';
import type { MachineElevationFailureV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineSetupNativeCommandResult } from './nativeBackend.js';
import type { NativeRun } from './nativeSystemBackend.js';
import { isMissingNativeFile } from './nativeFileSafety.js';
import { readNativeAptPackages } from './nativeAptPackages.js';

type PackageStep = Extract<MachineRecipeStepV1, { kind: 'package' }>;
type Package = PackageStep['packages'][number];
type Facts = MachineSetupStepObservationV1['facts'];
type Installed = { version: string; architecture: string; configurationPending?: boolean };
const locale = { LC_ALL: 'C' };
const observation = (step: PackageStep, status: MachineSetupStepObservationV1['status'], facts: Facts,
    reason?: string): MachineSetupStepObservationV1 => ({ stepId: step.id, status, facts, ...(reason ? { reason } : {}) });
const unsupported = (step: PackageStep, requiredFact: string, extra: Facts = {}) => observation(step, 'unsupported',
    { manager: step.manager, requiredFact, ...extra }, 'required_fact_unavailable');
const unavailable = (step: PackageStep, facts: Facts = {}) => observation(step, 'unavailable', facts, 'required_fact_unavailable');
function rows(value: string): string[][] { return value.trim().split(/\r?\n/).filter(Boolean).map(line => line.split('\t')); }
function packageKey(pkg: { name: string; kind?: unknown; source?: unknown; scope?: unknown }) {
    return JSON.stringify([pkg.name, pkg.kind ?? null, pkg.source ?? null, pkg.scope ?? null]);
}
function pending(step: PackageStep, installed: ReadonlyMap<string, Installed>) {
    return step.packages.filter(pkg => step.state === 'absent' ? installed.has(packageKey(pkg))
        : installed.get(packageKey(pkg))?.configurationPending || !installed.has(packageKey(pkg)) || pkg.version !== undefined && installed.get(packageKey(pkg))?.version !== pkg.version
            && !(step.manager === 'dnf' && installed.get(packageKey(pkg))?.version === `0:${pkg.version}`));
}

const aptLocks = new Set(['/var/lib/dpkg/lock', '/var/lib/dpkg/lock-frontend', '/var/lib/apt/lists/lock', '/var/cache/apt/archives/lock']);
async function inspectAptLockIdentities(): Promise<'busy' | 'clear' | 'unknown'> {
    try {
        const [locks, identities] = await Promise.all([
            readFile('/proc/locks', 'utf8'),
            Promise.all([...aptLocks].map(async path => {
                try {
                    const { dev, ino } = await stat(path, { bigint: true });
                    // Linux dev_t encodes the major and minor in disjoint bit ranges.
                    const major = (dev >> 8n & 0xfffn) | (dev >> 32n & 0xfffff000n);
                    const minor = (dev & 0xffn) | (dev >> 12n & 0xffffff00n);
                    return `${major.toString(16)}:${minor.toString(16)}:${ino}`;
                } catch (error) { if (isMissingNativeFile(error)) return null; throw error; }
            })),
        ]);
        const targets = new Set(identities.filter(identity => identity !== null));
        let unknown = false;
        for (const line of locks.split('\n').filter(line => line.trim())) {
            const match = /^\d+:\s+(?:->\s+)?\S+\s+\S+\s+\S+\s+-?\d+\s+([a-fA-F0-9]+):([a-fA-F0-9]+):(\d+)\s+\d+\s+(?:\d+|EOF)\s*$/.exec(line);
            if (!match) { unknown = true; continue; }
            const identity = `${BigInt(`0x${match[1]}`).toString(16)}:${BigInt(`0x${match[2]}`).toString(16)}:${BigInt(match[3]!)}`;
            if (targets.has(identity)) return 'busy';
        }
        return unknown ? 'unknown' : 'clear';
    } catch { return 'unknown'; }
}
/** Advisory locks stay manager-owned; this never deletes or acquires them. */
export async function inspectAptLocks(run: NativeRun): Promise<'busy' | 'clear' | 'unknown'> {
    const result = await run('lslocks', ['--json', '--notruncate', '--output', 'PATH'], locale);
    if (result.code !== 0) return 'unknown';
    // Older util-linux versions can print nothing for an empty lock table.
    if (result.stdout.trim() === '') return inspectAptLockIdentities();
    let value: unknown;
    try { value = JSON.parse(result.stdout); } catch { return 'unknown'; }
    if (!value || typeof value !== 'object' || !('locks' in value) || !Array.isArray(value.locks)) return 'unknown';
    let unknown = false;
    for (const lock of value.locks) {
        if (!lock || typeof lock !== 'object' || !('path' in lock) || typeof lock.path !== 'string' || lock.path.endsWith('...')) { unknown = true; continue; }
        if (aptLocks.has(lock.path)) return 'busy';
    }
    // lslocks substitutes mountpoint + "..." when another process's FD path is
    // unreadable, even with --notruncate. Identify those locks without its PATH
    // projection; older util-linux versions lack inode output columns.
    return unknown ? inspectAptLockIdentities() : 'clear';
}
const aptBusyFacts = { requiredFact: 'packageManagerLocks', remedy: 'Retry after first-boot or other package-manager updates finish.' };
async function requireAptUnlocked(run: NativeRun) {
    const lock = await inspectAptLocks(run);
    if (lock === 'clear') return;
    const reason = lock === 'busy' ? 'package_manager_busy' : 'needs_admin_to_check';
    throw new MachineSetupEffectError(reason, { kind: 'native_effect_failed', reason,
        ...(lock === 'busy' ? aptBusyFacts : { requiredFact: 'packageManagerLocks', remedy: 'check_with_administrator' }) });
}
/** Classify only fixed C-locale causes; package names, paths and native output stay private. */
async function aptCommandFailure(run: NativeRun,
    phase: NonNullable<MachineElevationFailureV1['nativeCommand']>['phase'], result: MachineSetupNativeCommandResult) {
    if (phase === 'install' && /^E: Packages need to be removed but remove is disabled\.\r?$/m.test(result.stderr)) {
        const reason = 'native_effect_failed';
        return new MachineSetupEffectError(reason, { kind: 'native_effect_failed', reason,
            remedy: 'APT refused to continue because the selected packages require removing installed packages. For OS updates, use Hold on the conflicting update, then retry.',
            nativeCommand: { command: 'apt-get', phase, exitCode: result.code, category: 'command_failed' } });
    }
    const busy = /Could not get lock[^\n]*(?:held by process|Resource temporarily unavailable)/i.test(result.stderr)
        || /Unable to acquire (?:the )?(?:dpkg frontend |directory )?lock[^\n]*another process using it/i.test(result.stderr)
        || await inspectAptLocks(run) === 'busy';
    const category = busy ? 'package_manager_busy'
        : /Unable to locate package|has no installation candidate|Version .+ was not found/i.test(result.stderr) ? 'package_unavailable'
        : /dpkg: error processing package|Sub-process \/usr\/bin\/dpkg returned an error code/i.test(result.stderr) ? 'package_configuration_failed'
        : 'command_failed';
    const reason = busy ? 'package_manager_busy' : 'native_effect_failed';
    return new MachineSetupEffectError(reason, { kind: 'native_effect_failed', reason,
        ...(busy ? aptBusyFacts : { remedy: category === 'package_unavailable'
            ? 'Check the selected packages and enabled apt repositories, then retry.'
            : 'Check apt/dpkg package configuration with the administrator, then retry.' }),
        nativeCommand: { command: 'apt-get', phase, exitCode: result.code, category } });
}
export async function mutateApt(run: NativeRun, args: readonly string[]) {
    await requireAptUnlocked(run);
    const result = await run('apt-get', args, { ...locale, DEBIAN_FRONTEND: 'noninteractive' });
    if (result.code !== 0) throw await aptCommandFailure(run, args[0] === 'update' ? 'update' : 'install', result);
}
function controlRecords(value: string): Readonly<Record<string, string>>[] {
    return value.trim().split(/\n\s*\n/).filter(Boolean).map(block => Object.fromEntries(block.split('\n').flatMap(line => {
        const match = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
        return match ? [[match[1]!, match[2]!]] : [];
    })));
}
function parseAptPolicySections(stdout: string, names: readonly string[]): ReadonlyMap<string, string> | null {
    if (names.length === 1) return new Map([[names[0]!, stdout]]);
    const requested = new Set(names);
    const sections = new Map<string, string[]>();
    let current: string[] | null = null;
    for (const line of stdout.split(/\r?\n/)) {
        const header = /^([^\s:]+):\s*$/.exec(line);
        if (header && requested.has(header[1]!)) {
            current = sections.get(header[1]!) ?? [];
            sections.set(header[1]!, current);
            continue;
        }
        if (current) current.push(line);
        else if (line.trim()) return null;
    }
    return new Map([...sections.entries()].map(([name, lines]) => [name, lines.join('\n')]));
}
async function mapBounded<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const limit = Math.max(1, Math.min(concurrency, items.length));
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const worker = async () => {
        while (true) {
            const index = nextIndex++;
            if (index >= items.length) return;
            results[index] = await fn(items[index]!, index);
        }
    };
    await Promise.all(Array.from({ length: limit }, () => worker()));
    return results;
}
async function apt(run: NativeRun, step: PackageStep) {
    const [architecture, manager] = await Promise.all([
        run('dpkg', ['--print-architecture'], locale),
        run('apt-get', ['--version'], locale),
    ]);
    const arch = architecture.stdout.trim();
    if (manager.errorCode === 'ENOENT') return unsupported(step, 'packageManager');
    if (architecture.code !== 0 || !/^[a-z0-9-]+$/.test(arch) || manager.code !== 0) return unavailable(step, { requiredFact: 'packageManager', manager: 'apt' });
    const result = await run('dpkg-query', ['--show', '--showformat=${binary:Package}\t${Status}\t${Version}\t${Architecture}\n', '--', ...step.packages.map(pkg => pkg.name)], locale);
    if (result.code !== 0 && result.code !== 1) return unavailable(step);
    const installed = new Map<string, Installed>();
    const states = readNativeAptPackages(result.stdout);
    if (!states) return unavailable(step);
    for (const pkg of states) {
        if (!step.packages.some(selected => selected.name === pkg.name)) continue;
        // An unqualified lookup can return a foreign-architecture installation.
        // It is neither absent nor authority to remove a different architecture.
        if (pkg.architecture !== arch && pkg.architecture !== 'all' || installed.has(packageKey(pkg))) return unavailable(step);
        installed.set(packageKey(pkg), { version: pkg.version, architecture: pkg.architecture,
            ...(pkg.configurationPending ? { configurationPending: true } : {}) });
    }
    const packages = step.packages.map(pkg => ({ manager: 'apt', name: pkg.name, present: installed.has(packageKey(pkg)), ...installed.get(packageKey(pkg)) }));
    const facts: Facts = { manager: 'apt', architecture: arch, packages };
    const changes = pending(step, installed);
    if (!changes.length) return observation(step, 'satisfied', facts);
    const lock = await inspectAptLocks(run);
    if (lock === 'busy') return observation(step, 'unavailable', { ...facts, ...aptBusyFacts }, 'package_manager_busy');
    if (lock === 'unknown') return observation(step, 'unavailable', {
        ...facts, requiredFact: 'packageManagerLocks', remedy: 'check_with_administrator',
    }, 'needs_admin_to_check');
    if (step.state === 'absent') return observation(step, 'drifted', facts);
    const unresolved: string[] = [];
    const toResolve = changes.filter(pkg => {
        const current = installed.get(packageKey(pkg));
        return !(current?.configurationPending && (pkg.version === undefined || pkg.version === current.version));
    });
    if (toResolve.length) {
        const uniqueNames = [...new Set(toResolve.map(pkg => pkg.name))];
        const policy = await run('apt-cache', ['policy', '--', ...uniqueNames], locale);
        if (policy.code !== 0) return unavailable(step, facts);
        const sections = parseAptPolicySections(policy.stdout, uniqueNames);
        if (!sections) return unavailable(step, facts);
        const resolvedSpecs: Array<{ pkg: Package; targetVersion: string; spec: string }> = [];
        for (const pkg of toResolve) {
            const section = sections.get(pkg.name) ?? '';
            const candidate = /^\s*Candidate:\s*(\S+)$/m.exec(section)?.[1];
            const versions = [...section.matchAll(/^\s+(?:\*\*\*\s+)?(\S+)\s+\d+(?:\s+\(phased \d+%\))?\s*$/gm)].map(match => match[1]);
            if (!candidate && section.trim()) return unavailable(step, facts);
            // CHECK is read-only: an incomplete index is not evidence of an unsupported
            // package. Apply refreshes unresolved candidates before deciding availability.
            if (!candidate || candidate === '(none)' || pkg.version !== undefined && !versions.includes(pkg.version)) {
                unresolved.push(pkg.name); continue;
            }
            const targetVersion = pkg.version ?? candidate;
            resolvedSpecs.push({ pkg, targetVersion, spec: `${pkg.name}=${targetVersion}` });
        }
        if (resolvedSpecs.length) {
            const uniqueSpecs = [...new Set(resolvedSpecs.map(item => item.spec))];
            const available = await run('apt-cache', ['show', '--', ...uniqueSpecs], locale);
            if (available.code !== 0) return unavailable(step, facts);
            const recordsByKey = new Map<string, Readonly<Record<string, string>>[]>();
            for (const record of controlRecords(available.stdout)) {
                if (!record.Package || !record.Version) continue;
                const key = `${record.Package}\0${record.Version}`;
                const list = recordsByKey.get(key);
                if (list) list.push(record);
                else recordsByKey.set(key, [record]);
            }
            for (const { pkg, targetVersion } of resolvedSpecs) {
                const matches = recordsByKey.get(`${pkg.name}\0${targetVersion}`) ?? [];
                if (!matches.length) return unavailable(step, facts);
                if (!matches.some(record => record.Architecture === arch || record.Architecture === 'all')) return unsupported(step, 'packageArchitecture', { ...facts, package: pkg.name });
            }
        }
    }
    return observation(step, 'drifted', { ...facts, unresolvedPackages: unresolved });
}

export function readNativeDnfMajorVersion(stdout: string): 4 | 5 | undefined {
    const version = stdout.trim();
    if (/^(?:dnf5 version )?5\./m.test(version)) return 5;
    if (/^4\./m.test(version)) return 4;
}

/** Query exact repository candidates; rpm erase refuses dependent removals. */
async function dnf(run: NativeRun, step: PackageStep) {
    const manager = await run('dnf', ['--version'], locale);
    if (manager.errorCode === 'ENOENT') return unsupported(step, 'packageManager');
    if (manager.code !== 0) return unavailable(step);
    const major = readNativeDnfMajorVersion(manager.stdout);
    if (major === undefined) return unsupported(step, 'packageManagerVersion');
    const dnf5 = major === 5;
    const architecture = await run('rpm', ['--eval', '%{_arch}'], locale), arch = architecture.stdout.trim();
    if (architecture.code !== 0 || !/^[a-zA-Z0-9_]+$/.test(arch)) return unavailable(step);
    const result = await run('rpm', ['--query', '--queryformat', '%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}\t%{ARCH}\n', '--', ...step.packages.map(pkg => pkg.name)], locale);
    // rpm sums one failure per missing queried key. Its same nonzero status
    // can mean a database failure; only exact native missing-key diagnostics
    // under LC_ALL=C prove absence, never silence or stderr.
    if (result.code === null || result.stderr.trim()) return unavailable(step);
    const installed = new Map<string, Installed>();
    const missing = new Set<string>();
    let missingCount = 0;
    for (const [name, version, nativeArch] of rows(result.stdout)) {
        if (version === undefined) {
            const pkg = step.packages.find(pkg => name === `package ${pkg.name} is not installed`);
            if (pkg) { missing.add(pkg.name); missingCount++; continue; }
            return unavailable(step);
        }
        if (!step.packages.some(pkg => pkg.name === name)) continue;
        if (!name || !version || !/^\d+:[A-Za-z0-9][A-Za-z0-9.+~_-]*$/.test(version) || !nativeArch || installed.has(packageKey({ name }))) return unavailable(step);
        installed.set(packageKey({ name }), { version, architecture: nativeArch });
    }
    if (result.code !== missingCount || step.packages.some(pkg => !installed.has(packageKey(pkg)) && !missing.has(pkg.name))) return unavailable(step);
    const packages = step.packages.map(pkg => ({ manager: 'dnf', name: pkg.name, present: installed.has(packageKey(pkg)), ...installed.get(packageKey(pkg)) }));
    const facts: Facts = { manager: 'dnf', architecture: arch, packages };
    const changes = pending(step, installed);
    if (!changes.length) return observation(step, 'satisfied', facts);
    if (step.state === 'absent') return observation(step, 'drifted', facts);
    const candidates: string[] = [];
    const queryGroup = async (group: readonly Package[], latestOnly: boolean): Promise<
        { error: MachineSetupStepObservationV1 } | { byName: ReadonlyMap<string, string[][]> }
    > => {
        const uniqueNames = [...new Set(group.map(pkg => pkg.name))];
        const requestedSet = new Set(uniqueNames);
        // DNF5 needs explicit line endings and rejects an argument separator after repoquery.
        // DNF package names are validated exact identifiers before reaching the native backend.
        const available = await run('dnf', ['--quiet',
            ...(dnf5 ? ['repoquery'] : ['--setopt=exit_on_lock=True', 'repoquery-n']),
            ...(latestOnly ? ['--latest-limit=1'] : []),
            ...(dnf5 ? [`--arch=${arch},noarch`] : ['--archlist', `${arch},noarch`]),
            '--queryformat', `%{name}\t%{epoch}:%{version}-%{release}\t%{arch}${dnf5 ? '\n' : ''}`, ...(dnf5 ? [] : ['--']), ...uniqueNames], locale);
        if (available.code === 200) return { error: observation(step, 'unavailable', facts, 'package_manager_busy') };
        if (available.code !== 0) return { error: unavailable(step, facts) };
        const availableRows = rows(available.stdout);
        const byName = new Map<string, string[][]>();
        for (const row of availableRows) {
            const [name, version, nativeArch] = row;
            if (!name || !requestedSet.has(name) || !version || !nativeArch) return { error: unavailable(step, facts) };
            const list = byName.get(name);
            if (list) list.push(row);
            else byName.set(name, [row]);
        }
        return { byName };
    };
    const unversioned = changes.filter(pkg => pkg.version === undefined);
    const versioned = changes.filter(pkg => pkg.version !== undefined);
    let unversionedRows: ReadonlyMap<string, string[][]> = new Map();
    let versionedRows: ReadonlyMap<string, string[][]> = new Map();
    if (unversioned.length) {
        const queried = await queryGroup(unversioned, true);
        if ('error' in queried) return queried.error;
        unversionedRows = queried.byName;
    }
    if (versioned.length) {
        const queried = await queryGroup(versioned, false);
        if ('error' in queried) return queried.error;
        versionedRows = queried.byName;
    }
    for (const pkg of changes) {
        const availableRows = (pkg.version === undefined ? unversionedRows : versionedRows).get(pkg.name) ?? [];
        const match = availableRows.find(([name, version, nativeArch]) => name === pkg.name
            && (nativeArch === arch || nativeArch === 'noarch') && version !== undefined
            && /^\d+:[A-Za-z0-9][A-Za-z0-9.+~_-]*$/.test(version) && (pkg.version === undefined || version === pkg.version || version === `0:${pkg.version}`));
        if (!match) return unsupported(step, pkg.version ? 'packageVersion' : 'packageAvailability', { ...facts, package: pkg.name });
        candidates.push(`${match[0]}-${match[1]}.${match[2]}`);
    }
    return observation(step, 'drifted', { ...facts, candidates, ...(dnf5 ? { dnfMajor: major } : {}) });
}

const brewEnv = { ...locale, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1',
    HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: '1', HOMEBREW_NO_SUDO: '1' };
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function brewIdentity(pkg: Package, row: Record<string, unknown>) {
    const nativeName = pkg.kind === 'cask' ? row.token : row.name;
    const fullName = pkg.kind === 'cask' ? row.full_token : row.full_name;
    return fullName === pkg.name || nativeName === pkg.name || typeof row.tap === 'string' && `${row.tap}/${nativeName}` === pkg.name;
}
async function brew(run: NativeRun, step: PackageStep) {
    const manager = await run('brew', ['--version'], brewEnv);
    if (manager.errorCode === 'ENOENT') return unsupported(step, 'packageManager', { remedy: 'install_homebrew' });
    if (manager.code !== 0) return unavailable(step);
    const [user, prefix] = await Promise.all([
        run('id', ['-u'], locale),
        run('brew', ['--prefix'], brewEnv),
    ]);
    const uid = Number(user.stdout.trim()), path = prefix.stdout.trim();
    if (user.code !== 0 || !/^\d+$/.test(user.stdout.trim()) || prefix.code !== 0 || !isAbsolute(path)) return unavailable(step);
    if (uid === 0) return unsupported(step, 'packageManagerIdentity');
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.uid !== uid || stat.isSymbolicLink()) return unsupported(step, 'packageManagerIdentity');
    const installed = new Map<string, Installed>(), candidates: string[] = [];
    const packages: Facts[] = [];
    const activeKinds = (['formula', 'cask'] as const)
        .map(kind => ({ kind, requested: step.packages.filter(pkg => pkg.kind === kind) }))
        .filter(entry => entry.requested.length > 0);
    const kindResults = await Promise.all(activeKinds.map(async ({ kind, requested }) => ({
        kind,
        requested,
        result: await run('brew', ['info', '--json=v2', `--${kind}`, '--', ...requested.map(pkg => pkg.name)], brewEnv),
    })));
    for (const { kind, requested, result } of kindResults) {
        if (result.code !== 0) {
            const qualified = requested.filter(pkg => pkg.name.split('/').length === 3 && !pkg.name.startsWith('homebrew/'));
            if (!qualified.length) return unavailable(step);
            const result = await run('brew', ['trust', '--json=v1'], brewEnv);
            let trust: unknown;
            try { trust = JSON.parse(result.stdout); } catch { return unavailable(step); }
            if (result.code !== 0 || !object(trust)) return unavailable(step);
            const taps = trust.taps, entries = trust[kind === 'formula' ? 'formulae' : 'casks'];
            if (!Array.isArray(taps) || !taps.every(value => typeof value === 'string')
                || !Array.isArray(entries) || !entries.every(value => typeof value === 'string')) return unavailable(step);
            const untrusted = qualified.filter(pkg => !entries.includes(pkg.name) && !taps.includes(pkg.name.split('/').slice(0, 2).join('/')));
            const tapped = await run('brew', ['tap'], brewEnv);
            if (tapped.code !== 0) return unavailable(step);
            const repositories = tapped.stdout.trim().split(/\r?\n/).filter(Boolean);
            const untapped = [...new Set(qualified.map(pkg => pkg.name.split('/').slice(0, 2).join('/')))].filter(tap => !repositories.includes(tap));
            if (!untrusted.length && !untapped.length) return unavailable(step);
            // Loading this exact formula/cask is already part of the reviewed
            // package effect. CHECK never changes Homebrew's trust configuration.
            return observation(step, 'drifted', { manager: 'brew', prefix: path, uid, untrustedPackages: untrusted.map(pkg => pkg.name), untappedRepositories: untapped });
        }
        let data: unknown;
        try { data = JSON.parse(result.stdout); } catch { return unavailable(step); }
        if (!object(data) || !Array.isArray(data.formulae) || !Array.isArray(data.casks)) return unavailable(step);
        const entries: unknown[] = kind === 'formula' ? data.formulae : data.casks;
        for (const pkg of requested) {
            const matches = entries.filter(value => object(value) && brewIdentity(pkg, value));
            if (matches.length !== 1 || !object(matches[0])) return unavailable(step);
            const row = matches[0];
            let version: string | undefined, candidate: string | undefined;
            if (kind === 'formula') {
                if (!Array.isArray(row.installed) || !row.installed.every(value => object(value) && typeof value.version === 'string')) return unavailable(step);
                if (row.installed.length > 1) return unsupported(step, 'packageInstalledVersion');
                const entry: unknown = row.installed[0];
                if (object(entry)) version = String(entry.version);
                if (object(row.versions) && typeof row.versions.stable === 'string') candidate = row.versions.stable + (typeof row.revision === 'number' && row.revision > 0 ? `_${row.revision}` : '');
            } else {
                if (row.installed !== null && typeof row.installed !== 'string') return unavailable(step);
                version = typeof row.installed === 'string' ? row.installed : undefined;
                candidate = typeof row.version === 'string' ? row.version : undefined;
                // pkg/script installers can require administrator attendance.
                // target is metadata; zap is opt-in and is never requested.
                if (!Array.isArray(row.artifacts) || !row.artifacts.every(value => object(value)
                    && (Object.keys(value).length === 1 && 'zap' in value
                        || Object.keys(value).some(key => ['app', 'font', 'binary'].includes(key))
                            && Object.keys(value).every(key => ['app', 'font', 'binary', 'target'].includes(key))))) return unsupported(step, 'packageInstallerAuthority');
            }
            if (version) installed.set(packageKey(pkg), { version, architecture: 'native' });
            packages.push({ manager: 'brew', name: pkg.name, kind, present: version !== undefined, ...(version ? { version } : {}) });
            if (step.state !== 'absent' && (version === undefined || pkg.version !== undefined && version !== pkg.version)) {
                if (!candidate || candidate === 'latest' || pkg.version !== undefined && candidate !== pkg.version) return unsupported(step, 'packageVersion', { package: pkg.name });
                candidates.push(pkg.name);
            }
        }
    }
    const facts: Facts = { manager: 'brew', prefix: path, uid, packages, candidates };
    return observation(step, pending(step, installed).length ? 'drifted' : 'satisfied', facts);
}

const noWingetPackage = -1978335212; // APPINSTALLER_CLI_ERROR_NO_APPLICATIONS_FOUND (0x8a150014).
function wingetArgs(pkg: Package) { return ['--id', pkg.name, '--exact', '--source', pkg.source!, ...(pkg.scope ? ['--scope', pkg.scope] : []), '--disable-interactivity']; }
function detail(text: string, key: string) { return text.split(/\r?\n/).map(line => line.trim()).find(line => line.startsWith(`${key}:`))?.slice(key.length + 1).trim(); }
function wingetIdentity(text: string, name: string) {
    const ids = [...text.matchAll(/^.* \[([^\]\r\n]+)\]\s*$/gm)].map(match => match[1]);
    return ids.length === 1 && ids[0] === name;
}
/** WinGet list --details native labels are from WorkflowBase.cpp/en-us resources.
 * Unknown/localized output fails closed, never absence. Installer execution
 * remains under the daemon user; native installers own their required rights. */
async function winget(run: NativeRun, step: PackageStep) {
    const manager = await run('winget.exe', ['--version'], locale);
    if (manager.errorCode === 'ENOENT') return unsupported(step, 'packageManager');
    if (manager.code !== 0 || !/^v\d+\.\d+\.\d+/.test(manager.stdout.trim())) return unavailable(step);
    if (step.packages.some(pkg => !pkg.source)) return unsupported(step, 'packageInstallerAuthority');
    const identity = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh'], locale);
    const sid = /"(S-1-5-21-(?:\d+-){3}\d+)"/u.exec(identity.stdout)?.[1];
    if (identity.code !== 0 || !sid) return unsupported(step, 'packageManagerIdentity');
    const packages: Facts[] = [], candidates: string[] = [], candidateInstallerTypes: string[] = [], portablePackages: string[] = [];
    let changed = false;
    type WingetProbeOutcome =
        | { kind: 'error'; observation: MachineSetupStepObservationV1 }
        | { kind: 'ok'; pkgFact: Facts; changed: boolean; candidate?: string; installer?: string; portableKey?: string };
    const outcomes = await mapBounded<Package, WingetProbeOutcome>(step.packages, 4, async pkg => {
        const result = await run('winget.exe', ['list', ...wingetArgs(pkg), '--details'], locale);
        const missing = result.code === noWingetPackage || result.code === 0x8a150014;
        if (result.code !== 0 && !missing) return { kind: 'error', observation: unavailable(step) };
        let version: string | undefined;
        let portableKey: string | undefined;
        if (!missing) {
            if (!wingetIdentity(result.stdout, pkg.name)) return { kind: 'error', observation: unavailable(step) };
            version = detail(result.stdout, 'Version');
            const scope = detail(result.stdout, 'Installed Scope'), installer = detail(result.stdout, 'Installer Category');
            if (!version || (scope !== 'user' && scope !== 'machine') || pkg.scope !== undefined && scope !== pkg.scope || !installer) return { kind: 'error', observation: unavailable(step) };
            if (installer === 'portable') portableKey = packageKey(pkg);
        }
        const pkgFact: Facts = { manager: 'winget', name: pkg.name, source: pkg.source!, ...(pkg.scope ? { scope: pkg.scope } : {}), present: !missing, ...(version ? { version } : {}) };
        const pkgChanged = step.state === 'absent' ? !missing : missing || pkg.version !== undefined && version !== pkg.version;
        if (pkgChanged && step.state !== 'absent') {
            const available = await run('winget.exe', ['show', ...wingetArgs(pkg), ...(pkg.version ? ['--version', pkg.version] : [])], locale);
            if (available.code === noWingetPackage || available.code === 0x8a150014) return { kind: 'error', observation: unsupported(step, 'packageAvailability') };
            if (available.code !== 0) return { kind: 'error', observation: unavailable(step) };
            const candidate = detail(available.stdout, 'Version');
            if (!wingetIdentity(available.stdout, pkg.name) || !candidate || pkg.version !== undefined && candidate !== pkg.version) return { kind: 'error', observation: unsupported(step, 'packageVersion') };
            const installer = detail(available.stdout, 'Installer Type');
            if (!installer || /^\s*Dependencies:/m.test(available.stdout)) return { kind: 'error', observation: unsupported(step, 'packageInstallerAuthority') };
            return { kind: 'ok', pkgFact, changed: true, candidate, installer, portableKey };
        }
        return { kind: 'ok', pkgFact, changed: pkgChanged, portableKey };
    });
    for (const outcome of outcomes) {
        if (outcome.kind === 'error') return outcome.observation;
        if (outcome.portableKey) portablePackages.push(outcome.portableKey);
        packages.push(outcome.pkgFact);
        if (outcome.changed) changed = true;
        if (outcome.candidate !== undefined) candidates.push(outcome.candidate);
        if (outcome.installer !== undefined) candidateInstallerTypes.push(outcome.installer);
    }
    return observation(step, changed ? 'drifted' : 'satisfied', { manager: 'winget', sid, packages, candidates, candidateInstallerTypes, portablePackages });
}

export function createNativePackageBackend(currentProcessRun: NativeRun, runAsDaemonUser?: NativeRun) {
    const executionRun = (step: PackageStep) => readMachineSetupStepExecutionUserV1(step) === 'daemon'
        ? runAsDaemonUser ?? currentProcessRun : currentProcessRun;
    const observe = (step: PackageStep): Promise<MachineSetupStepObservationV1> => {
        const run = executionRun(step);
        if (step.manager === 'apt') return apt(run, step);
        if (step.manager === 'dnf') return dnf(run, step);
        if (step.manager === 'brew') return brew(run, step);
        if (step.manager === 'winget') return winget(run, step);
        return Promise.resolve(observation(step, 'unsupported', {}, 'required_fact_unavailable'));
    };
    return { observe, async apply(step: PackageStep, observed?: MachineSetupStepObservationV1) {
        const run = executionRun(step);
        let state = observed && observed.stepId === step.id ? observed : await observe(step);
        if (state.status === 'satisfied') return;
        if (state.status !== 'drifted') throw new MachineSetupEffectError(state.reason === 'package_manager_busy' ? 'package_manager_busy' : 'required_fact_unavailable');
        const effect = async (executable: string, args: readonly string[], env: Readonly<Record<string, string>> = locale) => {
            const result = await run(executable, args, env);
            if (result.code !== 0) throw new MachineSetupEffectError(step.manager === 'dnf' && result.code === 200 ? 'package_manager_busy' : 'native_effect_failed');
        };
        const untrusted = state.facts.untrustedPackages;
        if (step.manager === 'brew' && step.state !== 'absent' && Array.isArray(untrusted)) {
            for (const pkg of step.packages.filter(pkg => untrusted.includes(pkg.name))) {
                await effect('brew', ['trust', `--${pkg.kind}`, '--', pkg.name], brewEnv);
            }
            const repositories = state.facts.untappedRepositories;
            if (Array.isArray(repositories)) for (const repository of repositories) {
                if (typeof repository === 'string') await effect('brew', ['tap', '--', repository], brewEnv);
            }
            state = await observe(step);
            if (state.status === 'satisfied') return;
            if (state.status !== 'drifted' || state.facts.untrustedPackages !== undefined) throw new MachineSetupEffectError('required_fact_unavailable');
        }
        if (step.manager === 'apt' && step.state !== 'absent' && Array.isArray(state.facts.unresolvedPackages) && state.facts.unresolvedPackages.length) {
            await mutateApt(run, ['update', '--error-on=any']); state = await observe(step);
            if (state.status === 'satisfied') return;
            if (state.status !== 'drifted' || !Array.isArray(state.facts.unresolvedPackages)) throw new MachineSetupEffectError(state.reason === 'package_manager_busy' ? 'package_manager_busy' : 'required_fact_unavailable');
            if (state.facts.unresolvedPackages.length) {
                const unresolved = state.facts.unresolvedPackages;
                throw new MachineSetupEffectError('required_fact_unavailable', { kind: 'native_check_unsupported', reason: 'required_fact_unavailable',
                    requiredFact: step.packages.some(pkg => pkg.version !== undefined && unresolved.includes(pkg.name)) ? 'packageVersion' : 'packageAvailability',
                    remedy: 'Check the selected packages and enabled apt repositories, then review and retry.' });
            }
        }
        const packages = state.facts.packages;
        if (!Array.isArray(packages)) throw new MachineSetupEffectError('required_fact_unavailable');
        const installed = new Map<string, Installed>();
        for (const value of packages) if (object(value) && value.present === true && typeof value.name === 'string' && typeof value.version === 'string') {
            installed.set(packageKey({ ...value, name: value.name }), { version: value.version, architecture: typeof value.architecture === 'string' ? value.architecture : 'native',
                ...(value.configurationPending === true ? { configurationPending: true } : {}) });
        }
        const changes = pending(step, installed);
        if (step.manager === 'apt') {
            if (step.state === 'absent') { await requireAptUnlocked(run); await effect('dpkg', ['--remove', '--', ...changes.map(pkg => pkg.name)]); }
            else {
                const configure = changes.filter(pkg => installed.get(packageKey(pkg))?.configurationPending);
                if (configure.length) {
                    await requireAptUnlocked(run);
                    await effect('dpkg', ['--configure', '--', ...configure.map(pkg => pkg.name)], { ...locale, DEBIAN_FRONTEND: 'noninteractive' });
                }
                const install = changes.filter(pkg => !installed.has(packageKey(pkg)) || pkg.version !== undefined && pkg.version !== installed.get(packageKey(pkg))?.version);
                if (install.length) await mutateApt(run, ['install', '--yes', '--no-install-recommends', '--no-remove', ...(install.some(pkg => pkg.version !== undefined) ? ['--allow-downgrades'] : []), '--', ...install.map(pkg => pkg.version === undefined ? pkg.name : `${pkg.name}=${pkg.version}`)]);
            }
        } else if (step.manager === 'dnf') {
            if (step.state === 'absent') await effect('rpm', ['--erase', '--', ...changes.map(pkg => `${pkg.name}-${installed.get(packageKey(pkg))!.version}.${installed.get(packageKey(pkg))!.architecture}`)]);
            else {
                if (!Array.isArray(state.facts.candidates) || !state.facts.candidates.every(value => typeof value === 'string')) throw new MachineSetupEffectError('required_fact_unavailable');
                await effect('dnf', ['--assumeyes',
                    ...(state.facts.dnfMajor === 5 ? ['install'] : ['--setopt=exit_on_lock=True', 'install-nevra', '--']),
                    ...state.facts.candidates]);
            }
        } else if (step.manager === 'brew') {
            const batches: Array<{ action: 'uninstall' | 'reinstall' | 'install'; kind: Package['kind']; names: string[] }> = [];
            const batchByKey = new Map<string, typeof batches[number]>();
            for (const pkg of changes) {
                const action = step.state === 'absent' ? 'uninstall' : installed.has(packageKey(pkg)) ? 'reinstall' : 'install';
                const key = `${action}:${pkg.kind}`;
                let batch = batchByKey.get(key);
                if (!batch) {
                    batch = { action, kind: pkg.kind, names: [] };
                    batchByKey.set(key, batch);
                    batches.push(batch);
                }
                batch.names.push(pkg.name);
            }
            for (const batch of batches) {
                await effect('brew', [batch.action, `--${batch.kind}`, '--', ...batch.names], brewEnv);
            }
        } else if (step.manager === 'winget') {
            for (const [index, pkg] of changes.entries()) {
                const candidates = state.facts.candidates;
                const version = step.state === 'absent' ? installed.get(packageKey(pkg))?.version
                    : Array.isArray(candidates) && typeof candidates[index] === 'string' ? candidates[index] : undefined;
                if (!version) throw new MachineSetupEffectError('required_fact_unavailable');
                const installerTypes = state.facts.candidateInstallerTypes;
                const installer = Array.isArray(installerTypes) && typeof installerTypes[index] === 'string' ? installerTypes[index] : undefined;
                if (step.state !== 'absent' && !installer) throw new MachineSetupEffectError('required_fact_unavailable');
                await effect('winget.exe', [step.state === 'absent' ? 'uninstall' : 'install', ...wingetArgs(pkg), '--silent',
                    ...(step.state === 'absent' ? Array.isArray(state.facts.portablePackages) && state.facts.portablePackages.includes(packageKey(pkg)) ? ['--preserve'] : []
                        : ['--installer-type', installer!]), '--version', version]);
            }
        }
    } };
}

import type { MachineSetupObservationV1 } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { MachineRecipePackageStepV1Schema, MachineRecipeStepV1Schema,
    type MachineSetupPackageHoldV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineRecipeStepV1 } from './index.js';
import type { MachineSetupNativeCommandResult } from './nativeBackend.js';
import type { NativeRun } from './nativeSystemBackend.js';
import { readNativeAptPackages } from './nativeAptPackages.js';
import { dnfRuleMatchesName, readDnfVersionLocks } from './nativeUpdateHolds.js';
import { readNativeDnfMajorVersion } from './nativePackageBackend.js';

export type NativeUpdatesCandidates = Readonly<{
    manager: 'apt' | 'dnf';
    all: readonly Readonly<{ name: string; version: string }>[];
    security: readonly Readonly<{ name: string; version: string }>[];
    held?: readonly string[];
    configurationPending?: readonly Readonly<{ name: string; version: string }>[];
}>;
export type NativeUpdatesObservation = Readonly<{
    observation: NonNullable<MachineSetupObservationV1['updates']>;
    candidates?: NativeUpdatesCandidates;
}>;
const locale = { LC_ALL: 'C' };
// apt-get itself simulates the upgrade: every APT computer has it, and it owns candidate policy. Phased updates
// count as waiting. https://manpages.debian.org/bookworm/apt/apt-get.8.en.html
const aptSimulation = ['-s', '-o', 'APT::Get::Always-Include-Phased-Updates=true', 'dist-upgrade'] as const;
/** `Inst name [installed] (candidate Label:Version/archive, … [architecture])`; a row without `[installed]` is a new
 * package, not an update. An archive ending in `-security` is a security update, as APT classifies it. */
function readAptSimulation(stdout: string) {
    // The totals line ends every finished simulation; without it, no rows would read as "up to date".
    if (!/^\d+ upgraded, /m.test(stdout)) return null;
    const packages: { name: string; version: string; architecture: string; security: boolean }[] = [];
    for (const line of stdout.split(/\r?\n/)) {
        if (!line.startsWith('Inst ')) continue;
        const row = /^Inst (\S+)(?: \[([^\]]+)\])? \((\S+) ([^()]*) ?\[([^\]]+)\]\)(?: \[[^\]]*\])*\s*$/.exec(line);
        if (!row) return null;
        const [, name, installed, version, origins, architecture] = row;
        if (installed === undefined) continue;
        packages.push({ name: name!.replace(/:[^:]+$/, ''), version: version!, architecture: architecture!,
            security: origins!.split(',').some(origin => origin.trim().endsWith('-security')) });
    }
    return packages;
}
/** Without downloaded lists APT knows only what dpkg installed, and "nothing waiting" would mean nothing. */
function hasAptPackageLists(stdout: string): boolean {
    return stdout.split(/\r?\n/).some(line => /^\s*-?\d+ (?!\/var\/lib\/dpkg\/status\s*$)\S/.test(line));
}
function unavailable(backend?: 'apt' | 'dnf', result?: MachineSetupNativeCommandResult): NativeUpdatesObservation {
    return { observation: { status: 'unavailable', ...(backend ? { backend } : {}),
        reason: result?.errorCode === 'EACCES' || result?.errorCode === 'EPERM' ? 'needs_admin_to_check'
            : backend === 'dnf' && result?.code === 200 ? 'package_manager_busy' : 'required_fact_unavailable' } };
}
function unsupported(backend?: 'apt' | 'dnf'): NativeUpdatesObservation {
    return { observation: { status: 'unsupported', ...(backend ? { backend } : {}), reason: 'required_fact_unavailable' } };
}
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function candidates(manager: 'apt' | 'dnf', values: unknown): NativeUpdatesCandidates['all'] | null {
    if (!Array.isArray(values)) return null;
    const packages: { name: string; version: string }[] = [];
    for (const value of values) {
        if (!object(value) || typeof value.name !== 'string' || typeof value.version !== 'string') return null;
        packages.push({ name: value.name, version: value.version });
    }
    if (new Set(packages.map(pkg => pkg.name)).size !== packages.length) return null;
    if (packages.length && !MachineRecipePackageStepV1Schema.safeParse({ id: 'os-updates', kind: 'package', manager, packages }).success) return null;
    return packages.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
function observed(value: NativeUpdatesCandidates, rebootNeeded: boolean): NativeUpdatesObservation {
    const held = new Set(value.held);
    const available = (packages: NativeUpdatesCandidates['all']) => packages.filter(pkg => !held.has(pkg.name));
    const all = available(value.all);
    const security = available(value.security);
    const configurationPending = value.configurationPending && available(value.configurationPending);
    const recovery = Boolean(configurationPending?.length);
    return { observation: { status: all.length || rebootNeeded || recovery ? 'drifted' : 'satisfied', backend: value.manager,
        ...(recovery ? { reason: 'native_effect_failed' as const } : {}),
        ...(value.held ? { heldPackages: [...value.held] } : {}),
        pendingAll: all.length, pendingSecurity: security.length, rebootNeeded, checkedAt: Date.now() },
        candidates: { ...value, all, security, ...(configurationPending ? { configurationPending } : {}) } };
}
async function apt(run: NativeRun): Promise<NativeUpdatesObservation> {
    // Independent read-only probes share one wave. Join all native commands before
    // returning a result or propagating a cancellation to the containing operation.
    const [inspection, nativeArchitecture, packageLists, installedPackages, rebootMarker] = await Promise.allSettled([
        run('apt-get', aptSimulation, locale),
        run('dpkg', ['--print-architecture'], locale),
        run('apt-cache', ['policy'], locale),
        run('dpkg-query', ['--show', '--showformat=${binary:Package}\t${Status}\t${Version}\t${Architecture}\n'], locale),
        run('test', ['-e', '/var/run/reboot-required'], locale),
    ]);
    if (inspection.status === 'rejected') throw inspection.reason;
    const result = inspection.value;
    if (result.code !== 0) return unavailable('apt', result);
    const packages = readAptSimulation(result.stdout);
    if (!packages) return unavailable('apt');
    if (nativeArchitecture.status === 'rejected') throw nativeArchitecture.reason;
    const architecture = nativeArchitecture.value.stdout.trim();
    if (nativeArchitecture.value.code !== 0 || !architecture) return unavailable('apt', nativeArchitecture.value);
    // The existing exact package grammar has no architecture selector. Refuse
    // an unrepresentable multilib update rather than omitting it from counts.
    if (!packages.every(pkg => pkg.architecture === architecture || pkg.architecture === 'all')) return unavailable('apt');
    const all = candidates('apt', packages);
    const security = candidates('apt', packages.filter(pkg => pkg.security));
    if (!all || !security) return unavailable('apt');
    if (installedPackages.status === 'rejected') throw installedPackages.reason;
    const installed = installedPackages.value;
    if (installed.code !== 0) return unavailable('apt', installed);
    const states = readNativeAptPackages(installed.stdout);
    if (!states) return unavailable('apt');
    const pending = states.filter(pkg => pkg.configurationPending);
    if (pending.some(pkg => pkg.architecture !== architecture && pkg.architecture !== 'all')) return unavailable('apt');
    const configurationPending = candidates('apt', pending);
    if (!configurationPending) return unavailable('apt');
    const held = [...new Set(states.filter(pkg => pkg.held).map(pkg => pkg.name))].sort();
    if (rebootMarker.status === 'rejected') throw rebootMarker.reason;
    const reboot = rebootMarker.value;
    if ((reboot.code !== 0 && reboot.code !== 1) || reboot.errorCode) return unavailable('apt', reboot);
    if (packageLists.status === 'rejected') throw packageLists.reason;
    if (packageLists.value.code !== 0) return unavailable('apt', packageLists.value);
    if (!hasAptPackageLists(packageLists.value.stdout)) return { observation: { status: 'unavailable', backend: 'apt',
        reason: 'package_lists_missing', rebootNeeded: reboot.code === 0, checkedAt: Date.now() } };
    return observed({ manager: 'apt', all, security, configurationPending, held }, reboot.code === 0);
}
async function dnf(run: NativeRun): Promise<NativeUpdatesObservation> {
    const version = await run('dnf', ['--version'], locale);
    if (version.errorCode === 'ENOENT') return unsupported();
    if (version.code !== 0) return unavailable('dnf', version);
    const major = readNativeDnfMajorVersion(version.stdout);
    if (major === undefined) return unsupported('dnf');
    const dnf5 = major === 5;
    const architecture = await run('rpm', ['--eval', '%{_arch}'], locale);
    const arch = architecture.stdout.trim();
    if (architecture.code !== 0 || !/^[A-Za-z0-9_]+$/.test(arch)) return unavailable('dnf', architecture);
    const selected: { all?: NativeUpdatesCandidates['all']; security?: NativeUpdatesCandidates['security'] } = {};
    // Both DNF versions own upgrade/security selection through native repoquery.
    // DNF5 needs an explicit row terminator and has no DNF4 exit_on_lock option.
    // https://dnf5.readthedocs.io/en/stable/commands/repoquery.8.html
    // https://dnf.readthedocs.io/en/stable/command_ref.html
    for (const scope of ['all', 'security'] as const) {
        const result = await run('dnf', ['--quiet', ...(dnf5 ? [] : ['--setopt=exit_on_lock=True']), 'repoquery', '--upgrades', '--latest-limit=1',
            ...(scope === 'security' ? ['--security'] : []), '--queryformat', `%{name}\t%{epoch}:%{version}-%{release}\t%{arch}${dnf5 ? '\n' : ''}`], locale);
        if (result.code !== 0) return unavailable('dnf', result);
        const rows = result.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => line.split('\t'));
        if (rows.some(row => row.length !== 3 || row[2] !== arch && row[2] !== 'noarch')) return unavailable('dnf');
        const packages = candidates('dnf', rows.map(([name, version]) => ({ name, version })));
        if (!packages) return unavailable('dnf');
        selected[scope] = packages;
    }
    const locks = await readDnfVersionLocks(run, dnf5);
    if (!locks) return unavailable('dnf');
    const held = locks === 'unsupported' ? undefined : [...new Set(locks.filter(lock => lock.hold).flatMap(lock =>
        /^[A-Za-z0-9][A-Za-z0-9+_.-]*$/.test(lock.name) ? [lock.name] :
            [...selected.all!, ...selected.security!].filter(pkg => dnfRuleMatchesName(lock, pkg.name)).map(pkg => pkg.name)))].sort();
    // DNF5 defaults to the reboot hint; DNF4 needs -r. Both use exit 1/0.
    // A missing plugin also exits 1 but writes an error, never a reboot fact.
    // https://dnf-plugins-core.readthedocs.io/en/latest/needs_restarting.html
    // https://dnf5.readthedocs.io/en/stable/dnf5_plugins/needs_restarting.8.html
    const reboot = await run('dnf', ['--quiet', 'needs-restarting', ...(dnf5 ? [] : ['-r'])], locale);
    if ((reboot.code !== 0 && reboot.code !== 1) || reboot.errorCode || reboot.stderr.trim()) return unavailable('dnf', reboot);
    return observed({ manager: 'dnf', all: selected.all!, security: selected.security!, ...(held ? { held } : {}) }, reboot.code === 1);
}

/** Demand-only inspection of the target's current package metadata; never elevates or reboots. */
export async function observeNativeUpdates(input: Readonly<{ run: NativeRun; platform?: NodeJS.Platform }>): Promise<NativeUpdatesObservation> {
    if ((input.platform ?? process.platform) !== 'linux') return unsupported();
    const manager = await input.run('apt-get', ['--version'], locale);
    if (manager.errorCode === 'ENOENT') return dnf(input.run);
    if (manager.code !== 0) return unavailable(undefined, manager);
    return apt(input.run);
}

/** Exact candidates flow through the existing checked package interpreter. */
export function createNativeUpdatesSteps(input: Readonly<{ scope: 'security' | 'all'; candidates: NativeUpdatesCandidates }>): readonly MachineRecipeStepV1[] {
    const packages = [...input.candidates[input.scope]];
    // Pending configuration is a reviewed prerequisite, not a security upgrade.
    for (const pkg of input.candidates.configurationPending ?? []) {
        if (!packages.some(candidate => candidate.name === pkg.name)) packages.push(pkg);
    }
    return packages.length ? [{ id: 'os-updates', kind: 'package', manager: input.candidates.manager, packages: [...packages] }] : [];
}

/** The native manager and exact package address are selected on the target. */
export function createNativeUpdateHoldStep(candidates: NativeUpdatesCandidates, hold: MachineSetupPackageHoldV1): MachineRecipeStepV1 | null {
    if (!candidates.held) return null;
    const step = MachineRecipeStepV1Schema.safeParse({ id: 'os-update-hold', kind: 'packageHold', manager: candidates.manager, ...hold });
    return step.success ? step.data : null;
}

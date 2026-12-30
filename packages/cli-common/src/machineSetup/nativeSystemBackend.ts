import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { MachineSetupEffectError, type MachineRecipeStepV1, type MachineSetupBackend, type MachineSetupStepObservationV1 } from './index.js';
import type { MachineSetupNativeCommandResult } from './nativeBackend.js';
import { isGitConfigProgramAvailable, isRunAsGlobalGitConfigCommand } from './nativeGitConfig.js';
import { createNativePackageBackend } from './nativePackageBackend.js';
import { applyNativeUpdateHold, observeNativeUpdateHold } from './nativeUpdateHolds.js';
import { evaluateInputPredicate } from '@happier-dev/protocol/inputs';
import { TAILSCALE_UP_TIMEOUT_MS } from '../tailscale/commandRunner.js';
import { parseTailscaleStatusSnapshot } from '../tailscale/statusSnapshot.js';
export { inspectAptLocks, mutateApt } from './nativePackageBackend.js';

export type NativeRun = (executable: string, args: readonly string[], env?: Readonly<Record<string, string>>, inputBytes?: Uint8Array, discardOutput?: boolean, signal?: AbortSignal) => Promise<MachineSetupNativeCommandResult>;
export type LocalAccountFilesReader = Readonly<{
    readFile(path: '/etc/passwd' | '/etc/group' | '/etc/nsswitch.conf'): Promise<string>;
}>;
export const defaultLocalAccountFilesReader: LocalAccountFilesReader = {
    readFile: path => readFile(path, 'utf8'),
};
type SystemStep = Exclude<MachineRecipeStepV1, { kind: 'file' | 'directory' | 'packageSource' | 'workspaceAccess' | 'pathTraversal' }>;
type Facts = MachineSetupStepObservationV1['facts'];
const locale = { LC_ALL: 'C' };
const observation = (step: MachineRecipeStepV1, status: MachineSetupStepObservationV1['status'], facts: Facts, reason?: string): MachineSetupStepObservationV1 => ({
    stepId: step.id, status, facts, ...(reason ? { reason } : {}),
});
const unavailable = (step: MachineRecipeStepV1, facts: Facts = {}) => observation(step, 'unavailable', facts, 'required_fact_unavailable');

const LOCAL_ONLY_GROUP_NSS_SERVICES = new Set(['files']);
const MAX_POSIX_UINT32_ID = 0xffff_ffff;

function isValidPosixUint32Decimal(value: string | undefined): boolean {
    if (!value || !/^\d+$/.test(value)) return false;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_POSIX_UINT32_ID;
}

function parseNsswitchServices(rawValue: string): readonly string[] {
    return rawValue
        .replace(/\[[^\]]*\]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function hasNisCompatLines(content: string): boolean {
    for (const rawLine of content.split(/\r?\n/)) {
        if (rawLine.startsWith('+') || rawLine.startsWith('-')) return true;
    }
    return false;
}

function parseExactLocalAccountRecord(content: string, database: 'passwd' | 'group', name: string): readonly string[] | null {
    if (!name || /[\0\r\n:]/.test(name)) return null;
    const expectedFieldCount = database === 'passwd' ? 7 : 4;
    for (const rawLine of content.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith('#') || rawLine.trimStart().startsWith('#')) continue;
        // NIS compat (+/-) entries delegate to NSS; fall back to getent.
        if (rawLine.startsWith('+') || rawLine.startsWith('-')) return null;
        const fields = rawLine.split(':');
        if (fields.length !== expectedFieldCount || fields[0] !== name) continue;
        if (!isValidPosixUint32Decimal(fields[2])) return null;
        if (database === 'passwd' && !isValidPosixUint32Decimal(fields[3])) return null;
        return fields;
    }
    return null;
}

function isLocalOnlyGroupNsswitch(nsswitch: Readonly<{ content: string | null; missing: boolean }>): boolean {
    if (nsswitch.content === null) return nsswitch.missing;
    for (const rawLine of nsswitch.content.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, '').trim();
        if (!line) continue;
        const match = /^(initgroups|group|passwd)\s*:\s*(.*)$/.exec(line);
        if (!match) continue;
        const database = match[1]!;
        const services = parseNsswitchServices(match[2]!);
        if (database === 'passwd') {
            if (services[0] !== 'files') return false;
            continue;
        }
        if (services.length === 0 || !services.every(service => LOCAL_ONLY_GROUP_NSS_SERVICES.has(service))) {
            return false;
        }
    }
    return true;
}

function readLocalUserGroupIdsFromEtcGroup(groupContent: string, username: string, primaryGid: string): readonly string[] | null {
    if (!username || /[\0\r\n:,]/.test(username) || !isValidPosixUint32Decimal(primaryGid)) return null;
    const gids = new Set<string>([primaryGid]);
    for (const rawLine of groupContent.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith('#') || rawLine.trimStart().startsWith('#')) continue;
        if (rawLine.startsWith('+') || rawLine.startsWith('-')) return null;
        const fields = rawLine.split(':');
        if (fields.length !== 4 || !isValidPosixUint32Decimal(fields[2])) return null;
        const members = fields[3]!.split(',');
        if (members.includes(username)) gids.add(fields[2]!);
    }
    return [...gids];
}

/** Exact local database lookup: getent's exit 2 is a known missing key, not a failed inspector. */
export async function readLocalAccount(
    run: NativeRun,
    database: 'passwd' | 'group',
    name: string,
    localAccountFiles?: LocalAccountFilesReader | null,
    preloadedContent?: string | null,
): Promise<readonly string[] | null> {
    if (preloadedContent !== undefined) {
        if (preloadedContent !== null) {
            const matched = parseExactLocalAccountRecord(preloadedContent, database, name);
            if (matched) return matched;
        }
    } else if (localAccountFiles) {
        try {
            const content = await localAccountFiles.readFile(database === 'passwd' ? '/etc/passwd' : '/etc/group');
            const matched = parseExactLocalAccountRecord(content, database, name);
            if (matched) return matched;
        } catch {
            // Unreadable local database falls back cleanly to getent.
        }
    }
    const result = await run('getent', ['--service=files', database, name], locale);
    if (result.code === 2 && !result.stdout.trim()) return null;
    const fields = result.stdout.trim().split(':');
    if (result.code !== 0 || fields[0] !== name || fields.length !== (database === 'passwd' ? 7 : 4)
        || !/^\d+$/.test(fields[2]!)) throw new MachineSetupEffectError('required_fact_unavailable');
    return fields;
}


export function createNativeSystemBackend(
    run: NativeRun,
    runAsDaemonUser?: NativeRun,
    platform: NodeJS.Platform = process.platform,
    localAccountFiles?: LocalAccountFilesReader | null,
    signal?: AbortSignal,
): Pick<MachineSetupBackend, 'observe' | 'apply'> {
    const etcFiles = platform === 'linux' ? (localAccountFiles ?? null) : null;
    const packages = createNativePackageBackend(run, runAsDaemonUser);
    const effect = async (executable: string, args: readonly string[], inputBytes?: Uint8Array, discardOutput?: boolean) => {
        if ((await run(executable, args, locale, inputBytes, discardOutput)).code !== 0) throw new MachineSetupEffectError('native_effect_failed');
    };
    const checked = (step: MachineRecipeStepV1, result: MachineSetupNativeCommandResult, unsatisfiedExitCodes: readonly number[]) =>
        observation(step, result.code === 0 ? 'satisfied' : result.code !== null && unsatisfiedExitCodes.includes(result.code) ? 'drifted' : 'unavailable',
            { exitCode: result.code }, result.code !== 0 && (result.code === null || !unsatisfiedExitCodes.includes(result.code)) ? 'required_fact_unavailable' : undefined);
    const inspectUser = async (step: Extract<SystemStep, { kind: 'user' }>): Promise<MachineSetupStepObservationV1> => {
        const needsGroupFile = etcFiles !== null && (step.ownershipMarker !== undefined || step.supplementaryGroups !== undefined);
        const needsNsswitch = etcFiles !== null && step.supplementaryGroups !== undefined;
        let passwdContent: string | null | undefined;
        let groupContent: string | null | undefined;
        let nsswitch: Readonly<{ content: string | null; missing: boolean }> | undefined;
        if (etcFiles) {
            const [passwdRead, groupRead, nsswitchRead] = await Promise.all([
                etcFiles.readFile('/etc/passwd').catch(() => null),
                needsGroupFile ? etcFiles.readFile('/etc/group').catch(() => null) : Promise.resolve(undefined),
                needsNsswitch
                    ? etcFiles.readFile('/etc/nsswitch.conf').then(
                        content => ({ content, missing: false }),
                        (error: unknown) => ({ content: null, missing: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' }),
                    )
                    : Promise.resolve(undefined),
            ]);
            passwdContent = passwdRead;
            groupContent = groupRead;
            nsswitch = nsswitchRead;
        }
        const localPasswdRow = passwdContent !== undefined && passwdContent !== null
            ? parseExactLocalAccountRecord(passwdContent, 'passwd', step.username)
            : null;
        const row = localPasswdRow ?? await readLocalAccount(run, 'passwd', step.username, null);
        if (!row) {
            if (step.uid !== undefined && step.state !== 'absent') {
                // Numeric lookup checks the retained UID, not a name or an NSS
                // roster. useradd --uid rechecks uniqueness at actual mutation.
                const occupied = await run('getent', ['--service=files', 'passwd', String(step.uid)], locale);
                if (occupied.code === 2 && !occupied.stdout.trim()) {
                    return observation(step, 'drifted', { present: false, availableUid: step.uid });
                }
                const fields = occupied.stdout.trim().split(':');
                if (occupied.code !== 0 || fields.length !== 7 || !fields[0] || Number(fields[2]) !== step.uid) return unavailable(step);
                return observation(step, 'unavailable', { present: false, occupiedUid: step.uid }, 'foreign_effect_conflict');
            }
            return observation(step, step.state === 'absent' ? 'satisfied' : 'drifted', { present: false });
        }
        const facts: Facts = { present: true, username: row[0]!, uid: Number(row[2]), gid: Number(row[3]), home: row[5]!, shell: row[6]! };
        if (step.uid !== undefined && Number(row[2]) !== step.uid) return observation(step, 'unavailable', facts, 'foreign_effect_conflict');
        if (!/^\d+$/.test(row[3]!)) return unavailable(step);
        if (step.ownershipMarker !== undefined && (row[4] !== step.ownershipMarker || Number(row[2]) === 0 || Number(row[3]) === 0)) {
            return observation(step, 'unavailable', facts, 'foreign_effect_conflict');
        }
        if (step.ownershipMarker !== undefined) {
            // Owned accounts are created with --user-group. A later primary
            // group change must not silently grant sudo/Docker/admin access.
            const primary = await readLocalAccount(run, 'group', step.username, null, groupContent);
            if (!primary || primary[2] !== row[3]) return observation(step, 'unavailable', facts, 'foreign_effect_conflict');
        }
        if (step.state === 'absent') return step.ownershipMarker
            ? observation(step, 'drifted', facts) : observation(step, 'unavailable', facts, 'foreign_effect_conflict');
        let groupsMatch = true;
        if (step.supplementaryGroups !== undefined) {
            const directGroupIds = localPasswdRow !== null && groupContent !== undefined && groupContent !== null
                && nsswitch !== undefined && isLocalOnlyGroupNsswitch(nsswitch)
                ? readLocalUserGroupIdsFromEtcGroup(groupContent, step.username, row[3]!)
                : null;
            let ids: readonly string[];
            if (directGroupIds !== null) {
                ids = directGroupIds;
            } else {
                const groups = await run('id', ['-G', '--', step.username], locale);
                const parsedIds = groups.stdout.trim().split(/\s+/);
                if (groups.code !== 0 || !parsedIds.every(id => /^\d+$/.test(id))) return unavailable(step);
                ids = parsedIds;
            }
            const expected: string[] = [];
            for (const name of step.supplementaryGroups) {
                const group = await readLocalAccount(run, 'group', name, null, groupContent);
                if (!group) return unavailable(step, { ...facts, missingIdentity: [name] });
                if (group[2] !== row[3]) expected.push(group[2]!);
            }
            const actual = [...new Set(ids.filter(id => id !== row[3]))].sort();
            groupsMatch = JSON.stringify(actual) === JSON.stringify([...new Set(expected)].sort());
            facts.supplementaryGroupIds = actual;
            facts.desiredSupplementaryGroupIds = [...new Set(expected)].sort();
        }
        if (step.locked !== undefined) {
            const status = await run('passwd', ['--status', step.username], locale);
            const [username, state] = status.stdout.trim().split(/\s+/);
            if (status.code === 1) return observation(step, 'unavailable', facts, 'needs_admin_to_check');
            if (status.code !== 0 || username !== step.username || !['L', 'P', 'NP'].includes(state ?? '')) return unavailable(step);
            facts.locked = state === 'L';
        }
        return observation(step, step.home !== undefined && row[5] !== step.home || step.shell !== undefined && row[6] !== step.shell
            || step.locked !== undefined && facts.locked !== step.locked || !groupsMatch ? 'drifted' : 'satisfied', facts);
    };
    const inspectGroup = async (step: Extract<SystemStep, { kind: 'group' }>): Promise<MachineSetupStepObservationV1> => {
        let groupContent: string | null | undefined;
        let passwdContent: string | null | undefined;
        let nsswitch: Readonly<{ content: string | null; missing: boolean }> | undefined;
        if (etcFiles) {
            const [groupRead, passwdRead, nsswitchRead] = await Promise.all([
                etcFiles.readFile('/etc/group').catch(() => null),
                etcFiles.readFile('/etc/passwd').catch(() => null),
                etcFiles.readFile('/etc/nsswitch.conf').then(
                    content => ({ content, missing: false }),
                    (error: unknown) => ({ content: null, missing: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' }),
                ),
            ]);
            groupContent = groupRead;
            passwdContent = passwdRead;
            nsswitch = nsswitchRead;
        }
        const canUseLocalGroupFile = groupContent !== undefined && groupContent !== null && !hasNisCompatLines(groupContent);
        const row = canUseLocalGroupFile
            ? parseExactLocalAccountRecord(groupContent!, 'group', step.name)
            : await readLocalAccount(run, 'group', step.name, null, groupContent);
        if (!row) return observation(step, step.state === 'absent' ? 'satisfied' : step.existingOnly ? 'unsupported' : 'drifted',
            { present: false, missingMembers: [...step.members], presentMembers: [] }, step.state !== 'absent' && step.existingOnly ? 'required_fact_unavailable' : undefined);
        const members = new Set(row[3]!.split(',').filter(Boolean));
        const missingMembers: string[] = [], presentMembers: string[] = [];
        const canUseLocalPasswdAndGroups = canUseLocalGroupFile
            && passwdContent !== undefined && passwdContent !== null && !hasNisCompatLines(passwdContent)
            && nsswitch !== undefined && isLocalOnlyGroupNsswitch(nsswitch);
        if (canUseLocalPasswdAndGroups) {
            for (const member of step.members) {
                if (step.state !== 'absent' && members.has(member)) { presentMembers.push(member); continue; }
                const account = parseExactLocalAccountRecord(passwdContent!, 'passwd', member);
                if (!account) { missingMembers.push(member); continue; }
                if (step.state === 'absent' && account[3] === row[2]) return observation(step, 'unavailable', { present: true }, 'foreign_effect_conflict');
                const ids = readLocalUserGroupIdsFromEtcGroup(groupContent!, member, account[3]!);
                if (ids === null) return unavailable(step);
                if (members.has(member) || ids.includes(row[2]!)) presentMembers.push(member);
                else missingMembers.push(member);
            }
        } else {
            type MemberOutcome = 'present' | 'missing' | 'conflict' | 'unavailable';
            const outcomes = await Promise.all(step.members.map(async (member): Promise<MemberOutcome> => {
                if (step.state !== 'absent' && members.has(member)) return 'present';
                const account = await readLocalAccount(run, 'passwd', member, null, passwdContent);
                if (!account) return 'missing';
                if (step.state === 'absent' && account[3] === row[2]) return 'conflict';
                const groups = await run('id', ['-G', member], locale);
                const ids = groups.stdout.trim().split(/\s+/);
                if (groups.code !== 0 || !ids.every(id => /^\d+$/.test(id))) return 'unavailable';
                return members.has(member) || ids.includes(row[2]!) ? 'present' : 'missing';
            }));
            for (let index = 0; index < step.members.length; index++) {
                const outcome = outcomes[index]!;
                if (outcome === 'conflict') return observation(step, 'unavailable', { present: true }, 'foreign_effect_conflict');
                if (outcome === 'unavailable') return unavailable(step);
                if (outcome === 'present') presentMembers.push(step.members[index]!);
                else missingMembers.push(step.members[index]!);
            }
        }
        return observation(step, (step.state === 'absent' ? presentMembers : missingMembers).length ? 'drifted' : 'satisfied',
            { present: true, gid: Number(row[2]), members: [...members].sort(), missingMembers, presentMembers });
    };
    const inspectService = async (step: Extract<SystemStep, { kind: 'serviceUnit' }>): Promise<MachineSetupStepObservationV1> => {
        const result = await run('systemctl', ['show', '--property=LoadState', '--property=UnitFileState', '--property=ActiveState', '--', step.unit], locale);
        if (result.errorCode === 'ENOENT') return observation(step, 'unsupported', { requiredFact: 'systemd' }, 'required_fact_unavailable');
        const fields = Object.fromEntries(result.stdout.trim().split('\n').map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
        if (fields.LoadState === 'not-found') return observation(step, !step.enabled && !step.running ? 'satisfied' : 'drifted', { present: false, unit: step.unit, enabled: false, running: false });
        if (result.code !== 0 || fields.LoadState !== 'loaded' || !fields.UnitFileState || !fields.ActiveState) return unavailable(step);
        if (step.enabled && ['static', 'indirect', 'generated', 'transient', 'masked', 'masked-runtime'].includes(fields.UnitFileState)) return observation(step, 'unsupported', { requiredFact: 'serviceEnablement', unit: step.unit }, 'required_fact_unavailable');
        if (!['active', 'inactive', 'failed'].includes(fields.ActiveState)) return unavailable(step, { unit: step.unit, activeState: fields.ActiveState });
        const enabled = fields.UnitFileState === 'enabled', running = fields.ActiveState === 'active';
        return observation(step, (step.enabled === undefined || enabled === step.enabled) && running === step.running ? 'satisfied' : 'drifted', { present: true, unit: step.unit, enabled, running, unitFileState: fields.UnitFileState, activeState: fields.ActiveState });
    };
    const observe = async (step: MachineRecipeStepV1, phase?: 'verify'): Promise<MachineSetupStepObservationV1> => {
        if (step.kind === 'user') return inspectUser(step);
        if (step.kind === 'group') return inspectGroup(step);
        if (step.kind === 'package') return packages.observe(step);
        if (step.kind === 'packageHold') return platform === 'linux'
            ? observeNativeUpdateHold(run, step)
            : observation(step, 'unsupported', { platform }, 'platform_unsupported');
        if (step.kind === 'serviceUnit') return inspectService(step);
        if (step.kind === 'script') {
            if (platform === 'win32') return observation(step, 'unsupported', { platform }, 'platform_unsupported');
            if (!step.check) return observation(step, 'drifted', {});
            return checked(step, await run(step.shell, ['-s', '--'], locale, Buffer.from(step.check.body, 'utf8'), true), step.check.unsatisfiedExitCodes);
        }
        if (step.kind === 'command') {
            // Kernel verification is consumed by the composing native backend.
            const check = step.check;
            if ('kind' in check) return observation(step, 'unsupported', {}, 'required_fact_unavailable');
            if (isRunAsGlobalGitConfigCommand(check) && !isGitConfigProgramAvailable()) return unavailable(step, {
                requiredFact: 'commandExecutable', executable: 'git', missingPrograms: ['git'],
            });
            const verifyTailscaleJoin = phase === 'verify' && step.executable === 'tailscale' && step.args[0] === 'up'
                && check.executable === 'tailscale' && check.args.length === 2 && check.args[0] === 'status' && check.args[1] === '--json';
            const inspectCommand = async (readSignal?: AbortSignal) => {
                const result = await run(check.executable, check.args, locale, undefined, undefined, readSignal);
                if (result.errorCode === 'ENOENT') return { observation: unavailable(step, {
                    requiredFact: 'commandExecutable', executable: check.executable,
                }) };
                if (result.code === 0 && check.stdoutJson !== undefined) {
                    let output: unknown;
                    try { output = JSON.parse(result.stdout); } catch { return { observation: unavailable(step, { exitCode: 0 }) }; }
                    const stdoutJsonMatched = evaluateInputPredicate(check.stdoutJson, output);
                    return {
                        observation: observation(step, stdoutJsonMatched ? 'satisfied' : 'drifted', { exitCode: 0, stdoutJsonMatched }),
                        awaitingControl: verifyTailscaleJoin && !stdoutJsonMatched && parseTailscaleStatusSnapshot(output).running,
                    };
                }
                return { observation: checked(step, result, check.unsatisfiedExitCodes) };
            };
            let current = await inspectCommand();
            if (!current.awaitingControl) return current.observation;
            // `tailscale up` waits for Running, while status reports the control
            // connection separately. Give that confirmation the existing up budget.
            const deadline = new AbortController();
            const timer = setTimeout(() => deadline.abort(), TAILSCALE_UP_TIMEOUT_MS);
            const confirmationSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
            try {
                do {
                    await delay(1_000, undefined, { signal: confirmationSignal });
                    current = await inspectCommand(confirmationSignal);
                } while (current.awaitingControl);
                return current.observation;
            } finally {
                clearTimeout(timer);
            }
        }
        return observation(step, 'unsupported', {}, 'required_fact_unavailable');
    };
    return {
        observe,
        async apply(step, observed) {
            if (step.kind === 'package') return packages.apply(step, observed);
            if (step.kind === 'packageHold') return applyNativeUpdateHold(run, step, observed);
            let state = observed && observed.stepId === step.id ? observed : await observe(step);
            if (state.status === 'satisfied') return;
            if (state.status !== 'drifted') throw new MachineSetupEffectError(state.reason === 'package_manager_busy' ? 'package_manager_busy'
                : state.reason === 'foreign_effect_conflict' ? 'foreign_effect_conflict' : 'required_fact_unavailable');
            if (step.kind === 'command') { await effect(step.executable, step.args); return; }
            if (step.kind === 'script') { await effect(step.shell, ['-s', '--'], Buffer.from(step.body, 'utf8'), true); return; }
            if (step.kind === 'user') {
                if (step.state === 'absent') {
                    if (!step.ownershipMarker) throw new MachineSetupEffectError('foreign_effect_conflict');
                    // No -r/-f: revoke only this local identity, retaining its
                    // repository, home, mail and every other filesystem byte.
                    await effect('userdel', ['--', step.username]);
                    return;
                }
                if (!state.facts.present) {
                    // Unix has no persisted system-account flag. --system is a
                    // creation option; existing identity/home/shell/lock are observed.
                    await effect('useradd', [...(step.system ? ['--system'] : []),
                        ...(step.uid !== undefined ? ['--uid', String(step.uid)] : []),
                        ...(step.ownershipMarker ? ['--comment', step.ownershipMarker, '--user-group', '--no-create-home'] : []),
                        ...(step.home ? ['--home-dir', step.home, ...(!step.ownershipMarker ? ['--create-home'] : [])] : []),
                        ...(step.shell ? ['--shell', step.shell] : []), '--', step.username]);
                } else {
                    const changes = [...(step.home !== undefined && state.facts.home !== step.home ? ['--home', step.home] : []),
                        ...(step.shell !== undefined && state.facts.shell !== step.shell ? ['--shell', step.shell] : [])];
                    if (changes.length) await effect('usermod', [...changes, '--', step.username]);
                }
                if (step.supplementaryGroups !== undefined) await effect('usermod', ['--groups', step.supplementaryGroups.join(','), '--', step.username]);
                if (step.locked !== undefined) {
                    const current = await inspectUser(step);
                    if (current.status !== 'satisfied' && current.status !== 'drifted') throw new MachineSetupEffectError(current.reason === 'needs_admin_to_check' ? 'needs_admin_to_check' : 'required_fact_unavailable');
                    if (current.facts.locked !== step.locked) await effect('usermod', [step.locked ? '--lock' : '--unlock', '--', step.username]);
                }
                return state.facts.present === false ? { createdUser: true } : undefined;
            }
            if (step.kind === 'group') {
                if (!state.facts.present) {
                    if (step.existingOnly || step.state === 'absent') throw new MachineSetupEffectError('required_fact_unavailable');
                    await effect('groupadd', ['--', step.name]);
                }
                const current = !state.facts.present ? await inspectGroup(step) : state;
                if (current.status !== 'drifted' && current.status !== 'satisfied') throw new MachineSetupEffectError(current.reason === 'foreign_effect_conflict'
                    ? 'foreign_effect_conflict' : 'required_fact_unavailable');
                const changed = step.state === 'absent' ? current.facts.presentMembers : current.facts.missingMembers;
                if (!Array.isArray(changed)) throw new MachineSetupEffectError('required_fact_unavailable');
                for (const member of changed) {
                    if (typeof member !== 'string' || !await readLocalAccount(run, 'passwd', member, etcFiles)) throw new MachineSetupEffectError('required_fact_unavailable');
                    if (step.state === 'absent') await effect('gpasswd', ['--delete', member, '--', step.name]);
                    else await effect('usermod', ['--append', '--groups', step.name, '--', member]);
                }
                return;
            }
            if (step.kind === 'serviceUnit') {
                if (state.facts.present === false) throw new MachineSetupEffectError('required_fact_unavailable');
                if (step.enabled !== undefined && state.facts.enabled !== step.enabled) await effect('systemctl', [step.enabled ? 'enable' : 'disable', '--', step.unit]);
                if (state.facts.running !== step.running) await effect('systemctl', [step.running ? 'start' : 'stop', '--', step.unit]);
                return;
            }
            throw new MachineSetupEffectError('required_fact_unavailable');
        },
    };
}

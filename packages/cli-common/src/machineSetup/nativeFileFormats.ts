import { copyFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { MachineSetupEffectError, type MachineRecipeStepV1, type MachineSetupStepObservationV1 } from './index.js';
import type { MachineSetupNativeCommandResult } from './nativeBackend.js';
import type { NativeRun } from './nativeSystemBackend.js';

type FileProbe = NonNullable<Extract<MachineRecipeStepV1, { kind: 'file' }>['probe']>;
type SecurityProbe = Extract<FileProbe, { kind: 'fail2ban' | 'audit' }>;
const locale = { LC_ALL: 'C' };

const PROBE_CONCURRENCY = 8;

async function mapBounded<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let next = 0;
    const count = Math.min(limit, items.length);
    await Promise.all(Array.from({ length: count }, async () => {
        for (;;) {
            const index = next++;
            if (index >= items.length) return;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}

/** Update owned options in place; leave the administrator's other INI data alone. */
export function renderNativeIniKeys(existing: string, sections: Record<string, Record<string, string>>): string {
    const newline = existing.includes('\r\n') ? '\r\n' : '\n';
    const lines = existing.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const lookup = new Map(Object.entries(sections).map(([section, keys]) =>
        [section, new Map(Object.entries(keys).map(([key, value]) => [key.toLowerCase(), { key, value }]))]));
    const remaining = new Map([...lookup].map(([section, keys]) => [section, new Map(keys)]));
    const result: string[] = [];
    let current: string | undefined;
    const appendMissing = () => {
        if (current === undefined) return;
        const keys = remaining.get(current);
        if (!keys) return;
        for (const { key, value } of keys.values()) result.push(`${key} = ${value}`);
        remaining.delete(current);
    };
    for (const line of lines) {
        const section = /^\s*\[([^\]]+)\]\s*(?:[;#].*)?$/.exec(line);
        if (section) { appendMissing(); current = section[1]!; }
        const option = /^\s*([^\s=:#;][^=:]*?)\s*[=:]/.exec(line);
        const key = option?.[1]?.trim().toLowerCase();
        const requested = current === undefined || key === undefined ? undefined : lookup.get(current)?.get(key);
        if (requested) {
            result.push(`${requested.key} = ${requested.value}`);
            remaining.get(current!)?.delete(key!);
        } else result.push(line);
    }
    appendMissing();
    for (const [section, keys] of remaining) {
        if (result.length && result.at(-1) !== '') result.push('');
        result.push(`[${section}]`);
        for (const { key, value } of keys.values()) result.push(`${key} = ${value}`);
    }
    return result.length ? `${result.join(newline)}${newline}` : '';
}

/** Fail2ban owns syntax validation; mirror its complete installed configuration. */
export async function validateNativeFail2banFile(run: NativeRun, candidatePath: string | undefined, targetPath: string): Promise<void> {
    const target = relative('/etc/fail2ban', targetPath);
    // A validator attached to another target must never escape its staging root.
    if (!target || target === '..' || target.startsWith('../') || isAbsolute(target)) throw new MachineSetupEffectError('validation_failed');
    const staging = await mkdtemp(join(tmpdir(), 'happier-fail2ban-check-'));
    try {
        await cp('/etc/fail2ban', staging, { recursive: true, dereference: true });
        const destination = join(staging, target);
        if (candidatePath === undefined) await rm(destination, { force: true });
        else {
            await mkdir(dirname(destination), { recursive: true });
            await copyFile(candidatePath, destination);
        }
        const result = await run('fail2ban-client', ['-t', '-c', staging], locale);
        if (result.errorCode === 'ENOENT') throw new MachineSetupEffectError('required_fact_unavailable');
        if (result.code !== 0) throw new MachineSetupEffectError('validation_failed');
    } finally { await rm(staging, { recursive: true, force: true }); }
}

const observation = (stepId: string, status: MachineSetupStepObservationV1['status'], reason?: string,
    facts: MachineSetupStepObservationV1['facts'] = {}): MachineSetupStepObservationV1 =>
    ({ stepId, status, facts, ...(reason ? { reason } : {}) });
const unavailable = (stepId: string) => observation(stepId, 'unavailable', 'required_fact_unavailable');
function commandFailure(stepId: string, executable: string, result: MachineSetupNativeCommandResult) {
    if (result.code === 0) return undefined;
    if (result.errorCode === 'ENOENT') return observation(stepId, 'unsupported', 'required_fact_unavailable',
        { requiredFact: 'commandExecutable', executable });
    return unavailable(stepId);
}

// Fail2ban 1.1.0 protocol.py and client/beautifier.py: actions and
// actionproperties return a heading followed by comma-separated identities.
function actionList(output: string, heading: string, empty: string): string[] | undefined {
    const value = output.trim();
    if (value === empty) return [];
    if (!value.startsWith(`${heading}\n`)) return undefined;
    return value.slice(heading.length + 1).split(',').map(item => item.trim()).filter(Boolean);
}

async function observeFail2ban(stepId: string, probe: Extract<SecurityProbe, { kind: 'fail2ban' }>, run: NativeRun) {
    const jails = Object.entries(probe.jails);
    if (jails.length === 0) return observation(stepId, 'satisfied');

    type JailBaseTask = Readonly<{ jailIndex: number; jail: string; property: 'maxretry' | 'findtime' | 'bantime' | 'actions' }>;
    const baseTasks: JailBaseTask[] = [];
    for (let jailIndex = 0; jailIndex < jails.length; jailIndex++) {
        const [jail, desired] = jails[jailIndex]!;
        baseTasks.push(
            { jailIndex, jail, property: 'maxretry' },
            { jailIndex, jail, property: 'findtime' },
            { jailIndex, jail, property: 'bantime' },
        );
        if (desired.port !== undefined) baseTasks.push({ jailIndex, jail, property: 'actions' });
    }
    const baseResults = await mapBounded(baseTasks, PROBE_CONCURRENCY, task =>
        run('fail2ban-client', ['get', task.jail, task.property], locale));

    const resultsByJail = jails.map(() => ({} as Partial<Record<JailBaseTask['property'], MachineSetupNativeCommandResult>>));
    baseTasks.forEach((task, index) => { resultsByJail[task.jailIndex]![task.property] = baseResults[index]!; });

    type ActionPropertyTask = Readonly<{ jailIndex: number; jail: string; action: string }>;
    const actionTasks: ActionPropertyTask[] = [];
    const actionsByJail: (string[] | undefined)[] = jails.map(() => undefined);

    for (let jailIndex = 0; jailIndex < jails.length; jailIndex++) {
        const [jail, desired] = jails[jailIndex]!;
        const jailResults = resultsByJail[jailIndex]!;
        for (const [property, expected] of [['maxretry', desired.maxRetry], ['findtime', desired.findTimeSeconds], ['bantime', desired.banTimeSeconds]] as const) {
            const result = jailResults[property]!;
            if (result.code !== 0 && `${result.stdout}\n${result.stderr}`.includes(`Sorry but the jail '${jail}' does not exist`)) {
                return observation(stepId, 'drifted');
            }
            const failure = commandFailure(stepId, 'fail2ban-client', result);
            if (failure) return failure.status === 'unavailable'
                ? { ...failure, facts: { requiredFact: 'fail2banLiveJail' } } : failure;
            if (!/^\d+$/.test(result.stdout.trim())) return unavailable(stepId);
            if (Number(result.stdout.trim()) !== expected) return observation(stepId, 'drifted');
        }
        if (desired.port === undefined) continue;
        const actionsResult = jailResults.actions!;
        const failure = commandFailure(stepId, 'fail2ban-client', actionsResult);
        if (failure) return failure;
        const actions = actionList(actionsResult.stdout, `The jail ${jail} has the following actions:`, `No actions for jail ${jail}`);
        if (!actions) return unavailable(stepId);
        actionsByJail[jailIndex] = actions;
        for (const action of actions) actionTasks.push({ jailIndex, jail, action });
    }

    if (actionTasks.length > 0) {
        const propertyResults = await mapBounded(actionTasks, PROBE_CONCURRENCY, task =>
            run('fail2ban-client', ['get', task.jail, 'actionproperties', task.action], locale));
        const portTasks: Array<{ taskIndex: number; jailIndex: number; jail: string; action: string }> = [];
        const propertyObservations = new Map<number, MachineSetupStepObservationV1>();
        for (let index = 0; index < actionTasks.length; index++) {
            const task = actionTasks[index]!;
            const propertiesResult = propertyResults[index]!;
            const propertyFailure = commandFailure(stepId, 'fail2ban-client', propertiesResult);
            if (propertyFailure) { propertyObservations.set(index, propertyFailure); continue; }
            const properties = actionList(propertiesResult.stdout,
                `The jail ${task.jail} action ${task.action} has the following properties:`,
                `No properties for jail ${task.jail} action ${task.action}`);
            if (!properties) { propertyObservations.set(index, unavailable(stepId)); continue; }
            if (properties.includes('port')) portTasks.push({ taskIndex: index, ...task });
        }
        const portResults = await mapBounded(portTasks, PROBE_CONCURRENCY, task =>
            run('fail2ban-client', ['get', task.jail, 'action', task.action, 'port'], locale));
        const portResultByTaskIndex = new Map(portTasks.map((task, idx) => [task.taskIndex, portResults[idx]!]));

        let cursor = 0;
        for (let jailIndex = 0; jailIndex < jails.length; jailIndex++) {
            const [, desired] = jails[jailIndex]!;
            const actions = actionsByJail[jailIndex];
            if (desired.port === undefined || actions === undefined) continue;
            let hasPort = false;
            for (let actionOffset = 0; actionOffset < actions.length; actionOffset++) {
                const taskIndex = cursor++;
                const propertyError = propertyObservations.get(taskIndex);
                if (propertyError) return propertyError;
                const port = portResultByTaskIndex.get(taskIndex);
                if (!port) continue;
                hasPort = true;
                const portFailure = commandFailure(stepId, 'fail2ban-client', port);
                if (portFailure) return portFailure;
                if (port.stdout.trim() !== String(desired.port)) return observation(stepId, 'drifted');
            }
            if (!hasPort) return observation(stepId, 'drifted');
        }
    } else {
        for (let jailIndex = 0; jailIndex < jails.length; jailIndex++) {
            if (jails[jailIndex]![1].port !== undefined && (actionsByJail[jailIndex]?.length ?? 0) === 0) {
                return observation(stepId, 'drifted');
            }
        }
    }
    return observation(stepId, 'satisfied');
}

/** auditctl lists watch rules with either -k KEY or -F key=KEY. */
function auditWatchIdentity(rule: string): string | undefined {
    const parts = rule.trim().split(/\s+/);
    let path: string | undefined, permissions: string | undefined, key: string | undefined;
    for (let index = 0; index < parts.length; index += 2) {
        const flag = parts[index], value = parts[index + 1];
        if (value === undefined) return undefined;
        if (flag === '-w' && path === undefined) path = value;
        else if (flag === '-p' && permissions === undefined && /^[rwxa]+$/.test(value)) permissions = [...new Set(value)].sort().join('');
        else if (flag === '-k' && key === undefined) key = value;
        else if (flag === '-F' && value.startsWith('key=') && key === undefined) key = value.slice(4);
        else return undefined;
    }
    return path && permissions && key ? JSON.stringify([path, permissions, key]) : undefined;
}

async function observeAudit(stepId: string, probe: Extract<SecurityProbe, { kind: 'audit' }>, run: NativeRun) {
    let result: MachineSetupNativeCommandResult;
    let disabled = false;
    if (probe.state !== 'absent') {
        const [statusResult, listResult] = await Promise.all([
            run('auditctl', ['-s'], locale),
            run('auditctl', ['-l'], locale),
        ]);
        const statusFailure = commandFailure(stepId, 'auditctl', statusResult);
        if (statusFailure) return statusFailure;
        const enabled = /^enabled\s+([012])\s*$/m.exec(statusResult.stdout)?.[1];
        if (enabled === undefined) return unavailable(stepId);
        disabled = enabled === '0';
        result = listResult;
    } else {
        result = await run('auditctl', ['-l'], locale);
    }
    const failure = commandFailure(stepId, 'auditctl', result);
    if (failure) return disabled ? observation(stepId, 'drifted') : failure;
    const lines = result.stdout.split(/\r?\n/);
    if (!disabled && probe.state !== 'absent' && lines.some(line => /^\s*-[aA]\s+(?:never,task|task,never)(?:\s|$)/.test(line))) {
        return observation(stepId, 'unavailable', 'foreign_effect_conflict');
    }
    const loaded = new Set(lines.map(auditWatchIdentity).filter(identity => identity !== undefined));
    const rules = probe.rules.map(auditWatchIdentity);
    if (rules.some(identity => identity === undefined)) return unavailable(stepId);
    const matches = rules.map(identity => identity !== undefined && loaded.has(identity));
    const present = matches.some(Boolean);
    const satisfied = probe.state === 'absent' ? !present : !disabled && matches.every(Boolean);
    return observation(stepId, satisfied ? 'satisfied' : 'drifted', undefined, { present });
}

export async function observeNativeFileProbe(stepId: string, probe: SecurityProbe, run: NativeRun): Promise<MachineSetupStepObservationV1> {
    return probe.kind === 'audit' ? observeAudit(stepId, probe, run) : observeFail2ban(stepId, probe, run);
}

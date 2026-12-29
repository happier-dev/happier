import { readFile, rm } from 'node:fs/promises';
import { DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { join } from 'node:path';

import type { MachineServiceNativeRuntimeFactsV1 } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import { DeploymentCopiesPerComputerV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';

import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { machineNativeEffectAdmission, MachineNativeEffectAdmissionError, type MachineNativeEffectKey } from './machineNativeEffectAdmission';

type CopyChange = NonNullable<MachineServiceNativeRuntimeFactsV1['lastCopyChange']>;
type Automatic = Exclude<ReturnType<typeof DeploymentCopiesPerComputerV1Schema.parse>, number>;
export type NativeComposeCopyRule = Readonly<{
    service: string;
    preference: Automatic;
    lastChange: CopyChange;
}>;
const sampleMinuteMs = 60_000;
const calmMs = 5 * sampleMinuteMs;

export function createNativeComposeCopyDecision(rule: Automatic) {
    let lowerSince: number | undefined;
    let lastCalmMinute: number | undefined;
    return (now: number, running: number, average: number | undefined, lastFailureAt?: number): number => {
        if (average === undefined || running === 0) { lowerSince = undefined; return running; }
        const wanted = Math.max(rule.least, Math.min(rule.most, Math.ceil(running * average / rule.targetCpu)));
        if (wanted >= running) {
            lowerSince = undefined;
            return lastFailureAt !== undefined && now - lastFailureAt < calmMs ? running : wanted;
        }
        // The range's ceiling applies immediately to an unexpectedly running spare.
        if (running > rule.most) return rule.most;
        const minute = Math.floor(now / sampleMinuteMs);
        if (lastCalmMinute === undefined || minute > lastCalmMinute + 1 || minute < lastCalmMinute) lowerSince = now;
        lastCalmMinute = minute;
        lowerSince ??= now;
        return now - lowerSince >= calmMs ? wanted : running;
    };
}

type RuleFile = Readonly<{
    engineId: string; project: string; receipt: string;
    services: readonly NativeComposeCopyRule[];
}>;
const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const readChange = (value: unknown): CopyChange | undefined => {
    if (!object(value) || !count(value.when) || !count(value.from) || !count(value.to)) return;
    if (value.reason !== 'reviewed' && value.reason !== 'cpu' && value.reason !== 'unhealthy'
        && value.reason !== 'route_unavailable' && value.reason !== 'native_failed') return;
    return { when: value.when, from: value.from, to: value.to, reason: value.reason,
        ...(typeof value.cpuPercent === 'number' && Number.isFinite(value.cpuPercent) && value.cpuPercent >= 0
            ? { cpuPercent: value.cpuPercent } : {}) };
};

/** Host-owned facts for the physical project. The serving receipt and engine
 * must match before an observer can act on its pre-created containers. */
export function openNativeComposeCopyFacts(input: Readonly<{
    environmentRoot: string;
    project: string;
    engineId: string;
    receipt: string;
}>) {
    const path = join(input.environmentRoot, `.${input.project}.service-copies.json`);
    const identity = { engineId: input.engineId, project: input.project, receipt: input.receipt };
    const read = async (): Promise<readonly NativeComposeCopyRule[]> => {
        let value: unknown;
        try { value = JSON.parse(await readFile(path, 'utf8')); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
        if (!object(value) || value.engineId !== identity.engineId || value.project !== identity.project
            || value.receipt !== identity.receipt || !Array.isArray(value.services)) return [];
        return value.services.flatMap(rule => {
            if (!object(rule) || typeof rule.service !== 'string') return [];
            const preference = DeploymentCopiesPerComputerV1Schema.safeParse(rule.preference);
            const lastChange = readChange(rule.lastChange);
            return preference.success && typeof preference.data !== 'number' && lastChange
                ? [{ service: rule.service, preference: preference.data, lastChange }] : [];
        });
    };
    const replace = (services: readonly NativeComposeCopyRule[]) => writeJsonAtomic(path, { ...identity, services } satisfies RuleFile);
    return { read, replace, remove: () => rm(path, { force: true }), async update(service: string, rule?: NativeComposeCopyRule) {
        const previous = await read();
        if (!rule && !previous.some(other => other.service === service)) return;
        await replace([...previous.filter(other => other.service !== service), ...(rule ? [rule] : [])]);
    } };
}
export type NativeComposeCopyFacts = ReturnType<typeof openNativeComposeCopyFacts>;

type Copy = Readonly<{ id: string; number: number; state: string; health: string; containerName: string }>;
export function createNativeComposeCopyController(input: Readonly<{
    facts: NativeComposeCopyFacts;
    rule: NativeComposeCopyRule;
    key: MachineNativeEffectKey;
}>) {
    const { rule } = input;
    const decide = createNativeComposeCopyDecision(rule.preference);
    let lastChange = rule.lastChange;
    return {
        lastChange: () => lastChange,
        async sample(options: Readonly<{
            now: number; average: number | undefined; rows: readonly Copy[]; signal?: AbortSignal;
            read(signal?: AbortSignal): Promise<readonly Copy[] | null>;
            start(ids: readonly string[], signal?: AbortSignal): Promise<void>;
            stop(ids: readonly string[], signal?: AbortSignal): Promise<void>;
            ready(ids: readonly string[], signal?: AbortSignal): Promise<void>;
            renew(known: readonly Copy[], serving: readonly Copy[], signal?: AbortSignal): Promise<void>;
            changed(): void;
        }>) {
            const running = options.rows.filter(row => row.state === 'running');
            const failure = lastChange.reason === 'unhealthy' || lastChange.reason === 'native_failed'
                || lastChange.reason === 'route_unavailable';
            const wanted = decide(options.now, running.length, options.average, failure ? lastChange.when : undefined);
            // A spare that started outside the rule is either admitted with
            // this sample or returned to the stopped pool.
            const unexpected = running.length > lastChange.to;
            if (wanted === running.length && !unexpected) return;
            try {
                await machineNativeEffectAdmission.run({
                    operation: { operationId: `${rule.service}:${options.now}`, kind: DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1, signal: options.signal },
                    keys: [input.key],
                }, async context => {
                    const signal = context.operation.signal;
                    const applied = (await input.facts.read()).find(fact => fact.service === rule.service);
                    if (!applied || applied.preference.least !== rule.preference.least || applied.preference.most !== rule.preference.most
                        || applied.preference.targetCpu !== rule.preference.targetCpu) return;
                    if (applied.lastChange.when !== lastChange.when) {
                        lastChange = applied.lastChange;
                        decide(options.now, running.length, undefined);
                        options.changed();
                        return;
                    }
                    const current = await options.read(signal);
                    if (!current || current.length !== options.rows.length || current.some((row, i) =>
                        row.id !== options.rows[i]?.id || row.state !== options.rows[i]?.state)) return;
                    const active = current.filter(row => row.state === 'running');
                    // Count overflow discovered without a matching CPU demand
                    // as a spare, including a spare still in its health wait.
                    const target = unexpected && (options.average === undefined || options.average < rule.preference.targetCpu)
                        ? Math.min(lastChange.to, wanted) : wanted;
                    if (target < 1) return;
                    const kept = active.slice(0, target);
                    const added = target > active.length
                        ? current.filter(row => row.state === 'created' || row.state === 'exited').slice(0, target - active.length) : [];
                    if (target > active.length && kept.length + added.length !== target) return;
                    const extras = active.slice(target);
                    const admitting = unexpected ? kept.slice(lastChange.to) : [];
                    const ready = [...admitting, ...added].map(row => row.id);
                    const desired = [...kept, ...added].sort((a, b) => a.number - b.number);
                    const from = Math.min(active.length, lastChange.to);
                    let reason: CopyChange['reason'] = 'native_failed';
                    try {
                        if (added.length) await options.start(added.map(row => row.id), signal);
                        if (ready.length) { reason = 'unhealthy'; await options.ready(ready, signal); }
                        reason = 'route_unavailable';
                        await options.renew(current, desired, signal);
                        reason = 'native_failed';
                        if (extras.length) await options.stop(extras.map(row => row.id), signal);
                        lastChange = { when: options.now, from, to: target, reason: 'cpu',
                            ...(options.average === undefined ? {} : { cpuPercent: Math.round(options.average) }) };
                    } catch (error) {
                        if (signal?.aborted) throw error;
                        if (ready.length) {
                            try { await options.stop(ready, signal); }
                            catch (cleanup) { recordFailureCause(cleanup, 'deployment.native.copies.stop'); }
                        }
                        recordFailureCause(error, 'deployment.native.copies.automatic');
                        lastChange = { when: options.now, from, to: from, reason };
                    }
                    await input.facts.update(rule.service, { ...rule, lastChange });
                    options.changed();
                });
            } catch (error) {
                if (options.signal?.aborted || error instanceof MachineNativeEffectAdmissionError && error.code === 'effect_in_progress') return;
                recordFailureCause(error, 'deployment.native.copies.sample');
            }
        },
    };
}

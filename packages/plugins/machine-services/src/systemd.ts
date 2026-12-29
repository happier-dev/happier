import { isPluginError, PluginError, type Disposable, type PluginInvocationContext, type PluginProjectNativeAdapterRuntimeV1,
    type PluginCancellationOptions, type PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1,
    ManagedServiceNativeObservationV1, ManagedServiceNativeLogReadV1, ManagedServiceNativeLogResultV1,
    ManagedServiceNativeLogWatchV1 } from '@happier-dev/plugin-sdk/managed-services';
import { readJournal } from './journal.js';
import { watchJournal } from './journalWatch.js';
import type { ListenerDiscoveryEvidence } from '@happier-dev/deployment-protocol/v1/machineServiceAdapters';
import { shouldCorrelateListeners } from './listener.js';

const adapter = { pluginId: 'happier.machine.services', localId: 'systemd' } as const;
type Scope = 'user' | 'system';

function parseInstance(instance: ManagedServiceNativeInstanceV1): Readonly<{ scope: Scope; unit: string }> {
    const match = /^(user|system)\/([a-zA-Z0-9:_.@\\-]+\.service)$/u.exec(instance.nativeResourceId);
    if (instance.adapter.pluginId !== adapter.pluginId || instance.adapter.localId !== adapter.localId || !match) {
        throw new PluginError({ code: 'systemd_invalid_native_resource', message: 'The exact systemd service identity is invalid' });
    }
    return { scope: match[1] as Scope, unit: match[2]! };
}

/** Native liveness is not application readiness. Unknown platform states stay unknown. */
function observation(load: string | undefined, active: string | undefined, sub: string | undefined, displayName: string): ManagedServiceNativeObservationV1 {
    // Stopped transient units can be unloaded by the manager. Its explicit
    // inactive observation still proves Stop, unlike an unavailable read.
    if (load === 'not-found' && active === 'inactive') return { phase: 'stopped', readiness: 'not_ready', endpoint: null, displayName };
    if (load !== 'loaded') return { phase: 'unknown', readiness: 'not_ready', endpoint: null, displayName };
    if (active === 'inactive' || active === 'failed') return { phase: 'stopped', readiness: 'not_ready', endpoint: null, displayName };
    if (active === 'active' && (sub === 'running' || sub === 'exited')) {
        return { phase: 'running', readiness: 'not_reported', endpoint: null, displayName };
    }
    return { phase: 'unknown', readiness: 'not_ready', endpoint: null, displayName };
}

function sourceTimestamp(value: string | undefined): number | undefined {
    const timestamp = value ? Date.parse(value) : NaN;
    return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined;
}

async function command(scope: Scope, args: readonly string[], options: PluginCancellationOptions | undefined, context: PluginInvocationContext | undefined) {
    if (!context) throw new PluginError({ code: 'systemd_invocation_unavailable', message: 'Native service invocation is unavailable' });
    const env = Object.fromEntries(['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'].flatMap(key => {
        const value = process.env[key];
        return value === undefined ? [] : [[key, value]];
    }));
    // The public Exec seam retains cancellation, currentness and process custody.
    // No cwd, Agent qualifier, shell or privileged launcher is introduced.
    const result = await context.services.exec.run({ executable: { kind: 'systemTool', id: 'systemctl' },
        args: [...(scope === 'user' ? ['--user'] : []), '--no-ask-password', ...args], env }, options);
    const successful = result.termination.requestedBy.kind === 'none'
        && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
    return { complete: successful && !result.stdoutTruncated, successful,
        truncated: result.stdoutTruncated, output: new TextDecoder().decode(result.stdout) };
}

function propertiesObservation(properties: ReadonlyMap<string, string>, unit: string): ManagedServiceNativeObservationV1 {
    const current = observation(properties.get('LoadState'), properties.get('ActiveState'), properties.get('SubState'), unit);
    if (current.phase !== 'running') return current;
    const memory = properties.get('MemoryCurrent');
    const memoryBytes = memory && /^\d+$/u.test(memory) && Number.isSafeInteger(Number(memory)) ? Number(memory) : undefined;
    const startedAtMs = sourceTimestamp(properties.get('ExecMainStartTimestamp'));
    const healthSince = sourceTimestamp(properties.get('ActiveEnterTimestamp'));
    return { ...current,
        ...(memoryBytes !== undefined || startedAtMs !== undefined ? { accounting: {
            ...(memoryBytes !== undefined ? { memoryBytes } : {}), ...(startedAtMs !== undefined ? { startedAtMs } : {}),
        } } : {}),
        ...(healthSince !== undefined ? { healthSince } : {}),
    };
}

/** systemctl separates requested units with a blank line and identifies each property set by Id. */
async function inspectUnits(scope: Scope, units: readonly string[], options?: PluginCancellationOptions, context?: PluginInvocationContext, allLoaded = false) {
    const observations = new Map<string, { observation: ManagedServiceNativeObservationV1; listenerEvidence?: ListenerDiscoveryEvidence }>();
    if (!units.length || process.platform !== 'linux') return observations;
    // systemctl expands the discovery glob itself. A Machine census never becomes an argv-sized list.
    const propertiesRequested = 'Id,LoadState,ActiveState,SubState,MemoryCurrent,ExecMainStartTimestamp,ActiveEnterTimestamp';
    const result = await command(scope, ['show', '--no-pager',
        `--property=${allLoaded && shouldCorrelateListeners(context) ? propertiesRequested + ',MainPID,ControlGroup' : propertiesRequested}`,
        '--', ...(allLoaded ? ['*.service'] : units)], options, context);
    if (!result.complete) return observations;
    const selected = new Set(units);
    for (const block of result.output.trim().split(/\r?\n\s*\r?\n/u)) {
        const properties = new Map(block.split(/\r?\n/u).flatMap(line => {
            const separator = line.indexOf('=');
            return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)] as const];
        }));
        const unit = properties.get('Id');
        if (unit && selected.has(unit)) {
            const observation = propertiesObservation(properties, unit);
            const mainPid = Number(properties.get('MainPID'));
            const processId = Number.isSafeInteger(mainPid) && mainPid > 0 ? mainPid : undefined;
            const group = properties.get('ControlGroup');
            const controlGroup = group?.startsWith('/') && group !== '/' ? group : undefined;
            observations.set(unit, { observation,
                ...(observation.phase === 'running' && (processId || controlGroup) ? { listenerEvidence: { processId, controlGroup } } : {}) });
        }
    }
    return observations;
}

async function inspect(instance: ManagedServiceNativeInstanceV1, options?: PluginCancellationOptions, context?: PluginInvocationContext) {
    const selected = parseInstance(instance);
    return (await inspectUnits(selected.scope, [selected.unit], options, context)).get(selected.unit)?.observation
        ?? observation(undefined, undefined, undefined, selected.unit);
}

/** System mutation requires the actual host P10 authority, not a sudo/polkit fallback:
 * only the daemon user's own manager is controlled. Listing and control share this. */
function controllable(selected: ReturnType<typeof parseInstance>): boolean {
    return process.platform === 'linux' && selected.scope === 'user';
}

async function control(verb: 'start' | 'stop' | 'restart', instance: ManagedServiceNativeInstanceV1,
    options?: PluginCancellationOptions, context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1 | PluginProjectNativeFailureV1> {
    const selected = parseInstance(instance);
    if (!controllable(selected)) return { kind: 'unsupported', code: 'systemd_control_unsupported' };
    const result = await command(selected.scope, [verb, '--', selected.unit], options, context);
    if (!result.complete) return { kind: 'failed', code: `systemd_${verb}_unconfirmed` };
    return await inspect(instance, options, context);
}

function nativeLogs(instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogReadV1,
    context?: PluginInvocationContext): Promise<ManagedServiceNativeLogResultV1>;
function nativeLogs(instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogWatchV1,
    context?: PluginInvocationContext): Promise<Disposable>;
async function nativeLogs(instance: ManagedServiceNativeInstanceV1,
    request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1,
    context?: PluginInvocationContext): Promise<ManagedServiceNativeLogResultV1 | Disposable> {
    const selected = parseInstance(instance);
    if (request.kind === 'read') return await readJournal(selected, request, context);
    return await watchJournal(selected, request, context);
}

const lifecycle: ManagedServiceNativeLifecycleV1 = {
    logs: nativeLogs,
    async discover(_machine, options, context) {
        if (process.platform !== 'linux') return { kind: 'unsupported', code: 'systemd_platform_unsupported' };
        const candidates: Array<{ instance: ManagedServiceNativeInstanceV1; name: string;
            observation: ManagedServiceNativeObservationV1; listenerEvidence?: ListenerDiscoveryEvidence }> = [];
        const failures: PluginProjectNativeFailureV1[] = [];
        // One finite query per native manager, only on explicit discovery demand.
        const scopes = ['user', 'system'] as const;
        let results: Awaited<ReturnType<typeof command>>[];
        try {
            results = await Promise.all(scopes.map(scope =>
                command(scope, ['list-units', '--type=service', '--all', '--plain', '--no-legend', '--no-pager'], options, context)));
        } catch (error) {
            if (isPluginError(error) && error.code === 'plugin_exec_system_tool_unavailable') {
                return { kind: 'unavailable', code: 'systemd_tool_unavailable' };
            }
            throw error;
        }
        for (let index = 0; index < scopes.length; index++) {
            const scope = scopes[index]!;
            const result = results[index]!;
            if (!result.successful) { failures.push({ kind: 'unavailable', code: `systemd_${scope}_discovery_unavailable` }); continue; }
            const lines = result.output.split(/\r?\n/u);
            if (result.truncated) {
                failures.push({ kind: 'unavailable', code: `systemd_${scope}_discovery_truncated` });
                // The captured suffix may only resemble a row. Retain records
                // solely when the native newline was observed before the cap.
                lines.pop();
            }
            const units = new Map<string, ManagedServiceNativeObservationV1>();
            for (const line of lines) {
                const fields = line.trim().split(/\s+/u);
                const unit = fields[0];
                if (!unit || !/^[a-zA-Z0-9:_.@\\-]+\.service$/u.test(unit) || fields.length < 4) continue;
                units.set(unit, observation(fields[1], fields[2], fields[3], unit));
            }
            // The same scan supplies establishment facts for the whole reviewed selection.
            // A watch never needs another show subprocess for each accepted row.
            const observations = await inspectUnits(scope, [...units.keys()], options, context, true);
            for (const [unit, listed] of units) {
                const inspected = observations.get(unit);
                candidates.push({ instance: { adapter, nativeResourceId: `${scope}/${unit}` }, name: unit,
                    observation: inspected?.observation ?? listed,
                    ...(inspected?.listenerEvidence ? { listenerEvidence: inspected.listenerEvidence } : {}) });
            }
        }
        return { kind: failures.length ? 'partial' : 'ready', candidates, failures };
    },
    inspect,
    controls(instance) {
        const supported = controllable(parseInstance(instance));
        return { start: supported, stop: supported, restart: supported };
    },
    start: (instance, options, context) => control('start', instance, options, context),
    restart: (instance, options, context) => control('restart', instance, options, context),
    async stop(instance, options, context) {
        const result = await control('stop', instance, options, context);
        if ('kind' in result && result.kind !== 'failed') return result;
        return { status: 'phase' in result && result.phase === 'stopped' ? 'stopped' : 'termination_incomplete' };
    },
};

export const systemdRuntime: PluginProjectNativeAdapterRuntimeV1 = { nativeServiceLifecycle: lifecycle };

/** Native Compose owns parsing; the existing attachment owns runtime custody. */
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentMissingRequiredSecretsV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { HostDeploymentRuntimeProjectionV1, HostRuntimePgBouncerAuthSlot } from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareNativeComposeNormalizationProfileForHost } from './nativeComposeEngine';
import { createProtectedLocalStateFileExclusive } from '@/utils/fs/protectedLocalState';
import { TELEMETRY_COLLECTOR_ENDPOINT_ENVIRONMENT_KEYS_V1, usesOwnTelemetryCollectorV1 } from '@happier-dev/deployments/telemetry';

export type NativeComposeTelemetryProjectionFact = Readonly<{
    service: string;
    usesOwnCollector: boolean;
    receivesTelemetry: boolean;
    requiresTelemetryEndpoint: boolean;
    samplingProvenance?: 'authored' | 'managed';
    declaredEnvironmentNames?: ReadonlySet<string>;
}>;

const samplerKeys = ['OTEL_TRACES_SAMPLER', 'OTEL_TRACES_SAMPLER_ARG'] as const;
const isSamplerKey = (key: string): boolean => samplerKeys.some(samplerKey => samplerKey === key);
/** `KEY: ${KEY}` passes a variable on exactly as a bare `KEY` does; a default the app wrote itself is its own value. */
const passesOnVariable = (value: unknown, key: string): boolean => typeof value === 'string'
    && (value === `$${key}` || value.startsWith(`\${${key}`) && /^(?::?-|:?\?[^}]*)?\}$/u.test(value.slice(key.length + 2)));
const referencesOtherVariable = (value: string, key: string): boolean => {
    for (let index = 0; index < value.length;) {
        if (value[index] !== '$') { index++; continue; }
        if (value[index + 1] === '$') { index += 2; continue; }
        const braced = value[index + 1] === '{';
        const match = /^[a-z_][a-z0-9_]*/iu.exec(value.slice(index + (braced ? 2 : 1)))?.[0];
        if (match && match !== key) return true;
        index += (braced ? 2 : 1) + (match?.length ?? 0);
    }
    return false;
};

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = (form: string, cause?: unknown): never => {
    const failure = new PluginError({ code: 'service_admission_unavailable',
        message: 'The native candidate runtime form is unavailable', details: { reason: 'native_runtime_form_unsupported', form } });
    throw cause === undefined ? failure : recordFailureCause(cause, 'service.native_runtime.json', failure);
};
const nativeJson = (value: string): unknown => {
    try { return JSON.parse(value); }
    catch (error) { return unavailable('native_json', error); }
};

/** Compose's own service hash ignores the content of configs and secrets, so
 * `up` keeps a container whose mounted file changed. A label that follows the
 * content lets Compose replace exactly the services that mount it. A `file:`
 * is mounted from its release folder, so its path identifies it.
 */
function labelMountedFiles(resolved: Record<string, unknown>, fingerprint: ((content: string) => string) | undefined): boolean {
    let labelled = false;
    for (const service of Object.values(record(resolved.services) ? resolved.services : {})) {
        if (!record(service)) continue;
        const mounted = (['configs', 'secrets'] as const).flatMap(kind => {
            const resources = resolved[kind];
            return !Array.isArray(service[kind]) || !record(resources) ? [] : service[kind].flatMap(use => {
                const key = typeof use === 'string' ? use : record(use) && typeof use.source === 'string' ? use.source : undefined;
                return key !== undefined && record(resources[key]) ? [[kind, key, resources[key]]] : [];
            });
        });
        if (!mounted.length) continue;
        service.labels = { ...(record(service.labels) ? service.labels : {}),
            'happier.mounted-files': (fingerprint ?? unavailable('mounted_files'))(JSON.stringify(mounted)) };
        labelled = true;
    }
    return labelled;
}

/** Actual normalized P41 phase model, source and command are closed over by its
 * candidate owner. No caller model/env/selector enters this callback.
 */
export function createNativeRuntimeProjectionForHost(input: Readonly<{
    source: DeploymentSourceMaterializationV1;
    composeArguments: readonly string[];
    io: ProjectNativeToolchainIo;
    assertCurrent(): Promise<void>;
    onTelemetryProjection?(facts: readonly NativeComposeTelemetryProjectionFact[]): void;
}> & (Readonly<{ kind: 'source'; sourceFiles: readonly string[]; services: readonly string[] }>
    | Readonly<{ kind: 'configuration'; model: Readonly<Record<string, unknown>>; services: readonly string[];
        bindRuntimeEnvironment?: boolean }>
    | Readonly<{ kind: 'runtime'; model: Readonly<Record<string, unknown>>; services: readonly string[];
        commandArguments: readonly string[] }>
    | Readonly<{ kind: 'candidate'; model: Readonly<Record<string, unknown>>; service: string;
        commandArguments: readonly string[]; environmentOverrides?: Readonly<Record<string, string>> }>)): HostDeploymentRuntimeProjectionV1 {
    return {
        source: input.source,
        async prepare(runtime) {
            await input.assertCurrent();
            await runtime.assertCurrent();
            if (input.kind === 'source') {
                // --no-interpolate still resolves bare service/resource env in
                // native LoadModel. Remove attachment-named parent lookups before
                // that first source read, so a host DOCKER_HOST cannot overwrite
                // a bare application DOCKER_HOST before phase projection.
                const files = await runtime.files([]);
                const profile = await prepareNativeComposeNormalizationProfileForHost({ command: runtime.host.command,
                    prefix: runtime.host.prefix, cwd: runtime.host.cwd, env: runtime.host.env,
                    applicationEnvironmentNames: runtime.environmentNames });
                return { nativePrefix: profile.prefix, prefixArguments: profile.addedArguments, env: profile.env,
                    args: [input.composeArguments[0]!, ...profile.addedComposeArguments, ...input.composeArguments.slice(1),
                        '--env-file', files.emptyEnvironmentFile,
                        ...input.sourceFiles.flatMap(file => ['--file', file]), 'config', '--format', 'json',
                        '--no-interpolate', '--no-env-resolution', '--no-normalize', ...input.services] };
            }
            if (!record(input.model.services)) return unavailable('service');
            // Clone structure, not a re-parser/interpolator. Values remain the
            // native source expressions until native include performs lookup.
            const model: Record<string, unknown> = structuredClone(input.model);
            const services = input.kind === 'candidate' ? [input.service] : input.services;
            const bindRuntimeEnvironment = input.kind === 'runtime'
                || input.kind === 'configuration' && input.bindRuntimeEnvironment === true;
            const run = async (request: Readonly<{ args: readonly string[]; env: Readonly<Record<string, string>>;
                prefixArguments?: readonly string[]; nativePrefix?: readonly string[]; stdin?: Uint8Array }>) => {
                await input.assertCurrent();
                await runtime.assertCurrent();
                const launch = await runtime.admitNormalization(request);
                try {
                    const output = await input.io.run({ command: launch.command, args: launch.args, cwd: launch.cwd,
                        env: launch.env, ...(launch.stdin ? { stdin: launch.stdin } : {}),
                        ...(runtime.signal ? { signal: runtime.signal } : {}) });
                    if (output.exitCode !== 0) {
                        // compose-go 2.9.1 MissingRequiredError (Compose 2.40.3)
                        // carries an arbitrary interpolated reason. Export only
                        // its identifier; native interpolation owns requiredness.
                        const name = /^error while interpolating [^\r\n]*?: required variable ([a-z_][a-z0-9_]*) is missing a value(?::|\r?$)/imu
                            .exec(output.stderr ?? '')?.[1];
                        if (name) {
                            const details: DeploymentMissingRequiredSecretsV1 = { deployable: false, missingRequiredSecretNames: [name] };
                            throw new PluginError({ code: 'secret_missing', message: 'Required Environment secrets are unavailable', details });
                        }
                        return unavailable('native_config');
                    }
                    await input.assertCurrent();
                    await runtime.assertCurrent();
                    return output.stdout;
                } finally { await launch.release(); }
            };
            if (input.kind === 'candidate') {
                const selectedService = input.model.services[input.service];
                if (!record(selectedService)) return unavailable('service');
                const service = structuredClone(selectedService);
                if (input.environmentOverrides) {
                    const originalEnvironment = service.environment ?? {};
                    if (!record(originalEnvironment)) return unavailable('service_environment');
                    service.environment = { ...originalEnvironment, ...input.environmentOverrides };
                }
                // The admitted native factory has already refused dependencies
                // without exact P41 running/configuration proof. Match native
                // --no-deps without choosing or starting an incumbent here.
                delete service.depends_on;
                model.services = { [input.service]: service };
            }
            if (!record(model.services)) return unavailable('service');
            const serviceEnvironmentNames = new Map<string, ReadonlySet<string>>();
            if (bindRuntimeEnvironment || input.kind === 'configuration' || input.kind === 'candidate') {
                // Discovery has only constant non-secret lookup placeholders;
                // actual binding values stay in the selected AM-9 file. Native
                // Compose supplies explicit + env_file keys; discard all values.
                // Only what gives a service its variables is asked: Compose would
                // refuse a placeholder in a port, a size or a count.
                const bytes = Buffer.from(JSON.stringify({ services: Object.fromEntries(
                    Object.entries(model.services).map(([name, service]) => [name, record(service)
                        ? { environment: service.environment, env_file: service.env_file } : service])) }));
                runtime.retainBytes(bytes);
                const profile = await prepareNativeComposeNormalizationProfileForHost({ command: runtime.host.command,
                    prefix: runtime.host.prefix, cwd: runtime.host.cwd, env: runtime.host.env,
                    applicationEnvironmentNames: runtime.environmentNames, discoveryLookup: true });
                const lookupFile = await runtime.emptyEnvironmentFile(profile.discoveryPlaceholders);
                const inventory = nativeJson(await run({ nativePrefix: profile.prefix, prefixArguments: profile.addedArguments,
                    args: [input.composeArguments[0]!, ...profile.addedComposeArguments, ...input.composeArguments.slice(1),
                        '--env-file', lookupFile,
                        // Image/build are deliberately absent until reviewed pins
                        // are selected. This query discovers environment keys only.
                        '--file', '-', 'config', '--format', 'json', '--no-consistency', ...services],
                    env: profile.env, stdin: bytes }));
                if (!record(inventory) || !record(inventory.services)) return unavailable('native_environment_keys');
                for (const [name, service] of Object.entries(inventory.services)) {
                    if (!record(service) || service.environment !== undefined && !record(service.environment))
                        return unavailable('native_environment_keys');
                    serviceEnvironmentNames.set(name, new Set(Object.keys(service.environment ?? {})));
                    // Discard native file values: this pass supplies names only.
                    delete service.environment;
                }
            }
            const bareNames: string[] = [];
            const telemetryFacts: NativeComposeTelemetryProjectionFact[] = [];
            const selectedTelemetryNames = new Set<string>();
            for (const [name, service] of Object.entries(model.services)) {
                if (!record(service)) return unavailable('service');
                // A native null/bare entry declares a slot for the binding. An
                // authored value (including env_file) owns that telemetry key.
                const authoredEnvironment = service.environment;
                const nativeEnvironmentNames = serviceEnvironmentNames.get(name);
                const hasAuthoredValue = (key: string) => {
                    if (record(authoredEnvironment) && Object.hasOwn(authoredEnvironment, key)) return authoredEnvironment[key] !== null
                        && !passesOnVariable(authoredEnvironment[key], key);
                    if (Array.isArray(authoredEnvironment) && authoredEnvironment.some(value => value === key || typeof value === 'string'
                        && value.startsWith(`${key}=`) && passesOnVariable(value.slice(key.length + 1), key))) return false;
                    return nativeEnvironmentNames?.has(key) === true;
                };
                const authoredTelemetry = new Set([...new Set([...runtime.telemetryEnvironmentNames,
                    ...TELEMETRY_COLLECTOR_ENDPOINT_ENVIRONMENT_KEYS_V1])].filter(hasAuthoredValue));
                const usesOwnCollector = usesOwnTelemetryCollectorV1(authoredTelemetry);
                const serviceTelemetryNames = runtime.telemetryEnvironmentNames.filter(key => (!usesOwnCollector || isSamplerKey(key))
                    && !authoredTelemetry.has(key) && serviceEnvironmentNames.get(name)?.has(key));
                for (const key of serviceTelemetryNames) selectedTelemetryNames.add(key);
                const receivesAuthoredSampling = samplerKeys.some(key => hasAuthoredValue(key)
                    || (!runtime.telemetryEnvironmentNames.includes(key) && runtime.environmentNames.includes(key)
                        && nativeEnvironmentNames?.has(key)));
                const samplingProvenance = receivesAuthoredSampling ? 'authored'
                    : samplerKeys.some(key => serviceTelemetryNames.includes(key)) ? 'managed' : undefined;
                telemetryFacts.push({ service: name, usesOwnCollector,
                    ...(nativeEnvironmentNames ? { declaredEnvironmentNames: nativeEnvironmentNames } : {}),
                    ...(bindRuntimeEnvironment && samplingProvenance ? { samplingProvenance } : {}),
                    requiresTelemetryEndpoint: serviceTelemetryNames.includes('OTEL_EXPORTER_OTLP_ENDPOINT'),
                    receivesTelemetry: bindRuntimeEnvironment && !usesOwnCollector
                        && runtime.telemetryEnvironmentNames.includes('OTEL_EXPORTER_OTLP_HEADERS')
                        && serviceEnvironmentNames.get(name)?.has('OTEL_EXPORTER_OTLP_HEADERS') === true
                        && !authoredTelemetry.has('OTEL_EXPORTER_OTLP_HEADERS') });
                if (record(service.environment)) service.environment = Object.entries(service.environment).flatMap(([name, value]) => {
                    if (value === null) {
                        if (usesOwnCollector && runtime.telemetryEnvironmentNames.includes(name) && !isSamplerKey(name)) return [];
                        bareNames.push(name); return [name];
                    }
                    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return unavailable('service_environment');
                    return [`${name}=${String(value)}`];
                });
                if (usesOwnCollector && Array.isArray(service.environment)) service.environment = service.environment.filter(value =>
                    !runtime.telemetryEnvironmentNames.includes(value) || isSamplerKey(value));
                const authoredValue = (key: string): unknown => {
                    if (record(authoredEnvironment)) return Object.hasOwn(authoredEnvironment, key) ? authoredEnvironment[key] : undefined;
                    if (Array.isArray(authoredEnvironment)) {
                        let found: unknown = undefined;
                        for (const entry of authoredEnvironment) {
                            if (typeof entry !== 'string') continue;
                            if (entry === key) { found = null; continue; }
                            if (entry.startsWith(`${key}=`)) found = entry.slice(key.length + 1);
                        }
                        return found;
                    }
                    return undefined;
                };
                if (bindRuntimeEnvironment) {
                    const environment = service.environment ?? [];
                    if (!Array.isArray(environment)) return unavailable('service_environment');
                    // Happier bindings are explicit service environment entries.
                    // Native last-key precedence also supplies env_file lookup;
                    // only expressions/names enter this unresolved model.
                    // Preserve authored expressions that explicitly bind a
                    // distinct variable (e.g. adopted service aliases web_K)
                    // instead of clobbering them with a same-name project key.
                    service.environment = [...environment,
                        ...runtime.environmentNames.filter(key => {
                            if (!serviceEnvironmentNames.get(name)?.has(key) || authoredTelemetry.has(key)) return false;
                            if (runtime.telemetryEnvironmentNames.includes(key) && !serviceTelemetryNames.includes(key)) return false;
                            const authored = authoredValue(key);
                            return typeof authored !== 'string' || !referencesOtherVariable(authored, key);
                        })
                            .map(key => `${key}=\${${key}}`)];
                }
            }
            input.onTelemetryProjection?.(telemetryFacts);
            const slots: { kind: 'secrets' | 'configs'; key: string; name: string }[] = [];
            const pgBouncerAuthSlots: HostRuntimePgBouncerAuthSlot[] = [];
            const parseExactVariableReference = (value: unknown): string | null => {
                if (typeof value !== 'string') return null;
                const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(value);
                return match ? match[1]! : null;
            };
            for (const kind of ['secrets', 'configs'] as const) {
                const declared = new Set(Object.values(model.services).flatMap(service => record(service) && Array.isArray(service[kind])
                    ? service[kind].flatMap(value => typeof value === 'string' ? [value]
                        : record(value) && typeof value.source === 'string' ? [value.source] : []) : []));
                const resources = record(model[kind]) ? model[kind] : {};
                const selected = Object.fromEntries(Object.entries(resources).filter(([name]) => declared.has(name)));
                model[kind] = selected;
                for (const [key, resource] of Object.entries(selected)) {
                    if (!record(resource)) return unavailable(kind);
                    if (kind === 'secrets' && resource['x-happier-pgbouncer-auth'] !== undefined) {
                        const auth = resource['x-happier-pgbouncer-auth'];
                        const usernameVariable = record(auth) ? parseExactVariableReference(auth.username) : null;
                        const passwordVariable = record(auth) ? parseExactVariableReference(auth.password) : null;
                        if (!usernameVariable || !passwordVariable) return unavailable('pgbouncer_auth_file');
                        pgBouncerAuthSlots.push({ key, usernameVariable, passwordVariable });
                        continue;
                    }
                    if (typeof resource.environment !== 'string') continue;
                    slots.push({ kind, key, name: resource.environment });
                }
            }
            const unresolved = Buffer.from(JSON.stringify(model));
            runtime.retainBytes(unresolved);
            // Native parser owns variable/default/required discovery; no second
            // TypeScript expression scanner. No attachment values enter this query.
            const variables = nativeJson(await run({ args: [...input.composeArguments, '--file', '-',
                'config', '--variables', '--format', 'json', ...services], stdin: unresolved,
                env: { ...runtime.host.env, COMPOSE_DISABLE_ENV_FILE: '1' } }));
            if (!record(variables)) return unavailable('native_variables');
            const referenced = new Set([
                ...Object.keys(variables),
                ...bareNames,
                ...slots.map(slot => slot.name),
                ...pgBouncerAuthSlots.flatMap(slot => [slot.usernameVariable, slot.passwordVariable]),
            ]);
            const selectedNames = runtime.environmentNames.filter(name => referenced.has(name)
                && (!runtime.telemetryEnvironmentNames.includes(name) || selectedTelemetryNames.has(name)));
            const files = await runtime.files(selectedNames, pgBouncerAuthSlots.length ? { pgBouncerAuthSlots } : undefined);
            if (pgBouncerAuthSlots.length) {
                const secrets = record(model.secrets) ? model.secrets : undefined;
                for (const slot of pgBouncerAuthSlots) {
                    const allocatedName = files.pgBouncerAuthEnvironmentNames?.[slot.key];
                    const resource = secrets?.[slot.key];
                    if (!allocatedName || !record(resource)) return unavailable('pgbouncer_auth_file');
                    delete resource['x-happier-pgbouncer-auth'];
                    resource.environment = allocatedName;
                    slots.push({ kind: 'secrets', key: slot.key, name: allocatedName });
                }
            }
            // The wrapper contains paths only; the phase file contains unresolved
            // source projection, never a resolved secret-bearing model.
            await createProtectedLocalStateFileExclusive(files.projectionFile, JSON.stringify(model));
            await createProtectedLocalStateFileExclusive(files.includeFile, JSON.stringify({ include: [{ path: files.projectionFile,
                project_directory: input.source.rootPath, env_file: files.interpolationFile }] }));
            const profile = await prepareNativeComposeNormalizationProfileForHost({ command: runtime.host.command,
                prefix: runtime.host.prefix, cwd: runtime.host.cwd, env: runtime.host.env,
                applicationEnvironmentNames: [...selectedNames, ...Object.values(files.pgBouncerAuthEnvironmentNames ?? {})] });
            const normalizationArguments = [input.composeArguments[0]!, ...profile.addedComposeArguments,
                ...input.composeArguments.slice(1)];
            const normalization = { nativePrefix: profile.prefix, prefixArguments: profile.addedArguments,
                args: [...normalizationArguments, '--env-file', files.emptyEnvironmentFile,
                    '--file', files.includeFile, 'config', '--format', 'json', '--no-consistency', ...services], env: profile.env };
            if (input.kind === 'configuration') return normalization;
            const normalized = Buffer.from(await run(normalization));
            runtime.retainBytes(normalized);
            const resolved = nativeJson(normalized.toString('utf8'));
            if (!record(resolved) || !record(resolved.services)
                || Object.keys(resolved.services).length !== services.length
                || services.some(service => !record(resolved.services) || !record(resolved.services[service])))
                return unavailable('native_service_projection');
            if (slots.length) {
                // compose-go 2.9 loader/environment.go61-103 resolves include
                // environment resource slots before ToModel. Its native x-#value
                // and content carry values without a bind file or host env.
                // Ordinary ToProject MarshalJSON hides these values, hence the
                // second read-only native model query, not a second parser.
                const raw = nativeJson(await run({ ...normalization,
                    args: [...normalizationArguments, '--env-file', files.emptyEnvironmentFile,
                        '--file', files.includeFile, 'config', '--no-interpolate', '--no-env-resolution',
                        '--no-normalize', '--no-consistency', '--format', 'json', ...services] }));
                if (!record(raw)) return unavailable('native_resource_projection');
                for (const slot of slots) {
                    const resources = raw[slot.kind];
                    const targets = resolved[slot.kind];
                    if (!record(resources) || !record(targets)) return unavailable('native_resource_projection');
                    const native = resources[slot.key];
                    const target = targets[slot.key];
                    if (!record(native) || !record(target)) return unavailable('native_resource_projection');
                    const value = native[slot.kind === 'secrets' ? 'x-#value' : 'content'];
                    if (typeof value !== 'string') return unavailable(`${slot.kind}_environment_unbound`);
                    if (value === '' && slot.kind === 'configs') {
                        // Native injectConfigs skips empty env values, while
                        // create.go986 already skipped their bind mount. Keep
                        // that absence instead of inventing a zero-byte mount.
                        for (const service of Object.values(resolved.services)) {
                            if (!record(service) || !Array.isArray(service.configs)) continue;
                            service.configs = service.configs.filter(config => typeof config === 'string'
                                ? config !== slot.key : !record(config) || config.source !== slot.key);
                        }
                        delete targets[slot.key];
                        continue;
                    }
                    if (value === '') {
                        // Same global env-file has only this private empty
                        // lookup. Native injection still creates its own tar
                        // with declared uid/gid/mode; no live bind file exists.
                        target.environment = await runtime.emptyValueAlias([
                            ...Object.keys(runtime.host.env), ...runtime.environmentNames, ...referenced]);
                        continue;
                    }
                    // --no-interpolate does not apply config's dollar escape.
                    // Encode once for the native reload, never interpret it.
                    target[slot.kind === 'secrets' ? 'x-#value' : 'content'] = value.replaceAll('$', () => '$$');
                    if (slot.kind === 'configs') delete target.environment;
                }
            }
            const labelled = input.kind === 'runtime' && labelMountedFiles(resolved, runtime.fingerprintMountedFiles);
            const effect = slots.length || labelled ? Buffer.from(JSON.stringify(resolved)) : normalized;
            if (effect !== normalized) runtime.retainBytes(effect);
            // Native config already escaped normal fields for a reload.
            return { args: [...input.composeArguments, '--env-file', files.emptyEnvironmentFile,
                    '--file', '-', ...input.commandArguments],
                env: runtime.host.env, stdin: effect };
        },
    };
}


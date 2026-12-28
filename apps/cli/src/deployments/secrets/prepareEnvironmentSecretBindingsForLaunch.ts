import { isDeepStrictEqual } from 'node:util';
import { createHash, createHmac } from 'node:crypto';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeTelemetryAuthorizationHeaderV1 } from '@happier-dev/deployments/telemetry';
import { join } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { EnvironmentSecretBindingStoredReadV1Schema, environmentSecretBindingIdentityV1, type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { selectEnvironmentVariableBindingsForPhaseV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { machineSecretGrantSubjectKey, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { openMachineSecretGrant, type MachineSecretGrantContentV1 } from './machineSecretGrant';
import { configuration } from '@/configuration';
import { createEnvironmentRegistryConfigForHost, resolveDaemonRegistryConfigRoot } from './environmentRegistryConfig';
import { createEnvironmentBackupDestinationConfigForHost } from './environmentBackupDestinationConfig';
import type { DeploymentReferenceAddressV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { listMissingProjectSecretRequirements, type ProjectSecretReferenceEnvironmentInput } from '@/settings/secrets/secretReferenceOverlay';
import type { DeploymentMissingRequiredSecretsV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { BackupDestinationOpenV1 } from '@happier-dev/plugin-sdk';
import type { EnvironmentSecretAnchorV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';

/** A finite phase may render several command environments from the same grants. */
export function createDeploymentPhaseGrantCustodyForHost(input: Readonly<{
    machineId: string;
    installationId: string;
    installationXWingSeed: Uint8Array;
    requiredGrantAnchor?: EnvironmentSecretAnchorV1;
}>) {
    const opened = new Map<MachineSecretGrantV1, Promise<MachineSecretGrantContentV1 | null>>();
    return {
        open(grant: MachineSecretGrantV1) {
            let result = opened.get(grant);
            if (!result) {
                result = openMachineSecretGrant({ ...input, grant });
                opened.set(grant, result);
            }
            return result;
        },
        dispose() { opened.clear(); },
    };
}

function missing(): never {
    throw new PluginError({ code: 'secret_missing', message: 'An exact current Environment binding is unavailable' });
}

/**
 * Host-private phase materializer behind DeploymentExecEnvPortV1. The current
 * storage admission owns Environment principal, resource audience/mode/revision,
 * installation, requested phase/Machine assignment and root Action authority.
 * Ciphertext possession never supplies any of those permissions.
 */
export async function prepareEnvironmentSecretBindingsForLaunch(input: Readonly<{
    environmentId: string;
    machineId: string;
    installationId: string;
    /** The installation's `machine-secret-grant` X-Wing seed; the caller zeroes it. */
    installationXWingSeed: Uint8Array;
    requiredGrantAnchor?: EnvironmentSecretAnchorV1;
    phase?: 'build' | 'runtime';
    /** Runtime definitions from an admitted serving receipt. Secret contents still require current grants. */
    useRecordedRuntimeVariables?: true;
    /** Value-free Compose lookups for exact retired bindings on an existing-container operation. */
    missingRuntimeVariableLookups?: ReadonlyMap<string, string>;
    /** From the admitted source intent for a deployment phase. */
    railpack?: boolean;
    /** Host-owned names for the selected Railpack build arguments. */
    buildVariableAliases?: ReadonlyMap<string, string>;
    requirements?: ProjectSecretReferenceEnvironmentInput['requirements'];
    /** An exact host-admitted non-variable row; never an application variable alias. */
    use?: Exclude<EnvironmentSecretBindingV1, { purpose: 'variable' }>;
    /** Exact registry rows, alone or alongside build variables. Explicit []
     * supplies empty private Docker custody without opening variable grants. */
    registryUses?: readonly Extract<EnvironmentSecretBindingV1, { purpose: 'registry' }>[];
    /** Host-owned finite-operation scratch, never a Docker global config directory. */
    registryConfigBaseDir?: string;
    /** Exact roles from one current host-admitted destination configuration. */
    backupDestinationUses?: readonly Extract<EnvironmentSecretBindingV1, { purpose: 'backupDestination' }>[];
    /** Managed Vault values are acquired for this operation and never stored as Environment bindings. */
    backupVaultCredentials?: Readonly<{ repositoryPassword: string; accessKeyId: string; secretAccessKey: string; readOnly?: true }>;
    backupDestinationSftp?: BackupDestinationOpenV1['sftp'];
    /** Selected nonsecret runtime database names, acquired with backup credentials.
     * The host keeps these operands outside the lent restic environment. */
    backupDatabaseBindings?: readonly Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>[];
    backupConfigBaseDir?: string;
    bindings: readonly EnvironmentSecretBindingV1[];
    grants: readonly MachineSecretGrantV1[];
    assertCurrent: () => Promise<void>;
    resolveNonSecret?: (source: Exclude<Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>['source'],
        { kind: 'secret' } | { kind: 'value' }>) => Promise<string | Readonly<{
            value: string; route: NonNullable<DeploymentReferenceAddressV1['route']>;
        }>>;
}>, phaseCustody?: ReturnType<typeof createDeploymentPhaseGrantCustodyForHost>) {
    await input.assertCurrent();
    const aliases = input.buildVariableAliases;
    const aliasesRequired = input.railpack === true && input.phase === 'build';
    if (aliasesRequired !== (aliases !== undefined)) return missing();
    const bindings = input.bindings.map(binding => {
        const parsed = EnvironmentSecretBindingStoredReadV1Schema.safeParse(binding);
        return parsed.success ? parsed.data : missing();
    });
    const admitUse = (value: EnvironmentSecretBindingV1) => {
        const parsed = EnvironmentSecretBindingStoredReadV1Schema.safeParse(value);
        if (!parsed.success || parsed.data.purpose === 'variable') return missing();
        const use = parsed.data;
        // A pushPull binding permits a narrower pull; a pull binding cannot
        // authorize push. The current binding owns that distinction.
        if (!bindings.some(binding => isDeepStrictEqual(binding, use)
            || binding.purpose === 'registry' && use.purpose === 'registry' && use.access === 'pull'
                && isDeepStrictEqual({ ...binding, access: 'pull' }, use))) return missing();
        return use;
    };
    const registryConfigRequested = input.use?.purpose === 'registry' || input.registryUses !== undefined;
    const backupConfigRequested = input.backupDestinationUses !== undefined;
    const phaseBindings = input.phase ? selectEnvironmentVariableBindingsForPhaseV1(bindings, input.phase, input) : [];
    if (input.backupDatabaseBindings !== undefined && !backupConfigRequested) return missing();
    let selected: readonly EnvironmentSecretBindingV1[];
    if (backupConfigRequested) {
        if (input.phase !== undefined || input.use !== undefined || input.registryUses !== undefined) return missing();
        const uses = input.backupDestinationUses!.map(value => {
            const use = admitUse(value);
            return use.purpose === 'backupDestination' ? use : missing();
        });
        const roles = new Set(uses.map(use => use.role));
        const s3 = roles.has('accessKeyId') || roles.has('secretAccessKey') || roles.has('sessionToken');
        if (input.backupVaultCredentials) {
            if (uses.length !== 0 || input.backupDestinationSftp) return missing();
        } else if (roles.size !== uses.length || !roles.has('repositoryPassword')
            || s3 && (!roles.has('accessKeyId') || !roles.has('secretAccessKey') || roles.has('sshPrivateKey'))
            || input.backupDestinationSftp && !roles.has('sshPrivateKey')) return missing();
        const databases = (input.backupDatabaseBindings ?? []).map(database => {
            const parsed = EnvironmentSecretBindingStoredReadV1Schema.safeParse(database);
            if (!parsed.success || parsed.data.purpose !== 'variable' || parsed.data.phase !== 'runtime'
                || parsed.data.source.kind === 'secret' || !bindings.some(binding => isDeepStrictEqual(binding, parsed.data))) return missing();
            return parsed.data;
        });
        selected = [...uses, ...databases];
    } else if (input.use) {
        if (input.phase || input.registryUses !== undefined) return missing();
        selected = [admitUse(input.use)];
    } else {
        if (!input.phase && input.registryUses === undefined) return missing();
        if (input.registryUses !== undefined && input.phase === 'runtime') return missing();
        const registryUses = (input.registryUses ?? []).map(value => {
            const use = admitUse(value);
            return use.purpose === 'registry' ? use : missing();
        });
        const variables = aliases ? phaseBindings.filter(binding => aliases.has(binding.name)) : phaseBindings;
        if (aliases && variables.length !== aliases.size) return missing();
        selected = [...variables, ...registryUses];
    }
    const grants = new Map(input.grants.map(grant => [machineSecretGrantSubjectKey(grant), grant]));
    const custody = phaseCustody ?? createDeploymentPhaseGrantCustodyForHost({ machineId: input.machineId,
        installationId: input.installationId, installationXWingSeed: input.installationXWingSeed, requiredGrantAnchor: input.requiredGrantAnchor });
    const definitions = new Map<string, Readonly<{ name: string; value: string }>>();
    const referenceAddresses: DeploymentReferenceAddressV1[] = [];
    const refs = new Map<string, { resourceId: string; resourceRevision: number }>();
    const env: Record<string, string> = Object.create(null);
    const mountedFilesKey = deriveKey(input.installationXWingSeed, 'Happier Environment mounted files', [input.environmentId]);
    const operationalValues = new Map<string, string>();
    const secretValues: string[] = [];
    const redactedValues = new Set<string>();
    const redact = (value: string) => {
        if (redactedValues.has(value)) return;
        redactedValues.add(value);
        secretValues.push(value);
    };
    let telemetryTokenHash: string | undefined;
    const telemetryEnvironmentNames = selected.flatMap(binding => binding.purpose === 'variable' && binding.managedBy === 'telemetry'
        ? [binding.name] : []);
    const telemetryBindings = selected.filter(binding => binding.purpose === 'variable' && binding.managedBy === 'telemetry');
    const missingRequiredSecretNames = new Set<string>();
    const availableSecretNames = new Set<string>();
    let registryConfig: ReturnType<typeof createEnvironmentRegistryConfigForHost> | undefined;
    let backupConfig: Awaited<ReturnType<typeof createEnvironmentBackupDestinationConfigForHost>> | undefined;
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        try { registryConfig?.dispose(); backupConfig?.dispose(); }
        finally {
            for (const name of Object.keys(env)) delete env[name];
            secretValues.length = 0;
            redactedValues.clear();
            if (!phaseCustody) custody.dispose();
            definitions.clear();
            operationalValues.clear();
            mountedFilesKey.fill(0);
        }
    };
    const materialize = async (selectedBindings: readonly EnvironmentSecretBindingV1[]) => {
    const uses = new Set(selectedBindings);
    const logins = new Map<EnvironmentSecretBindingV1, NonNullable<DeploymentReferenceAddressV1['source']['login']>>();
    let phaseVariablesByName: ReadonlyMap<string, (typeof phaseBindings)[number]> | undefined;
    for (const binding of selectedBindings) {
        if (backupConfigRequested || binding.purpose !== 'variable' || binding.source.kind !== 'reference' || binding.source.component) continue;
        const login = binding.source.login;
        if (!login || !(login.username || login.password || login.database)) continue;
        logins.set(binding, login);
        phaseVariablesByName ??= new Map(phaseBindings.map(variable => [variable.name, variable]));
        for (const name of Object.values(login)) {
            if (name === undefined) continue;
            const variable = phaseVariablesByName.get(name);
            if (variable?.source.kind === 'value' || variable?.source.kind === 'secret') uses.add(variable);
            else missingRequiredSecretNames.add(name);
        }
    }
    const values = new Map<EnvironmentSecretBindingV1, string>();
    const useLookupOrReportMissing = (name: string) => {
        const lookup = input.phase === 'runtime' ? input.missingRuntimeVariableLookups?.get(name) : undefined;
        if (lookup === undefined) {
            missingRequiredSecretNames.add(name);
            return;
        }
        // This only supplies Compose's lookup. Reference logins and
        // operational operands still require genuine material.
        env[name] = lookup;
        availableSecretNames.add(name);
        redact(lookup);
    };
    for (const binding of uses) {
        const base = { v: 1 as const, machineId: input.machineId, installationId: input.installationId,
            environmentId: input.environmentId };
        if (binding.source.kind === 'secret') {
            const ref = parseSavedSecretRefV1(binding.source.ref);
            if (ref.kind !== 'shared_resource') return missing();
            const subject = { ...base, kind: 'secret' as const, resourceId: ref.resourceId,
                resourceRevision: binding.source.resourceRevision };
            const key = machineSecretGrantSubjectKey(subject);
            const grant = grants.get(key);
            if (!grant) {
                if (binding.purpose !== 'variable') return missing();
                useLookupOrReportMissing(binding.name);
                continue;
            }
            // Current binding admission already selected each use; shared
            // resource ciphertext is opened once per exact installed subject.
            const opened = await custody.open(grant);
            if (opened) refs.set(key, { resourceId: ref.resourceId, resourceRevision: binding.source.resourceRevision });
            if (!opened || opened.kind !== 'secret' || binding.purpose === 'variable' && opened.value.length === 0) {
                if (binding.purpose !== 'variable') return missing();
                missingRequiredSecretNames.add(binding.name);
            } else {
                values.set(binding, opened.value);
                if (binding.purpose === 'variable') availableSecretNames.add(binding.name);
            }
        } else {
            if (binding.purpose !== 'variable') return missing();
            const definition = binding.source;
            const telemetryEndpoint = definition.kind === 'deploymentFact' && definition.fact === 'telemetryEndpoint';
            if (!input.useRecordedRuntimeVariables || input.phase !== 'runtime' || telemetryEndpoint) {
                const subjectBase = { ...base, kind: 'environmentValues' as const };
                const subject = binding.grantRef
                    ? { ...subjectBase, binding: { purpose: 'variable' as const, phase: binding.phase, grantRef: binding.grantRef } }
                    : { ...subjectBase, binding: { purpose: 'variable' as const, phase: binding.phase, name: binding.name } };
                const grant = grants.get(machineSecretGrantSubjectKey(subject));
                if (!grant && telemetryEndpoint) {
                    useLookupOrReportMissing(binding.name);
                    continue;
                }
                if (!grant) return missing();
                const opened = await custody.open(grant);
                if (!opened || opened.kind !== 'environmentValues'
                    || !isDeepStrictEqual(opened.binding, { purpose: 'variable', phase: binding.phase,
                        name: binding.name, ...(binding.grantRef ? { grantRef: binding.grantRef } : {}) })
                    || !isDeepStrictEqual(opened.definition, definition)) return missing();
            }
            const resolved = definition.kind === 'value' ? definition.value
                : input.resolveNonSecret ? await input.resolveNonSecret(definition) : missing();
            const value = typeof resolved === 'string' ? resolved : resolved.value;
            values.set(binding, value);
            if (backupConfigRequested) definitions.set(environmentSecretBindingIdentityV1(binding), { name: binding.name, value });
            if (definition.kind === 'reference') referenceAddresses.push({
                machineId: input.machineId, installationId: input.installationId, phase: binding.phase,
                name: binding.name, source: definition, address: value,
                ...(typeof resolved === 'string' ? {} : { route: resolved.route }),
            });
        }
    }
    const requirements = (input.requirements ?? []).filter(requirement => !telemetryEnvironmentNames.includes(requirement.name)
        || selectedBindings.some(binding => binding.purpose === 'variable' && binding.name === requirement.name));
    for (const name of listMissingProjectSecretRequirements(requirements, availableSecretNames)) {
        missingRequiredSecretNames.add(name);
    }
    if (missingRequiredSecretNames.size > 0) {
        const details: DeploymentMissingRequiredSecretsV1 = { deployable: false,
            missingRequiredSecretNames: [...missingRequiredSecretNames] };
        throw new PluginError({ code: 'secret_missing', message: 'Required Environment secrets are unavailable', details });
    }
    for (const binding of selectedBindings) {
        if (binding.purpose === 'variable' && !values.has(binding) && typeof env[binding.name] === 'string') continue;
        const value = values.get(binding) ?? missing();
        if (binding.source.kind === 'secret') {
            if (binding.purpose === 'variable') {
                const delivered = binding.valueFormat === 'otelAuthorizationHeader' ? encodeTelemetryAuthorizationHeaderV1(value) : value;
                env[binding.name] = delivered;
                if (binding.managedBy === 'telemetry' && binding.valueFormat === 'otelAuthorizationHeader') {
                    telemetryTokenHash = createHash('sha256').update(value).digest('hex');
                }
                if (delivered !== value) redact(delivered);
            }
            else operationalValues.set(environmentSecretBindingIdentityV1(binding), value);
            redact(value);
        } else if (binding.purpose === 'variable') {
            // Backup database operands stay out of the destination credential env.
            if (backupConfigRequested) continue;
            const name = aliases ? aliases.get(binding.name) ?? missing() : binding.name;
            const login = logins.get(binding);
            if (!login) {
                env[name] = value;
                if (aliases && value.length > 0) redact(value);
                continue;
            }
            const encodeLoginVariable = (variableName: string | undefined) => {
                if (variableName === undefined) return undefined;
                const variable = phaseVariablesByName?.get(variableName) ?? missing();
                const raw = values.get(variable);
                if (raw === undefined) throw new PluginError({ code: 'secret_missing', message: 'A required reference login secret is unavailable',
                    details: { deployable: false, missingRequiredSecretNames: [variableName] } });
                const encoded = encodeURIComponent(raw);
                if (variable.source.kind === 'secret') {
                    redact(raw);
                    redact(encoded);
                }
                return encoded;
            };
            const username = encodeLoginVariable(login.username);
            const password = encodeLoginVariable(login.password);
            const database = encodeLoginVariable(login.database);
            const userInfo = username === undefined && password === undefined ? ''
                : `${username ?? ''}${password === undefined ? '' : `:${password}`}@`;
            const authorityStart = value.indexOf('://') + 3;
            const mongoAuth = value.slice(0, authorityStart).toLowerCase() === 'mongodb://';
            const path = database !== undefined ? `/${database}` : mongoAuth ? '/' : '';
            const address = `${value.slice(0, authorityStart)}${userInfo}${value.slice(authorityStart)}${path}${mongoAuth ? '?authSource=admin' : ''}`;
            redact(address);
            env[name] = address;
        }
        else return missing();
    }
    await input.assertCurrent();
    };
    try {
    await materialize(selected.filter(binding => binding.purpose !== 'variable' || binding.managedBy !== 'telemetry'));
    const registryUses = selected.filter((binding): binding is Extract<EnvironmentSecretBindingV1, { purpose: 'registry' }> => binding.purpose === 'registry');
    if (registryConfigRequested) {
        try {
            registryConfig = createEnvironmentRegistryConfigForHost({
                baseDir: input.registryConfigBaseDir ?? resolveDaemonRegistryConfigRoot(configuration.daemonLockFile),
                registries: registryUses.map(use => ({ registryOrigin: use.registryOrigin,
                    credential: operationalValues.get(environmentSecretBindingIdentityV1(use)) ?? missing() })),
            });
            Object.assign(env, registryConfig.env);
            for (const value of registryConfig.redactionValues) if (value.length > 0) redact(value);
        } finally { operationalValues.clear(); }
    }
    if (backupConfigRequested) {
        const credential = (role: Extract<EnvironmentSecretBindingV1, { purpose: 'backupDestination' }>['role']) => {
            if (input.backupVaultCredentials) {
                if (role === 'repositoryPassword') return input.backupVaultCredentials.repositoryPassword;
                if (role === 'accessKeyId') return input.backupVaultCredentials.accessKeyId;
                if (role === 'secretAccessKey') return input.backupVaultCredentials.secretAccessKey;
                return missing();
            }
            const use = selected.find(binding => binding.purpose === 'backupDestination' && binding.role === role) ?? missing();
            return operationalValues.get(environmentSecretBindingIdentityV1(use)) ?? missing();
        };
        try {
            backupConfig = await createEnvironmentBackupDestinationConfigForHost({
                baseDir: input.backupConfigBaseDir ?? join(configuration.happyHomeDir, 'deployments', 'backup-configs'),
                repositoryPassword: credential('repositoryPassword'),
                ...(input.backupVaultCredentials || selected.some(binding => binding.purpose === 'backupDestination' && binding.role === 'accessKeyId')
                    ? { accessKeyId: credential('accessKeyId'), secretAccessKey: credential('secretAccessKey') } : {}),
                ...(selected.some(binding => binding.purpose === 'backupDestination' && binding.role === 'sshPrivateKey')
                    ? { sshPrivateKey: credential('sshPrivateKey'), sftp: input.backupDestinationSftp } : {}),
                ...(selected.some(binding => binding.purpose === 'backupDestination' && binding.role === 'sessionToken')
                    ? { sessionToken: credential('sessionToken') } : {}),
            });
            await input.assertCurrent();
            Object.assign(env, backupConfig.env);
            if (input.backupVaultCredentials) {
                redact(input.backupVaultCredentials.repositoryPassword);
                redact(input.backupVaultCredentials.accessKeyId);
                redact(input.backupVaultCredentials.secretAccessKey);
            }
        } finally { operationalValues.clear(); }
    }
    return {
        env, operationalValues, secretValues, referenceAddresses, telemetryEnvironmentNames,
        fingerprintMountedFiles(content: string) {
            if (disposed) return missing();
            return createHmac('sha256', mountedFilesKey).update(content).digest('hex');
        },
        get refs() { return [...refs.values()]; },
        get telemetryTokenHash() { return telemetryTokenHash; },
        async resolveTelemetry(names: readonly string[]) {
            if (disposed) return missing();
            await materialize(telemetryBindings.filter(binding => binding.purpose === 'variable' && names.includes(binding.name)));
        },
        backupDatabases: new Map((input.backupDatabaseBindings ?? []).map(database =>
            [definitions.get(environmentSecretBindingIdentityV1(database))?.name ?? missing(), definitions.get(environmentSecretBindingIdentityV1(database))?.value ?? missing()] as const)),
        credentialFiles: backupConfig?.credentialFiles ?? [],
        async recheck() {
            if (disposed) return missing();
            await input.assertCurrent();
        },
        dispose,
    };
    } catch (error) { dispose(); throw error; }
}

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { resolveQualifiedConnectedAccountAtomicV4Negotiation } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { createRequesterConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createRequesterConnectedAccountPurposeBindingRuntime';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readServerFeaturesSnapshotForRead } from '@/features/serverFeaturesSnapshotStore';
import type { PluginReloadController, PluginRuntimeRegistryLease } from './reload/controller';
import { pluginReloadController } from './reload/singleton';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from './reload/runtimeLease';
import type { resolveExecutablePluginRuntimeRegistry, ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

type RegistryInput = NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistry>[0]>;
export type AccountExecutionRuntimeInput = Readonly<{
    accountExecution: NonNullable<RegistryInput['accountExecution']> & Readonly<{ serverId: string }>;
    externalActionHomeBinding?: RegistryInput['externalActionHomeBinding'];
    executeTeamCredentialBrokerAction?: Parameters<typeof createRequesterConnectedAccountPurposeBindingRuntime>[0]['executeTeamCredentialBrokerAction'];
    /** A containing host's own purpose-binding owner (the Team broker custodian's daemon owner), used instead of a requester one. */
    purposeBindings?: NonNullable<RegistryInput['actionFormConnectedAccounts']> & Readonly<{ owner: NonNullable<RegistryInput['connectedAccounts']> }>;
    happyHomeDir?: string;
    pluginIds?: readonly string[];
    signal?: AbortSignal;
    /** A containing Machine operation holds this registry until Account execution ends. */
    credentialRuntimeRegistry?: PluginRuntimeRegistryLease['registry'];
    /** A containing host already holds native sign-in without replacing Account credential implementations. */
    nativeCredentialRuntimeRegistry?: PluginRuntimeRegistryLease['registry'];
    resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
}>;

/** Compose the existing Account services from an already admitted identity. */
export async function resolveAccountExecutionRuntime(input: AccountExecutionRuntimeInput) {
    const authority = input.accountExecution;
    // Session hosts and the daemon load these on the first Account execution:
    // most never run one (V8 coverage, P03-CODE-COVERAGE).
    const [{ resolveExecutablePluginRuntimeRegistry }, { createRequesterConnectedAccountPurposeBindingRuntime }] = await Promise.all([
        import('./resolveExecutablePluginRuntimeRegistry'),
        import('@/daemon/connectedServices/purposeBindings/createRequesterConnectedAccountPurposeBindingRuntime'),
    ]);
    return await runWithServerHttpBaseUrl(authority.serverUrl, async () => {
        const operationContext = authority.savedSecretOperationContext;
        const accountId = readAccountIdFromToken(authority.credentials.token);
        let registry: ResolvedExecutablePluginRuntimeRegistry;
        const readCredentialRegistry = () => input.credentialRuntimeRegistry ?? registry;
        const borrowCredentialRegistry = (): PluginRuntimeRegistryLease => ({
            registry: readCredentialRegistry(), source: 'ephemeral', durableRevision: -1, release: async () => {},
        });
        const borrowAccountRegistry = (): PluginRuntimeRegistryLease => ({
            registry, source: 'ephemeral', durableRevision: -1, release: async () => {},
        });
        // Purpose services use the containing operation's held registry, or their
        // Account registry when no Machine is involved. Neither owns publication.
        const credentialRegistryAccess: Pick<PluginReloadController,
            'acquireRuntimeRegistry' | 'tryAcquireRuntimeRegistry' | 'isRuntimeRegistryCurrent' | 'subscribe'> = {
            acquireRuntimeRegistry: async () => borrowCredentialRegistry(),
            tryAcquireRuntimeRegistry: borrowCredentialRegistry,
            isRuntimeRegistryCurrent: candidate => candidate === readCredentialRegistry(),
            subscribe: pluginReloadController.subscribe,
        };
        const heldNativeCredentialRegistry = input.nativeCredentialRuntimeRegistry ?? input.credentialRuntimeRegistry;
        const nativeCredentialRegistryAccess = {
            // Native materialization calls this only after the purpose owner's
            // custody admission, and releases the acquired lease in its finally.
            acquireRuntimeRegistry: async (): Promise<PluginRuntimeRegistryLease> => heldNativeCredentialRegistry
                ? { registry: heldNativeCredentialRegistry, source: 'ephemeral', durableRevision: -1, release: async () => {} }
                : tryAcquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: input.happyHomeDir }) ?? borrowAccountRegistry(),
            isRuntimeRegistryCurrent: (candidate: PluginRuntimeRegistryLease['registry']) => heldNativeCredentialRegistry
                ? candidate === heldNativeCredentialRegistry
                : candidate === registry || pluginReloadController.isRuntimeRegistryCurrent(candidate),
            subscribe: pluginReloadController.subscribe,
        };
        // This Account's own Home: the containing host's snapshot, else an authenticated read with this Account's token.
        const readHomeFeatures = () => readServerFeaturesSnapshotForRead({
            serverUrl: authority.serverUrl, token: authority.credentials.token,
            signal: input.signal, readOwner: input.resolveServerFeaturesSnapshot,
        });
        const resolveQualifiedSupport = async () => resolveQualifiedConnectedAccountAtomicV4Negotiation(await readHomeFeatures());
        // Child Actions derive their own purpose demand at admission. Composing
        // these local services must not depend on the parent's declarations.
        const purposeRuntime = operationContext && accountId ? (() => {
            const credentialApi = createConnectedServiceCredentialApi(authority.credentials);
            return createRequesterConnectedAccountPurposeBindingRuntime({ operationContext, accountId, serverId: authority.serverId,
                ...(authority.machineId ? { machineId: authority.machineId } : {}),
                reloadController: credentialRegistryAccess,
                nativeReloadController: nativeCredentialRegistryAccess,
                isCurrent: async () => await authority.isCurrent() && await authority.isCredentialCurrent?.() !== false,
                allowNativeAccountCredentials: operationContext.machineAdmission?.actorAccountId === accountId
                    && isCustodianMachineAdmission(operationContext.machineAdmission),
                getAccountEncryptionMode: options => runWithServerHttpBaseUrl(authority.serverUrl,
                    () => credentialApi.getAccountEncryptionMode(options)),
                resolveQualifiedConnectedAccountV4Support: resolveQualifiedSupport,
                executeTeamCredentialBrokerAction: input.executeTeamCredentialBrokerAction,
            });
        })() : null;
        const purposes = input.purposeBindings ?? purposeRuntime?.purposes;
        registry = await resolveExecutablePluginRuntimeRegistry({
            ...(input.externalActionHomeBinding ? { externalActionHomeBinding: input.externalActionHomeBinding } : {}),
            ...(input.happyHomeDir ? { happyHomeDir: input.happyHomeDir } : {}),
            ...(input.pluginIds ? { pluginIds: input.pluginIds } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
            ...(purposes ? { connectedAccounts: purposes.owner, actionFormConnectedAccounts: purposes } : {}),
            accountExecution: { ...authority, readHomeFeatures },
            connectedAccountRuntimeRegistry: credentialRegistryAccess,
            ...(input.executeTeamCredentialBrokerAction
                ? { executeTeamCredentialBrokerAction: input.executeTeamCredentialBrokerAction }
                : {}),
            // Nested Account Actions and Resource reads belong to this admitted
            // Account registry, independently of the held credential source.
            runtimeRegistryController: {
                acquireRuntimeRegistry: async () => borrowAccountRegistry(),
                acquireExecutableRuntimeRegistry: async () => borrowAccountRegistry(),
                tryAcquireRuntimeRegistry: borrowAccountRegistry,
                isRuntimeRegistryCurrent: candidate => candidate === registry,
                subscribe: pluginReloadController.subscribe,
            },
        });
        return { registry, purposeRuntime };
    });
}

export type AccountExecutionRuntime = Awaited<ReturnType<typeof resolveAccountExecutionRuntime>>;
export type RetainedAccountExecutionRuntime = Readonly<{
    read(): Promise<AccountExecutionRuntime>;
    dispose(): Promise<void>;
}>;
export type AccountExecutionRuntimeRegistryLease = PluginRuntimeRegistryLease & Readonly<{
    /** Containing Session owns this Account runtime; native activation keeps its registry. */
    accountRuntime?: RetainedAccountExecutionRuntime;
}>;

/** One registry for the containing host lifetime, shared by all its tool bridges. */
export function createRetainedAccountExecutionRuntime(
    resolveInput: () => AccountExecutionRuntimeInput | Promise<AccountExecutionRuntimeInput>,
): RetainedAccountExecutionRuntime {
    let runtime: Promise<AccountExecutionRuntime> | undefined;
    return {
        read: () => runtime ??= Promise.resolve().then(resolveInput).then(resolveAccountExecutionRuntime).catch(error => {
            runtime = undefined;
            throw error;
        }),
        dispose: async () => { if (runtime) await runtime.then(value => value.registry.dispose(), () => undefined); },
    };
}

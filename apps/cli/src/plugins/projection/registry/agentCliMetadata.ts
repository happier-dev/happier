import type {
    ConnectedAccountServiceKey,
    ConnectedServiceId,
    PluginAgentContributionV2,
    PluginAgentCliMetadata,
    QualifiedConnectedAccountRef,
} from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isPluginAgentCliAuthBackgroundCheckSafe } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { readDeclaredAgentTitle } from '@happier-dev/agents/declaredAgentTitle';
export { projectNativeAgentCliRuntimeDescriptor } from './agentCliRuntimeDescriptor';
export { readDeclaredAgentTitle } from '@happier-dev/agents/declaredAgentTitle';

import type { CliAuthSpec, CliAuthStatusDraft } from '@/capabilities/cliAuth/types';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { hasEnvironmentCredential, readJsonFileSafe } from '@/capabilities/cliAuth/shared';
import { probeNativeLoginMetadata } from '@/capabilities/cliAuth/probeNativeLoginMetadata';
import { resolveNativeAgentCliAuthPaths } from '@/capabilities/cliAuth/resolveNativeAgentCliAuthPaths';
import { readAgentExecutionRunCapabilities, readAgentSessionCapabilities } from './agentContributionDefinition';
import { resolveFirstPartyLegacyAgentConnectedAccountServiceId } from './connectedAccountPurposeCompatibility';
import type { ResolvedCatalogEntry, ResolvedContributionProvenance } from './types';

export function readAgentDisplayTitle(title: unknown, fallback: string): string {
    return readDeclaredAgentTitle(title) ?? fallback;
}

export type NativeAgentCliAuthStaticProbe = Readonly<{
    readPresentCredential(processEnv?: NodeJS.ProcessEnv): CliAuthStatusDraft | null;
    missingCredentialStatus(): CliAuthStatusDraft;
}>;

function recordHasCredentialToken(record: Record<string, unknown>, depth = 0): boolean {
    if (depth > 3) return false;
    for (const [key, value] of Object.entries(record)) {
        if (
            typeof value === 'string'
            && value.trim().length > 0
            && /(?:token|api_?key|credential)/iu.test(key)
        ) {
            return true;
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (recordHasCredentialToken(value as Record<string, unknown>, depth + 1)) return true;
        }
    }
    return false;
}

function hasFileCredential(credentialPaths: readonly string[]): boolean {
    return credentialPaths.some((path) => {
        const record = readJsonFileSafe(path);
        return record !== null && typeof record === 'object' && !Array.isArray(record)
            && recordHasCredentialToken(record as Record<string, unknown>);
    });
}

/**
 * The manifest owns only bounded credential-presence facts. This host owner
 * reads them once; Agent callbacks never receive raw environment or file data.
 */
export function createNativeAgentCliAuthStaticProbe(
    cli: PluginAgentCliMetadata,
    nativeHome?: Parameters<typeof resolveNativeAgentCliAuthPaths>[1],
): NativeAgentCliAuthStaticProbe | null {
    const environmentVariables = cli.auth.environmentVariables ?? [];
    const credentialPaths = cli.auth.credentialPaths ?? [];
    if (environmentVariables.length === 0 && credentialPaths.length === 0) return null;

    const missingCredentialStatus: CliAuthStatusDraft = cli.auth.missingCredentialState === 'unknown'
        ? { state: 'unknown', reason: 'unsupported' }
        : { state: 'logged_out', reason: 'missing_credentials' };
    return Object.freeze({
        readPresentCredential: (processEnv = sessionProcessEnvironment()): CliAuthStatusDraft | null => {
            if (hasEnvironmentCredential(environmentVariables, processEnv)) {
                return { state: 'logged_in', method: 'api_key_env', source: 'env' };
            }
            let paths: readonly string[];
            try { paths = resolveNativeAgentCliAuthPaths(credentialPaths, nativeHome, processEnv); }
            catch { return { state: 'unknown', reason: 'probe_failed' }; }
            if (hasFileCredential(paths)) {
                return { state: 'logged_in', method: 'credentials_file', source: 'file' };
            }
            return null;
        },
        missingCredentialStatus: () => missingCredentialStatus,
    });
}

export function createNativeAgentCliAuthSpec(
    cli: PluginAgentCliMetadata,
    nativeHome?: Parameters<typeof resolveNativeAgentCliAuthPaths>[1],
): CliAuthSpec {
    const staticProbe = createNativeAgentCliAuthStaticProbe(cli, nativeHome);
    return {
        binaryNames: [
            cli.executable.binaryName,
            ...(cli.executable.alternativeBinaryNames ?? []),
        ],
        isSafeForBackgroundChecks: isPluginAgentCliAuthBackgroundCheckSafe(cli),
        ...(cli.auth.nativeLoginRecord || cli.auth.githubCliFallback
            ? { observesLocalCredentials: true as const,
                detectAuthStatus: async ({ processEnv = sessionProcessEnvironment(), cwd, timeoutMs, nativeExecution }): Promise<CliAuthStatusDraft> => (
                nativeExecution ? { state: 'unknown', reason: 'unsupported' }
                    : await probeNativeLoginMetadata(cli.auth, processEnv, { cwd, timeoutMs })
            ) }
            : staticProbe
            ? {
                detectAuthStatus: async ({ processEnv, nativeExecution }): Promise<CliAuthStatusDraft> => (
                    nativeExecution ? { state: 'unknown', reason: 'unsupported' }
                        : staticProbe.readPresentCredential(processEnv) ?? staticProbe.missingCredentialStatus()
                ),
            }
            : {}),
    };
}

const NO_LEGACY_CONNECTED_SERVICE_IDS: readonly ConnectedServiceId[] = Object.freeze([]);

function resolveManifestAgentConnectedAccountServiceIds(params: Readonly<{
    definition: PluginAgentContributionV2;
    pluginId: string;
}>): readonly ConnectedAccountServiceKey[] {
    const ids = new Set<ConnectedAccountServiceKey>();
    for (const declaration of params.definition.connectedAccounts ?? []) {
        const service: QualifiedConnectedAccountRef['service'] =
            typeof declaration.service === 'string'
                ? { pluginId: params.pluginId, localId: declaration.service }
                : declaration.service;
        ids.add(buildQualifiedPluginContributionKey(service));
    }
    return Object.freeze([...ids]);
}

/**
 * Legacy service-keyed Connected Service ids are the host-private compatibility
 * input for the retained bundled first-party adapters: they route an Agent
 * onto the service-keyed credential owner and earn the request-auth
 * `legacyServiceKeyedCompatibility` certificate at spawn, foreground admission,
 * execution runs and reattach. An external manifest can name the same built-in
 * service ref, which proves nothing about provenance, so the projection is
 * first-party only and every external Agent stays on the qualified purpose
 * binding owner with its declared Connected Account capability intact.
 */
function resolveManifestAgentConnectedServiceIds(params: Readonly<{
    definition: PluginAgentContributionV2;
    pluginId: string;
    provenance: ResolvedContributionProvenance;
}>): readonly ConnectedServiceId[] {
    if (params.provenance !== 'first_party') return NO_LEGACY_CONNECTED_SERVICE_IDS;
    const ids = new Set<ConnectedServiceId>();
    for (const declaration of params.definition.connectedAccounts ?? []) {
        const service: QualifiedConnectedAccountRef['service'] =
            typeof declaration.service === 'string'
                ? { pluginId: params.pluginId, localId: declaration.service }
                : declaration.service;
        const serviceId = resolveFirstPartyLegacyAgentConnectedAccountServiceId(service);
        if (serviceId) ids.add(serviceId);
    }
    return Object.freeze([...ids]);
}

export function createManifestAgentCatalogEntry(params: Readonly<{
    agentId: string;
    pluginId: string;
    definition: PluginAgentContributionV2;
    cli: PluginAgentCliMetadata | null;
    provenance: ResolvedContributionProvenance;
}>): ResolvedCatalogEntry | null {
    const sessionCapabilities = readAgentSessionCapabilities(params.definition);
    const executionRunCapabilities = readAgentExecutionRunCapabilities(params.definition)
        ?? undefined;
    if (!sessionCapabilities && !executionRunCapabilities) return null;
    const cli = params.cli;
    const connectedServiceIds = resolveManifestAgentConnectedServiceIds(params);
    const connectedAccountServiceIds = resolveManifestAgentConnectedAccountServiceIds(params);
    const toolDelivery = 'tools' in params.definition.capabilities
        ? params.definition.capabilities.tools?.delivery
        : undefined;
    const toolFacts = 'tools' in params.definition.capabilities ? params.definition.capabilities.tools : undefined;
    const skills = 'skills' in params.definition.capabilities
        ? params.definition.capabilities.skills
        : undefined;

    return Object.freeze({
        id: params.agentId,
        cliSubcommand: params.agentId,
        ...('runtime' in params.definition && params.definition.runtime?.kind === 'acp' && params.definition.runtime.definition?.usageLimitDiagnostic
            ? { sessionUsageLimitRecoveryBackoffPolicy: {
                providerId: params.agentId, issueProviderFilter: params.agentId,
            } } : {}),
        // Inferred default only. An Agent that declares `catalog.vendorResume`
        // overrides this through the catalog-entry hook family, which is the
        // only way to express `experimental`.
        vendorResumeSupport: sessionCapabilities?.open.includes('resume') === true
            ? 'supported'
            : 'unsupported',
        ...(toolDelivery
            ? { toolDelivery }
            : {}),
        ...(toolFacts?.mcpToolControl ? { mcpToolControl: toolFacts.mcpToolControl } : {}),
        ...(toolFacts?.mcpToolLoading ? { mcpToolLoading: toolFacts.mcpToolLoading } : {}),
        ...(toolFacts?.mcpToolCallIdMetaKey ? { mcpToolCallIdMetaKey: toolFacts.mcpToolCallIdMetaKey } : {}),
        ...(toolFacts?.nativeCodeMode === true ? { nativeCodeMode: true } : {}),
        ...(skills ? { skills } : {}),
        ...(connectedServiceIds.length > 0 ? { connectedServiceIds } : {}),
        ...(connectedAccountServiceIds.length > 0 ? { connectedAccountServiceIds } : {}),
        ...(cli
            ? {
                ...(cli.commandPolicy ? { cliCommandPolicy: Object.freeze({ ...cli.commandPolicy }) } : {}),
                getCliAuthSpec: async () => createNativeAgentCliAuthSpec(cli),
            }
            : {}),
    });
}

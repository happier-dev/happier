import type { ReadonlyAuthorDeclaration } from './authorDeclaration.js';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from './protocol/protocolFacade.js';
import type { PluginAccountActionContext } from './actions/contracts.js';
import type { HttpService } from './http.js';
import type { SecretsService } from './secrets.js';
import type { DatabaseEngineConnectionV1, DatabaseEnginesServiceV1 } from './databaseEngines.js';
import type {
    DatabaseDescriptorV1, DatabaseManagedDeploymentTargetV1, DatabaseOperationClassV1,
    DatabaseTargetsListResultV1,
} from './database/projections.js';
import { isPluginError, PluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from './errors.js';
import { DEPLOYMENT_PLATFORM_KEY_REFUSED, DeploymentTargetCredentialPrincipalV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { PluginJsonSchema } from './identity.js';
import type { PluginJsonSchemaValidator, ProtocolComposableSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { DeploymentTargetContributionV1 as CanonicalDeploymentTargetContributionV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import type { DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentDataParentBranchRefV1ProtocolSchema as canonicalParentBranch,
    type DeploymentDataParentBranchRefV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import {
    DeploymentTargetRoleInputProtocolSchemasV1 as canonicalRoleInputs,
    DeploymentTargetRoleResultV1ProtocolSchema as canonicalRoleResult,
    DeploymentTargetPreparationBaseV1ProtocolSchema as canonicalPreparationBase,
    type DeploymentTargetRoleResultV1,
    type DeploymentTargetPreparationBaseV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

export type {
    DeploymentTargetCredentialPrincipalV1,
    DeploymentTargetProviderIdentityV1, DeploymentTargetProviderEnvironmentV1,
    DeploymentTargetRepositoryAccessV1, DeploymentTargetRoleCommonInputV1,
    DeploymentTargetPreparationBaseV1, DeploymentTargetCreateInputV1, DeploymentTargetInspectInputV1,
    DeploymentTargetLinkRoleInputV1, DeploymentTargetLifecycleInputV1,
    DeploymentTargetDeployInputV1, DeploymentTargetUploadDeployInputV1,
    DeploymentTargetObserveInputV1, DeploymentTargetFindPreviewInputV1, DeploymentTargetFindPreviewMatchV1,
    DeploymentTargetFindPreviewPullRequestRefV1, DeploymentTargetFindPreviewResultV1, DeploymentTargetCancelInputV1,
    DeploymentTargetPriorDeploymentRefV1, DeploymentTargetRollbackInputV1,
    DeploymentTargetPromoteInputV1, DeploymentTargetTeardownInputV1,
    DeploymentTargetRuntimeRoleV1, DeploymentTargetRoleInputV1,
    DeploymentTargetRoleResultV1, DeploymentTargetRoleFailureV1,
    DeploymentTargetVariablesReadInputV1, DeploymentTargetVariablesSyncInputV1,
    DeploymentTargetVariablesReadResultV1, DeploymentTargetVariablesSyncResultV1,
    DeploymentTargetOwnedVariableV1, DeploymentTargetVariableMetadataV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { deploymentTargetRoleWithNativeSelectorV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
export { DeploymentTargetPreviewChoicesV1ProtocolSchema, DeploymentTargetProviderNativePreviewV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { deploymentCreateBuildCommandPath, deploymentCreateOutputDirectoryPath, hasDeploymentTargetPreparationCoordinatesV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentDomainTunnelOwnershipV1ProtocolSchema, DeploymentDomainTunnelDispositionV1ProtocolSchema,
    type DeploymentDomainTunnelOwnershipV1, type DeploymentDomainTunnelDispositionV1 }
    from '@happier-dev/protocol/deployments/deploymentDomainProviderResultV1';

let cachedCompilePluginJsonSchema: Promise<(schema: object) => PluginJsonSchemaValidator> | undefined;

async function loadCompilePluginJsonSchema(): Promise<(schema: object) => PluginJsonSchemaValidator> {
    if (!cachedCompilePluginJsonSchema) {
        cachedCompilePluginJsonSchema = import('@happier-dev/protocol/plugins/actions/json-schema-validation')
            .then((mod) => mod.compilePluginJsonSchema)
            .catch((error) => {
                cachedCompilePluginJsonSchema = undefined;
                throw error;
            });
    }
    return cachedCompilePluginJsonSchema;
}

/** Services supplied by the host for one admitted deployment role invocation. */
export type HostedDeploymentRoleIo = Readonly<{
    http: Pick<HttpService, 'request'>;
    signal: AbortSignal;
    now(): number;
    secrets?: Pick<SecretsService, 'readSavedSecret'>;
}>;

const hostedRoleValidators = new WeakMap<PluginJsonSchema, PluginJsonSchemaValidator>();

/** Hosted adapters retain the provider's role schema without the connected-account transport operand. */
export async function validateHostedDeploymentRoleInput(schema: PluginJsonSchema, input: unknown): Promise<boolean> {
    const compilePluginJsonSchema = await loadCompilePluginJsonSchema();
    const supplied = input as { credentialPrincipal?: unknown } | null | undefined;
    const principal = DeploymentTargetCredentialPrincipalV1Schema.safeParse(supplied?.credentialPrincipal);
    if (!principal.success || principal.data.kind !== 'account' || principal.data.target.kind !== 'hosted') {
        return compilePluginJsonSchema(schema)(input);
    }
    let validate = hostedRoleValidators.get(schema);
    if (!validate) {
        validate = compilePluginJsonSchema(hostedRoleSchema(schema));
        hostedRoleValidators.set(schema, validate);
    }
    return validate(input);
}

function hostedRoleSchema(schema: PluginJsonSchema): PluginJsonSchema {
    const { credentialRef: _credentialRef, ...properties } = schema.properties ?? {};
    return { ...schema, ...(schema.properties ? { properties } : {}),
        ...(schema.required ? { required: schema.required.filter(key => key !== 'credentialRef') } : {}),
        ...(schema.oneOf ? { oneOf: schema.oneOf.map(hostedRoleSchema) } : {}),
        ...(schema.anyOf ? { anyOf: schema.anyOf.map(hostedRoleSchema) } : {}),
        ...(schema.allOf ? { allOf: schema.allOf.map(hostedRoleSchema) } : {}) };
}

export { DEPLOYMENT_PLATFORM_KEY_REFUSED } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

/** Provider HTTP authentication and permission refusals are separate from Home admission. */
export function readDeploymentPlatformKeyRefusalV1(status: number | null | undefined): typeof DEPLOYMENT_PLATFORM_KEY_REFUSED | undefined {
    return status === 401 || status === 403 ? DEPLOYMENT_PLATFORM_KEY_REFUSED : undefined;
}

/** Response limits are detected after sending the request. A write may already have taken effect. */
export function projectDeploymentTargetHttpFailureV1(error: unknown, intent: 'read' | 'write', phase: string): unknown {
    if (intent !== 'write' || !isPluginError(error) || error.code !== 'plugin_fetch_response_too_large') return error;
    return new PluginError({ code: 'outcome_unknown', retryable: false, details: { phase },
        failureCause: projectActionFailureCauseV1(error, `deployment.provider.${phase}`) });
}

/** A Domain removal settles from the provider's absence fact, including a lost DELETE response. */
export async function settleDeploymentTargetDomainRemovalV1(input: Readonly<{
    remove(): Promise<unknown>;
    observeAbsent(): Promise<boolean>;
}>): Promise<void> {
    let failure: { error: unknown } | undefined;
    try { await input.remove(); } catch (error) { failure = { error }; }
    try { if (await input.observeAbsent()) return; }
    catch (error) { if (!failure) throw error; }
    if (failure) throw failure.error;
    throw new PluginError({ code: 'outcome_unknown', retryable: false });
}

/** Acknowledgement and observed provider absence are distinct. The host owns recovery from uncertainty. */
export async function settleDeploymentTargetResourceRemovalV1(input: Readonly<{
    remove?: () => Promise<boolean>;
    observeAbsent: () => Promise<boolean>;
    now: () => number;
    providerDeploymentId?: string;
}>): Promise<DeploymentTargetRoleResultV1> {
    let absent = await input.remove?.();
    if (!absent) {
        const phase = 'deployment.target.teardown.observe';
        try {
            absent = await input.observeAbsent();
        } catch (error) {
            if (!input.remove) throw error;
            throw withActionFailureDiagnostic(new PluginError({ code: 'outcome_unknown', retryable: false,
                details: { phase: 'teardown' }, failureCause: projectActionFailureCauseV1(error, phase) }),
            { phase, causeKind: 'native_failure', error });
        }
    }
    if (!absent) throw new PluginError({ code: 'outcome_unknown', retryable: false, details: { phase: 'teardown' } });
    return { v: 1, state: 'succeeded', providerResourceAbsent: true, observedAtMs: input.now(),
        ...(input.providerDeploymentId ? { providerDeploymentId: input.providerDeploymentId } : {}) };
}
export const DeploymentTargetRoleInputProtocolSchemasV1: Readonly<{
    [TRole in keyof typeof canonicalRoleInputs]: ProtocolComposableSchema<
        ReturnType<(typeof canonicalRoleInputs)[TRole]['parse']>
    >;
}> = canonicalRoleInputs;
export { DeploymentTargetFindPreviewInputV1ProtocolSchema, DeploymentTargetFindPreviewResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetLogsResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentRunBranchCreateInputV1ProtocolSchema, DeploymentRunBranchDeleteInputV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetDataRemovalResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetTeardownVolumePreviewV1ProtocolSchema } from '@happier-dev/protocol/deployments/deploymentVolumeRemovalV1';
export { DeploymentTargetLinkProviderContentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetDraftInspectResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetDomainResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetGeneratedDomainAddInputV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export type { DeploymentTargetDomainAddInputV1, DeploymentTargetDomainInputV1, DeploymentTargetDomainResultV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export { DeploymentTargetVariablesReadResultV1ProtocolSchema,
    DeploymentTargetVariablesSyncResultV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
export const DeploymentTargetRoleResultV1ProtocolSchema: ProtocolComposableSchema<DeploymentTargetRoleResultV1> = canonicalRoleResult;
export const DeploymentTargetPreparationBaseV1ProtocolSchema = canonicalPreparationBase;
export const DeploymentDataParentBranchRefV1ProtocolSchema: ProtocolComposableSchema<DeploymentDataParentBranchRefV1> = canonicalParentBranch;
export { DeploymentDataPreviewParentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';

/** Development-only declarations; admission does not grant invocation authority. */
export type DeploymentTargetContributionV1 = ReadonlyAuthorDeclaration<CanonicalDeploymentTargetContributionV1>;
export type DeploymentTargetCommonV1 = Pick<DeploymentTargetContributionV1,
    'id' | 'title' | 'description' | 'icon' | 'targetKind' | 'targetSchema' | 'linkSchema'>;

/** An in-process connection; credentials and native transports never enter Action JSON. */
export type DeploymentDatabaseConnectionV1 = DatabaseEngineConnectionV1;

export type DeploymentDatabaseResolutionV1 = Readonly<{
    descriptor: DatabaseDescriptorV1;
    connection: DeploymentDatabaseConnectionV1;
}>;

/** A credential-free provider endpoint. `verified` (the default) authenticates the server
 * certificate chain, optionally against `ca`, and its name. A provider declares
 * `encrypted_unverified` only for an endpoint whose server identity cannot be authenticated:
 * the channel stays encrypted, but the server's identity is not verified. */
export const DeploymentDatabaseEndpointV1Schema = /* @__PURE__ */ (() => {
    const address = {
        connectionString: defineProtocolString({ minLength: 1 }),
        /** A provider-selected `.project` suffix. Shared-endpoint usernames take the form `role.project`. */
        loginUsernameSuffix: defineProtocolString({ minLength: 1 }).optional(),
    };
    return defineProtocolUnion([
        defineProtocolObject({ ...address, trust: defineProtocolLiteral('verified').optional(), ca: defineProtocolString().optional() }, { policy: 'closed' }),
        defineProtocolObject({ ...address, trust: defineProtocolLiteral('encrypted_unverified') }, { policy: 'closed' }),
    ]);
})();
export type DeploymentDatabaseEndpointV1 = Readonly<ReturnType<typeof DeploymentDatabaseEndpointV1Schema.parse>> & Readonly<{
    /** Resolve the exact superseded address when a retained database login needs to be rebound. */
    readSupersededConnectionString?(): Promise<string>;
}>;

/** The deployment owner supplies its admitted selection and captured invocation custody. */
export interface DeploymentTargetDatabaseRuntimeV1 {
    /** Optional native setup for this exact linked database. Return the provider-selected
     * endpoint without credentials. When declared, the host opens reads and writes there,
     * always over TLS with the declared trust. */
    readRoleEndpoint?(input: Readonly<{
        preparation: DeploymentTargetPreparationBaseV1;
        target: DatabaseManagedDeploymentTargetV1;
    }>, context: PluginAccountActionContext): Promise<DeploymentDatabaseEndpointV1>;
    /** Optional ownership inventory for a logical Backup of this exact database. */
    readBackupScope?(input: Readonly<{
        preparation: DeploymentTargetPreparationBaseV1;
        target: DatabaseManagedDeploymentTargetV1;
    }>, context: PluginAccountActionContext): Promise<ReadonlyAuthorDeclaration<DeploymentPostgresBackupScopeV1>>;
    /** Allow the provider's restricted read transport while no read-only role is bound. */
    readonly readFallbackWithoutDataRole?: true;
    listTargets(input: Readonly<{
        preparation: DeploymentTargetPreparationBaseV1;
        target: Omit<DatabaseManagedDeploymentTargetV1, 'database'>;
        placement: DatabaseDescriptorV1['placement'];
    }>, context: PluginAccountActionContext): Promise<DatabaseTargetsListResultV1>;
    open(input: Readonly<{
        preparation: DeploymentTargetPreparationBaseV1;
        target: DatabaseManagedDeploymentTargetV1;
        access: DatabaseOperationClassV1;
        placement: DatabaseDescriptorV1['placement'];
    }>, context: PluginAccountActionContext & Readonly<{
        /** The daemon's native engine service, when available for the admitted open. */
        services: Readonly<{ databaseEngines?: DatabaseEnginesServiceV1 }>;
    }>): Promise<DeploymentDatabaseResolutionV1>;
}

type DeploymentDataTargetDeclarationV1 = Extract<DeploymentTargetContributionV1, { role: 'data' }>;
type DeploymentTargetDataV1 = NonNullable<DeploymentDataTargetDeclarationV1['dataV1']>;

export type DeploymentTargetAuthorDefinitionV1 =
    | Omit<Extract<DeploymentTargetContributionV1, { role: 'runtime' }>, 'id'>
    | (Omit<DeploymentDataTargetDeclarationV1, 'id' | 'dataV1'> & Readonly<{
        dataV1?: Omit<DeploymentTargetDataV1, 'database'> & Readonly<{
            database?: NonNullable<DeploymentTargetDataV1['database']> & Readonly<{
                runtime: DeploymentTargetDatabaseRuntimeV1;
            }>;
        }>;
    }>);

export { DeploymentDomainDnsRecordInputV1ProtocolSchema, DeploymentDomainDnsRecordResultV1ProtocolSchema,
    type DeploymentDomainDnsRecordInputV1, type DeploymentDomainDnsRecordResultV1 } from '@happier-dev/protocol/deployments/deploymentDomainDnsV1';

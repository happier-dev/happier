import type { AgentProviderBindingResolvedFactsV1, AgentProviderBindingPrepareInputV1, AgentProviderBindingPreparedV1 } from '@happier-dev/protocol/providers/materialization/v1';
import type {
    AgentProviderRequirementsV1,
    ProviderModelDescriptorV1,
    ProviderWireProtocol,
} from '@happier-dev/protocol';

import type { JsonValue } from '../identity.js';
import { PluginError } from '../errors.js';

/** An isolated model-account launch must use one model source. Tool accounts are separate. */
export function assertAgentLaunchModelSourceSelection(input: Readonly<{
    modelAccountCount: number;
    hasOtherModelSource: boolean;
    conflict: Readonly<{ code: string; message: string }>;
    providerConflict?: Readonly<{ code: string; message: string }>;
}>): void {
    if (input.modelAccountCount > 1) {
        throw new PluginError(input.conflict);
    }
    if (input.modelAccountCount === 1 && input.hasOtherModelSource) {
        throw new PluginError(input.providerConflict ?? input.conflict);
    }
}

/** An account without a verified default needs an explicit model before native launch. */
export function requireAgentLaunchModelId(value: string | null | undefined, message: string): string {
    const modelId = value?.trim();
    if (!modelId || modelId === 'default') {
        throw new PluginError({
            code: 'agent_startup_model_reconciliation_failed', message, retryable: false,
            details: { failureCause: { code: 'agent_startup_model_reconciliation_failed',
                phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
        });
    }
    return modelId;
}

export type AgentProviderBindingModel = ProviderModelDescriptorV1;

export type AgentProviderCredentialTransport = Readonly<{
    id: string;
    protocols: readonly ProviderWireProtocol[];
    uses: readonly ('probe' | 'runtime' | 'management')[];
    destination:
        | Readonly<{
            kind: 'httpHeader';
            name: string;
            format: 'raw' | 'bearer' | Readonly<{ template: string }>;
        }>
        | Readonly<{
            kind: 'queryParam';
            name: string;
            format: 'raw' | 'bearer' | Readonly<{ template: string }>;
        }>;
    additionalCredentials?: readonly Readonly<{
        slotId: string;
        destination: AgentProviderCredentialTransport['destination'];
    }>[];
}>;

export type AgentProviderBindingEnvironmentEntry = Readonly<{
    name: string;
    value: string | null;
    source: 'provider';
}>;

export type AgentProviderBindingMaterialization = Readonly<{
    v: 1;
    env: readonly AgentProviderBindingEnvironmentEntry[];
    additionalRedactionValues?: readonly string[];
}> & (
    | Readonly<{
        kind: 'spawnEnv';
        /** Provider overlay keys used only to stand in for the Agent's native sign-in. */
        nativeSignInStandInEnvKeys?: readonly string[];
    }>
    | Readonly<{
        kind: 'engineConfig';
        engineConfig: Readonly<Record<string, JsonValue>>;
    }>
    | Readonly<{
        kind: 'configFile';
        /** Project the Agent's declared native home through the host state-sharing owner. */
        nativeHome?: true;
        files: readonly Readonly<{
            relativePath: string;
            utf8: string;
            /** Preserve copied native preferences while replacing the supplied top-level keys. */
            merge?: 'jsonObject';
        }>[];
    }>
);

export type AgentProviderBindingSourceKey = Readonly<
    | { bindingKey: string; connectionId?: never }
    | { connectionId: string; bindingKey?: never }
>;

export type AgentProviderBindingPrepareInput = Readonly<Omit<
    AgentProviderBindingPrepareInputV1, 'bindingKey' | 'connectionId' | 'model' | 'reservedBindingCandidate'
> & {
    model?: AgentProviderBindingModel;
    reservedBindingCandidate?: Readonly<NonNullable<AgentProviderBindingPrepareInputV1['reservedBindingCandidate']>>;
}> & AgentProviderBindingSourceKey;

export type AgentProviderBindingPrepared = Readonly<AgentProviderBindingPreparedV1>;

export type AgentProviderBindingCredential =
    | Readonly<{ kind: 'none' }>
    | Readonly<{
        kind: 'apiKey';
        transport: AgentProviderCredentialTransport;
        value: string;
        additionalCredentials?: readonly Readonly<{ slotId: string; value: string }>[];
    }>;

/** Protocol owns the closed DTO; SDK identities remain unbranded and transports immutable. */
export type AgentProviderBindingResolvedFacts = Readonly<Omit<
    AgentProviderBindingResolvedFactsV1, 'selection' | 'endpoint' | 'runtimeCredentialTransport'
> & {
    selection: Readonly<{ model: AgentProviderBindingModel }> & AgentProviderBindingSourceKey;
    endpoint: Readonly<Omit<AgentProviderBindingResolvedFactsV1['endpoint'], 'publicHeaders'> & {
        publicHeaders: Readonly<AgentProviderBindingResolvedFactsV1['endpoint']['publicHeaders']>;
    }>;
    runtimeCredentialTransport: AgentProviderCredentialTransport | null;
}>;

export type AgentProviderBindingMaterializeInput = Readonly<{
    v: 1;
    binding: AgentProviderBindingResolvedFacts;
    prepared: AgentProviderBindingPrepared;
    credential: AgentProviderBindingCredential;
}>;

export type AgentProviderBindingAdapter = Readonly<{
    v: 1;
    adapterVersion: number;
    /** Model roles consumed by this adapter, projected from its plugin declaration. */
    modelRoles?: AgentProviderRequirementsV1['modelRoles'];
    /** Consumes connection-owned selected-model generation settings. */
    supportsModelSettings?: true;
    /** Endpoint protocols for which this adapter consumes admitted request routing. */
    requestRoutingProtocols?: readonly AgentProviderBindingResolvedFacts['endpoint']['protocol'][];
    prepare(input: AgentProviderBindingPrepareInput): AgentProviderBindingPrepared;
    materialize(
        input: AgentProviderBindingMaterializeInput,
    ): AgentProviderBindingMaterialization | Promise<AgentProviderBindingMaterialization>;
}>;

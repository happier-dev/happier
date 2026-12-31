import { RequesterWorkAttributionV1Schema } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import { ConnectedAccountProviderSessionAdmissionV1Schema } from '@/providers/lifecycle/connectedAccountProviderSessionAdmission';
import { managedProviderRequestOutages } from '@/plugins/runtime/invocation/services/managedProviderRequestOutage';
import { readPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { z } from 'zod/mini';
import { z as zMini } from 'zod/mini';

import { SavedSecretDisplayNameV1Schema, SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ConnectedAccountMaterializationRequestSchema } from '@happier-dev/protocol/connect/connected-account-purposes';
import { ConnectedAccountRequestAuthUsesV1Schema } from '@happier-dev/protocol/connect/connected-account-request-auth';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionRequesterInstallationSealedBootstrapV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapSchemasV1';
import { ExternalSessionOperationReferenceV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { ExternalSessionRefSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { ExternalSessionProducerReadDiagnosticsSchema } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { ExternalSessionTranscriptFollowEventV1Schema } from '@happier-dev/protocol/sessions/external/publicTranscriptFollowV1';
import { ExternalSessionTranscriptItemIdV1Schema, ExternalSessionTranscriptSourceTimestampV1Schema } from '@happier-dev/protocol/sessions/external/sourceTranscriptItemV1';
import { HostEventIdV1Schema, HostEventTargetV1Schema } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { ManagedExecutableRefSchema } from '@happier-dev/protocol/plugins/contributions/agentAcpTransport';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { ProviderRuntimeBindingBasisV1Schema, SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { QualifiedConnectedAccountPurposeBindingV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { ConnectedAccountSessionModelRefV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import type {
    ConnectedAccountRequestAuthUseV1,
    SessionProviderBindingMetadataV1,
} from '@happier-dev/protocol';
import { PluginInvocableActionIdSchema } from '@happier-dev/protocol/actions/pluginActionSurface';
import { FileDownloadDestinationV1Schema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import {
    AgentRuntimeDaemonServiceTurnWitnessV1Schema,
} from './agentRuntimeDaemonServiceTurnWitness';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { AccountNoticeItemTypeV1Schema, PluginNoticePageV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { HOST_AGENT_ISOLATION_LAUNCH_KINDS } from '@/daemon/agentIsolation/agentIsolationLaunchKind';
import { SessionMcpLocalContextSchema } from '@/mcp/runtime/sessionMcpLocalContext';
import { AgentLaunchMaterializationSchema, AgentLaunchNativeIdentitySchema, AgentLaunchNativeSocketDirectorySchema } from '@/daemon/agentIsolation/agentLaunchFrameSchemas';
import {
    AgentIsolationMemberNativeIdentitySchema,
    AgentRuntimeDaemonProviderConnectionModelRefV1Schema,
} from './agentRuntimeRunnerProtocol';
import { ProviderBindingLaunchHandoffV1Schema } from '@/plugins/runtime/providerBindings/handoff';
import { SessionEnvOverlayV1Schema } from '@happier-dev/protocol/spawn/envOverlay';
import { RepositoryCheckpointPhaseRequestSchema } from '@/scm/checkpoints/repositoryCheckpointPhaseWire';
import { LINUX_USER_SESSION_ENV_KEYS } from '@/utils/processEnv/environmentKeys';

const McpLaunchMaterialSchema = lazyZodSchema(() => asHostProtocolZod(AgentLaunchMaterializationSchema.safeExtend({
    memberIdentity: z.optional(AgentIsolationMemberNativeIdentitySchema),
    nativeIdentity: AgentLaunchNativeIdentitySchema.omit({ username: true }),
    nativeSocketDirectory: AgentLaunchNativeSocketDirectorySchema.optional(),
})));

const BoundedIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(512)));
const HostPluginContributionIdentityV1Schema = lazyZodSchema(() => asHostProtocolZod(
    PluginContributionIdentityV1Schema,
));
const HostQualifiedConnectedAccountRefSchema = lazyZodSchema(() => asHostProtocolZod(
    QualifiedConnectedAccountRefSchema,
));
const RunnerDaemonProviderTransitionSelectionSchema = lazyZodSchema(() => z.union([
    AgentRuntimeDaemonProviderConnectionModelRefV1Schema,
    z.strictObject({
        connectedAccountSelection: asHostProtocolZod(ConnectedAccountSessionModelRefV2Schema),
        connectedAccountBinding: asHostProtocolZod(QualifiedConnectedAccountPurposeBindingV1Schema),
    }),
]));
export type RunnerDaemonProviderTransitionSelection = z.infer<typeof RunnerDaemonProviderTransitionSelectionSchema>;
export type RunnerDaemonRequesterProviderConnection = z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>;
const HostSessionIdSchema = lazyZodSchema(() => asHostProtocolZod(SessionIdSchema));
const HostExternalSessionRefSchema = lazyZodSchema(() => asHostProtocolZod(ExternalSessionRefSchema));
const HostExternalSessionOperationReferenceV1Schema = lazyZodSchema(() => asHostProtocolZod(
    ExternalSessionOperationReferenceV1Schema,
));
const HostExternalSessionTranscriptFollowEventV1Schema = lazyZodSchema(() => asHostProtocolZod(
    ExternalSessionTranscriptFollowEventV1Schema,
));
const TextSchema = lazyZodSchema(() => z.string());
const Base64Schema = lazyZodSchema(() => z.string().check(z.refine((value) => readPaddedBase64DecodedLength(value) !== null)));
const SafeNonNegativeIntegerSchema =
    lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.int()));
const CursorSchema = lazyZodSchema(() => z.string().check(z.maxLength(32_768)));
const PluginStorageScopeSchema =
    lazyZodSchema(() => z.enum(['ephemeral', 'daemonSession', 'daemon']));
/** The daemon's service failed with an error that carries no plugin code, such as a refused connection. */
export const RUNNER_PLUGIN_SERVICES_UNTYPED_FAILURE_CODE = 'runner_plugin_services_unavailable';

export const RunnerDaemonPluginSettingsScopeV1Schema =
    lazyZodSchema(() => z.enum(['account', 'daemon']));
export type RunnerDaemonPluginSettingsScopeV1 = z.infer<
    typeof RunnerDaemonPluginSettingsScopeV1Schema
>;
const ManagedProviderManifestAuthoritySchema =
    lazyZodSchema(() => z.enum(['external', 'bundled_first_party']));
const OptionalConnectedAccountsServiceScopeSchema = {
    serviceScope: z.optional(z.literal('managedProvider')),
};
const HttpMethodSchema =
    lazyZodSchema(() => z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']));
const StringRecordKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const hasSupportedStringRecordEntryCount = (value: Record<string, string>) => Object.keys(value).length <= 512;
const StringRecordSchema = lazyZodSchema(() => z.record(
    StringRecordKeySchema,
    TextSchema,
).check(z.refine(hasSupportedStringRecordEntryCount)));
const LinuxUserSessionEnvironmentSchema = lazyZodSchema(() => z.strictObject(Object.fromEntries(
    LINUX_USER_SESSION_ENV_KEYS.map(key => [key, z.optional(TextSchema)]),
)));
const RunnerDaemonHostEventDeliveryScopeV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({
        kind: z.literal('session'),
        sessionId: HostSessionIdSchema,
    }),
    z.strictObject({ kind: z.literal('account') }),
    z.strictObject({ kind: z.literal('machine') }),
]));

const RunnerDaemonExternalSessionRemediationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('retry') }),
    z.strictObject({ kind: z.literal('openSettings'), path: TextSchema }),
    z.strictObject({
        kind: z.literal('selectAccount'),
        service: z.strictObject({ pluginId: BoundedIdSchema, localId: BoundedIdSchema }),
    }),
    z.strictObject({ kind: z.literal('installDependency'), dependencyId: BoundedIdSchema }),
    z.strictObject({ kind: z.literal('openUrl'), url: z.string().check(z.url(), z.maxLength(8_192)) }),
]));
const RunnerDaemonExternalSessionAvailabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('available') }),
    z.strictObject({
        status: z.literal('unavailable'),
        code: BoundedIdSchema,
        remediation: z.optional(RunnerDaemonExternalSessionRemediationV1Schema),
    }),
    z.strictObject({
        status: z.literal('denied'),
        code: BoundedIdSchema,
        remediation: z.optional(RunnerDaemonExternalSessionRemediationV1Schema),
    }),
]));
const RunnerDaemonExternalSessionTakeoverCapabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('unavailable'), code: BoundedIdSchema }),
    z.strictObject({
        status: z.literal('available'),
        storageModes: z.array(z.enum(['external-linked', 'persisted'])).check(z.maxLength(2)),
    }),
]));
const RunnerDaemonExternalSessionDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
    code: BoundedIdSchema,
    severity: z.enum(['info', 'warning', 'error']),
    message: z.optional(TextSchema),
    details: zMini.optional(AgentRuntimeJsonValueV1Schema),
    remediation: z.optional(RunnerDaemonExternalSessionRemediationV1Schema),
}));
const RunnerDaemonExternalSessionTranscriptItemV1Schema = lazyZodSchema(() => z.strictObject({
    id: ExternalSessionTranscriptItemIdV1Schema,
    timestampMs: zMini.optional(ExternalSessionTranscriptSourceTimestampV1Schema),
    kind: z.enum(['user', 'agent', 'system', 'event']),
    data: AgentRuntimeJsonValueV1Schema,
}));

export const RunnerDaemonExternalSessionsCapabilitiesResultV1Schema = lazyZodSchema(() => z.strictObject({
    list: RunnerDaemonExternalSessionAvailabilityV1Schema,
    attach: RunnerDaemonExternalSessionAvailabilityV1Schema,
    takeover: RunnerDaemonExternalSessionTakeoverCapabilityV1Schema,
    transcript: RunnerDaemonExternalSessionAvailabilityV1Schema,
    follow: RunnerDaemonExternalSessionAvailabilityV1Schema,
}));
export const RunnerDaemonExternalSessionsListResultV1Schema = lazyZodSchema(() => z.strictObject({
    items: z.array(z.strictObject({
        ref: HostExternalSessionRefSchema,
        title: z.optional(TextSchema),
        updatedAtMs: z.optional(SafeNonNegativeIntegerSchema),
        capabilities: z.array(z.enum(['attach', 'transcript', 'follow'])).check(z.maxLength(3)),
        takeover: RunnerDaemonExternalSessionTakeoverCapabilityV1Schema,
    })).check(z.maxLength(1_000)),
    nextCursor: z.nullable(CursorSchema),
    diagnostics: z.optional(z.array(RunnerDaemonExternalSessionDiagnosticV1Schema).check(z.maxLength(1_000))),
}));
export const RunnerDaemonExternalSessionsAttachResultV1Schema = lazyZodSchema(() => z.strictObject({
    sessionId: BoundedIdSchema,
}));
export const RunnerDaemonExternalSessionsTranscriptResultV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({
        mode: z.literal('page'),
        items: z.array(RunnerDaemonExternalSessionTranscriptItemV1Schema).check(z.maxLength(1_000)),
        nextCursor: z.nullable(CursorSchema),
        tailCursor: z.optional(z.nullable(CursorSchema)),
        hasMore: z.optional(z.boolean()),
        truncated: z.optional(z.boolean()),
        diagnostics: ExternalSessionProducerReadDiagnosticsSchema,
    }),
    z.strictObject({ mode: z.literal('readAfter'), outcome: z.literal('already_current') }),
    z.strictObject({
        mode: z.literal('readAfter'),
        outcome: z.literal('advanced'),
        items: z.array(RunnerDaemonExternalSessionTranscriptItemV1Schema).check(z.maxLength(1_000)),
        nextCursor: CursorSchema,
        boundary: TextSchema,
        hasMore: z.boolean(),
        diagnostics: ExternalSessionProducerReadDiagnosticsSchema,
    }),
    z.strictObject({
        mode: z.literal('readAfter'),
        outcome: z.literal('read_failed'),
        diagnostics: ExternalSessionProducerReadDiagnosticsSchema,
    }),
    z.strictObject({
        mode: z.literal('readAfter'),
        outcome: z.enum([
            'gap_or_cursor_expired',
            'source_replaced',
            'source_unavailable',
        ]),
    }),
]));
export const RunnerDaemonExternalSessionsTakeoverResultV1Schema =
    HostExternalSessionOperationReferenceV1Schema;
export const RunnerDaemonExternalSessionsFollowEventV1Schema =
    HostExternalSessionTranscriptFollowEventV1Schema;

export type RunnerDaemonManagedProviderCustodyScopeV1 = Readonly<z.infer<typeof RunnerDaemonManagedProviderCustodyScopeV1Schema>>;

export type RunnerDaemonManagedProviderBootstrapV1 = Readonly<{
    v: 1;
    custody?: 'daemonShared';
    scope: RunnerDaemonManagedProviderCustodyScopeV1;
    requestAuth: Readonly<{
        capabilityPath: string;
        requestAuthUses:
            readonly ConnectedAccountRequestAuthUseV1[];
    }> | null;
    providerPluginHardRevocationRevisionAtAdmission: number;
    sessionBindingMetadata?: SessionProviderBindingMetadataV1;
}>;

export const RunnerDaemonManagedProviderCustodyScopeV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sessionId: BoundedIdSchema,
    runtimeBindingBasis: ProviderRuntimeBindingBasisV1Schema,
    pluginId: BoundedIdSchema,
    providerLocalId: BoundedIdSchema,
    occurrenceId: BoundedIdSchema,
    sourceCustody: asHostProtocolZod(PluginSourceCustodyV1Schema),
    manifestAuthority: ManagedProviderManifestAuthoritySchema,
    operationClaimId: BoundedIdSchema,
}).check(z.superRefine((value, context) => {
    const basis = value.runtimeBindingBasis;
    if (
        basis.deployment.kind !== 'managedLocal'
        || basis.deployment.implementationIdentity.pluginId
            !== value.pluginId
        || basis.deployment.implementationIdentity.localId
            !== value.providerLocalId
    ) {
        context.addIssue({
            code: 'custom',
            path: ['runtimeBindingBasis'],
            message:
                'Managed Provider bootstrap identity must match its runtime binding basis',
        });
    }
})));

export const RunnerDaemonManagedProviderBootstrapV1Schema:
    z.ZodMiniType<RunnerDaemonManagedProviderBootstrapV1> = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    scope: RunnerDaemonManagedProviderCustodyScopeV1Schema,
    custody: z.optional(z.literal('daemonShared')),
    requestAuth: z.nullable(z.strictObject({
        capabilityPath: z.string().check(z.trim(), z.minLength(1), z.maxLength(32_768)),
        requestAuthUses: ConnectedAccountRequestAuthUsesV1Schema,
    })),
    providerPluginHardRevocationRevisionAtAdmission:
        SafeNonNegativeIntegerSchema,
    sessionBindingMetadata:
        zMini.optional(SessionProviderBindingMetadataV1Schema),
}).check(z.superRefine((value, context) => {
    const expectedUses = value.scope.runtimeBindingBasis.deployment.kind
        === 'managedLocal'
        ? value.scope.runtimeBindingBasis.deployment.managedRuntime
            .requestAuthUses
        : [];
    const receivedUses = value.requestAuth?.requestAuthUses ?? [];
    if (
        value.custody === 'daemonShared'
            ? value.requestAuth !== null
            : (expectedUses.length === 0) !== (value.requestAuth === null)
                || JSON.stringify(receivedUses) !== JSON.stringify(expectedUses)
    ) {
        context.addIssue({
            code: 'custom',
            path: ['requestAuth'],
            message:
                'Managed Provider bootstrap request-auth uses must match its runtime binding basis',
        });
    }
    const metadata = value.sessionBindingMetadata;
    if (
        metadata
        && (
            !metadata.runtimeBindingBasis
            || JSON.stringify(metadata.runtimeBindingBasis)
                !== JSON.stringify(value.scope.runtimeBindingBasis)
            || metadata.connectionId
                !== value.scope.runtimeBindingBasis.connectionId
            || metadata.contributionKey
                !== value.scope.runtimeBindingBasis.contributionKey
        )
    ) {
        context.addIssue({
            code: 'custom',
            path: ['sessionBindingMetadata'],
            message:
                'Managed Provider bootstrap metadata must match its exact runtime binding basis',
        });
    }
})));

export type RunnerDaemonManagedProviderRetentionV1 = Readonly<z.infer<typeof RunnerDaemonManagedProviderRetentionV1Schema>>;

export const RunnerDaemonManagedProviderRetentionV1Schema = lazyZodSchema(() => z.strictObject({
        v: z.literal(1),
        custody: z.optional(z.literal('daemonShared')),
        scope: RunnerDaemonManagedProviderCustodyScopeV1Schema,
        providerPluginHardRevocationRevisionAtAdmission:
            SafeNonNegativeIntegerSchema,
    }));

const ConnectedAccountProviderRetentionShape = {
    v: z.literal(1),
    custody: z.literal('daemonShared'),
    connectedAccount: lazyZodSchema(() => z.strictObject({
        sessionId: BoundedIdSchema,
        admission: ConnectedAccountProviderSessionAdmissionV1Schema,
        requester: z.nullable(RequesterWorkAttributionV1Schema),
    })),
    providerPluginHardRevocationRevisionAtAdmission: SafeNonNegativeIntegerSchema,
};
const RunnerDaemonConnectedAccountProviderRetentionV1Schema = lazyZodSchema(() =>
    z.strictObject(ConnectedAccountProviderRetentionShape));
const RunnerDaemonConnectedAccountProviderBootstrapV1Schema = lazyZodSchema(() =>
    z.strictObject({ ...ConnectedAccountProviderRetentionShape, requestAuth: z.null() }));

export const RunnerDaemonProviderBootstrapV1Schema = lazyZodSchema(() => z.union([
    RunnerDaemonManagedProviderBootstrapV1Schema, RunnerDaemonConnectedAccountProviderBootstrapV1Schema,
]));
export type RunnerDaemonProviderBootstrapV1 = Readonly<z.infer<typeof RunnerDaemonProviderBootstrapV1Schema>>;

const RunnerDaemonProviderRetentionV1Schema = lazyZodSchema(() => z.union([
    RunnerDaemonManagedProviderRetentionV1Schema, RunnerDaemonConnectedAccountProviderRetentionV1Schema,
]));
export type RunnerDaemonProviderRetentionV1 = Readonly<z.infer<typeof RunnerDaemonProviderRetentionV1Schema>>;

export function retainRunnerDaemonProvider(bootstrap: RunnerDaemonProviderBootstrapV1): RunnerDaemonProviderRetentionV1 {
    const common = { v: 1 as const, providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission };
    return 'connectedAccount' in bootstrap
        ? { ...common, custody: bootstrap.custody, connectedAccount: bootstrap.connectedAccount }
        : { ...common, scope: bootstrap.scope, ...(bootstrap.custody ? { custody: bootstrap.custody } : {}) };
}

/** Credential-bearing result stays on the authenticated host-private channel. */
export const RunnerDaemonSharedGatewayHttpBindingV1Schema = lazyZodSchema(() => z.strictObject({
    endpointUrl: z.string().check(z.url(), z.maxLength(8_192), z.refine((value) => {
        const url = new URL(value);
        return url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
            && url.username === '' && url.password === '' && url.hash === '' && url.search === '';
    })),
    headers: StringRecordSchema,
}));
export type RunnerDaemonSharedGatewayHttpBindingV1 = z.infer<typeof RunnerDaemonSharedGatewayHttpBindingV1Schema>;

const RunnerDaemonPluginServiceWireValueV1Schema: z.ZodMiniType<
    RunnerDaemonPluginServiceWireValueV1
> = z.lazy(() => z.discriminatedUnion('t', [
    z.strictObject({ t: z.literal('null') }),
    z.strictObject({ t: z.literal('boolean'), value: z.boolean() }),
    z.strictObject({ t: z.literal('number'), value: z.number() }),
    // This generic carrier also holds base64 native launch frames and binary stdin.
    // Their owning grammars define valid data; a text-field cap breaks valid responses.
    z.strictObject({ t: z.literal('string'), value: z.string() }),
    z.strictObject({ t: z.literal('bytes'), base64: Base64Schema }),
    z.strictObject({
        t: z.literal('array'),
        value: z.array(RunnerDaemonPluginServiceWireValueV1Schema),
    }),
    z.strictObject({
        t: z.literal('object'),
        value: z.record(
            z.string(),
            RunnerDaemonPluginServiceWireValueV1Schema,
        ),
    }),
]));

export type RunnerDaemonPluginServiceWireValueV1 =
    | Readonly<{ t: 'null' }>
    | Readonly<{ t: 'boolean'; value: boolean }>
    | Readonly<{ t: 'number'; value: number }>
    | Readonly<{ t: 'string'; value: string }>
    | Readonly<{ t: 'bytes'; base64: string }>
    | Readonly<{
        t: 'array';
        value: readonly RunnerDaemonPluginServiceWireValueV1[];
    }>
    | Readonly<{
        t: 'object';
        value: Readonly<
            Record<string, RunnerDaemonPluginServiceWireValueV1>
        >;
    }>;

interface RunnerDaemonPluginServiceWireInputObject {
    readonly [key: string]: RunnerDaemonPluginServiceWireInput;
}

export type RunnerDaemonPluginServiceWireInput =
    | null
    | boolean
    | number
    | string
    | Uint8Array
    | readonly RunnerDaemonPluginServiceWireInput[]
    | RunnerDaemonPluginServiceWireInputObject;

export function encodeRunnerDaemonPluginServiceWireValueV1(
    value: unknown,
): RunnerDaemonPluginServiceWireValueV1 {
    if (value === null) return Object.freeze({ t: 'null' });
    if (value instanceof Uint8Array) {
        return Object.freeze({
            t: 'bytes',
            base64: Buffer.from(value).toString('base64'),
        });
    }
    switch (typeof value) {
        case 'boolean':
            return Object.freeze({ t: 'boolean', value });
        case 'number':
            if (!Number.isFinite(value)) {
                throw new Error(
                    'Plugin service wire numbers must be finite',
                );
            }
            return Object.freeze({ t: 'number', value });
        case 'string':
            return Object.freeze({ t: 'string', value });
        case 'object':
            if (Array.isArray(value)) {
                return Object.freeze({
                    t: 'array',
                    value: Object.freeze(value.map(
                        encodeRunnerDaemonPluginServiceWireValueV1,
                    )),
                });
            }
            if (!value) break;
            return Object.freeze({
                t: 'object',
                value: Object.freeze(Object.fromEntries(
                    Object.entries(value).map(([key, item]) => [
                        key,
                        encodeRunnerDaemonPluginServiceWireValueV1(item),
                    ]),
                )),
            });
    }
    throw new Error('Unsupported PluginServices wire value');
}

export function decodeRunnerDaemonPluginServiceWireValueV1(
    value: RunnerDaemonPluginServiceWireValueV1,
): RunnerDaemonPluginServiceWireInput {
    switch (value.t) {
        case 'null':
            return null;
        case 'boolean':
        case 'number':
        case 'string':
            return value.value;
        case 'bytes':
            return new Uint8Array(Buffer.from(value.base64, 'base64'));
        case 'array':
            return value.value.map(
                decodeRunnerDaemonPluginServiceWireValueV1,
            );
        case 'object':
            return Object.fromEntries(Object.entries(value.value).map(
                ([key, item]) => [
                    key,
                    decodeRunnerDaemonPluginServiceWireValueV1(item),
                ],
            ));
    }
}

const PluginPathSchema = lazyZodSchema(() => z.discriminatedUnion('root', [
    z.strictObject({
        root: z.literal('pluginData'),
        relativePath: z.string().check(z.maxLength(32_768)),
    }),
    z.strictObject({
        root: z.literal('workspace'),
        relativePath: z.string().check(z.maxLength(32_768)),
    }),
    z.strictObject({
        root: z.literal('project'),
        projectId: BoundedIdSchema,
        relativePath: z.string().check(z.maxLength(32_768)),
    }),
]));

const PaginationSchema = {
    cursor: z.optional(CursorSchema),
    limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(1_000))),
};
const OperationBaseSchema = {
    requestId: BoundedIdSchema,
    invocationId: BoundedIdSchema,
};
const ExpectedRevisionSchema = {
    expectedRevision: z.optional(BoundedIdSchema),
};
const OptionalWitnessSchema = {
    witness:
        z.optional(AgentRuntimeDaemonServiceTurnWitnessV1Schema),
};
const OptionalSignalTimeoutSchema = {
    timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
};

export const RUNNER_DAEMON_PROVIDER_OPERATION_IDS_V1 = [
    'usage.refresh',
    'connections.describe',
    'connections.mutate',
    'connections.bindingStatus',
    'catalog.probe',
    'catalog.listModels',
    'catalog.setModelLoad',
    'catalog.projectModels',
    'catalog.mutateModelSettings',
    'migrations.preview',
    'migrations.confirm',
    'migrations.confirmConflict',
] as const;
export type RunnerDaemonProviderOperationIdV1 =
    (typeof RUNNER_DAEMON_PROVIDER_OPERATION_IDS_V1)[number];
const RunnerDaemonProviderOperationIdV1Schema = lazyZodSchema(() => z.enum(
    RUNNER_DAEMON_PROVIDER_OPERATION_IDS_V1,
));

const ExecSpawnRequestSchema = lazyZodSchema(() => z.strictObject({
    executable: ManagedExecutableRefSchema,
    args: z.optional(z.array(TextSchema).check(z.maxLength(4_096))),
    requiredFiles: z.optional(z.array(TextSchema)),
    cwd: z.optional(z.union([PluginPathSchema, z.string().check(z.maxLength(32_768))])),
    env: z.optional(StringRecordSchema),
    launchEnvironmentKeys: z.optional(z.array(StringRecordKeySchema)),
    unsetEnvKeys: z.optional(z.array(StringRecordKeySchema)),
    hostPolicyEnvKeys: z.optional(z.array(StringRecordKeySchema)),
    stdin: z.optional(Base64Schema),
    maxStdoutBytes: z.optional(SafeNonNegativeIntegerSchema),
    maxStderrBytes: z.optional(SafeNonNegativeIntegerSchema),
    timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
}));

/** Host-only checkpoint commands; never a plugin executable grant. */
export const RunnerDaemonScmCommandV1Schema = lazyZodSchema(() => z.strictObject({
    bin: z.literal('git'),
    cwd: z.string().check(z.minLength(1)),
    args: z.array(z.string()),
    stdin: z.optional(z.string()),
    env: z.optional(z.record(z.string(), z.nullable(z.string()))),
    timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
    maxOutputBytes: z.optional(SafeNonNegativeIntegerSchema),
    output: z.optional(z.strictObject({
        kind: z.enum(['file', 'batch']),
        path: z.string().check(z.minLength(1)),
    })),
}).check(z.refine(command => !command.output || (command.output.kind === 'file'
    ? command.args[0] === 'ls-tree'
    : command.args.length === 2 && command.args[0] === 'cat-file' && command.args[1] === '--batch'))));

export const RunnerDaemonScmCommandResultV1Schema = lazyZodSchema(() => z.strictObject({
    success: z.boolean(), stdout: z.string(), stderr: z.string(), exitCode: z.number().check(z.int()),
    timedOut: z.optional(z.boolean()), outputLimitExceeded: z.optional(z.boolean()),
    aborted: z.optional(z.boolean()), signal: z.optional(z.string()),
    executableMissing: z.optional(z.literal(true)), workingDirectoryMissing: z.optional(z.literal(true)),
    stoppedEarly: z.optional(z.boolean()),
}));

export const RunnerDaemonFetchConnectedAccountPurposeV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('connectedAccountPurpose'),
    purpose: BoundedIdSchema,
    origin: z.string().check(z.url(), z.maxLength(8_192)),
    method: HttpMethodSchema,
    headerNames: z.array(StringRecordKeySchema),
}));

export const RunnerDaemonPluginHttpStreamMetadataV1Schema = lazyZodSchema(() => z.strictObject({
    status: SafeNonNegativeIntegerSchema,
    finalUrl: z.string().check(z.url()),
    headers: StringRecordSchema,
}));

export const RunnerDaemonProviderTransitionPreparationV1Schema = lazyZodSchema(() => z.strictObject({
    handoff: ProviderBindingLaunchHandoffV1Schema,
    ordinaryNativeHome: z.optional(TextSchema),
    environmentOverlay: asHostProtocolZod(SessionEnvOverlayV1Schema),
    additionalRedactionValues: z.array(TextSchema),
}));
export type RunnerDaemonProviderTransitionPreparationV1 = z.infer<
    typeof RunnerDaemonProviderTransitionPreparationV1Schema
>;

export const RUNNER_DAEMON_PLUGIN_SERVICE_OPERATION_V1_SCHEMAS = [
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_services.prepare_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        executionRunId: z.optional(BoundedIdSchema),
        executionRunCwd: z.optional(z.string().check(z.minLength(1))),
        presetAgentCliEnvironment: z.optional(z.record(z.string(), z.string())),
        managedProviderRetention:
            z.optional(RunnerDaemonProviderRetentionV1Schema),
        providerTransition: z.optional(RunnerDaemonProviderTransitionSelectionSchema),
        requesterProviderConnection: z.optional(asHostProtocolZod(SessionRequesterInstallationSealedBootstrapV1Schema)),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_services.managed_provider.start_v1',
        ),
        ...OperationBaseSchema,
        retained: RunnerDaemonProviderRetentionV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_services.managed_provider.materialize_agent_binding_v1',
        ),
        ...OperationBaseSchema,
        retained: RunnerDaemonProviderRetentionV1Schema,
        endpointUrl: z.string().check(z.url(), z.maxLength(8_192)),
        credentialPlaceholder:
            z.nullable(z.string().check(z.minLength(32), z.maxLength(512))),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_services.managed_provider.read_shared_gateway_access_v1'),
        ...OperationBaseSchema,
        retained: RunnerDaemonProviderRetentionV1Schema,
        outage: z.optional(z.strictObject({
            bindingProof: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
            reason: z.enum(managedProviderRequestOutages),
        })),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_services.close_v1'),
        ...OperationBaseSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_logger.write_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        entry: z.discriminatedUnion('kind', [
            z.strictObject({
                kind: z.literal('log'),
                level: z.enum([
                    'debug',
                    'info',
                    'warn',
                    'error',
                ]),
                message: TextSchema,
                fields:
                    z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
            }),
            z.strictObject({
                kind: z.literal('diagnostic'),
                data: z.strictObject({
                    code: BoundedIdSchema,
                    severity: z.enum([
                        'info',
                        'warning',
                        'error',
                    ]),
                    message: z.optional(TextSchema),
                    details:
                        z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
                    remediation: z.optional(z.discriminatedUnion('kind', [
                        z.strictObject({
                            kind: z.literal('retry'),
                        }),
                        z.strictObject({
                            kind: z.literal('openSettings'),
                            path: z.string().check(z.maxLength(32_768)),
                        }),
                        z.strictObject({
                            kind: z.literal('selectAccount'),
                            service:
                                HostPluginContributionIdentityV1Schema,
                        }),
                        z.strictObject({
                            kind: z.literal('installDependency'),
                            dependencyId: BoundedIdSchema,
                        }),
                        z.strictObject({
                            kind: z.literal('openUrl'),
                            url: z.string().check(z.url(), z.maxLength(8_192)),
                        }),
                    ])),
                }),
            }),
        ]),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.get_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: PluginStorageScopeSchema,
        key: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.get_many_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        keys: z.array(BoundedIdSchema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.set_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: PluginStorageScopeSchema,
        key: BoundedIdSchema,
        value: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.delete_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: PluginStorageScopeSchema,
        key: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.list_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: PluginStorageScopeSchema,
        prefix: z.optional(z.string().check(z.maxLength(4_096))),
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        transactionId: BoundedIdSchema,
        scope: PluginStorageScopeSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.get_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        transactionId: BoundedIdSchema,
        key: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.set_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        transactionId: BoundedIdSchema,
        key: BoundedIdSchema,
        value: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.delete_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        transactionId: BoundedIdSchema,
        key: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.commit_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        transactionId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_storage.transaction.rollback_v1'),
        ...OperationBaseSchema,
        transactionId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_settings.snapshot_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: RunnerDaemonPluginSettingsScopeV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_settings.get_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: RunnerDaemonPluginSettingsScopeV1Schema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_settings.set_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...ExpectedRevisionSchema,
        scope: RunnerDaemonPluginSettingsScopeV1Schema,
        id: BoundedIdSchema,
        value: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_settings.reset_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...ExpectedRevisionSchema,
        scope: RunnerDaemonPluginSettingsScopeV1Schema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_settings.watch.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        scope: RunnerDaemonPluginSettingsScopeV1Schema,
        subscriptionId: BoundedIdSchema,
        keys: z.optional(z.array(BoundedIdSchema)),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.status_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.get_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        id: BoundedIdSchema,
        reason: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096))),
        sourceKind: z.optional(z.literal('inline')),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.read_saved_secret_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ref: BoundedIdSchema,
        resourceRevision: z.optional(SafeNonNegativeIntegerSchema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.save_shared_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        id: BoundedIdSchema,
        input: z.strictObject({
            label: SavedSecretDisplayNameV1Schema,
            bytes: Base64Schema,
            audience: z.strictObject({
                accountGrants: SharedSavedSecretCreateInputV1Schema.shape.accountGrants,
                teamGrants: SharedSavedSecretCreateInputV1Schema.shape.teamGrants,
                groupGrants: SharedSavedSecretCreateInputV1Schema.shape.groupGrants,
            }),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.set_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...ExpectedRevisionSchema,
        id: BoundedIdSchema,
        value: TextSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_secrets.delete_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...ExpectedRevisionSchema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_events.emit_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        eventId: BoundedIdSchema,
        payload: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_events.subscribe.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        event: HostPluginContributionIdentityV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_events.host.subscribe.open_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        target: HostEventTargetV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.request_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        request: z.strictObject({
            url: z.string().check(z.url(), z.maxLength(8_192)),
            method: z.optional(HttpMethodSchema),
            headers: z.optional(StringRecordSchema),
            body: z.optional(Base64Schema),
            redirect: z.enum(['error', 'follow', 'manual']),
            timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
            credentialBinding:
                z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.stream.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        streamId: BoundedIdSchema,
        request: z.strictObject({
            url: z.string().check(z.url(), z.maxLength(8_192)),
            method: z.optional(z.enum(['GET', 'HEAD'])),
            headers: z.optional(StringRecordSchema),
            redirect: z.enum(['error', 'follow', 'manual']),
            timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
            credentialBinding: z.optional(RunnerDaemonFetchConnectedAccountPurposeV1Schema),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.stream.next_v1'),
        ...OperationBaseSchema,
        streamId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.stream.close_v1'),
        ...OperationBaseSchema,
        streamId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.prepare_read_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        request: z.strictObject({
            intent: z.enum(['get', 'graphqlQuery']),
            url: z.string().check(z.url(), z.maxLength(8_192)),
            method: z.optional(HttpMethodSchema),
            headers: z.optional(StringRecordSchema),
            body: z.optional(Base64Schema),
            redirect: z.enum(['error', 'follow', 'manual']),
            timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.prepared_read.request_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        readId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fetch.prepared_read.dispose_v1'),
        ...OperationBaseSchema,
        readId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_actions.execute_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        actionId: PluginInvocableActionIdSchema,
        input: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_sessions.external.capabilities_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_sessions.external.list_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        query: z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_sessions.external.close_list_v1'),
        ...OperationBaseSchema,
        cursor: CursorSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_sessions.external.attach_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ref: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_sessions.external.read_transcript_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ref: RunnerDaemonPluginServiceWireValueV1Schema,
        query: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_sessions.external.follow_transcript.open_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        ref: RunnerDaemonPluginServiceWireValueV1Schema,
        options: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_sessions.external.takeover_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ref: RunnerDaemonPluginServiceWireValueV1Schema,
        request: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_providers.invoke_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        operation: RunnerDaemonProviderOperationIdV1Schema,
        request: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.get_plugin_data_directory_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        relativePath: z.optional(z.string()),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.prepare_download_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        name: z.string(),
        bytes: Base64Schema,
        destination: FileDownloadDestinationV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.read_file_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: PluginPathSchema,
        maxBytes: z.optional(SafeNonNegativeIntegerSchema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.write_file_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: PluginPathSchema,
        data: Base64Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.stat_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: PluginPathSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.list_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: PluginPathSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_fs.remove_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: PluginPathSchema,
        recursive: z.optional(z.boolean()),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_resources.describe_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_resources.read_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        id: BoundedIdSchema,
        maxBytes: z.optional(SafeNonNegativeIntegerSchema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_resources.watch.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        id: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.list_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        sessionId: z.optional(BoundedIdSchema),
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.discover_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        provider: HostPluginContributionIdentityV1Schema,
        input: z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.connect_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        ref: HostPluginContributionIdentityV1Schema,
        sessionId: z.optional(BoundedIdSchema),
        elicitation: z.discriminatedUnion('mode', [
            z.strictObject({
                mode: z.literal('hostMediated'),
                sessionId: BoundedIdSchema,
            }),
            z.strictObject({ mode: z.literal('reject') }),
        ]),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.list_tools_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.call_tool_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        name: BoundedIdSchema,
        input: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.list_resources_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.list_resource_templates_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.read_resource_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        uri: z.string().check(z.trim(), z.minLength(1), z.maxLength(8_192)),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.subscribe_resource.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        subscriptionId: BoundedIdSchema,
        uri: z.string().check(z.trim(), z.minLength(1), z.maxLength(8_192)),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.list_prompts_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.get_prompt_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        clientId: BoundedIdSchema,
        name: BoundedIdSchema,
        args: z.optional(StringRecordSchema),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_mcp.client.close_v1'),
        ...OperationBaseSchema,
        clientId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_notifications.send_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        request: z.strictObject({
            clientRequestId: BoundedIdSchema,
            categoryId: BoundedIdSchema,
            title: TextSchema,
            body: z.optional(TextSchema),
            channelIds: z.optional(z.array(BoundedIdSchema).check(z.maxLength(256))),
            data: z.optional(RunnerDaemonPluginServiceWireValueV1Schema),
            itemId: z.optional(z.string().check(z.minLength(1))),
            type: z.optional(lazyZodSchema(() => asHostProtocolZod(AccountNoticeItemTypeV1Schema))),
            html: z.optional(z.string()),
            attachments: z.optional(z.array(z.strictObject({
                cid: z.optional(z.string()),
                filename: z.string(),
                mime: z.string(),
                bytesBase64: z.string().check(z.base64()),
            }))),
            page: z.optional(lazyZodSchema(() => asHostProtocolZod(PluginNoticePageV1Schema))),
            resolved: z.optional(z.boolean()),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_notifications.list_channels_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_notifications.list_categories_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...PaginationSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_notifications.preferences_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        categoryId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_notifications.watch_preferences.open_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        categoryId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_connected_accounts.get_binding_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_connected_accounts.resolve_selection_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_connected_accounts.request_selection_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
        reason: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_connected_accounts.materialize_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
        expectedAccount: z.optional(HostQualifiedConnectedAccountRefSchema),
        request: ConnectedAccountMaterializationRequestSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_connected_accounts.list_accounts_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
        limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(1_000))),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_connected_accounts.materialize_listed_account_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        purpose: BoundedIdSchema,
        account: HostQualifiedConnectedAccountRefSchema,
        request: ConnectedAccountMaterializationRequestSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_connected_accounts.watch.open_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        subscriptionId: BoundedIdSchema,
        purpose: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_connected_accounts.watch.next_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        ...OptionalConnectedAccountsServiceScopeSchema,
        subscriptionId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_services.subscription.next_v1',
        ),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
        acknowledgement: z.optional(z.enum([
            'settled',
            'rejected',
        ])),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal(
            'plugin_services.subscription.close_v1',
        ),
        ...OperationBaseSchema,
        subscriptionId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.agent_cli.check_readiness_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        request: z.strictObject({
            candidates: z.array(BoundedIdSchema).check(z.minLength(1), z.maxLength(256)),
            requirement: z.enum(['any', 'all']),
            includeVersion: z.optional(z.boolean()),
            cwd: z.optional(z.string().check(z.maxLength(32_768))),
            projectId: z.optional(BoundedIdSchema),
            workspaceId: z.optional(BoundedIdSchema),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.system_tools.resolve_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        request: z.strictObject({
            toolId: BoundedIdSchema,
            purpose: z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)),
            cwd: z.optional(z.string().check(z.maxLength(32_768))),
            preferredPath:
                z.optional(z.nullable(z.string().check(z.maxLength(32_768)))),
        }),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.executable.resolve_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        executable: ManagedExecutableRefSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.launch.authorize_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        systemToolResolutionId: z.optional(BoundedIdSchema),
        agentNativeLaunch: z.optional(z.literal(true)),
        linuxUserSessionEnvironment: z.optional(LinuxUserSessionEnvironmentSchema),
        sessionMcpContext: z.optional(SessionMcpLocalContextSchema),
        mcpLaunchMaterial: z.optional(McpLaunchMaterialSchema),
        sessionEnvironmentKeys: z.optional(z.array(StringRecordKeySchema)),
        request: ExecSpawnRequestSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.resolved_agent_launch.authorize_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        phase: z.optional(z.enum(['admit', 'project', 'resolved'])),
        systemToolResolutionId: z.optional(BoundedIdSchema),
        agentLaunchKind: z.enum(HOST_AGENT_ISOLATION_LAUNCH_KINDS),
        linuxUserSessionEnvironment: z.optional(LinuxUserSessionEnvironmentSchema),
        sessionMcpContext: z.optional(SessionMcpLocalContextSchema),
        mcpLaunchMaterial: z.optional(McpLaunchMaterialSchema),
        sessionEnvironmentKeys: z.optional(z.array(StringRecordKeySchema)),
        /** What the Agent's own launch will use: its folder and environment. */
        project: z.optional(z.strictObject({
            cwd: z.string(),
            env: z.record(StringRecordKeySchema, z.string()).check(z.refine(hasSupportedStringRecordEntryCount)),
        })),
        launch: z.optional(z.strictObject({
            command: z.string().check(z.minLength(1)),
            args: z.array(z.string()),
            requiredFiles: z.optional(z.array(TextSchema)),
            // Resolved values travel intact to the child process, which owns the platform limit.
            env: z.record(StringRecordKeySchema, z.string()).check(z.refine(hasSupportedStringRecordEntryCount)),
            launchEnvironmentKeys: z.optional(z.array(StringRecordKeySchema)),
            unsetEnvKeys: z.optional(z.array(StringRecordKeySchema)),
            hostPolicyEnvKeys: z.optional(z.array(StringRecordKeySchema)),
            cwd: z.optional(z.string()),
            stdin: z.optional(Base64Schema),
            timeoutMs: z.optional(SafeNonNegativeIntegerSchema),
            maxStdoutBytes: z.optional(SafeNonNegativeIntegerSchema),
            maxStderrBytes: z.optional(SafeNonNegativeIntegerSchema),
            processOwnerTag: z.optional(TextSchema),
            waitForGracefulRootExitBeforeTreeStop: z.optional(z.literal(true)),
        })),
    }).check(z.superRefine((operation, context) => {
        // Keep the existing object discriminator used by operation declaration
        // readers. The phase refines this one private operation, not its kind.
        if ((operation.phase === 'project') !== (operation.project !== undefined)) context.addIssue({
            code: 'custom', path: ['project'], message: 'Only the Project phase carries a folder and environment',
        });
        if (operation.phase === 'project') {
            if (operation.launch !== undefined) context.addIssue({ code: 'custom', path: ['launch'], message: 'The Project phase launches nothing' });
        } else if (operation.phase === 'admit') {
            for (const field of ['launch', 'sessionMcpContext', 'mcpLaunchMaterial', 'linuxUserSessionEnvironment', 'systemToolResolutionId'] as const) {
                if (Object.prototype.hasOwnProperty.call(operation, field)) context.addIssue({
                    code: 'custom', path: [field], message: 'Admission accepts no launch material',
                });
            }
        } else if (operation.launch === undefined) context.addIssue({
            code: 'custom', path: ['launch'], message: 'Resolved authorization requires its launch tuple',
        });
    }))),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.member_review.prepare_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        cwd: z.string(),
        runnerAgentTarget: z.optional(AgentExecutionTargetV1Schema),
        env: z.optional(z.record(StringRecordKeySchema, z.string()).check(z.refine(hasSupportedStringRecordEntryCount))),
        sessionEnvironmentKeys: z.optional(z.array(StringRecordKeySchema)),
    })),
    // Open while a launch is being authorized: whether a person still has to answer about the Project's setup steps.
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.launch.setup_question.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        subscriptionId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_exec.launch.release_v1'),
        ...OperationBaseSchema,
        authorizationId: BoundedIdSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_scm.run_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        command: RunnerDaemonScmCommandV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_member_transcript.describe_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_member_transcript.open_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        path: z.string(),
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_member_transcript.request_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        channelId: BoundedIdSchema,
        request: RunnerDaemonPluginServiceWireValueV1Schema,
    })),
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_member_transcript.close_v1'),
        ...OperationBaseSchema,
        channelId: BoundedIdSchema,
    })),
    // One repository checkpoint phase (capture, then the turn-end diff) as one round trip.
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('host_scm.checkpoint_v1'),
        ...OperationBaseSchema,
        ...OptionalWitnessSchema,
        checkpoint: RepositoryCheckpointPhaseRequestSchema,
    })),
] as const;

export const RunnerDaemonPluginServiceOperationV1Schema =
    lazyZodSchema(() => z.discriminatedUnion(
        'kind',
        RUNNER_DAEMON_PLUGIN_SERVICE_OPERATION_V1_SCHEMAS,
    ));

export type RunnerDaemonPluginServiceOperationV1 = z.infer<
    typeof RunnerDaemonPluginServiceOperationV1Schema
>;

export const RunnerDaemonPluginServiceSubscriptionEventV1Schema =
    lazyZodSchema(() => z.discriminatedUnion('kind', [
        z.strictObject({
                kind: z.literal(
                    'plugin_settings.watch.event_v1',
                ),
                invocationId: BoundedIdSchema,
                subscriptionId: BoundedIdSchema,
                scope: RunnerDaemonPluginSettingsScopeV1Schema,
                change: z.strictObject({
                revision: BoundedIdSchema,
                changedIds: z.array(BoundedIdSchema),
                values: z.record(
                    z.string().check(z.maxLength(4_096)),
                    RunnerDaemonPluginServiceWireValueV1Schema,
                ),
            }),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_events.subscribe.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            event: z.strictObject({
                ref: HostPluginContributionIdentityV1Schema,
                payload:
                    RunnerDaemonPluginServiceWireValueV1Schema,
                sequence:
                    z.number().check(z.int(), z.nonnegative(), z.int()),
            }),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_events.host.subscribe.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            event: z.strictObject({
                eventId: HostEventIdV1Schema,
                scope: RunnerDaemonHostEventDeliveryScopeV1Schema,
                payload:
                    RunnerDaemonPluginServiceWireValueV1Schema,
            }),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_resources.watch.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            change: z.strictObject({
                digest: TextSchema,
            }),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_sessions.external.follow_transcript.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            event: RunnerDaemonPluginServiceWireValueV1Schema,
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_sessions.external.follow_transcript.opened_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            result: z.discriminatedUnion('status', [
                z.strictObject({
                    status: z.literal('following'),
                    startingCursor:
                        z.nullable(z.string().check(z.maxLength(4_096))),
                }),
                z.strictObject({
                    status: z.literal('unavailable'),
                    code: BoundedIdSchema,
                }),
                z.strictObject({
                    status: z.literal('failed'),
                    code: BoundedIdSchema,
                    message: TextSchema,
                }),
            ]),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_mcp.client.subscribe_resource.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            event: z.strictObject({
                uri: z.string().check(z.trim(), z.minLength(1), z.maxLength(8_192)),
            }),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_notifications.watch_preferences.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            preferences: z.strictObject({
                categoryId: BoundedIdSchema,
                enabled: z.boolean(),
                channelIds:
                    z.array(BoundedIdSchema),
                revision: BoundedIdSchema,
            }),
        }),
        z.strictObject({
            kind: z.literal('plugin_exec.launch.setup_question.event_v1'),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            open: z.boolean(),
        }),
        z.strictObject({
            kind: z.literal(
                'plugin_connected_accounts.watch.event_v1',
            ),
            invocationId: BoundedIdSchema,
            subscriptionId: BoundedIdSchema,
            event: z.strictObject({
                kind: z.literal('resync'),
                authorityChanged: z.boolean(),
            }),
        }),
    ]));

export type RunnerDaemonPluginServiceSubscriptionEventV1 = z.infer<
    typeof RunnerDaemonPluginServiceSubscriptionEventV1Schema
>;

export const RunnerDaemonAgentCliReadinessResultV1Schema = lazyZodSchema(() => z.strictObject({
    launchable: z.array(z.strictObject({
        agentId: BoundedIdSchema,
        version: z.optional(z.string().check(z.trim(), z.minLength(1))),
    })),
}));

export const RunnerDaemonPluginServiceResultV1Schema =
    lazyZodSchema(() => z.strictObject({
        kind: z.literal('plugin_services.result_v1'),
        requestId: BoundedIdSchema,
        value: RunnerDaemonPluginServiceWireValueV1Schema,
    }));

export type RunnerDaemonPluginServiceResultV1 = z.infer<
    typeof RunnerDaemonPluginServiceResultV1Schema
>;
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';

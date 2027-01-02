import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { readRecord } from '../inputs/inputRecords.js';
import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentConfiguredTelemetryDestinationsV1Schema } from '../plugins/contributions/deploymentTargetVariablesV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationKeyFingerprintV1Schema } from '../machines/identity/installationKeySchemas.js';
import { DeploymentArtifactContentReferenceV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';

/** Authored service coordinates stay inside the Account-mode Machine content envelope. */
export const DeploymentAppMachineBindingV1Schema = lazyZodSchema(() => z.strictObject({
  serviceName: z.string().check(z.minLength(1)),
  port: z.number().check(z.int(), z.minimum(1), z.maximum(65535)),
}));
export type DeploymentAppMachineBindingV1 = z.infer<typeof DeploymentAppMachineBindingV1Schema>;

/** Deliberate enrichment choices. Older bindings omit these and remain off. */
export const DeploymentTelemetryCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
    metrics: z.optional(z.boolean()), appLlmCost: z.optional(z.boolean()), exceptions: z.optional(z.boolean()), events: z.optional(z.boolean()),
}));
export type DeploymentTelemetryCapabilitiesV1 = z.infer<typeof DeploymentTelemetryCapabilitiesV1Schema>;
export function resolveDeploymentTelemetryCapabilitiesV1(value?: DeploymentTelemetryCapabilitiesV1) {
    return { metrics: value?.metrics === true, appLlmCost: value?.appLlmCost === true, exceptions: value?.exceptions === true, events: value?.events === true };
}

export const DeploymentTelemetryFunnelStepV1Schema = lazyZodSchema(() => z.strictObject({
    event: z.string().check(z.minLength(1)),
    propertyFilter: z.optional(z.strictObject({ key: z.string().check(z.minLength(1)),
        value: z.union([z.string(), z.number(), z.boolean()]) })),
}));
export const DeploymentTelemetryFunnelStepsV1Schema = lazyZodSchema(() =>
    z.array(DeploymentTelemetryFunnelStepV1Schema).check(z.minLength(2)));
export const DeploymentTelemetryNamedFunnelV1Schema = lazyZodSchema(() => z.strictObject({
    id: z.string().check(z.minLength(1)),
    name: z.string().check(z.minLength(1)),
    steps: DeploymentTelemetryFunnelStepsV1Schema,
}));
export type DeploymentTelemetryNamedFunnelV1 = z.infer<typeof DeploymentTelemetryNamedFunnelV1Schema>;

export function hasUniqueDeploymentTelemetryFunnelIdsV1(funnels: readonly DeploymentTelemetryNamedFunnelV1[]): boolean {
    return new Set(funnels.map(funnel => funnel.id)).size === funnels.length;
}

export const DeploymentTelemetryFunnelPatchV1Schema = lazyZodSchema(() => z.strictObject({
    expectedRevision: z.number().check(z.int(), z.nonnegative()),
    steps: DeploymentTelemetryFunnelStepsV1Schema,
    funnels: z.optional(z.array(DeploymentTelemetryNamedFunnelV1Schema).check(z.refine(hasUniqueDeploymentTelemetryFunnelIdsV1))),
}));
export const DeploymentTelemetryFunnelV1Schema = lazyZodSchema(() => z.strictObject({
    revision: DeploymentRevisionV1Schema,
    steps: DeploymentTelemetryFunnelStepsV1Schema,
    funnels: z.optional(z.array(DeploymentTelemetryNamedFunnelV1Schema)),
}));

export function applyDeploymentTelemetryFunnelPatchV1(
    current: z.infer<typeof DeploymentTelemetryFunnelV1Schema> | null | undefined,
    patch: z.infer<typeof DeploymentTelemetryFunnelPatchV1Schema>,
): z.infer<typeof DeploymentTelemetryFunnelV1Schema> | null {
    const revision = current?.revision ?? 0;
    if (revision !== patch.expectedRevision) return null;
    let { funnels } = patch;
    if (!funnels && current?.funnels?.length) {
        const [primary, ...otherFunnels] = current.funnels;
        if (primary) funnels = [{ ...primary, steps: patch.steps }, ...otherFunnels];
    }
    return { revision: revision + 1, steps: funnels?.[0]?.steps ?? patch.steps, ...(funnels ? { funnels } : {}) };
}

export function resolveDeploymentTelemetryFunnelsV1(
    funnel: z.infer<typeof DeploymentTelemetryFunnelV1Schema> | null | undefined,
): DeploymentTelemetryNamedFunnelV1[] {
    if (!funnel) return [];
    return funnel.funnels?.length ? funnel.funnels : [{ id: 'default', name: 'Conversion', steps: funnel.steps }];
}

/**
 * Private Environment content: the selected collector and the fingerprints of its two installation keys at selection.
 * A pin that lacks the second names no key an encrypted reader can seal to; selecting the collector again adds it.
 */
export const DeploymentTelemetryCollectorPinV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: DeploymentIdentifierV1Schema, installationKeyFingerprint: MachineInstallationKeyFingerprintV1Schema,
    installationXWingKeyFingerprint: z.optional(MachineInstallationKeyFingerprintV1Schema),
}));
export type DeploymentTelemetryCollectorPinV1 = z.infer<typeof DeploymentTelemetryCollectorPinV1Schema>;

export const TELEMETRY_COLLECTOR_OWNER_OPEN_REQUIRED_V1 = 'telemetry_collector_owner_open_required';

/** An exact installation pin, used by runtime Links and saved health observers. */
export const DeploymentTelemetryInstallationPinV1Schema = lazyZodSchema(() => z.extend(
    DeploymentTelemetryCollectorPinV1Schema, { installationId: DeploymentIdentifierV1Schema },
));
export const DeploymentSavedHealthWatcherPinV1Schema = DeploymentTelemetryInstallationPinV1Schema;
export type DeploymentTelemetryInstallationPinV1 = z.infer<typeof DeploymentTelemetryInstallationPinV1Schema>;
export type DeploymentSavedHealthWatcherPinV1 = z.infer<typeof DeploymentSavedHealthWatcherPinV1Schema>;

/** An events-only credential that can be included in an app's client code. */
export const DeploymentEventsPublicKeyV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^pub_[A-Za-z0-9_-]+$/u)));

export function withDeploymentHostedEventsV1<T extends { telemetry?: DeploymentTelemetryCapabilitiesV1; eventsPublicKey?: string }>(
    content: T, publicKey: string | undefined,
) {
    const { eventsPublicKey: _retiredKey, telemetry, ...unchanged } = content;
    return { ...unchanged, telemetry: { ...telemetry, events: publicKey !== undefined },
        ...(publicKey === undefined ? {} : { eventsPublicKey: publicKey }) };
}

const DeploymentPosthogProjectSelectionV1Schema = lazyZodSchema(() => z.strictObject({
    origin: z.string().check(z.refine(value => {
        try {
            const url = new URL(value);
            return url.protocol === 'https:' && url.origin === value;
        } catch {
            return false;
        }
    })),
    projectId: z.string().check(z.regex(/^[1-9][0-9]*$/u)),
    name: z.string().check(z.minLength(1)),
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
}));
export type DeploymentPosthogProjectSelectionV1 = z.infer<typeof DeploymentPosthogProjectSelectionV1Schema>;
export const DeploymentPosthogProjectV1Schema = lazyZodSchema(() => z.extend(DeploymentPosthogProjectSelectionV1Schema, {
    chooserAccountId: DeploymentIdentifierV1Schema,
}));
export type DeploymentPosthogProjectV1 = z.infer<typeof DeploymentPosthogProjectV1Schema>;

export function withDeploymentPosthogProjectV1<T extends { posthogProject?: DeploymentPosthogProjectV1 }>(
    content: T, selection: DeploymentPosthogProjectSelectionV1 | null, chooserAccountId: string,
) {
    const { posthogProject: _previous, ...unchanged } = content;
    return { ...unchanged, ...(selection === null ? {} : { posthogProject: { ...selection, chooserAccountId } }) };
}

export function isDeploymentEnvironmentContentTelemetryV1(input: unknown): boolean {
    const { hostedEvents, posthogProject } = readRecord(input);
    return typeof hostedEvents === 'boolean' || posthogProject !== undefined;
}

export const DEPLOYMENT_HOSTED_TELEMETRY_SET_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/telemetry';
const telemetryAddress = {
    serverId: DeploymentIdentifierV1Schema,
    environmentId: DeploymentIdentifierV1Schema,
    expectedRevision: DeploymentRevisionV1Schema,
};

/** Host intent; placement and the owned bindings settle in the existing bindings CAS. */
export const DeploymentMachineTelemetrySetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...telemetryAddress,
    collector: z.optional(z.nullable(z.strictObject({ machineId: DeploymentIdentifierV1Schema }))),
    publicCollectorDomain: z.optional(z.strictObject({ environmentId: DeploymentIdentifierV1Schema,
        targetLinkId: DeploymentIdentifierV1Schema, domainId: DeploymentIdentifierV1Schema })),
    capabilities: z.optional(DeploymentTelemetryCapabilitiesV1Schema),
    rotate: z.optional(z.literal(true)),
    confirmDelete: z.optional(z.literal(true)),
}));
export const DeploymentEnvironmentTelemetrySetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...DeploymentMachineTelemetrySetInputV1Schema.shape,
    hostedEvents: z.optional(z.boolean()),
    posthogProject: z.optional(z.nullable(DeploymentPosthogProjectSelectionV1Schema)),
}).check(z.refine(input => (input.hostedEvents === undefined || input.posthogProject === undefined)
    && (input.hostedEvents === undefined && input.posthogProject === undefined || (input.collector === undefined
    && input.publicCollectorDomain === undefined && input.capabilities === undefined && input.rotate === undefined
    && input.confirmDelete === undefined)))));
export type DeploymentEnvironmentTelemetrySetInputV1 = z.infer<typeof DeploymentEnvironmentTelemetrySetInputV1Schema>;
/** An opaque Environment body is prepared by its requester and committed with the Environment revision. */
export const DeploymentHostedTelemetrySetStorageInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...telemetryAddress,
    hostedEvents: z.optional(z.boolean()),
    posthogProject: z.optional(z.union([DeploymentPosthogProjectSelectionV1Schema, z.null(), z.literal('sealed')])),
    sealedContent: z.optional(z.strictObject({
        body: z.string().check(z.minLength(1)),
        eventsPublicKeyHash: z.optional(DeploymentTelemetryTokenHashV1Schema),
    })),
}).check(z.refine(input => input.posthogProject === undefined
    ? input.hostedEvents !== undefined
    : input.hostedEvents === undefined && (input.posthogProject === 'sealed'
        ? !!input.sealedContent && input.sealedContent.eventsPublicKeyHash === undefined
        : input.sealedContent === undefined))));
export type DeploymentHostedTelemetrySetStorageInputV1 = z.infer<typeof DeploymentHostedTelemetrySetStorageInputV1Schema>;
const telemetrySetSuccess = {
    ok: z.literal(true), environmentId: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema,
    eventsPublicKey: z.optional(DeploymentEventsPublicKeyV1Schema),
};
export const DeploymentEnvironmentTelemetrySetSuccessV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
    z.strictObject({ ...telemetrySetSuccess, state: z.literal('redeploy_required') }),
    z.strictObject({ ...telemetrySetSuccess, state: z.literal('saved') }),
    z.strictObject({ ...telemetrySetSuccess, state: z.literal('wrangler_required'),
        destinations: DeploymentConfiguredTelemetryDestinationsV1Schema }),
]));
export type DeploymentEnvironmentTelemetrySetSuccessV1 = z.infer<typeof DeploymentEnvironmentTelemetrySetSuccessV1Schema>;
/** Typed refusals the host Action raises before any bindings write; presenters recover from each in place. */
export const DEPLOYMENT_TELEMETRY_SET_REFUSALS_V1 = ['telemetry_deletion_confirmation_required', 'collector_required',
    'telemetry_role_inactive', 'machine_unavailable', 'collector_public_domain_required', 'hosted_analytics_not_included',
    'hosted_analytics_not_configured', 'plan_config_unavailable'] as const;
export type DeploymentTelemetrySetRefusalV1 = (typeof DEPLOYMENT_TELEMETRY_SET_REFUSALS_V1)[number];
export function isDeploymentTelemetrySetRefusalV1(code: unknown): code is DeploymentTelemetrySetRefusalV1 {
    return typeof code === 'string' && (DEPLOYMENT_TELEMETRY_SET_REFUSALS_V1 as readonly string[]).includes(code);
}

/** The Environment has no collector. Home says so only to someone it already admitted to the read. */
export const DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1 = 'telemetry_not_set_up';
/** Home's HTTP refusal keeps its released scope code and names this answer in its details. */
export function isDeploymentTelemetryNotSetUpV1(errorCode: unknown, details: unknown): boolean {
    return errorCode === DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1 || errorCode === 'credential_scope_denied'
        && typeof details === 'object' && details !== null && 'reason' in details && details.reason === DEPLOYMENT_TELEMETRY_NOT_SET_UP_V1;
}

export const DeploymentTelemetryTokenHashV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[a-f0-9]{64}$/u)));
export const DeploymentTelemetryAssignmentsInputV1Schema = lazyZodSchema(() => z.strictObject({}));
export const DeploymentTelemetryAssignmentsV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    assignments: z.array(z.strictObject({
        environmentId: DeploymentIdentifierV1Schema,
        tokenHash: z.nullable(DeploymentTelemetryTokenHashV1Schema),
        capabilities: z.optional(DeploymentTelemetryCapabilitiesV1Schema),
        /** The Team owning the Environment's Project; the collector's native issue writer shares new issues with it (D34). */
        teamId: z.optional(DeploymentIdentifierV1Schema),
        eventsPublicKeyHash: z.optional(DeploymentTelemetryTokenHashV1Schema),
        eventsAllowedOrigins: z.optional(z.array(z.string())),
        /** Verified E2EE Domains. The collector opens these exact Artifact heads locally. */
        eventsOriginDomains: z.optional(z.array(DeploymentArtifactContentReferenceV1Schema)),
    })),
})));
export type DeploymentTelemetryAssignmentsV1 = z.infer<typeof DeploymentTelemetryAssignmentsV1Schema>;

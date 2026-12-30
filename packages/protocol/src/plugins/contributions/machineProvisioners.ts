import {
  MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1,
  MANAGED_DELETE_ACTION_ID_V1,
  MANAGED_INSPECT_ACTION_ID_V1,
  MANAGED_POWER_SET_ACTION_ID_V1,
  MANAGED_REBUILD_ACTION_ID_V1,
  MANAGED_RESIZE_ACTION_ID_V1,
  readManagedProvisionerCredentialRootRoleV1,
  type ManagedMachineActionIdV1,
} from '../../machines/managed/actionIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { HttpsOrLoopbackApplicationOriginV1Schema } from '../../auth/homeApplicationOriginV1.js';
import { isNormalizedPluginJsonSchema, isRecursivelyClosedPluginJsonSchemaV2 as isClosedSchema } from './jsonSchema.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { jsonSchemaContainsReference, zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import * as mini from '../../zodRuntimePolicy.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES } from '../../actions/externalActionLimits.js';
import { asProtocolZod, projectZodProtocolSchema } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema, PluginContributionLocalIdSchema, type PluginContributionIdentityV1 } from '../contributionIdentity.js';
import { PluginActionIconV2Schema, type PluginActionContributionV2 } from '../actions/v2.js';
import { expandDeclaredInputAlternatives, resolveDeclaredInputLeaves } from '../actions/inputSchemaTraversal.js';
import { InputPathSchema, InputPredicateSchema, evaluateInputPredicate, readInputPath, readInputPredicatePaths } from '../../inputs/inputPredicates.js';
import { writeInputPath } from '../../inputs/inputFieldRuntime.js';
import { compilePluginJsonSchema } from '../actions/jsonSchemaValidation.js';
import { PluginDeclaredExecutableRefSchema } from './agentAcpTransport.js';
import { PluginJsonSchemaV2Schema, PluginLocalizedStringV2Schema, type PluginJsonSchemaV2 } from './publicTypes.js';
import { PluginJsonValueV2Schema, type PluginJsonValueV2 } from './jsonSchema.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema } from '../../connect/connectedAccountPurposeBindings.js';
import { ManagedControllerV1Schema } from '../../machines/managed/managedMachineV1.js';
import { DevcontainerEffectReviewV1Schema } from '../../machines/managed/devcontainerV1.js';
import { ManagedGuestCliBuildInputV1Schema as managedGuestCliBuildInputSchema,
  ManagedMachinePresetPreparationBuildInputV1Schema as managedPresetPreparationBuildInputSchema,
  createManagedMachinePresetPreparationBuildInputV1Schema as createManagedPresetPreparationBuildInputSchema } from '../../machines/managed/managedMachinePresetPreparationBuildInputV1.js';
export type { ManagedGuestCliBuildInputV1, ManagedMachinePresetPreparationBuildInputV1 } from '../../machines/managed/managedMachinePresetPreparationBuildInputV1.js';
import { BillingCapabilitiesV1Schema, RetentionCapabilitiesV1Schema, ProviderPriceV1Schema,
  ManagedPrerequisiteV1Schema, ManagedLocalResourceFactsV1Schema, ProviderNativeOptionFactsV1Schema, MachineProvisionerNativeCauseV1Schema } from '../../machines/managed/providerFactsV1.js';
export type { MachineProvisionerNativeCauseV1 } from '../../machines/managed/providerFactsV1.js';
import { AcquireResultV1Schema, ManagedNativeOperationReferenceV1Schema, ManagedResourceV1Schema, ManagedRecoveryHintV1Schema, ManagedBootstrapCarrierV1Schema, ProviderObservationV1Schema, SharedSavedSecretRefV1Schema, type AcquireResultV1, type ManagedNativeOperationReferenceV1 } from '../../machines/managed/providerFactsV1.js';
import { MachineProvisionerSizeV1Schema as sizeSchema, MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1, type MachineProvisionerSizeDimensionV1, type MachineProvisionerSizeV1 } from '../../machines/managed/providerFactsV1.js';
export { MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1, type MachineProvisionerSizeDimensionV1, type MachineProvisionerSizeV1 } from '../../machines/managed/providerFactsV1.js';
import { createProtocolComposableSchema, ProtocolValidationError, defineProtocolObject, defineProtocolString, defineProtocolNumber, defineProtocolArray, defineProtocolLiteral, defineProtocolUnion, defineProtocolJsonValue, embedProtocolJsonSchema, normalizePluginJsonSchema, pluginJsonValuesEqual, type ProtocolComposableSchema, type ProtocolJsonValue, type ProtocolSchemaSafeParseResult } from '../actions/protocolComposableSchema.js';
import * as preparationSchemas from './machineProvisionerPreparationSchemas.js';
export * from './machineProvisionerPreparationSchemas.js';

export const MachineProvisionerInventoryDeletionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pending'), operation: StrictJsonValueSchema }),
  z.strictObject({ kind: z.literal('blocked'), code: z.literal('native_delete_blocked') }),
]));
export type MachineProvisionerInventoryDeleteResultV1 = Readonly<{ kind: 'gone' }>
  | Readonly<z.infer<typeof MachineProvisionerInventoryDeletionV1Schema>>;

export const MACHINE_PROVISIONER_EFFECT_ROLES_V1 = ['acquire', 'bootstrap', 'exec', 'putFile', 'stream', 'power', 'destroy', 'rebuild', 'resize', 'snapshot', 'nativeCredentialApply', 'renew', 'preparationBuild', 'preparationDestroy'] as const;
export type MachineProvisionerEffectRoleV1 = typeof MACHINE_PROVISIONER_EFFECT_ROLES_V1[number];
export type MachineProvisionerRoleV1 = 'check' | 'options' | 'inspect' | 'reconcile' | 'cleanup' | 'preparationInspect' | MachineProvisionerEffectRoleV1;

const strictPortableSchema = lazyZodSchema(() => PluginJsonSchemaV2Schema.check(z.superRefine((value, context) => {
  try {
    if (!isNormalizedPluginJsonSchema(value)) normalizePluginJsonSchema(value);
    if (!isClosedSchema(value)) context.addIssue({ code: 'custom', message: 'Managed native declarations require recursively closed object schemas.' });
  } catch { context.addIssue({ code: 'custom', message: 'Invalid portable managed native schema.' }); }
})));
const local = () => asProtocolZod(PluginContributionLocalIdSchema);
// Native declarations have passed strictPortableSchema; authored role documents
// come from their composable owner. Embedding either only removes the root dialect,
// it must not clone and re-admit the whole schema for each provisioner role.
function nestedProjection(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  if (schema.$schema === undefined) return schema;
  const { $schema: _dialect, ...projection } = schema;
  return projection;
}

/** Older writers may omit optional result facts, but cannot redefine a retained field. */
function machineProvisionerResultMatches(declared: PluginJsonSchemaV2, canonical: PluginJsonSchemaV2): boolean {
  if (declared === canonical) return true;
  const writer = nestedProjection(declared);
  const reader = nestedProjection(canonical);
  if (sameStrictJsonValue(writer, reader)) return true;
  function projectWriterShape(expected: PluginJsonSchemaV2, supplied: PluginJsonSchemaV2): PluginJsonSchemaV2 {
    let projected = expected;
    if (expected.properties) {
      projected = { ...projected, properties: Object.fromEntries(Object.entries(expected.properties)
        .filter(([name]) => expected.required?.includes(name) || Object.hasOwn(supplied.properties ?? {}, name))
        // Resource and native-operation `value` schemas belong to the descriptor,
        // not to host fact evolution; retain their exact declared contract.
        .map(([name, schema]) => [name, name !== 'value' && supplied.properties?.[name]
          ? projectWriterShape(schema, supplied.properties[name]) : schema])) };
    }
    if (Array.isArray(expected.items)) {
      const suppliedItems = supplied.items;
      if (Array.isArray(suppliedItems) && suppliedItems.length === expected.items.length) {
        projected = { ...projected, items: expected.items.map((item, index) => projectWriterShape(item, suppliedItems[index]!)) };
      }
    } else if (expected.items && supplied.items && !Array.isArray(supplied.items)) {
      projected = { ...projected, items: projectWriterShape(expected.items, supplied.items) };
    }
    if (typeof expected.additionalItems === 'object' && typeof supplied.additionalItems === 'object') {
      projected = { ...projected, additionalItems: projectWriterShape(expected.additionalItems, supplied.additionalItems) };
    }
    // Canonical role unions keep their discriminants and complete arm set.
    // This is optional-property evolution, not general JSON Schema subtyping.
    for (const keyword of ['oneOf', 'anyOf'] as const) {
      const expectedArms = expected[keyword];
      const suppliedArms = supplied[keyword];
      if (expectedArms && suppliedArms?.length === expectedArms.length) {
        projected = { ...projected, [keyword]: expectedArms.map((arm, index) => projectWriterShape(arm, suppliedArms[index]!)) };
      }
    }
    return projected;
  }
  return sameStrictJsonValue(writer, projectWriterShape(reader, writer));
}

// This is the public manifest/classic-schema consumer seam. Facts have their
// existing Mini owners; there is no second provider-facts validation tree.
const enrollmentRole = lazyDefinition(() => mini.enum(['server', 'personal', 'sandbox']));
const resizeDimensionCapability = lazyDefinition(() => mini.discriminatedUnion('kind', [
  mini.strictObject({ kind: mini.literal('supported'), requiresRestart: mini.boolean(), changes: mini.enum(['any', 'grow-only']) }),
  mini.strictObject({ kind: mini.literal('unsupported'), code: mini.string().check(mini.minLength(1)) }),
]));
export const MachineProvisionerResizeCapabilitiesV1Schema = lazyDefinition(() => mini.strictObject({
  cpuCores: resizeDimensionCapability, memoryBytes: resizeDimensionCapability, diskBytes: resizeDimensionCapability,
}));
export const MachineProvisionerSnapshotConsistencyV1Schema = lazyDefinition(() => mini.enum(['running', 'stopped', 'unknown']));
export const MachineProvisionerSnapshotFactsV1Schema = lazyDefinition(() => mini.strictObject({
  coverage: mini.strictObject({ rootDisk: mini.boolean(), attachedVolumes: mini.boolean() }),
  cost: mini.strictObject({ kind: mini.literal('billed'), source: mini.string().check(mini.minLength(1)), price: mini.optional(ProviderPriceV1Schema) }),
}));
export const MachineProvisionerContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: local(), title: PluginLocalizedStringV2Schema, icon: PluginActionIconV2Schema,
  resourceKind: z.string().check(z.trim(), z.minLength(1)),
  /** Rebuild replaces a child installation of the controller. */
  nestedChild: z.optional(z.literal(true)),
  enrollmentRole: z.optional(enrollmentRole),
  kindTitle: z.optional(PluginLocalizedStringV2Schema), description: z.optional(PluginLocalizedStringV2Schema),
  launchSchema: strictPortableSchema, resourceSchema: strictPortableSchema,
  schemaVersion: z.number().check(z.int(), z.positive()),
  platforms: z.array(z.enum(['darwin', 'linux', 'win32'])).check(z.minLength(1), z.refine(values => new Set(values).size === values.length)),
  /** All required endpoints allow browser access and bootstrap needs no native SSH transport. */
  browserReachable: z.optional(z.boolean()),
  /** The provider supports unattended native provisioning from a hosted controller. */
  hostedController: z.optional(z.boolean()),
  sessionPlacement: z.optional(z.strictObject({
    kind: z.enum(['controller-local', 'remote']),
    when: z.optional(InputPredicateSchema),
    supportsAgentNativeSandbox: z.optional(z.boolean()),
  })),
  /** Native source effects that the author reviews when saving a reusable preset. */
  effectReview: z.optional(z.strictObject({ requiredWhen: InputPredicateSchema })),
  /** Launch variants that resolve an existing guest without mutating it. */
  workspaceAttachment: z.optional(z.strictObject({
    when: InputPredicateSchema, optionsWhen: z.optional(InputPredicateSchema),
    /** Stable native resource fields for reusing an attachment in the same selected Account binding. */
    resourceIdentityPaths: z.optional(z.array(InputPathSchema).check(z.minLength(1), z.refine(paths => new Set(paths).size === paths.length))),
    /** Daemon native transport may use the selected Account's existing Remote Host binding. */
    bootstrapCredential: z.optional(z.strictObject({ kind: z.literal('remote-host-ssh'), remoteHostIdPath: InputPathSchema })),
  })),
  prerequisites: z.array(PluginDeclaredExecutableRefSchema),
  billing: BillingCapabilitiesV1Schema, retention: RetentionCapabilitiesV1Schema,
  actions: z.strictObject({ check: local(), options: z.optional(local()), acquire: local(), bootstrap: local(), inspect: local(), power: z.optional(local()), destroy: local(), rebuild: z.optional(local()), resize: z.optional(local()), snapshot: z.optional(local()), renew: z.optional(local()) }),
  resize: z.optional(MachineProvisionerResizeCapabilitiesV1Schema),
  snapshot: z.optional(MachineProvisionerSnapshotFactsV1Schema),
  // References the existing options Action editor, not a second duration
  // schema or an observed resource expiry. The unit belongs to that raw input.
  nativeDurationInput: z.optional(z.strictObject({ path: InputPathSchema, unit: z.enum(['milliseconds', 'seconds']) })),
  // Where the provider's own id for a created resource lives in its resource value (the id its console
  // shows), so a host can name it without guessing native field names. Display only, never an identity.
  resourceIdPath: z.optional(InputPathSchema),
  /** Stable provider-native identity for separate requester resources, within the selected controller and provider binding. */
  resourceIdentityPath: z.optional(InputPathSchema),
  // `stream` (optional): a long-lived non-PTY duplex byte channel running one argv in the guest
  // (the Session holder's `attach`). Lifetime = the invocation; the result is termination only,
  // and a channel that ends says nothing about the remote process (state unknown, reattach).
  bootstrapTransport: z.optional(z.strictObject({ kind: z.literal('native'), exec: local(), putFile: local(), stream: z.optional(local()) })),
  bootstrapCredential: z.optional(z.strictObject({ kind: z.enum(['ssh', 'native-token']) })),
  nativeCredentialDelivery: z.optional(z.strictObject({
    apply: local(), transports: z.tuple([z.literal('https_headers')]),
    preservesEndpoint: z.literal(true), perBindingMatching: z.literal(true),
  })),
  // Waive only a positively qualified native launch variant. Omission keeps
  // the Action's declared purpose required; this never grants HostAccess.
  credentialPurposeRequirements: z.optional(z.array(z.strictObject({ purpose: local(), optionalWhen: InputPredicateSchema }))),
  homeComputeOwnership: z.optional(z.literal(true)),
  reconciliation: z.optional(z.strictObject({ nativeOperationSchema: strictPortableSchema, action: local(), cleanup: z.optional(local()),
    continueAcquire: z.optional(z.literal(true)) })),
  preparation: z.optional(z.strictObject({
    inputSchema: strictPortableSchema, artifactSchema: strictPortableSchema, nativeOperationSchema: strictPortableSchema,
    artifactLaunchPath: InputPathSchema,
    /** Enable preparation by default and build in the background after a cold first Session. */
    defaultOnFirstUse: z.optional(z.literal('background')),
    /** The image downloads Home payloads instead of receiving an inline archive in the Build context. */
    cliPayloadDelivery: z.optional(z.literal('guest-download')),
    actions: z.strictObject({ build: local(), inspect: local(), destroy: local() }),
  })),
}).check(z.superRefine((descriptor, context) => {
  if (descriptor.effectReview && readInputPredicatePaths(descriptor.effectReview.requiredWhen)
    .some(path => !resolveDeclaredInputLeaves(descriptor.launchSchema, path)?.length)) {
    context.addIssue({ code: 'custom', path: ['effectReview', 'requiredWhen'], message: 'Effect review predicates require declared launch selector paths.' });
  }
  if (descriptor.workspaceAttachment && (!descriptor.bootstrapTransport?.stream
    || readInputPredicatePaths(descriptor.workspaceAttachment.when)
      .some(path => !resolveDeclaredInputLeaves(descriptor.launchSchema, path)?.length))) {
    context.addIssue({ code: 'custom', path: ['workspaceAttachment'],
      message: 'Workspace attachment requires native streaming and declared launch selectors.' });
  }
  if (descriptor.workspaceAttachment?.resourceIdentityPaths?.some(path =>
    !resolveDeclaredInputLeaves(descriptor.resourceSchema, path)?.every(leaf => leaf.type === 'string' || leaf.type === 'integer' || leaf.type === 'number'))) {
    context.addIssue({ code: 'custom', path: ['workspaceAttachment', 'resourceIdentityPaths'],
      message: 'Workspace attachment identity paths must name text or number fields of every resource arm.' });
  }
  const remoteHostIdPath = descriptor.workspaceAttachment?.bootstrapCredential?.remoteHostIdPath;
  if (remoteHostIdPath && !resolveDeclaredInputLeaves(descriptor.launchSchema, remoteHostIdPath)?.every(leaf => leaf.type === 'string')) {
    context.addIssue({ code: 'custom', path: ['workspaceAttachment', 'bootstrapCredential', 'remoteHostIdPath'],
      message: 'Remote Host credentials require a declared string selector in launch choices.' });
  }
  if (descriptor.sessionPlacement?.when && readInputPredicatePaths(descriptor.sessionPlacement.when)
    .some(path => !resolveDeclaredInputLeaves(descriptor.launchSchema, path)?.length)) {
    context.addIssue({ code: 'custom', path: ['sessionPlacement', 'when'], message: 'Session placement predicates require declared launch selector paths.' });
  }
  if (Boolean(descriptor.actions.snapshot) !== Boolean(descriptor.snapshot)) {
    context.addIssue({ code: 'custom', path: ['snapshot'], message: 'A snapshot Action requires its coverage and cost declaration.' });
  }
  const purposes = new Set<string>();
  descriptor.credentialPurposeRequirements?.forEach((requirement, index) => {
    const paths = readInputPredicatePaths(requirement.optionalWhen);
    if (purposes.has(requirement.purpose) || !paths.length || paths.some(path => !resolveDeclaredInputLeaves(descriptor.launchSchema, path)?.length)) {
      context.addIssue({ code: 'custom', path: ['credentialPurposeRequirements', index], message: 'Credential requirements need a unique purpose and declared launch selector paths.' });
    }
    purposes.add(requirement.purpose);
  });
  if (descriptor.resourceIdPath !== undefined && !resolveDeclaredInputLeaves(descriptor.resourceSchema, descriptor.resourceIdPath)
    ?.every(leaf => leaf.type === 'string' || leaf.type === 'integer' || leaf.type === 'number')) {
    context.addIssue({ code: 'custom', path: ['resourceIdPath'], message: 'A native resource id path must name a text or number field of every resource arm.' });
  }
  if (descriptor.resourceIdentityPath !== undefined && !resolveDeclaredInputLeaves(descriptor.resourceSchema, descriptor.resourceIdentityPath)
    ?.every(leaf => leaf.type === 'string' || leaf.type === 'integer' || leaf.type === 'number')) {
    context.addIssue({ code: 'custom', path: ['resourceIdentityPath'], message: 'A native resource identity path must name a text or number field of every resource arm.' });
  }
  if (descriptor.preparation && !resolveDeclaredInputLeaves(descriptor.preparation.artifactSchema, descriptor.preparation.artifactLaunchPath)?.length) {
    context.addIssue({ code: 'custom', path: ['preparation', 'artifactLaunchPath'], message: 'Prepared launch paths require declared artifact fields.' });
  }
  if (descriptor.bootstrapCredential?.kind === 'native-token' && !descriptor.bootstrapTransport) {
    context.addIssue({ code: 'custom', path: ['bootstrapTransport'], message: 'Native bootstrap tokens require native exec and file transport.' });
  }
  if (!descriptor.actions.power && descriptor.retention.supportedIntents.some(intent => ['start', 'stop', 'suspend', 'resume'].includes(intent))) {
    context.addIssue({ code: 'custom', path: ['actions', 'power'], message: 'Advertised native power capabilities require a power Action.' });
  }
  if (descriptor.retention.supportedIntents.includes('rebuild') && !descriptor.actions.rebuild) {
    context.addIssue({ code: 'custom', path: ['actions', 'rebuild'], message: 'Advertised rebuild requires a replacement-resource Action.' });
  }
  if (descriptor.resize && MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.some(dimension => descriptor.resize![dimension].kind === 'supported') && !descriptor.actions.resize) {
    context.addIssue({ code: 'custom', path: ['actions', 'resize'], message: 'Supported resize dimensions require a resize Action.' });
  }
})));
export type MachineProvisionerContributionV1 = z.infer<typeof MachineProvisionerContributionV1Schema>;

/** The declaration owns which launch variants need source effects admitted by their author. */
export function requiresMachineProvisionerEffectReviewV1(provisioner: Pick<MachineProvisionerContributionV1, 'effectReview'>, launchInput: unknown): boolean {
  return provisioner.effectReview !== undefined && evaluateInputPredicate(provisioner.effectReview.requiredWhen, launchInput);
}

export function isMachineProvisionerWorkspaceAttachmentV1(provisioner: Pick<MachineProvisionerContributionV1, 'workspaceAttachment'>,
  input: unknown, role: 'acquire' | 'options' = 'acquire'): boolean {
  const attachment = provisioner.workspaceAttachment;
  const predicate = role === 'options' ? attachment?.optionsWhen : attachment?.when;
  return predicate !== undefined && evaluateInputPredicate(predicate, input);
}

/** A required attachment target means the provider has no separate creation offer. */
export function isMachineProvisionerAttachmentOnlyV1(
  { workspaceAttachment, launchSchema }: Pick<MachineProvisionerContributionV1, 'workspaceAttachment' | 'launchSchema'>,
): boolean {
  const when = workspaceAttachment?.when;
  return when?.op === 'truthy' && Array.isArray(launchSchema.required) && launchSchema.required.includes(when.path);
}

/** Placement is declared by the provider, independently of billing and transport. */
export function readMachineProvisionerSessionPlacementV1(provisioner: MachineProvisionerContributionV1, launchInput: unknown): NonNullable<MachineProvisionerContributionV1['sessionPlacement']> | null {
  const placement = provisioner.sessionPlacement;
  return placement && (!placement.when || evaluateInputPredicate(placement.when, launchInput)) ? placement : null;
}

export function readMachineProvisionerAgentNativeSandboxSupportV1(provisioner: MachineProvisionerContributionV1, launchInput: unknown): boolean {
  return readMachineProvisionerSessionPlacementV1(provisioner, launchInput)?.supportsAgentNativeSandbox === true;
}

/** Missing declarations explicitly mean unsupported, including older cloud adapters. */
export function readMachineProvisionerResizeCapabilityV1(descriptor: Pick<MachineProvisionerContributionV1, 'resize'>, dimension: MachineProvisionerSizeDimensionV1) {
  const capability = descriptor.resize?.[dimension];
  return capability?.kind === 'supported' ? capability
    : { kind: 'unsupported' as const, dimension, code: capability?.code ?? 'resize_unsupported' };
}
/** Admission captures this result once; native execution consumes the captured requirement. */
export function readMachineProvisionerResizeRequirementsV1(descriptor: Pick<MachineProvisionerContributionV1, 'resize'>,
  size: MachineProvisionerSizeV1, currentSize?: MachineProvisionerSizeV1) {
  let requiresRestart = false;
  for (const dimension of MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1) {
    const requested = size[dimension];
    if (requested === undefined || requested === currentSize?.[dimension]) continue;
    const capability = readMachineProvisionerResizeCapabilityV1(descriptor, dimension);
    if (capability.kind === 'unsupported') return capability;
    if (capability.changes === 'grow-only' && currentSize?.[dimension] !== undefined && requested < currentSize[dimension]!) {
      return { kind: 'unsupported' as const, dimension, code: 'resize_shrink_unsupported' };
    }
    requiresRestart ||= capability.requiresRestart;
  }
  return { kind: 'supported' as const, requiresRestart };
}
/** Execution metadata only: no policy, intent or reviewed-configuration revalidation. */
export function managedMachineResizeRequiresRestartV1(descriptor: Pick<MachineProvisionerContributionV1, 'resize'>, size: MachineProvisionerSizeV1): boolean {
  return MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1.some(dimension => size[dimension] !== undefined
    && descriptor.resize?.[dimension].kind === 'supported' && descriptor.resize[dimension].requiresRestart);
}

/** Selectors a person can edit before supplying this conditionally required credential. */
export function readMachineProvisionerCredentialPurposeSelectorPathsV1(
  descriptor: Pick<MachineProvisionerContributionV1, 'credentialPurposeRequirements'>, purpose: string,
): readonly string[] {
  const requirement = descriptor.credentialPurposeRequirements?.find(entry => entry.purpose === purpose);
  return requirement ? readInputPredicatePaths(requirement.optionalWhen) : [];
}

/** One purpose requirement owner shared by acquisition, retained roles and configuration. */
export function isMachineProvisionerCredentialPurposeRequiredV1(
  descriptor: Pick<MachineProvisionerContributionV1, 'credentialPurposeRequirements'>, purpose: string, launch: unknown,
): boolean {
  const requirement = descriptor.credentialPurposeRequirements?.find(entry => entry.purpose === purpose);
  if (!requirement) return true;
  const paths = readInputPredicatePaths(requirement.optionalWhen);
  return !paths.length || paths.some(path => readInputPath(launch, path) === undefined)
    || !evaluateInputPredicate(requirement.optionalWhen, launch);
}

export function readMachineProvisionerActionRolesV1(descriptor: MachineProvisionerContributionV1): readonly Readonly<{ role: MachineProvisionerRoleV1; action: string }>[] {
  return Object.freeze([
    ...Object.entries(descriptor.actions).map(([role, action]) => Object.freeze({ role: role as MachineProvisionerRoleV1, action })),
    ...(descriptor.bootstrapTransport ? [
      { role: 'exec' as const, action: descriptor.bootstrapTransport.exec },
      { role: 'putFile' as const, action: descriptor.bootstrapTransport.putFile },
      ...(descriptor.bootstrapTransport.stream ? [{ role: 'stream' as const, action: descriptor.bootstrapTransport.stream }] : []),
    ] : []),
    ...(descriptor.reconciliation ? [{ role: 'reconcile' as const, action: descriptor.reconciliation.action }] : []),
    ...(descriptor.reconciliation?.cleanup ? [{ role: 'cleanup' as const, action: descriptor.reconciliation.cleanup }] : []),
    ...(descriptor.nativeCredentialDelivery ? [{ role: 'nativeCredentialApply' as const, action: descriptor.nativeCredentialDelivery.apply }] : []),
    ...(descriptor.preparation ? [
      { role: 'preparationBuild' as const, action: descriptor.preparation.actions.build },
      { role: 'preparationInspect' as const, action: descriptor.preparation.actions.inspect },
      { role: 'preparationDestroy' as const, action: descriptor.preparation.actions.destroy },
    ] : []),
  ]);
}

/** The reference graph and role admission use the same declaration address. */
export function readMachineProvisionerActionRolePathV1(descriptor: MachineProvisionerContributionV1, role: MachineProvisionerRoleV1): readonly string[] {
  if (role === 'preparationBuild') return ['preparation', 'actions', 'build'];
  if (role === 'preparationInspect') return ['preparation', 'actions', 'inspect'];
  if (role === 'preparationDestroy') return ['preparation', 'actions', 'destroy'];
  if (role === 'nativeCredentialApply') return ['nativeCredentialDelivery', 'apply'];
  if (role === 'reconcile' || role === 'cleanup') return ['reconciliation', role === 'cleanup' ? 'cleanup' : 'action'];
  return [descriptor.actions[role as keyof typeof descriptor.actions] ? 'actions' : 'bootstrapTransport', role];
}

export function validateMachineProvisionerContributionsV1(value: Readonly<{ machineProvisioners: readonly MachineProvisionerContributionV1[]; actions: readonly PluginActionContributionV2[] }>, context: z.core.$RefinementCtx): void {
  const seen = new Set<string>();
  value.machineProvisioners.forEach((descriptor, index) => {
    if (seen.has(descriptor.id)) context.addIssue({ code: 'custom', path: ['machineProvisioners', index, 'id'], message: 'Duplicate machine provisioner id.' });
    seen.add(descriptor.id);
    const optionsWhen = descriptor.workspaceAttachment?.optionsWhen;
    if (optionsWhen) {
      const optionsInput = value.actions.find(action => action.id === descriptor.actions.options)?.inputSchema;
      if (!optionsInput || readInputPredicatePaths(optionsWhen).some(path => !resolveDeclaredInputLeaves(optionsInput, path)?.length)) {
        context.addIssue({ code: 'custom', path: ['machineProvisioners', index, 'workspaceAttachment', 'optionsWhen'],
          message: 'Workspace attachment options require declared options selectors.' });
      }
    }
    for (const binding of readMachineProvisionerActionRolesV1(descriptor)) {
      const action = value.actions.find(candidate => candidate.id === binding.action);
      const path = ['machineProvisioners', index, ...readMachineProvisionerActionRolePathV1(descriptor, binding.role)];
      if (!action || action.execution.target !== 'daemon' && action.execution.target !== 'account') {
        context.addIssue({ code: 'custom', path, message: 'Machine provisioner roles require a declared same-plugin Account or daemon Action.' });
        continue;
      }
      if (!action.inputSchema || !action.resultSchema) {
        context.addIssue({ code: 'custom', path, message: 'Machine provisioner roles require explicit input and result schemas.' });
        continue;
      }
      const input = machineProvisionerRoleInputProjection(descriptor, binding.role);
      // Structural admission has already parsed these documents. Matching the
      // canonical role shape proves their semantics without cloning file JSON
      // to manufacture an admitted identity. Native children were validated by
      // strictPortableSchema; mismatches retain strict malformed-schema errors.
      if (input && action.inputSchema !== input
        && !sameStrictJsonValue(nestedProjection(action.inputSchema), nestedProjection(input))) {
        if (!isNormalizedPluginJsonSchema(action.inputSchema)) normalizePluginJsonSchema(action.inputSchema);
        context.addIssue({ code: 'custom', path, message: 'Provisioner role input must use its canonical contract and declared launch/resource schema.' });
      }
      const result = machineProvisionerRoleResultProjection(descriptor, binding.role);
      const resultMatches = machineProvisionerResultMatches(action.resultSchema, result)
        || binding.role === 'destroy' && machineProvisionerResultMatches(
          action.resultSchema, MachineProvisionerPowerResultV1Schema.jsonSchema);
      if (!resultMatches) {
        if (!isNormalizedPluginJsonSchema(action.resultSchema)) normalizePluginJsonSchema(action.resultSchema);
        context.addIssue({ code: 'custom', path, message: 'Provisioner role results must use their canonical declared contract.' });
      }
      if (!isClosedSchema(action.inputSchema)) context.addIssue({ code: 'custom', path, message: 'Provisioner role input schemas must be closed.' });
      if (['check', 'options', 'inspect', 'reconcile', 'cleanup', 'preparationInspect'].includes(binding.role) && action.dangerLevel !== 'safe') context.addIssue({ code: 'custom', path, message: 'Read-only provisioner roles must be safe.' });
    }
    if (descriptor.nativeDurationInput) {
      const binding = descriptor.nativeDurationInput;
      const options = value.actions.find(action => action.id === descriptor.actions.options);
      const fields = options?.inputHints?.fields.filter(field => field.path === binding.path) ?? [];
      const field = fields.length === 1 ? fields[0] : undefined;
      const inputSchema = options?.inputSchema;
      const leaves = inputSchema ? resolveDeclaredInputLeaves(inputSchema, binding.path) : null;
      const alternatives = inputSchema && leaves
        ? leaves.flatMap(leaf => expandDeclaredInputAlternatives(leaf, inputSchema))
        : [];
      const first = alternatives[0];
      const valid = field !== undefined && field.connectedAccountOptions !== true && field.inputType === undefined
        && (field.widget === 'number' || field.widget === 'integer')
        && first !== undefined && alternatives.every(leaf => (
          (leaf.type === 'integer' || field.widget === 'number' && leaf.type === 'number')
          && pluginJsonValuesEqual(first, leaf)
        ));
      if (!valid) context.addIssue({ code: 'custom', path: ['machineProvisioners', index, 'nativeDurationInput'],
        message: 'Native duration input requires one ordinary numeric options field with an identical declared schema in every input arm.' });
    }
  });
}

const text = () => mini.string().check(mini.trim(), mini.minLength(1));
const machineProvisionerCheckResult = lazyDefinition(() => mini.strictObject({
  available: mini.boolean(), code: mini.optional(text()),
  nativeCredentialDelivery: mini.optional(mini.strictObject({
    status: mini.enum(['supported', 'unsupported', 'unknown']), code: mini.optional(text()),
  })),
  nativeCause: mini.optional(MachineProvisionerNativeCauseV1Schema),
  status: mini.optional(PluginLocalizedStringV2Schema),
  prerequisites: mini.optional(mini.array(ManagedPrerequisiteV1Schema)),
  localResources: mini.optional(ManagedLocalResourceFactsV1Schema),
}));
export const MACHINE_PROVISIONER_DIMENSIONS_V1 = ['size', 'image', 'location', 'network', 'duration'] as const;
export type MachineProvisionerDimensionV1 = typeof MACHINE_PROVISIONER_DIMENSIONS_V1[number];
const optionSelector = lazyDefinition(() => mini.strictObject({
  dimension: mini.enum(MACHINE_PROVISIONER_DIMENSIONS_V1), optionIds: mini.array(text()),
}));
const optionPrice = lazyDefinition(() => mini.strictObject({
  ...ProviderPriceV1Schema.shape,
  /** Every selector must match; absent applicability means this owner's price always applies. */
  when: mini.optional(mini.array(optionSelector)),
}));
/** A withdrawn Daytona snapshot cannot launch again but still describes its existing Machine. */
export const MACHINE_PROVISIONER_WITHDRAWN_SNAPSHOT_V1 = 'daytona_snapshot_not_found';

const optionFacts = () => ({
  available: mini.optional(mini.boolean()), prices: mini.optional(mini.array(optionPrice)),
  /** Native refusal presentation, owned by the provider rather than inferred from another dimension. */
  unavailableReason: mini.optional(mini.strictObject({
    code: text(), status: PluginLocalizedStringV2Schema, fieldPath: mini.optional(InputPathSchema),
  })),
  guestPlatform: mini.optional(mini.enum(['linux', 'darwin', 'windows'])),
  enrollmentRole: mini.optional(enrollmentRole),
  billing: mini.optional(BillingCapabilitiesV1Schema),
  retention: mini.optional(RetentionCapabilitiesV1Schema), nativeFacts: mini.optional(ProviderNativeOptionFactsV1Schema),
});
const dimensionOption = lazyDefinition(() => mini.strictObject({
  id: text(), title: PluginLocalizedStringV2Schema,
  assignments: mini.array(mini.strictObject({ path: InputPathSchema, value: PluginJsonValueV2Schema })),
  ...optionFacts(),
}));
const machineProvisionerOptionsResult = lazyDefinition(() => mini.strictObject({
  code: mini.optional(mini.literal('provider_unavailable')),
  nativeCause: mini.optional(MachineProvisionerNativeCauseV1Schema),
  /** Missing base means an incomplete query, never a launch inferred from display facts. */
  base: mini.optional(mini.strictObject({ launch: PluginJsonValueV2Schema, ...optionFacts(),
    /** Complete prerequisites for this configuration; omitted values retain the discovery check. */
    prerequisites: mini.optional(mini.array(ManagedPrerequisiteV1Schema)),
    effectReview: mini.optional(DevcontainerEffectReviewV1Schema),
  })),
  dimensions: mini.strictObject({
    size: mini.array(dimensionOption), image: mini.array(dimensionOption), location: mini.array(dimensionOption),
    network: mini.array(dimensionOption), duration: mini.array(dimensionOption),
  }),
  /** Directed native adjacency only; no synthesized combination rows. */
  constraints: mini.optional(mini.array(mini.strictObject({ when: optionSelector, requires: optionSelector }))),
}).check(mini.superRefine((value, context) => {
  const ids = new Map(MACHINE_PROVISIONER_DIMENSIONS_V1.map(dimension => [dimension, new Set(value.dimensions[dimension].map(option => option.id))]));
  for (const dimension of MACHINE_PROVISIONER_DIMENSIONS_V1) {
    if (ids.get(dimension)!.size !== value.dimensions[dimension].length) context.addIssue({ code: 'custom',
      path: ['dimensions', dimension], message: 'Native option ids must be unique within their dimension.' });
  }
  const checkSelector = (selector: mini.infer<typeof optionSelector>, path: (string | number)[]) => {
    if (selector.optionIds.some(id => !ids.get(selector.dimension)!.has(id))) context.addIssue({ code: 'custom', path,
      message: 'Option applicability must reference returned native option ids.' });
  };
  value.constraints?.forEach((constraint, index) => {
    checkSelector(constraint.when, ['constraints', index, 'when']);
    checkSelector(constraint.requires, ['constraints', index, 'requires']);
  });
  const checkPrices = (prices: readonly mini.infer<typeof optionPrice>[] | undefined, path: (string | number)[]) =>
    prices?.forEach((price, index) => price.when?.forEach((selector, selectorIndex) => checkSelector(selector, [...path, index, 'when', selectorIndex])));
  checkPrices(value.base?.prices, ['base', 'prices']);
  for (const dimension of MACHINE_PROVISIONER_DIMENSIONS_V1) value.dimensions[dimension].forEach((option, index) =>
    checkPrices(option.prices, ['dimensions', dimension, index, 'prices']));
})));
export const MachineProvisionerCheckResultV1Schema = lazyZodSchema(() => z.lazy(() => machineProvisionerCheckResult));
export const MachineProvisionerOptionsResultV1Schema = lazyZodSchema(() => z.lazy(() => machineProvisionerOptionsResult));
export const MachineProvisionersListResultV1Schema = lazyZodSchema(() => z.strictObject({ controller: mini.optional(ManagedControllerV1Schema), provisioners: z.array(z.strictObject({
  contribution: asProtocolZod(PluginContributionIdentityV1Schema), occurrenceId: z.string().check(z.minLength(1)),
  acquireExecutionTarget: z.enum(['account', 'daemon']),
  descriptor: MachineProvisionerContributionV1Schema,
  credentialPurposes: z.optional(z.array(z.strictObject({
    purpose: QualifiedConnectedAccountPurposeV1Schema,
    options: z.array(z.strictObject({ value: ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, label: z.string().check(z.minLength(1)) })),
  }))),
})) }).check(z.superRefine((result, context) => {
  result.provisioners.forEach((entry, entryIndex) => {
    if (entry.credentialPurposes === undefined) return;
    const seen = new Set<string>();
    entry.credentialPurposes.forEach(({ purpose }, purposeIndex) => {
      const path = ['provisioners', entryIndex, 'credentialPurposes', purposeIndex, 'purpose'];
      if (purpose.consumer.pluginId !== entry.contribution.pluginId || purpose.consumer.localId !== entry.contribution.localId
        || seen.has(purpose.purpose)) context.addIssue({ code: 'custom', path, message: 'Each provisioner credential purpose is qualified and declared once.' });
      seen.add(purpose.purpose);
    });
  });
})));
export type MachineProvisionerCheckResultV1 = mini.infer<typeof MachineProvisionerCheckResultV1Schema>;
export type MachineProvisionerOptionsResultV1 = mini.infer<typeof MachineProvisionerOptionsResultV1Schema>;

/** Options can author the same unavailable finding as Check in PluginError details. */
export function readMachineProvisionerOptionsRefusalV1(code: string, details: unknown): ReturnType<typeof MachineProvisionerCheckResultProtocolV1Schema.parse> | undefined {
  const parsed = MachineProvisionerCheckResultProtocolV1Schema.safeParse(details);
  if (parsed.success && !parsed.data.available && parsed.data.code === code) return parsed.data;
  return undefined;
}
/** Selected configuration facts replace discovery prerequisites, including an explicit empty snapshot. */
export function readMachineProvisionerPrerequisitesV1(check: MachineProvisionerCheckResultV1 | undefined,
  options: MachineProvisionerOptionsResultV1 | null | undefined): mini.infer<typeof ManagedPrerequisiteV1Schema>[] {
  return options?.base?.prerequisites ?? check?.prerequisites ?? [];
}
export type MachineProvisionerDimensionOptionV1 = MachineProvisionerOptionsResultV1['dimensions']['size'][number];
export type MachineProvisionerConditionalPriceV1 = mini.infer<typeof optionPrice>;
export type MachineProvisionerOptionConstraintV1 = NonNullable<MachineProvisionerOptionsResultV1['constraints']>[number];
export type MachineProvisionerSelectionV1 = Readonly<Partial<Record<MachineProvisionerDimensionV1, string>>>;
type SelectionFacts = Readonly<{
  prices: readonly mini.infer<typeof ProviderPriceV1Schema>[];
  nativeFacts: mini.infer<typeof ProviderNativeOptionFactsV1Schema>;
  guestPlatform?: MachineProvisionerDimensionOptionV1['guestPlatform'];
  enrollmentRole?: MachineProvisionerDimensionOptionV1['enrollmentRole'];
  billing?: MachineProvisionerContributionV1['billing'];
  retention?: MachineProvisionerContributionV1['retention'];
  effectReview?: mini.infer<typeof DevcontainerEffectReviewV1Schema>;
  unavailableReason?: MachineProvisionerDimensionOptionV1['unavailableReason'];
}>;
export type MachineProvisionerSelectionProjectionV1 = SelectionFacts & (
  Readonly<{ kind: 'ready'; launch: PluginJsonValueV2 }>
  | Readonly<{ kind: 'incomplete' | 'unavailable' | 'invalid'; code: string }>
);

/** Recover only unambiguous native selections from an already authored launch. */
export function readMachineProvisionerSelectionForLaunchV1(options: MachineProvisionerOptionsResultV1,
  launch: unknown): MachineProvisionerSelectionV1 {
  const selection: Partial<Record<MachineProvisionerDimensionV1, string>> = {};
  const recover = (dimension: MachineProvisionerDimensionV1) => {
    let matching = options.dimensions[dimension].filter(option => option.assignments.every(assignment =>
      pluginJsonValuesEqual(readInputPath(launch, assignment.path), assignment.value)));
    if (matching.length > 1 && dimension === 'size' && selection.image !== undefined) {
      for (const { when, requires } of options.constraints ?? []) {
        if (when.dimension === 'image' && when.optionIds.includes(selection.image) && requires.dimension === dimension) {
          matching = matching.filter(option => requires.optionIds.includes(option.id));
        }
      }
    }
    if (matching.length > 1) matching = matching.filter(option => option.available !== false);
    if (matching.length === 1) selection[dimension] = matching[0]!.id;
  };
  // The recovered image can distinguish size rows with identical assignments.
  recover('image');
  for (const dimension of MACHINE_PROVISIONER_DIMENSIONS_V1) {
    if (dimension !== 'image') recover(dimension);
  }
  return selection;
}

/** One selection owner for UI, headless callers and external authors. Native acquire still revalidates current facts. */
export function projectMachineProvisionerSelectionV1(input: Readonly<{
  options: MachineProvisionerOptionsResultV1;
  selection: MachineProvisionerSelectionV1;
  launchSchema: PluginJsonSchemaV2;
}>): MachineProvisionerSelectionProjectionV1 {
  const { options, selection } = input;
  const prices: mini.infer<typeof ProviderPriceV1Schema>[] = [];
  const nativeFacts: mini.infer<typeof ProviderNativeOptionFactsV1Schema> = {};
  let billing = options.base?.billing;
  let selectedBilling: MachineProvisionerContributionV1['billing'] | undefined | null;
  let retention = options.base?.retention;
  let selectedRetention: MachineProvisionerContributionV1['retention'] | undefined;
  let guestPlatform: MachineProvisionerDimensionOptionV1['guestPlatform'] | null;
  let enrollmentRole: MachineProvisionerDimensionOptionV1['enrollmentRole'] | null;
  let invalid: string | undefined;
  let unavailable = options.code !== undefined || options.base?.available === false;
  let unavailableReason = options.base?.available === false ? options.base.unavailableReason : undefined;
  let incomplete = options.base === undefined;
  const selected: MachineProvisionerDimensionOptionV1[] = [];
  const facts = () => ({ prices, nativeFacts, ...(billing ? { billing } : {}), ...(retention ? { retention } : {}),
    ...(unavailableReason ? { unavailableReason } : {}),
    ...(guestPlatform ? { guestPlatform } : {}),
    ...(enrollmentRole ? { enrollmentRole } : {}),
    ...(options.base?.effectReview ? { effectReview: options.base.effectReview } : {}) });
  for (const dimension of Object.keys(selection)) {
    if (!MACHINE_PROVISIONER_DIMENSIONS_V1.some(candidate => candidate === dimension)) invalid = 'unknown_dimension';
  }
  for (const dimension of MACHINE_PROVISIONER_DIMENSIONS_V1) {
    const id = selection[dimension];
    const entries = options.dimensions[dimension];
    if (id === undefined) { if (entries.length) incomplete = true; continue; }
    const option = entries.find(entry => entry.id === id);
    if (!option) { invalid = 'unknown_option'; continue; }
    selected.push(option);
    if (option.available === false) { unavailable = true; unavailableReason ??= option.unavailableReason; }
    if (option.billing) {
      if (selectedBilling === undefined) { selectedBilling = option.billing; billing = option.billing; }
      else if (!pluginJsonValuesEqual(selectedBilling, option.billing)) {
        selectedBilling = null;
        billing = undefined;
        invalid = 'conflicting_billing';
      }
    }
    if (option.retention) {
      if (selectedRetention && !pluginJsonValuesEqual(selectedRetention, option.retention)) invalid = 'conflicting_retention';
      selectedRetention = option.retention;
      retention = option.retention;
    }
  }
  for (const owner of [options.base, ...selected]) {
    if (owner?.enrollmentRole !== undefined) {
      if (enrollmentRole === undefined) enrollmentRole = owner.enrollmentRole;
      else if (enrollmentRole !== owner.enrollmentRole) {
        enrollmentRole = null;
        invalid = 'conflicting_enrollment_role';
      }
    }
    if (owner?.guestPlatform !== undefined) {
      if (guestPlatform === undefined) guestPlatform = owner.guestPlatform;
      else if (guestPlatform !== owner.guestPlatform) {
        guestPlatform = null;
        invalid = 'conflicting_guest_platform';
      }
    }
    for (const price of owner?.prices ?? []) {
      if (price.when && !price.when.every(condition => selection[condition.dimension] !== undefined
        && condition.optionIds.includes(selection[condition.dimension]!))) continue;
      const { when: _when, ...fact } = price;
      prices.push(fact);
    }
    for (const key of Object.keys(owner?.nativeFacts ?? {}) as (keyof typeof nativeFacts)[]) {
      if (!Object.hasOwn(ProviderNativeOptionFactsV1Schema.shape, key)) continue;
      const incoming = owner!.nativeFacts![key];
      const existing = nativeFacts[key];
      if (incoming === undefined) continue;
      if (typeof incoming === 'string') {
        if (existing !== undefined && existing !== incoming) invalid = 'conflicting_native_facts';
        Object.assign(nativeFacts, { [key]: incoming });
      } else {
        const fields = incoming as Record<string, unknown>;
        const previous = existing as Record<string, unknown> | undefined;
        if (previous && Object.entries(fields).some(([field, value]) => previous[field] !== undefined
          && !pluginJsonValuesEqual(previous[field], value))) invalid = 'conflicting_native_facts';
        Object.assign(nativeFacts, { [key]: { ...previous, ...fields } });
      }
    }
  }
  for (const dimension of MACHINE_PROVISIONER_DIMENSIONS_V1) {
    const option = options.dimensions[dimension].find(entry => entry.id === selection[dimension]);
    if (option && nativeFacts[dimension] === undefined && dimension !== 'duration') Object.assign(nativeFacts, { [dimension]: { id: option.id, title: option.title } });
  }
  for (const constraint of options.constraints ?? []) {
    const when = selection[constraint.when.dimension];
    if (when === undefined || !constraint.when.optionIds.includes(when)) continue;
    const required = selection[constraint.requires.dimension];
    if (required === undefined) incomplete = true;
    else if (!constraint.requires.optionIds.includes(required)) unavailable = true;
  }
  let launch: PluginJsonValueV2 | undefined = options.base?.launch;
  const assignments = selected.flatMap(option => option.assignments);
  for (let index = 0; index < assignments.length; index++) {
    const assignment = assignments[index]!;
    if (!resolveDeclaredInputLeaves(input.launchSchema, assignment.path, 'conditional-field')) invalid = 'undeclared_selector';
    if (assignments.slice(0, index).some(previous => previous.path === assignment.path
      || previous.path.startsWith(`${assignment.path}.`) || assignment.path.startsWith(`${previous.path}.`))) invalid = 'conflicting_selectors';
    if (launch === undefined) continue;
    if (launch === null || typeof launch !== 'object' || Array.isArray(launch)) { invalid = 'invalid_launch'; continue; }
    launch = writeInputPath(launch, assignment.path, assignment.value) as PluginJsonValueV2;
  }
  if (options.base?.effectReview && !pluginJsonValuesEqual(launch, options.base.launch)) invalid = 'effect_review_mismatch';
  if (invalid) return { ...facts(), kind: 'invalid', code: invalid };
  if (unavailable) return { ...facts(), kind: 'unavailable', code: unavailableReason?.code ?? options.code ?? 'option_unavailable' };
  if (incomplete || launch === undefined) return { ...facts(), kind: 'incomplete', code: 'selection_incomplete' };
  try {
    const schema = normalizePluginJsonSchema(input.launchSchema);
    if (!isClosedSchema(schema) || !compilePluginJsonSchema(schema)(launch)) return { ...facts(), kind: 'invalid', code: 'invalid_launch' };
  } catch { return { ...facts(), kind: 'invalid', code: 'invalid_launch' }; }
  return { ...facts(), kind: 'ready', launch };
}
export type MachineProvisionersListResultV1 = z.infer<typeof MachineProvisionersListResultV1Schema>;

/** A declaration-neutral projection of the existing validator, not a second parser. */
function projectRoleSchema<TSchema extends z.core.$ZodType>(schema: TSchema) {
  return projectZodProtocolSchema(schema);
}
export const ManagedGuestCliBuildInputV1Schema = projectRoleSchema(lazyDefinition(() => managedGuestCliBuildInputSchema));
export const ManagedMachinePresetPreparationBuildInputV1Schema = projectRoleSchema(lazyDefinition(() => managedPresetPreparationBuildInputSchema));
/** Specialize provider-owned choices through the canonical native-build envelope. */
export function createManagedMachinePresetPreparationBuildInputV1Schema<I, O>(choices: ProtocolComposableSchema<I, O>) {
  return projectZodProtocolSchema(lazyDefinition(() => createManagedPresetPreparationBuildInputSchema(asProtocolZod(choices))));
}
const preparationReferenceProtocolSchema = lazyDefinition(() => projectRoleSchema(ManagedNativeOperationReferenceV1Schema));

function preparationContractFailure(path: readonly string[], message: string): Readonly<{ success: false; error: ProtocolValidationError }> {
  return { success: false, error: new ProtocolValidationError([{ code: 'custom', path, message }]) };
}

/** Contextual validation at the selected provisioner's plugin contract boundary. */
export function readMachineProvisionerPreparationReferenceV1(input: Readonly<{
  provisioner: PluginContributionIdentityV1;
  descriptor: Pick<MachineProvisionerContributionV1, 'id' | 'schemaVersion' | 'preparation'>;
  reference: unknown;
  kind: 'artifact' | 'nativeOperation';
}>): ProtocolSchemaSafeParseResult<ManagedNativeOperationReferenceV1> {
  const declaration = input.descriptor.preparation;
  if (!declaration || input.provisioner.localId !== input.descriptor.id) {
    return preparationContractFailure(['contributionRef'], 'Preparation requires the selected provisioner declaration.');
  }
  const reference = preparationReferenceProtocolSchema.safeParse(input.reference);
  if (!reference.success) return reference;
  if (reference.data.contributionRef.pluginId !== input.provisioner.pluginId
    || reference.data.contributionRef.localId !== input.provisioner.localId
    || reference.data.schemaVersion !== input.descriptor.schemaVersion) {
    return preparationContractFailure(['contributionRef'], 'Prepared references must belong to the selected provisioner and schema version.');
  }
  const nativeSchema = input.kind === 'artifact' ? declaration.artifactSchema : declaration.nativeOperationSchema;
  if (!compilePluginJsonSchema(nativeSchema)(reference.data.value)) {
    return preparationContractFailure(['value'], 'Prepared references must match their declared native schema.');
  }
  return reference;
}

/** A provider returns complete launch choices; the preset owner never merges or infers native fields. */
export function readMachineProvisionerPreparedLaunchV1(input: Readonly<{
  provisioner: PluginContributionIdentityV1;
  descriptor: Pick<MachineProvisionerContributionV1, 'id' | 'schemaVersion' | 'launchSchema' | 'preparation'>;
  artifact: unknown;
}>): ProtocolSchemaSafeParseResult<ProtocolJsonValue> {
  const artifact = readMachineProvisionerPreparationReferenceV1({ ...input, reference: input.artifact, kind: 'artifact' });
  if (!artifact.success) return artifact;
  const launch = readInputPath(artifact.data.value, input.descriptor.preparation!.artifactLaunchPath);
  if (launch === undefined || !compilePluginJsonSchema(input.descriptor.launchSchema)(launch)) {
    return preparationContractFailure(['value', input.descriptor.preparation!.artifactLaunchPath], 'Prepared artifacts must contain complete declared launch choices.');
  }
  // Traversal selects a child of the reference's already validated JSON value.
  return { success: true, data: launch as ProtocolJsonValue };
}
export const MachineProvisionerCheckInputV1Schema = defineProtocolObject({}, { policy: 'closed' });
export const MachineProvisionerNativeCauseProtocolV1Schema = projectRoleSchema(lazyDefinition(() => MachineProvisionerNativeCauseV1Schema));
export const MachineProvisionerCheckResultProtocolV1Schema = projectRoleSchema(MachineProvisionerCheckResultV1Schema);
export const MachineProvisionerOptionsResultProtocolV1Schema = projectRoleSchema(MachineProvisionerOptionsResultV1Schema);
export const MachineProvisionerAcquireResultV1Schema = projectRoleSchema(lazyDefinition(() => AcquireResultV1Schema));
export const MachineProvisionerBootstrapCarrierV1Schema = projectRoleSchema(lazyDefinition(() => ManagedBootstrapCarrierV1Schema));
export const MachineProvisionerObservationV1Schema = projectRoleSchema(lazyDefinition(() => ProviderObservationV1Schema));
export const MachineProvisionerSizeV1Schema = projectRoleSchema(lazyDefinition(() => sizeSchema));
export const MachineProvisionerSnapshotResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('unsupported'), code: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('confirmed'), snapshotId: defineProtocolString({ minLength: 1 }),
    coverage: projectRoleSchema(lazyDefinition(() => MachineProvisionerSnapshotFactsV1Schema.shape.coverage)),
    cost: projectRoleSchema(lazyDefinition(() => MachineProvisionerSnapshotFactsV1Schema.shape.cost)),
    consistency: projectRoleSchema(MachineProvisionerSnapshotConsistencyV1Schema) }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('unknown'), code: defineProtocolString({ minLength: 1 }),
    nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('refused'), code: defineProtocolString({ minLength: 1 }),
    nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('failed'), code: defineProtocolString({ minLength: 1 }),
    nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
]);
export type MachineProvisionerSnapshotResultV1 = ReturnType<typeof MachineProvisionerSnapshotResultV1Schema.parse>;
/** Native wall-clock expiry only; the managed retention owner supplies any selected idle deadline. */
export const MachineProvisionerRenewResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('unnecessary') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('renewed'), nativeExpiry: defineProtocolNumber({ minimum: 0 }),
    renewAt: defineProtocolNumber({ minimum: 0 }).optional() }, { policy: 'closed' }),
]);
export type MachineProvisionerRenewResultV1 = ReturnType<typeof MachineProvisionerRenewResultV1Schema.parse>;
export const MachineProvisionerPowerResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('confirmed') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('unknown'), code: defineProtocolString({ minLength: 1 }).optional(), nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('refused'), code: defineProtocolString({ minLength: 1 }), nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
]);
export const MachineProvisionerResizeResultV1Schema = defineProtocolUnion([
  MachineProvisionerPowerResultV1Schema,
  defineProtocolObject({ kind: defineProtocolLiteral('unsupported'), dimension: projectRoleSchema(lazyDefinition(() => mini.enum(MACHINE_PROVISIONER_SIZE_DIMENSIONS_V1))),
    code: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
]);
export type MachineProvisionerResizeResultV1 = ReturnType<typeof MachineProvisionerResizeResultV1Schema.parse>;
export const MachineProvisionerDestroyResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('confirmed') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('pending') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('unknown'), code: defineProtocolString({ minLength: 1 }).optional(), nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('refused'), code: defineProtocolString({ minLength: 1 }), nativeCause: MachineProvisionerNativeCauseProtocolV1Schema.optional() }, { policy: 'closed' }),
  projectRoleSchema(lazyDefinition(() => mini.strictObject({
    kind: mini.literal('accepted'),
    nativeOperationRef: ManagedNativeOperationReferenceV1Schema,
  }))),
]);
export const MachineProvisionerPutFileResultV1Schema = MachineProvisionerPowerResultV1Schema;
/** Complete desired policy descriptors. Secret headers stay invocation-private. */
export const MachineProvisionerNativeCredentialBindingV1Schema = lazyZodSchema(() => z.strictObject({
  bindingKey: z.string().check(z.minLength(1)), destination: z.string().check(z.minLength(1)),
  requests: z.array(z.strictObject({ path: z.string().check(z.minLength(1)),
    methods: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  })).check(z.minLength(1)),
  placeholder: z.strictObject({ header: z.string().check(z.minLength(1)), value: z.string().check(z.minLength(1)) }),
  attributionHeaders: z.optional(z.array(z.strictObject({
    name: z.string().check(z.minLength(1)), value: z.string(),
  }))),
}));
export type MachineProvisionerNativeCredentialBindingV1 = z.infer<typeof MachineProvisionerNativeCredentialBindingV1Schema>;
export const MachineProvisionerNativeCredentialApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  resource: ManagedResourceV1Schema,
  baseline: z.strictObject({ kind: z.literal('allow-all') }),
  bindings: z.array(MachineProvisionerNativeCredentialBindingV1Schema),
  /** Current and retiring admitted bindings prove ownership of redacted rules. */
  ownedBindings: z.optional(z.array(MachineProvisionerNativeCredentialBindingV1Schema)),
}));
export type MachineProvisionerNativeCredentialApplyInputV1<TResource = ProtocolJsonValue> =
  Omit<z.infer<typeof MachineProvisionerNativeCredentialApplyInputV1Schema>, 'resource'> & {
    resource: Omit<z.infer<typeof ManagedResourceV1Schema>, 'value'> & { value: TResource };
  };
export const MachineProvisionerNativeCredentialApplyInputProtocolV1Schema = projectRoleSchema(MachineProvisionerNativeCredentialApplyInputV1Schema);
export const MachineProvisionerNativeCredentialApplyResultV1Schema = MachineProvisionerPowerResultV1Schema;
export const MachineProvisionerRebuildResultV1Schema = projectRoleSchema(lazyDefinition(() => mini.discriminatedUnion('kind', [
  mini.strictObject({ kind: mini.literal('bound'), resource: ManagedResourceV1Schema }),
  mini.strictObject({ kind: mini.literal('unknown'), recovery: ManagedRecoveryHintV1Schema, nativeCause: mini.optional(MachineProvisionerNativeCauseV1Schema) }),
  mini.strictObject({ kind: mini.literal('refused'), code: text(), nativeCause: mini.optional(MachineProvisionerNativeCauseV1Schema) }),
])));
function nativeCredentialApplyInputProjection(resource: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  // The structural JSON definition belongs only to the generic resource.value.
  // Replacing that value also removes its now-unreferenced open definition.
  const { definitions: _genericDefinitions, $defs: _genericDefs, ...canonical } =
    MachineProvisionerNativeCredentialApplyInputProtocolV1Schema.jsonSchema;
  const envelope = canonical.properties!.resource!;
  return { ...canonical, properties: { ...canonical.properties,
    resource: { ...envelope, properties: { ...envelope.properties, value: nestedProjection(resource) } },
  } };
}
function defineNativeCredentialApplyInput<RI, RO>(resource: ProtocolComposableSchema<RI, RO>) {
  return createProtocolComposableSchema<MachineProvisionerNativeCredentialApplyInputV1<RI>, MachineProvisionerNativeCredentialApplyInputV1<RO>>(
    () => nativeCredentialApplyInputProjection(resource.jsonSchema), value => {
      const canonical = MachineProvisionerNativeCredentialApplyInputProtocolV1Schema.safeParse(value);
      if (!canonical.success) return canonical;
      const native = resource.safeParse(canonical.data.resource.value);
      return native.success ? { success: true, data: { ...canonical.data,
        resource: { ...canonical.data.resource, value: native.data },
      } } : { success: false, error: native.error };
    });
}
function acquireResultProjection(resource: PluginJsonSchemaV2, nativeOperation?: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const canonical = MachineProvisionerAcquireResultV1Schema.jsonSchema;
  return { ...canonical, oneOf: canonical.oneOf?.filter(variant => nativeOperation !== undefined || variant.properties?.kind?.const !== 'pending').map(variant => {
    const kind = variant.properties?.kind?.const;
    if (kind !== 'bound' && kind !== 'pending') return variant;
    const key = kind === 'bound' ? 'resource' : 'nativeOperationRef';
    const declared = kind === 'bound' ? resource : nativeOperation;
    const envelope = variant.properties?.[key];
    if (!envelope || !declared) return variant;
    return { ...variant, properties: { ...variant.properties, [key]: { ...envelope, properties: { ...envelope.properties, value: nestedProjection(declared) } } } };
  }) };
}
function preparationRoleProjection(descriptor: MachineProvisionerContributionV1, schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const declaration = descriptor.preparation!;
  function embed(native: PluginJsonSchemaV2, path: readonly (string | number)[]) {
    const projection = nestedProjection(native);
    return jsonSchemaContainsReference(projection) ? embedProtocolJsonSchema(projection, path) : projection;
  }
  function project(node: PluginJsonSchemaV2, path: readonly (string | number)[]): PluginJsonSchemaV2 {
    if (node.anyOf) return { ...node, anyOf: node.anyOf.map((arm, index) => project(arm, [...path, 'anyOf', index])) };
    if (!node.properties) return node;
    return { ...node, properties: Object.fromEntries(Object.entries(node.properties).map(([key, property]) => {
      const propertyPath = [...path, 'properties', key];
      if (key === 'input') return [key, embed(declaration.inputSchema, propertyPath)];
      if (key === 'launch') return [key, embed(descriptor.launchSchema, propertyPath)];
      const native = key === 'artifact' ? declaration.artifactSchema
        : key === 'nativeOperation' || key === 'nativeOperationRef' ? declaration.nativeOperationSchema : undefined;
      return [key, native ? { ...property, properties: { ...property.properties,
        value: embed(native, [...propertyPath, 'properties', 'value']) } } : property];
    })) };
  }
  return project(schema, []);
}
function machineProvisionerRoleResultProjection(descriptor: MachineProvisionerContributionV1, role: MachineProvisionerRoleV1): PluginJsonSchemaV2 {
  switch (role) {
    case 'preparationBuild': return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationBuildResultV1Schema.jsonSchema);
    case 'preparationInspect': return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationInspectResultV1Schema.jsonSchema);
    case 'preparationDestroy': return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationDestroyResultV1Schema.jsonSchema);
    case 'check': return MachineProvisionerCheckResultProtocolV1Schema.jsonSchema;
    case 'options': return MachineProvisionerOptionsResultProtocolV1Schema.jsonSchema;
    case 'acquire': case 'reconcile': return acquireResultProjection(descriptor.resourceSchema, descriptor.reconciliation?.nativeOperationSchema);
    case 'bootstrap': return MachineProvisionerBootstrapCarrierV1Schema.jsonSchema;
    case 'inspect': return MachineProvisionerObservationV1Schema.jsonSchema;
    case 'cleanup': return MachineProvisionerCleanupObservationV1Schema.jsonSchema;
    case 'exec': return MachineProvisionerNativeExecResultV1Schema.jsonSchema;
    case 'putFile': return MachineProvisionerPutFileResultV1Schema.jsonSchema;
    case 'stream': return MachineProvisionerNativeStreamResultV1Schema.jsonSchema;
    case 'nativeCredentialApply': return MachineProvisionerNativeCredentialApplyResultV1Schema.jsonSchema;
    case 'power': return MachineProvisionerPowerResultV1Schema.jsonSchema;
    case 'resize': return MachineProvisionerResizeResultV1Schema.jsonSchema;
    case 'snapshot': return MachineProvisionerSnapshotResultV1Schema.jsonSchema;
    case 'renew': return MachineProvisionerRenewResultV1Schema.jsonSchema;
    case 'destroy': return descriptor.reconciliation
      ? destroyResultProjection(descriptor.reconciliation.nativeOperationSchema)
      : MachineProvisionerPowerResultV1Schema.jsonSchema;
    case 'rebuild': return rebuildResultProjection(descriptor.resourceSchema);
  }
}
// The role envelopes around a descriptor's launch/resource schema do not depend
// on the descriptor: only the declared native schemas are substituted afterwards.
// Building them once keeps manifest validation from rebuilding and re-normalizing
// the same generic contracts for every role of every provisioner.
let genericRoles: Readonly<Record<'plain' | 'continueAcquire', ReturnType<typeof defineMachineProvisionerSchemas>>> | undefined;
function genericRoleSchemas(continueAcquire: boolean) {
  genericRoles ??= Object.freeze({
    plain: defineMachineProvisionerSchemas({ launch: MachineProvisionerCheckInputV1Schema, resource: MachineProvisionerCheckInputV1Schema }),
    continueAcquire: defineMachineProvisionerSchemas({ launch: MachineProvisionerCheckInputV1Schema, resource: MachineProvisionerCheckInputV1Schema, continueAcquire: true }),
  });
  return continueAcquire ? genericRoles.continueAcquire : genericRoles.plain;
}
let genericReconciliation: ReturnType<typeof defineMachineProvisionerReconciliationSchemas> | undefined;
function genericReconciliationRoleSchemas() {
  return genericReconciliation ??= defineMachineProvisionerReconciliationSchemas({ launch: MachineProvisionerCheckInputV1Schema,
    resource: MachineProvisionerCheckInputV1Schema, nativeOperation: MachineProvisionerCheckInputV1Schema });
}
function machineProvisionerRoleInputProjection(descriptor: MachineProvisionerContributionV1, role: MachineProvisionerRoleV1): PluginJsonSchemaV2 | undefined {
  if (role === 'preparationBuild') return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationBuildInputV1Schema.jsonSchema);
  if (role === 'preparationInspect') return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationInspectInputV1Schema.jsonSchema);
  if (role === 'preparationDestroy') return preparationRoleProjection(descriptor, preparationSchemas.MachineProvisionerPreparationDestroyInputV1Schema.jsonSchema);
  // Options deliberately owns its provider-declared query, not a universal wrapper.
  if (role === 'options') return undefined;
  if (role === 'nativeCredentialApply') return nativeCredentialApplyInputProjection(descriptor.resourceSchema);
  if (role === 'cleanup') {
    if (!descriptor.reconciliation) return undefined;
    const { cleanupInput } = genericReconciliationRoleSchemas();
    return { ...cleanupInput.jsonSchema,
      properties: { nativeOperation: nestedProjection(descriptor.reconciliation.nativeOperationSchema) } };
  }
  if (role === 'reconcile' || role === 'destroy' && descriptor.reconciliation) {
    if (!descriptor.reconciliation) return undefined;
    const schemas = genericReconciliationRoleSchemas();
    const projection = (role === 'reconcile' ? schemas.input : schemas.destroyInput).jsonSchema;
    return { ...projection, anyOf: projection.anyOf!.map(variant => {
      if (variant.properties?.nativeOperation) return { ...variant,
        properties: { nativeOperation: nestedProjection(descriptor.reconciliation!.nativeOperationSchema) } };
      if (variant.properties?.resource) return { ...variant, properties: { resource: nestedProjection(descriptor.resourceSchema) } };
      const correlation = variant.properties?.correlation;
      return correlation ? { ...variant, properties: { correlation: { ...correlation,
        properties: { ...correlation.properties, launch: nestedProjection(descriptor.launchSchema) } } } } : variant;
    }) };
  }
  const roles = genericRoleSchemas(descriptor.reconciliation?.continueAcquire === true);
  const schema = role === 'check' ? roles.checkInput : role === 'acquire' ? roles.acquireInput
    : role === 'bootstrap' ? roles.bootstrapInput : role === 'power' ? roles.powerInput : role === 'resize' ? roles.resizeInput : role === 'snapshot' ? roles.snapshotInput : role === 'renew' ? roles.renewInput : role === 'rebuild' ? roles.rebuildInput
      : role === 'exec' ? roles.execInput : role === 'putFile' ? roles.putFileInput : role === 'stream' ? roles.streamInput : roles.resourceInput;
  if (role === 'check') return schema.jsonSchema;
  const key = role === 'acquire' ? 'launch' : 'resource';
  const native = role === 'acquire' ? descriptor.launchSchema : descriptor.resourceSchema;
  return { ...schema.jsonSchema, properties: {
    ...schema.jsonSchema.properties, [key]: nestedProjection(native),
    ...(role === 'acquire' && descriptor.homeComputeOwnership ? { homeCompute: nestedProjection(homeComputeOwnershipInput.jsonSchema) } : {}),
    ...(role === 'acquire' && descriptor.reconciliation?.continueAcquire ? { resource: nestedProjection(descriptor.resourceSchema) } : {}),
  } };
}
function defineAcquireResult<TInput, TOutput, NInput, NOutput>(resource: ProtocolComposableSchema<TInput, TOutput>, nativeOperation?: ProtocolComposableSchema<NInput, NOutput>) {
  return createProtocolComposableSchema<AcquireResultV1, AcquireResultV1>(() => acquireResultProjection(resource.jsonSchema, nativeOperation?.jsonSchema), value => {
    const canonical = MachineProvisionerAcquireResultV1Schema.safeParse(value);
    if (!canonical.success || (canonical.data.kind !== 'bound' && canonical.data.kind !== 'pending')) return canonical;
    if (canonical.data.kind === 'pending') {
      if (!nativeOperation) return { success: false, error: new ProtocolValidationError([{ code: 'custom', path: ['nativeOperationRef'], message: 'Pending acquisition requires a declared native reconciliation contract.' }]) };
      const native = nativeOperation.safeParse(canonical.data.nativeOperationRef.value);
      return native.success ? MachineProvisionerAcquireResultV1Schema.safeParse({ ...canonical.data,
        nativeOperationRef: { ...canonical.data.nativeOperationRef, value: native.data },
      }) : { success: false, error: native.error };
    }
    const native = resource.safeParse(canonical.data.resource.value);
    return native.success ? MachineProvisionerAcquireResultV1Schema.safeParse({ ...canonical.data,
      resource: { ...canonical.data.resource, value: native.data },
    }) : { success: false, error: native.error };
  });
}
function destroyResultProjection(nativeOperation: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const canonical = MachineProvisionerDestroyResultV1Schema.jsonSchema;
  return { ...canonical, anyOf: canonical.anyOf?.map(variant => {
    if (variant.properties?.kind?.const !== 'accepted') return variant;
    const envelope = variant.properties.nativeOperationRef!;
    return { ...variant, properties: { ...variant.properties, nativeOperationRef: { ...envelope,
      properties: { ...envelope.properties, value: nestedProjection(nativeOperation) },
    } } };
  }) };
}
function defineDestroyResult<NI, NO>(nativeOperation: ProtocolComposableSchema<NI, NO>) {
  return createProtocolComposableSchema(() => destroyResultProjection(nativeOperation.jsonSchema), value => {
    const canonical = MachineProvisionerDestroyResultV1Schema.safeParse(value);
    if (!canonical.success || canonical.data.kind !== 'accepted') return canonical;
    const native = nativeOperation.safeParse(canonical.data.nativeOperationRef.value);
    return native.success ? MachineProvisionerDestroyResultV1Schema.safeParse({ ...canonical.data,
      nativeOperationRef: { ...canonical.data.nativeOperationRef, value: native.data },
    }) : { success: false, error: native.error };
  });
}
function rebuildResultProjection(resource: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const replacement = acquireResultProjection(resource).oneOf?.filter(variant => ['bound', 'unknown'].includes(String(variant.properties?.kind?.const))) ?? [];
  const refused = MachineProvisionerRebuildResultV1Schema.jsonSchema.oneOf?.find(variant => variant.properties?.kind?.const === 'refused');
  return { oneOf: [...replacement, ...(refused ? [refused] : [])] };
}
function defineRebuildResult<I, O>(resource: ProtocolComposableSchema<I, O>) {
  return createProtocolComposableSchema(() => rebuildResultProjection(resource.jsonSchema), value => {
    const result = MachineProvisionerRebuildResultV1Schema.safeParse(value);
    if (!result.success || result.data.kind !== 'bound') return result;
    const native = resource.safeParse(result.data.resource.value);
    return native.success ? MachineProvisionerRebuildResultV1Schema.safeParse({ ...result.data,
      resource: { ...result.data.resource, value: native.data },
    }) : { success: false, error: native.error };
  });
}
const acquisitionDurationFields = {
  finiteRun: defineProtocolLiteral(true).optional(),
  deadlineAt: defineProtocolNumber({ minimum: 0 }).optional(),
};

/** The same declared result is used by acquire and read-only pending reconciliation. */
export function defineMachineProvisionerReconciliationSchemas<LI, LO, RI, RO, NI, NO>(schemas: Readonly<{
  launch: ProtocolComposableSchema<LI, LO>; resource: ProtocolComposableSchema<RI, RO>; nativeOperation: ProtocolComposableSchema<NI, NO>;
}>) {
  const closed = { policy: 'closed' } as const;
  const pending = defineProtocolObject({ nativeOperation: schemas.nativeOperation }, closed);
  return Object.freeze({
    input: defineProtocolUnion([pending, defineProtocolObject({ correlation: defineProtocolObject({
      managedId: defineProtocolString({ minLength: 1 }), requestId: defineProtocolString({ minLength: 1 }), launch: schemas.launch,
      ...acquisitionDurationFields,
    }, closed) }, closed)]),
    destroyInput: defineProtocolUnion([defineProtocolObject({ resource: schemas.resource }, closed), pending]),
    destroyResult: defineDestroyResult(schemas.nativeOperation),
    cleanupInput: pending,
    cleanupResult: MachineProvisionerCleanupObservationV1Schema,
    result: defineAcquireResult(schemas.resource, schemas.nativeOperation),
  });
}
const closedRole = { policy: 'closed' } as const;
const roleString = defineProtocolString({ minLength: 1 });
const roleBoolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
/** A native file Action carries one fragment within the incumbent Action body
 * budget. The host reserves its actual JSON metadata before encoding bytes;
 * this is a per-call memory boundary, never a maximum installer/archive size. */
export const MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 = EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES;
// A byte format shares non-backtracking validation across Node and Bun.
const roleBase64 = defineProtocolString({ format: 'byte' });
const roleRef = lazyDefinition(() => PluginContributionIdentityV1Schema);
/** Read-only exact cleanup evidence; retryable is native idempotency evidence,
 * never independent admission to replay an effect. */
export const MachineProvisionerCleanupObservationV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('confirmed') }, closedRole),
  defineProtocolObject({ kind: defineProtocolLiteral('retryable') }, closedRole),
  defineProtocolObject({ kind: defineProtocolLiteral('unknown'), code: roleString.optional() }, closedRole),
]);
const nativeDiagnostic = defineProtocolObject({
  code: roleString,
  severity: defineProtocolUnion([defineProtocolLiteral('info'), defineProtocolLiteral('warning'), defineProtocolLiteral('error')]),
  message: defineProtocolString().optional(), details: defineProtocolJsonValue().optional(),
  remediation: defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('retry') }, closedRole),
    defineProtocolObject({ kind: defineProtocolLiteral('openSettings'), path: roleString }, closedRole),
    defineProtocolObject({ kind: defineProtocolLiteral('selectAccount'), service: roleRef }, closedRole),
    defineProtocolObject({ kind: defineProtocolLiteral('installDependency'), dependencyId: roleString }, closedRole),
    defineProtocolObject({ kind: defineProtocolLiteral('openUrl'), url: roleString }, closedRole),
  ]).optional(),
}, closedRole);
const nativeTermination = defineProtocolObject({
    observed: defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('exit'), exitCode: defineProtocolNumber({ integer: true }) }, closedRole),
      defineProtocolObject({ kind: defineProtocolLiteral('signal'), signal: roleString }, closedRole),
      defineProtocolObject({ kind: defineProtocolLiteral('failed'), diagnostic: nativeDiagnostic }, closedRole),
    ]),
    requestedBy: defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('none') }, closedRole),
      defineProtocolObject({ kind: defineProtocolLiteral('timeout') }, closedRole),
      defineProtocolObject({ kind: defineProtocolLiteral('abort') }, closedRole),
      defineProtocolObject({ kind: defineProtocolLiteral('dispose'), reason: defineProtocolUnion([
        defineProtocolLiteral('caller'), defineProtocolLiteral('generationRetired'),
        defineProtocolLiteral('hostShutdown'), defineProtocolLiteral('runtimeRecovery'),
      ]).optional() }, closedRole),
    ]),
  }, closedRole);
export const MachineProvisionerNativeExecResultV1Schema = defineProtocolUnion([defineProtocolObject({
  termination: nativeTermination,
  stdoutBase64: roleBase64, stderrBase64: roleBase64, stdoutTruncated: roleBoolean, stderrTruncated: roleBoolean,
}, closedRole), defineProtocolObject({ kind: defineProtocolLiteral('process-configured') }, closedRole)]);
/** Stream role result: how the channel's local carrier ended. Bytes travel only on the
 * live channel, and this termination never proves the remote process exited. */
export const MachineProvisionerNativeStreamResultV1Schema = defineProtocolObject({ termination: nativeTermination }, closedRole);
export type MachineProvisionerProcessConfigV1 = Readonly<{
  environment: Readonly<{ HOME: string; HAPPIER_HOME_DIR: string }>;
  /** The top-level argv is the supervised foreground alternative. Providers
   * with a finite native process model select this host-built alternative. */
  detachedDaemonStartArgv: readonly string[];
}>;
/** Controller-resolved application carrier, transient input to local realization. */
export const MachineProvisionerGuestHomeV1Schema = lazyZodSchema(() => z.strictObject({
  origin: HttpsOrLoopbackApplicationOriginV1Schema,
  addresses: z.array(z.union([z.ipv4(), z.ipv6()])),
  hostIdentity: z.optional(z.strictObject({ homeMachineHost: z.string().check(z.minLength(1)), controllerMachineHost: z.string().check(z.minLength(1)) })),
}));
export type MachineProvisionerGuestHomeV1 = Readonly<z.infer<typeof MachineProvisionerGuestHomeV1Schema>>;

const homeComputeOwnershipInput = defineProtocolObject({
  homeId: defineProtocolString({ minLength: 1 }), connectionId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });

export function defineMachineProvisionerSchemas<TLaunchInput, TLaunch, TResourceInput, TResource>(schemas: Readonly<{
  launch: ProtocolComposableSchema<TLaunchInput, TLaunch>; resource: ProtocolComposableSchema<TResourceInput, TResource>;
  continueAcquire?: true;
  homeComputeOwnership?: true;
}>) {
  const closed = { policy: 'closed' } as const;
  const guestHostPublicKey = defineProtocolString({ pattern: '^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\\r\\n]*)?$' }).optional();
  const guestHome = projectRoleSchema(MachineProvisionerGuestHomeV1Schema).optional();
  return Object.freeze({
    checkInput: MachineProvisionerCheckInputV1Schema,
    nativeCredentialApplyInput: defineNativeCredentialApplyInput(schemas.resource),
    acquireInput: defineProtocolObject({ launch: schemas.launch, managedId: defineProtocolString({ minLength: 1 }).optional(), ...acquisitionDurationFields,
      bootstrapPublicKey: defineProtocolString({ minLength: 1 }).optional(), guestHostPublicKey, guestHome,
      reviewedEffectDigest: defineProtocolString({ minLength: 1 }).optional(),
      ...(schemas.homeComputeOwnership ? { homeCompute: homeComputeOwnershipInput.optional() } : {}),
      ...(schemas.continueAcquire ? { resource: schemas.resource.optional() } : {}) }, closed),
    acquireResult: defineAcquireResult(schemas.resource),
    rebuildInput: defineProtocolObject({ resource: schemas.resource, reviewedEffectDigest: defineProtocolString({ minLength: 1 }), guestHome }, closed),
    rebuildResult: defineRebuildResult(schemas.resource),
    resizeInput: defineProtocolObject({ resource: schemas.resource, size: MachineProvisionerSizeV1Schema }, closed),
    snapshotInput: defineProtocolObject({ resource: schemas.resource, expectedMachineRevision: defineProtocolNumber({ integer: true, minimum: 0 }),
      label: defineProtocolString({ minLength: 1 }), reason: defineProtocolString({ minLength: 1 }) }, closed),
    bootstrapInput: defineProtocolObject({ resource: schemas.resource, credentialRef: projectRoleSchema(SharedSavedSecretRefV1Schema).optional(), bootstrapPublicKey: defineProtocolString({ minLength: 1 }).optional(), guestHostPublicKey }, closed),
    resourceInput: defineProtocolObject({ resource: schemas.resource }, closed),
    // `fromGuest`: the computer asks for itself, so a renewal that stops it even briefly would never start it again.
    // `allowWake: false`: nobody wants to work there now. One that sleeps, or is about to, stays asleep: `unnecessary`.
    renewInput: defineProtocolObject({ resource: schemas.resource, deadlineAt: defineProtocolNumber({ minimum: 0 }).optional(), fromGuest: defineProtocolLiteral(true).optional(),
      allowWake: defineProtocolLiteral(false).optional() }, closed),
    powerInput: defineProtocolObject({ resource: schemas.resource,
      deadlineAt: defineProtocolNumber({ minimum: 0 }).optional(), intent: defineProtocolUnion([
      defineProtocolLiteral('start'), defineProtocolLiteral('stop'), defineProtocolLiteral('suspend'),
      defineProtocolLiteral('resume'), defineProtocolLiteral('delete'), defineProtocolLiteral('rebuild'),
    ]) }, closed),
    execInput: defineProtocolObject({ resource: schemas.resource, argv: defineProtocolArray(defineProtocolString(), { minItems: 1 }),
      // Read-only guest diagnostics must not inherit installer wake/activation effects.
      allowWake: defineProtocolLiteral(false).optional(),
      inputBase64: roleBase64.optional(), timeoutMs: defineProtocolNumber({ integer: true, minimum: 0 }).nullable().optional(),
      processConfig: defineProtocolObject({
        environment: defineProtocolObject({ HOME: roleString, HAPPIER_HOME_DIR: roleString }, closed),
        detachedDaemonStartArgv: defineProtocolArray(defineProtocolString(), { minItems: 1 }),
      }, closed).optional() }, closed),
    putFileInput: defineProtocolObject({ resource: schemas.resource, guestPath: defineProtocolString({ minLength: 1 }),
      // A file placed for a running Session never powers a stopped target on (same rule as exec).
      allowWake: defineProtocolLiteral(false).optional(),
      bytesBase64: defineProtocolString({ format: 'byte', maxLength: MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 }),
      mode: defineProtocolNumber({ integer: true, minimum: 0 }).optional() }, closed),
    streamInput: defineProtocolObject({ resource: schemas.resource, argv: defineProtocolArray(defineProtocolString(), { minItems: 1 }) }, closed),
  });
}

const managedLifecycleCredentialRoles = new Map<string, readonly MachineProvisionerRoleV1[]>([
  [MANAGED_INSPECT_ACTION_ID_V1, ['inspect', 'reconcile', 'cleanup']],
  [MANAGED_DELETE_ACTION_ID_V1, ['reconcile', 'inspect', 'destroy', 'cleanup']],
  [MANAGED_POWER_SET_ACTION_ID_V1, ['inspect', 'reconcile', 'power', 'bootstrap', 'exec']],
  [MANAGED_RESIZE_ACTION_ID_V1, ['inspect', 'resize', 'power', 'bootstrap', 'exec']],
  [MANAGED_REBUILD_ACTION_ID_V1, ['inspect', 'reconcile', 'rebuild', 'bootstrap', 'exec', 'putFile']],
  [MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, ['reconcile', 'inspect', 'check', 'options', 'preparationInspect', 'acquire', 'bootstrap', 'exec', 'putFile']],
] satisfies ReadonlyArray<readonly [ManagedMachineActionIdV1, readonly MachineProvisionerRoleV1[]]>);
for (const roles of managedLifecycleCredentialRoles.values()) Object.freeze(roles);

const managedLocalGuestDiagnosticsRoles: readonly MachineProvisionerRoleV1[] = Object.freeze([
  ...managedLifecycleCredentialRoles.get(MANAGED_INSPECT_ACTION_ID_V1)!, 'exec',
] satisfies MachineProvisionerRoleV1[]);

/** Broker roles for a lifecycle root. Explicit native guest diagnostics use the local transport only. */
export function readManagedLifecycleProvisionerRolesV1(
  rootActionId: string,
  options?: Readonly<{ includeLocalGuestDiagnostics?: true }>,
): readonly MachineProvisionerRoleV1[] | undefined {
  return rootActionId === MANAGED_INSPECT_ACTION_ID_V1 && options?.includeLocalGuestDiagnostics
    ? managedLocalGuestDiagnosticsRoles
    : managedLifecycleCredentialRoles.get(rootActionId);
}

/** Match the declared Action and the roles its signed root may spend. */
export function isManagedProvisionerOperationActionForRootV1(
  rootActionId: string,
  action: Readonly<{ pluginId: string; localId: string }>,
  manifest: Pick<import('../manifest/v2.js').ParsedPluginManifestV2, 'id' | 'contributes'>,
): boolean {
  if (manifest.id !== action.pluginId) return false;
  const originationRole = readManagedProvisionerCredentialRootRoleV1(rootActionId);
  const lifecycleRoles = readManagedLifecycleProvisionerRolesV1(rootActionId);
  if (!originationRole && !lifecycleRoles) return false;
  return manifest.contributes.machineProvisioners?.some(descriptor =>
    readMachineProvisionerActionRolesV1(descriptor).some(binding =>
      binding.action === action.localId && (originationRole === 'all' || binding.role === originationRole
        || lifecycleRoles?.includes(binding.role)))) ?? false;
}

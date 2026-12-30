import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { containsPriceTextV1, ProviderAmountV1Schema } from '../../common/providerAmountV1.js';
import { deploymentTargetFitFieldsV1 } from '../../deployments/deployShapeV1.js';
import { DeploymentDataParentBranchRefV1Schema } from '../../deployments/deploymentDataParentBranchReferenceV1.js';
export { DeploymentDataParentBranchRefV1Schema, DeploymentDataParentBranchRefV1ProtocolSchema,
    type DeploymentDataParentBranchRefV1 } from '../../deployments/deploymentDataParentBranchReferenceV1.js';
import { WorkflowActionFieldBindingV1Schema } from '../../workflows/workflowActionFieldBindingV1.js';
import { InputPathSchema, InputPrimitiveSchema } from '../../inputs/inputPredicates.js';
import { asProtocolZod, projectZodProtocolSchema } from '../actions/internalProtocolZodAdapter.js';
import { embedProtocolJsonSchema, normalizePluginJsonSchema, pluginJsonValuesEqual } from '../actions/protocolComposableSchema.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginActionIconV2Schema } from '../actions/vocabulary.js';
import type { PluginActionContributionV2 } from '../actions/v2.js';
import { PluginJsonSchemaV2Schema, PluginLocalizedStringV2Schema, resolvePluginLocalizedStringV2Text, type PluginJsonSchemaV2, type PluginLocalizedStringV2 } from './publicTypes.js';
import { isRecursivelyClosedPluginJsonSchemaV2 } from './jsonSchema.js';
import { DEPLOYMENT_DATA_PROJECT_TEARDOWN_PREVIEW_CHILD_ROLE_V1 } from '../../deployments/deploymentActionIdsV1.js';
import type { PluginResourceContributionV2 } from './v2.js';
import { DeploymentTargetRoleInputProtocolSchemasV1,
    DeploymentRunBranchCreateInputV1ProtocolSchema, DeploymentRunBranchDeleteInputV1ProtocolSchema,
    DeploymentTargetDataRemovalResultV1ProtocolSchema,
    DeploymentTargetFindPreviewResultV1ProtocolSchema,
    DeploymentTargetRoleResultV1ProtocolSchema, DeploymentTargetLinkProviderContentV1ProtocolSchema, DeploymentTargetLogsResultV1ProtocolSchema, DeploymentTargetDomainResultV1ProtocolSchema, DeploymentTargetGeneratedDomainAddInputV1ProtocolSchema,
    DeploymentTargetVariablesReadResultV1ProtocolSchema, DeploymentTargetVariablesSyncResultV1ProtocolSchema,
    DeploymentTargetPreparationBaseV1ProtocolSchema } from './deploymentTargetRolesV1.js';
export * from './deploymentTargetRolesV1.js';

const local = () => asProtocolZod(PluginContributionLocalIdSchema);
const closedSchema = lazyZodSchema(() => PluginJsonSchemaV2Schema.check(z.superRefine((value, context) => {
    try {
        normalizePluginJsonSchema(value);
        if (!isRecursivelyClosedPluginJsonSchemaV2(value)) {
            context.addIssue({ code: 'custom', message: 'Deployment target schemas must be recursively closed.' });
        }
    } catch {
        context.addIssue({ code: 'custom', message: 'Invalid portable deployment target schema.' });
    }
})));

/** Contribution and normalized catalogs share the role grammar, with boundary-specific references. */
export function createDeploymentTargetRuntimeActionsV1Schema<TSchema extends z.ZodMiniType>(action: TSchema) {
    return z.strictObject({
        inspect: action, link: action, deploy: action, observe: action, create: z.optional(action),
        uploadDeploy: z.optional(action), cancel: z.optional(action), rollback: z.optional(action),
        promote: z.optional(action), teardown: z.optional(action), findPreview: z.optional(action),
        variables: z.optional(z.strictObject({ read: z.optional(action), sync: z.optional(action) })),
        domains: z.optional(z.strictObject({ read: z.optional(action), add: z.optional(action), verify: z.optional(action), remove: z.optional(action) })),
        previews: z.optional(z.strictObject({ read: z.optional(action), remove: z.optional(action) })),
        logs: z.optional(z.strictObject({ build: z.optional(action), runtime: z.optional(action) })),
    });
}

/** Name-only choices on the selected link's exact parent. */
export const DeploymentDataPreviewParentV1Schema = lazyZodSchema(() => z.strictObject({
    parentBranchRef: DeploymentDataParentBranchRefV1Schema,
    title: z.string().check(z.minLength(1)),
    databases: z.array(z.string().check(z.minLength(1))),
    roles: z.optional(z.array(z.string().check(z.minLength(1)))),
}));
export const DeploymentDataPreviewParentV1ProtocolSchema = projectZodProtocolSchema(DeploymentDataPreviewParentV1Schema);

/** Optional managed-data capabilities share one grammar across declaration and normalized refs. */
export function createDeploymentTargetDataV1Schema<TAction extends z.ZodMiniType, TResource extends z.ZodMiniType>(action: TAction, resource: TResource) {
    return z.strictObject({
        /** Engine association only; selected-target resolution and invocation custody remain host-owned. */
        database: z.optional(z.strictObject({ engineId: z.string().check(z.minLength(1)) })),
        projects: z.optional(z.strictObject({ list: z.optional(resource), listAction: z.optional(action),
            provisionOptions: z.optional(resource), provisionOptionsAction: z.optional(action),
            provision: z.optional(action), link: z.optional(action), delete: z.optional(action), observe: z.optional(action),
            teardownPreview: z.optional(action) })),
        branches: z.optional(z.strictObject({ list: z.optional(resource), listAction: z.optional(action),
            create: z.optional(action), delete: z.optional(action),
            /** The list Action supports the exact linked parent and its name-only choices. */
            previewChoices: z.optional(z.literal(true)),
            /** The list Action can match a provider-owned branch for an exact pull request. */
            providerNativePreview: z.optional(z.literal(true)),
            /** Plugin-owned preview operands, evaluated against the occurrence's neutral preview input. */
            previewInput: z.optional(z.record(z.string().check(z.minLength(1)), WorkflowActionFieldBindingV1Schema)) })),
        connectionSecret: z.optional(z.strictObject({ save: z.optional(action), reference: z.optional(action),
            /** The preview Create Action saves and returns the verified connection pair. */
            previewSaveDuringBranchCreate: z.optional(z.literal(true)),
            /** Provider operands for saving the preview branch's pooled and direct connections. */
            previewInput: z.optional(z.record(z.string().check(z.minLength(1)), WorkflowActionFieldBindingV1Schema)) })),
    });
}

const statesNoPrice = (value: PluginLocalizedStringV2) => !containsPriceTextV1(resolvePluginLocalizedStringV2Text(value));

/** The one plan shape. `title` is the platform's own plan name; every other text is the plugin's words. */
function createDeploymentTargetPlanSchema<TText extends z.ZodMiniType<PluginLocalizedStringV2>>(textSchema: TText) {
    const text = z.clone(textSchema).check(z.refine(statesNoPrice, 'Declare a price as `price`.'));
    const label = z.clone(text).check(z.refine(value => resolvePluginLocalizedStringV2Text(value).trim().toLowerCase() !== 'price',
        'Declare the price as `price`.'));
    return z.strictObject({
        id: local(), title: z.string().check(z.refine(statesNoPrice, 'Declare a price as `price`.')),
        price: z.optional(ProviderAmountV1Schema),
        // A fact states a price only as a ProviderAmountV1 `price`, which the shared cost presenter prints.
        facts: z.array(z.union([
            z.strictObject({ label, value: text }),
            z.strictObject({ label, price: ProviderAmountV1Schema }),
        ])),
        included: z.optional(z.array(text)),
        source: z.strictObject({ url: z.url(), checkedAt: z.iso.date() }),
    });
}

/** Dated display facts, not executable billing rules or live price quotes. The price is data the shared cost presenter prints. */
export const DeploymentTargetPlanV1Schema = lazyZodSchema(() => createDeploymentTargetPlanSchema(z.string()));
export type DeploymentTargetPlanV1 = z.infer<typeof DeploymentTargetPlanV1Schema>;
/** A plugin's plans as declared: their texts may name a translation. */
const DeploymentTargetDeclaredPlanV1Schema = lazyZodSchema(() => createDeploymentTargetPlanSchema(PluginLocalizedStringV2Schema));

/** Declared plans in one reader's words; without a reader's own resolver, in the author's. */
export function resolveDeploymentTargetPlansTextV1(plans: readonly z.infer<typeof DeploymentTargetDeclaredPlanV1Schema>[],
    text: (value: PluginLocalizedStringV2) => string = value => resolvePluginLocalizedStringV2Text(value)): DeploymentTargetPlanV1[] {
    return plans.map(({ included, ...plan }) => ({ ...plan,
        facts: plan.facts.map(fact => 'price' in fact ? { ...fact, label: text(fact.label) } : { label: text(fact.label), value: text(fact.value) }),
        ...(included ? { included: included.map(text) } : {}) }));
}

const descriptorFields = () => ({
    ...deploymentTargetFitFieldsV1(),
    id: local(), title: PluginLocalizedStringV2Schema, description: z.optional(PluginLocalizedStringV2Schema),
    icon: PluginActionIconV2Schema, targetKind: local(),
    plans: z.optional(z.array(DeploymentTargetDeclaredPlanV1Schema)),
    targetSchema: closedSchema, linkSchema: closedSchema, nativeSelectorSchema: DeploymentTargetNativeSelectorSchemaV1,
});

/** Provider-declared cadence for demanded, unsettled receipts; the receipt observer owns scheduling. */
export const DeploymentTargetStatusIntervalMsV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)));

function isObjectSelector(schema: PluginJsonSchemaV2): boolean {
    if (schema.type === 'object') return true;
    const options = schema.anyOf ?? schema.oneOf;
    return options !== undefined && options.length > 0 && options.every(isObjectSelector);
}

/** The target owns each closed selector shape. The host owns the enclosing role operands. */
export const DeploymentTargetNativeSelectorSchemaV1 = lazyZodSchema(() => closedSchema.check(z.refine(isObjectSelector,
    { message: 'Native deployment target selectors must describe closed objects.' })));

export const DeploymentTargetGitSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('guarantee', [
    z.strictObject({ guarantee: z.literal('exactCommit'), requiresPublishedCheckout: z.optional(z.literal(true)), create: z.optional(z.literal('branchHead')) }),
    z.strictObject({ guarantee: z.literal('branchHead'), create: z.optional(z.literal('branchHead')) }),
]));

type DeploymentTargetGitCreateInputV1 = Readonly<{ resourceName?: string; repository?: string; productionBranch?: string;
    sourceMethod?: 'upload' | 'gitIntegration'; existingResource?: true }>;

export function readDeploymentTargetGitCreateReviewV1(source: z.infer<typeof DeploymentTargetGitSourceV1Schema> | undefined,
    input: DeploymentTargetGitCreateInputV1) {
    const { resourceName, repository, productionBranch, sourceMethod } = input;
    if (source?.create !== 'branchHead' || sourceMethod === 'upload' || !resourceName || !repository || !productionBranch) return;
    return { resourceName, repository, productionBranch, pushesDeployProduction: sourceMethod === 'gitIntegration' };
}

export function describeDeploymentTargetGitCreateV1(source: z.infer<typeof DeploymentTargetGitSourceV1Schema> | undefined,
    platform: string, input: DeploymentTargetGitCreateInputV1): string | undefined {
    const review = readDeploymentTargetGitCreateReviewV1(source, input);
    if (!review) return;
    const consequence = review.pushesDeployProduction
        ? 'Pushes to the production branch deploy Production.'
        : `${platform} builds the latest commit on that branch and redeploys when it changes.`;
    return input.existingResource
        ? `Add a build trigger to the existing ${review.resourceName} from ${review.repository} on branch ${review.productionBranch}. ${consequence}`
        : `Create service ${review.resourceName} from ${review.repository} on branch ${review.productionBranch}. ${consequence}`;
}

const DeploymentTargetCreateNameRuleV1Schema = lazyZodSchema(() => z.strictObject({
    pattern: z.optional(z.string()),
    maxLength: z.optional(z.number().check(z.int(), z.positive())),
    description: PluginLocalizedStringV2Schema,
}));

export function deploymentTargetRoleWithNativeSelectorV1(base: PluginJsonSchemaV2, selection: PluginJsonSchemaV2,
    createNameRule?: z.infer<typeof DeploymentTargetCreateNameRuleV1Schema>): PluginJsonSchemaV2 {
    const { $schema: _dialect, ...operand } = normalizePluginJsonSchema(selection);
    // The overlay shares the base's closed operand set. Only the name adds a constraint.
    const nameProperties = createNameRule && Object.fromEntries(
        Object.keys(base.properties ?? {}).map(key => [key, key === 'resourceName' ? { type: 'string', ...createNameRule,
            description: resolvePluginLocalizedStringV2Text(createNameRule.description) } : {}] as const));
    return { ...base, properties: { ...base.properties, providerEnvironment: {
        type: 'object', properties: { kind: { const: 'native', type: 'string' },
            selection: embedProtocolJsonSchema(operand, ['properties', 'providerEnvironment', 'properties', 'selection']) },
        required: ['kind', 'selection'], additionalProperties: false,
    } }, ...(nameProperties ? { allOf: [...(base.allOf ?? []), { anyOf: [
        { properties: nameProperties, additionalProperties: false },
        // The base schema admits only true here. Existing provider identities keep their original names.
        { required: ['existingResource'] },
    ] }] } : {}) };
}

/** The resource selected by Inspect, or named for Create in the same editor slot. */
export const DeploymentTargetCreateResourceFieldV1Schema = lazyZodSchema(() => z.strictObject({
    existingPath: z.string().check(z.minLength(1)),
    namePath: z.string().check(z.minLength(1)),
    label: PluginLocalizedStringV2Schema,
    nameRule: z.optional(DeploymentTargetCreateNameRuleV1Schema),
    /** A selectable parent that the reviewed Create can make together with the resource. */
    parent: z.optional(z.strictObject({
        existingPath: InputPathSchema,
        namePath: InputPathSchema,
        label: PluginLocalizedStringV2Schema,
        /** The existing select reads the enclosing scope while drafting a new parent. */
        scopeLabel: PluginLocalizedStringV2Schema,
        defaults: z.record(InputPathSchema, InputPrimitiveSchema),
    })),
}).check(z.refine(field => !field.nameRule || field.namePath === 'resourceName',
    { message: 'A new-resource name rule applies to the canonical resourceName operand.', path: ['namePath'] })));

/** Runtime and data are closed alternatives; association unlink stays with the host. */
export const DeploymentTargetContributionV1Schema = lazyZodSchema(() => z.discriminatedUnion('role', [
    z.strictObject({ ...descriptorFields(), role: z.literal('runtime'), statusIntervalMs: z.optional(DeploymentTargetStatusIntervalMsV1Schema),
        generatedDomains: z.optional(z.literal(true)), logFollow: z.optional(z.literal(false)), gitSource: z.optional(DeploymentTargetGitSourceV1Schema),
        createResourceField: z.optional(DeploymentTargetCreateResourceFieldV1Schema),
        createNativeSelectorSchema: z.optional(DeploymentTargetNativeSelectorSchemaV1),
        actions: createDeploymentTargetRuntimeActionsV1Schema(local()) }),
    z.strictObject({ ...descriptorFields(), role: z.literal('data'), dataV1: z.optional(createDeploymentTargetDataV1Schema(local(), local())) }),
]));
export type DeploymentTargetContributionV1 = z.infer<typeof DeploymentTargetContributionV1Schema>;

export type DeploymentTargetActionRoleV1 = Readonly<{
    role: string;
    action: string;
    path: readonly string[];
    readOnly: boolean;
}>;

export type DeploymentTargetReferenceRoleV1 = Readonly<{
    role: string;
    reference: string;
    targetFamily: 'actions' | 'resources';
    path: readonly string[];
    readOnly: boolean;
}>;

/** Role grammar decides read-only classification for declaration and host admission. */
export function isDeploymentTargetRoleReadOnlyV1(role: string): boolean {
    const [group, operation] = role.split('.');
    return operation === undefined ? group === 'inspect' || group === 'observe' || group === 'findPreview'
        : operation === 'list' || operation === 'provisionOptions' || operation === 'link' || operation === 'observe'
            || operation === 'read' || operation === 'verify' || role === 'connectionSecret.reference' || group === 'logs'
            || role === DEPLOYMENT_DATA_PROJECT_TEARDOWN_PREVIEW_CHILD_ROLE_V1;
}

type RuntimeTargetActions = Extract<DeploymentTargetContributionV1, { role: 'runtime' }>['actions'];

/** Older manifests can declare nested previews. Runtime hosts only admit findPreview. */
function projectRuntimeTargetActions(actions: RuntimeTargetActions): RuntimeTargetActions {
    if (actions.previews === undefined) return actions;
    const { previews: _legacy, ...supportedActions } = actions;
    return supportedActions;
}

export function projectDeploymentTargetContributionV1(descriptor: DeploymentTargetContributionV1): DeploymentTargetContributionV1 {
    if (descriptor.role !== 'runtime') return descriptor;
    const actions = projectRuntimeTargetActions(descriptor.actions);
    return actions === descriptor.actions ? descriptor : { ...descriptor, actions };
}

/** One traversal supplies kind-aware reference admission and normalized catalog projection. */
export function readDeploymentTargetReferenceRolesV1(descriptor: DeploymentTargetContributionV1): readonly DeploymentTargetReferenceRoleV1[] {
    if (descriptor.role === 'data') return Object.entries(descriptor.dataV1 ?? {}).flatMap(([group, value]) => {
        if (!value || group === 'database') return [];
        return Object.entries(value).flatMap(([leaf, reference]) => {
            if (typeof reference !== 'string') return [];
            // A Resource's backing Action spends the same role through the ordinary executor.
            const operation = leaf.endsWith('Action') ? leaf.slice(0, -6) : leaf;
            return [{
            role: `${group}.${operation}`, reference,
            targetFamily: leaf === 'list' || leaf === 'provisionOptions' ? 'resources' as const : 'actions' as const,
            path: ['dataV1', group, leaf], readOnly: isDeploymentTargetRoleReadOnlyV1(`${group}.${operation}`),
        }]; });
    });
    return Object.entries(projectRuntimeTargetActions(descriptor.actions)).flatMap(([group, value]) => {
        if (value === undefined) return [];
        if (typeof value === 'string') return [{ role: group, reference: value, targetFamily: 'actions' as const, path: ['actions', group],
            readOnly: isDeploymentTargetRoleReadOnlyV1(group) }];
        return Object.entries(value).flatMap(([role, action]) => action === undefined ? [] : [{
            role: `${group}.${role}`, reference: action, targetFamily: 'actions' as const, path: ['actions', group, role],
            readOnly: isDeploymentTargetRoleReadOnlyV1(`${group}.${role}`),
        }]);
    });
}

/** Existing Action-only consumers delegate to the same kind-aware role owner. */
export function readDeploymentTargetActionRolesV1(descriptor: DeploymentTargetContributionV1): readonly DeploymentTargetActionRoleV1[] {
    return readDeploymentTargetReferenceRolesV1(descriptor).flatMap(binding => binding.targetFamily === 'actions'
        ? [{ role: binding.role, action: binding.reference, path: binding.path, readOnly: binding.readOnly }] : []);
}

type DeploymentTargetContributions = Readonly<{
    deploymentTargets: readonly DeploymentTargetContributionV1[];
    actions: readonly PluginActionContributionV2[];
    resources: readonly PluginResourceContributionV2[];
}>;
type DeploymentRoleIssue = { code: 'custom'; path: (string | number)[]; message: string };

/** Declaration admission grants no invocation authority; installation and role custody remain host-owned. */
const MAX_CACHED_SELECTORS_PER_ROLE_SCHEMA = 64;
const normalizedRoleWithSelectorCache = new WeakMap<
    PluginJsonSchemaV2,
    Map<string, PluginJsonSchemaV2>
>();

function normalizedDeploymentTargetRoleWithNativeSelectorV1(
    base: PluginJsonSchemaV2,
    normalizedSelection: PluginJsonSchemaV2,
    createNameRule?: z.infer<typeof DeploymentTargetCreateNameRuleV1Schema>,
): PluginJsonSchemaV2 {
    const cacheKey = JSON.stringify([normalizedSelection, createNameRule ?? null]);
    let byKey = normalizedRoleWithSelectorCache.get(base);
    if (!byKey) {
        byKey = new Map();
        normalizedRoleWithSelectorCache.set(base, byKey);
    }
    let cached = byKey.get(cacheKey);
    if (!cached) {
        cached = normalizePluginJsonSchema(deploymentTargetRoleWithNativeSelectorV1(base, normalizedSelection, createNameRule));
        if (byKey.size >= MAX_CACHED_SELECTORS_PER_ROLE_SCHEMA) {
            const oldestKey = byKey.keys().next().value;
            if (oldestKey !== undefined) byKey.delete(oldestKey);
        }
        byKey.set(cacheKey, cached);
    }
    return cached;
}

export function* checkDeploymentTargetContributionsV1(
    value: DeploymentTargetContributions,
    context: { addIssue(issue: DeploymentRoleIssue): void },
): Generator<void> {
    if (value.deploymentTargets.length === 0) return;
    const resourcesById = new Map<string, PluginResourceContributionV2>();
    for (const candidate of value.resources) {
        if (!resourcesById.has(candidate.id)) resourcesById.set(candidate.id, candidate);
    }
    const actionsById = new Map<string, PluginActionContributionV2>();
    for (const candidate of value.actions) {
        if (!actionsById.has(candidate.id)) actionsById.set(candidate.id, candidate);
    }
    const ids = new Set<string>();
    for (const [index, descriptor] of value.deploymentTargets.entries()) {
        if (ids.has(descriptor.id)) context.addIssue({ code: 'custom', path: ['deploymentTargets', index, 'id'], message: 'Duplicate deployment target id.' });
        ids.add(descriptor.id);
        let normalizedNativeSelector: PluginJsonSchemaV2 | undefined;
        let nativeSelectorError: unknown;
        let nativeSelectorResolved = false;
        const readNormalizedNativeSelector = (): PluginJsonSchemaV2 => {
            if (!nativeSelectorResolved) {
                nativeSelectorResolved = true;
                try {
                    normalizedNativeSelector = normalizePluginJsonSchema(descriptor.nativeSelectorSchema);
                } catch (error) {
                    nativeSelectorError = error;
                }
            }
            if (nativeSelectorError !== undefined) throw nativeSelectorError;
            return normalizedNativeSelector!;
        };
        let normalizedCreateNativeSelector: PluginJsonSchemaV2 | undefined;
        let createNativeSelectorError: unknown;
        let createNativeSelectorResolved = false;
        const readNormalizedCreateNativeSelector = (): PluginJsonSchemaV2 => {
            if (descriptor.role !== 'runtime' || !descriptor.createNativeSelectorSchema) {
                return readNormalizedNativeSelector();
            }
            if (!createNativeSelectorResolved) {
                createNativeSelectorResolved = true;
                try {
                    normalizedCreateNativeSelector = normalizePluginJsonSchema(descriptor.createNativeSelectorSchema);
                } catch (error) {
                    createNativeSelectorError = error;
                }
            }
            if (createNativeSelectorError !== undefined) throw createNativeSelectorError;
            return normalizedCreateNativeSelector!;
        };
        for (const binding of readDeploymentTargetReferenceRolesV1(descriptor)) {
            yield;
            // Zod prefixes issue paths in place, so each issue below owns a copy.
            const path = ['deploymentTargets', index, ...binding.path];
            if (binding.targetFamily === 'resources') {
                const resource = resourcesById.get(binding.reference);
                if (!resource || resource.source !== 'dynamic') {
                    context.addIssue({ code: 'custom', path: [...path], message: 'Deployment data reads require declared same-plugin dynamic Resources.' });
                }
                continue;
            }
            const action = actionsById.get(binding.reference);
            if (!action) {
                context.addIssue({ code: 'custom', path: [...path], message: 'Deployment target roles require declared same-plugin Actions.' });
                continue;
            }
            if (action.execution.target === 'client' || binding.role === 'uploadDeploy' && action.execution.target !== 'daemon') {
                context.addIssue({ code: 'custom', path: [...path], message: 'Deployment target roles require Account or daemon placement; uploadDeploy requires daemon placement.' });
            }
            let validInput = false;
            try {
                validInput = Boolean(action.inputSchema && isRecursivelyClosedPluginJsonSchemaV2(action.inputSchema));
            } catch { /* Invalid authored schemas receive the same typed declaration refusal below. */ }
            if (!validInput || !action.resultSchema
                || !isRecursivelyClosedPluginJsonSchemaV2(action.resultSchema)) {
                context.addIssue({ code: 'custom', path: [...path], message: 'Deployment target roles require explicit recursively closed input and result schemas.' });
            }
            let normalizedActionResult: PluginJsonSchemaV2 | undefined;
            const readNormalizedActionResult = () => (
                normalizedActionResult ??= normalizePluginJsonSchema(action.resultSchema!)
            );
            if ((binding.role === 'projects.delete' || binding.role === 'projects.observe') && (!action.resultSchema
                || !pluginJsonValuesEqual(readNormalizedActionResult(),
                    normalizePluginJsonSchema(DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema))
                    && !(binding.role === 'projects.delete' && pluginJsonValuesEqual(readNormalizedActionResult(),
                        normalizePluginJsonSchema(DeploymentTargetDataRemovalResultV1ProtocolSchema.jsonSchema))))) {
                context.addIssue({ code: 'custom', path: [...path], message: 'Data project deletion and recovery require the canonical absence observation.' });
            }
            if (descriptor.role === 'runtime' && binding.role !== 'inspect' && binding.role !== 'link'
                && Object.hasOwn(DeploymentTargetRoleInputProtocolSchemasV1, binding.role)) {
                const role = binding.role as keyof typeof DeploymentTargetRoleInputProtocolSchemasV1;
                try {
                    const input = (role === 'domains.add' && descriptor.generatedDomains
                        ? DeploymentTargetGeneratedDomainAddInputV1ProtocolSchema
                        : DeploymentTargetRoleInputProtocolSchemasV1[role]).jsonSchema;
                    const result = (role === 'create' ? DeploymentTargetLinkProviderContentV1ProtocolSchema
                        : role === 'findPreview' ? DeploymentTargetFindPreviewResultV1ProtocolSchema
                        : binding.role.startsWith('domains.') ? DeploymentTargetDomainResultV1ProtocolSchema
                        : binding.role.startsWith('logs.') ? DeploymentTargetLogsResultV1ProtocolSchema
                        : role === 'variables.read' ? DeploymentTargetVariablesReadResultV1ProtocolSchema
                        : role === 'variables.sync' ? DeploymentTargetVariablesSyncResultV1ProtocolSchema
                        : DeploymentTargetRoleResultV1ProtocolSchema).jsonSchema;
                    const expectedInput = normalizedDeploymentTargetRoleWithNativeSelectorV1(
                        input,
                        role === 'create' ? readNormalizedCreateNativeSelector() : readNormalizedNativeSelector(),
                        role === 'create' ? descriptor.createResourceField?.nameRule : undefined,
                    );
                    const expectedResult = role === 'create'
                        ? normalizedDeploymentTargetRoleWithNativeSelectorV1(result, readNormalizedNativeSelector())
                        : normalizePluginJsonSchema(result);
                    if (!action.inputSchema || !action.resultSchema
                        || !pluginJsonValuesEqual(normalizePluginJsonSchema(action.inputSchema), expectedInput)
                        || !pluginJsonValuesEqual(readNormalizedActionResult(), expectedResult)) {
                        context.addIssue({ code: 'custom', path: [...path], message: 'Deployment lifecycle roles require their exact canonical input and observation schemas.' });
                    }
                } catch {
                    context.addIssue({ code: 'custom', path: [...path], message: 'Deployment lifecycle roles require valid canonical schemas.' });
                }
            }
            if (descriptor.role === 'data' || binding.role === 'inspect' || binding.role === 'link') {
                try {
                    const declared = action.inputSchema && normalizePluginJsonSchema(action.inputSchema);
                    const role = binding.role as keyof typeof DeploymentTargetRoleInputProtocolSchemasV1;
                    const base = normalizedDeploymentTargetRoleWithNativeSelectorV1(descriptor.role === 'data'
                        ? DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema
                        : DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema, readNormalizedNativeSelector());
                    const hasCanonicalCustody = (schema: PluginJsonSchemaV2) => schema.type === 'object' && (base.required ?? []).every(key =>
                        schema.required?.includes(key) && schema.properties?.[key] !== undefined
                        && pluginJsonValuesEqual(schema.properties[key], base.properties?.[key]))
                        && Object.keys(base.properties ?? {}).every(key => schema.properties?.[key] === undefined
                            || pluginJsonValuesEqual(schema.properties[key], base.properties?.[key]));
                    const runInput = role === 'branches.create' ? DeploymentRunBranchCreateInputV1ProtocolSchema
                        : role === 'branches.delete' ? DeploymentRunBranchDeleteInputV1ProtocolSchema : undefined;
                    const variants = declared && runInput && declared.anyOf;
                    const { $schema: _dialect, ...compact } = runInput ? normalizePluginJsonSchema(runInput.jsonSchema) : {};
                    const valid = declared?.type === 'object' && (Array.isArray(variants)
                        && variants.some(variant => pluginJsonValuesEqual(variant, compact))
                        ? variants.some(hasCanonicalCustody)
                            && variants.every(variant => hasCanonicalCustody(variant) || pluginJsonValuesEqual(variant, compact))
                        : hasCanonicalCustody(declared));
                    if (!valid) context.addIssue({ code: 'custom', path: [...path],
                        message: 'Deployment preparation requires canonical shared custody fields; product scope and operands remain declared.' });
                } catch {
                    context.addIssue({ code: 'custom', path: [...path], message: 'Deployment preparation requires valid canonical custody schemas.' });
                }
            }
            if (binding.readOnly ? action.dangerLevel !== 'safe' || action.readOnly === false
                || descriptor.role === 'data' && action.readOnly !== true
                : action.dangerLevel === 'safe' || action.readOnly === true) {
                context.addIssue({ code: 'custom', path: [...path], message: 'Deployment target role effect metadata must match its read or mutation contract.' });
            }
        }
    }
}

export function validateDeploymentTargetContributionsV1(value: DeploymentTargetContributions, context: z.core.$RefinementCtx): void {
    const roles = checkDeploymentTargetContributionsV1(value, context);
    while (!roles.next().done) { /* Synchronous callers check every role in the same turn. */ }
}
